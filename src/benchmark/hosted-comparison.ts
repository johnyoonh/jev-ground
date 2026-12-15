import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Verifier, Verification, VerificationVerdict } from "../types.js";
import type { BenchmarkItem, BenchmarkPrediction } from "./types.js";
import { VERDICTS, computeClassMetrics, computeConfusionMatrix, computeCalibrationMetrics, computeLatencyMetrics, aggregateTokenCost } from "./metrics.js";

export interface ComparisonProvider {
  id: string;
  requestedModel: string;
  rubricFingerprint: string;
  verifier: Verifier;
}
export interface ComparisonOptions {
  mode: "offline_fixture" | "live";
  items: BenchmarkItem[];
  providers: ComparisonProvider[];
  /** Stop a provider after the first failed nonempty-evidence preflight. */
  preflight?: boolean;
}
type Outcome = { item: BenchmarkItem; verification?: Verification; latencyMs: number; error?: string };
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const ratio = (n: number, d: number) => d === 0 ? null : n/d;
const finiteProbability = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
function validateResult(item: BenchmarkItem, v: Verification, p: ComparisonProvider, mode: ComparisonOptions["mode"]) {
  if (!v || v.claim !== item.claim || !VERDICTS.includes(v.verdict) ||
      !v.probabilities || Object.keys(v.probabilities).length !== 3 ||
      !VERDICTS.every(k => finiteProbability(v.probabilities[k])) ||
      Math.abs(VERDICTS.reduce((s,k)=>s+v.probabilities[k],0)-1)>0.0100001 ||
      v.probabilities[v.verdict]+0.000001<Math.max(...VERDICTS.map(k=>v.probabilities[k])) ||
      !finiteProbability(v.confidence) || !Array.isArray(v.evidenceIds) ||
      new Set(v.evidenceIds).size!==v.evidenceIds.length ||
      v.evidenceIds.some(id=>!item.evidence.some(e=>e.id===id)) ||
      (v.verdict !== "insufficient" && !v.evidenceIds.length))
    throw new TypeError("Invalid or unattributed verification");
  if (mode === "live") {
    if (v.cacheHit === true || v.rubricFingerprint !== p.rubricFingerprint ||
        (v.model !== undefined && v.model !== p.requestedModel))
      throw new TypeError("Unexpected cache/model/rubric");
    if (item.evidence.length && v.provider !== p.id)
      throw new TypeError("Unexpected provider");
  }
  return v;
}
function summarize(rows: Outcome[]) {
  const valid=rows.filter(r=>!!r.verification && !r.error);
  const negatives=valid.filter(r=>r.item.goldVerdict!=="supported");
  const falseSupport=negatives.filter(r=>r.verification!.verdict==="supported").length;
  const allNeg=rows.filter(r=>r.item.goldVerdict!=="supported").length;
  const { accuracy, macroMetrics, perClassMetrics }=computeClassMetrics(computeConfusionMatrix(rows));
  // Cross-provider ECE uses selected-label probability, not vendor-specific confidence.
  const normalized: BenchmarkPrediction[]=valid.map(r=>({...r,verification:{
    ...r.verification!, confidence:r.verification!.probabilities[r.verification!.verdict],
  }}));
  const calibration=computeCalibrationMetrics(normalized);
  const accepted=valid.filter(r=>r.verification!.verdict!=="insufficient");
  const attributed=valid.filter(r=>r.verification!.evidenceIds.length>0);
  const goldAnnotated=valid.filter(r=>{
    const g=r.item.metadata?.goldEvidenceIds;
    return Array.isArray(g) && g.every(id=>typeof id==="string" && r.item.evidence.some(e=>e.id===id));
  });
  let tp=0, predicted=0, expected=0, exact=0;
  for(const r of goldAnnotated) {
    const gold=new Set(r.item.metadata!.goldEvidenceIds as string[]);
    const got=r.verification!.evidenceIds;
    const hits=got.filter(id=>gold.has(id)).length;
    tp+=hits; predicted+=got.length; expected+=gold.size;
    if(hits===got.length && hits===gold.size)exact++;
  }
  return {
    total:rows.length, scored:valid.length, failed:rows.length-valid.length,
    accuracy:valid.length?accuracy:null, macroF1:valid.length?macroMetrics.f1:null,
    perClassMetrics:valid.length?perClassMetrics:null,
    calibration:calibration??null, // multiclass Brier, 10-bin selected-label ECE
    falseSupport:{count:falseSupport, validNegativeCount:negatives.length,
      rateAmongValidNegatives:ratio(falseSupport,negatives.length), allNegativeCount:allNeg,
      // Unscored negatives could all have been false supports. Do not hide failures.
      lowerBound:ratio(falseSupport,allNeg), upperBound:ratio(falseSupport+allNeg-negatives.length,allNeg)},
    validCoverage:ratio(valid.length,rows.length), nonAbstainedCoverage:ratio(accepted.length,rows.length),
    selectiveRisk:ratio(accepted.filter(r=>r.item.goldVerdict!==r.verification!.verdict).length,accepted.length),
    attribution:{linkedCount:attributed.length,goldAnnotatedCount:goldAnnotated.length,
      exactSetAccuracy:ratio(exact,goldAnnotated.length), precision:ratio(tp,predicted),recall:ratio(tp,expected)},
    latency:valid.length?computeLatencyMetrics(valid.map(r=>r.latencyMs)):null,
    usage:aggregateTokenCost(valid)??null,
    usageReportedCount:valid.filter(r=>{
      const raw=r.verification?.raw;
      return !!raw && typeof raw==="object" && !!(raw as Record<string,unknown>).usage;
    }).length,
    noEvidenceCount:valid.filter(r=>r.item.evidence.length===0).length,
    errors:rows.reduce<Record<string,number>>((acc,r)=>{if(r.error)acc[r.error]=(acc[r.error]??0)+1;return acc;},{}),
  };
}
/** Matched, serial comparison; no raw claims/evidence or provider errors in output. */
export async function runMatchedDecisionComparison(options: ComparisonOptions) {
  const {mode,items,providers}=options;
  if(!["offline_fixture","live"].includes(mode) || !items.length || providers.length<2 ||
      new Set(items.map(r=>r.id)).size!==items.length ||
      new Set(providers.map(p=>p.id)).size!==providers.length ||
      items.some(r=>!VERDICTS.includes(r.goldVerdict) || !r.claim?.trim() || !Array.isArray(r.evidence)) ||
      providers.some(p=>!p.id.trim() || !p.requestedModel.trim() || !p.rubricFingerprint.trim()))
    throw new TypeError("Invalid comparison inputs");
  if(mode==="live" && !items.some(i=>i.evidence.length)) throw new TypeError("Live preflight requires evidence");
  const preflight=options.preflight!==false || mode==="live";
  const preflightIndex=items.findIndex(i=>i.evidence.length>0);
  const order=preflight && preflightIndex>=0
    ? [preflightIndex,...items.map((_,i)=>i).filter(i=>i!==preflightIndex)] : items.map((_,i)=>i);
  const all: Outcome[][]=[];
  for(const p of providers) {
    const outcomes: Outcome[]=new Array(items.length);
    let stopped: string | undefined;
    for(const index of order) {
      const item=items[index];
      if(stopped) { outcomes[index]={item,latencyMs:0,error:stopped};continue; }
      const start=performance.now();
      try {
        // Do not pass labels, metadata, or evidence metadata to the provider.
        const verification=validateResult(item,await p.verifier.verify({
          claim:item.claim,evidence:item.evidence.map(({id,text})=>({id,text})),
        }),p,mode);
        outcomes[index]={item,verification,latencyMs:performance.now()-start};
      } catch(err) {
        const name=err instanceof Error?err.name:"UnknownError";
        const error=name==="ProviderBudgetExceededError"?"budget_blocked":
          name==="TypeError"||name==="HostedDecisionResponseError"||name==="InvalidJevResponseError"
            ?"invalid_result":"provider_error";
        outcomes[index]={item,latencyMs:performance.now()-start,error};
        if(error==="budget_blocked") stopped="not_attempted_budget";
        else if(preflight && index===preflightIndex) stopped="not_attempted_preflight";
      }
    }
    all.push(outcomes);
  }
  const common=items.map((_,i)=>i).filter(i=>all.every(rows=>!!rows[i].verification && !rows[i].error));
  return {
    schema_version:"jev-ground.matched-decisions.v1",mode,
    datasetFingerprint:hash(items),datasetSize:items.length,commonScored:common.length,
    // Matched subset includes only valid rows from every provider; selection bias is explicit.
    providers:providers.map((p,i)=>({
      id:p.id,requestedModel:p.requestedModel,rubricFingerprint:p.rubricFingerprint,
      resolvedModelIds:[...new Set(all[i].flatMap(r=>r.verification?.model?[r.verification.model]:[]))],
      modelIdentityMissing:all[i].filter(r=>r.verification && !r.verification.model && r.item.evidence.length>0).length,
      all:summarize(all[i]),matched:summarize(common.map(j=>all[i][j])),
    })),
    rows:items.map((item,i)=>({caseHash:hash(item.id),gold:item.goldVerdict,results:providers.map((p,j)=>{
      const r=all[j][i],v=r.verification;
      return {id:p.id,verdict:v?.verdict??null,probabilities:v?.probabilities??null,
        attributionCount:v?.evidenceIds.length??null,latencyMs:r.latencyMs,error:r.error??null};
    })})),
  };
}
