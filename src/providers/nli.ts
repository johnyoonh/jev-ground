import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import type { Verification, VerificationProbabilities, VerificationVerdict, Verifier, VerifyClaimInput } from "../types.js";

const MAP = { entailment: "supported", contradiction: "contradicted", neutral: "insufficient" } as const;
type NliLabel = keyof typeof MAP;
const LABELS: VerificationVerdict[] = ["supported", "contradicted", "insufficient"];
export const NLI_RUBRIC_FINGERPRINT = createHash("sha256").update(JSON.stringify({
  version: "nli-premise-hypothesis-v1", mapping: MAP,
  evidenceJoin: "newline-delimited-passages", attribution: "independent-passage-verdict",
})).digest("hex");

export interface NliPairScorer {
  readonly model: string;
  readonly bundleSha256: string;
  readonly labels: readonly string[];
  readonly maxTokens: number;
  score(premise: string, hypothesis: string): Promise<{ logits: readonly number[]; inputTokens: number }>;
}
function labelOrder(labels: readonly string[]): NliLabel[] {
  const normalized = labels.map(x => typeof x === "string" ? x.toLowerCase() : "");
  if (normalized.length !== 3 || new Set(normalized).size !== 3 || !normalized.every(x => Object.hasOwn(MAP,x))) {
    throw new TypeError("NLI model must have explicit entailment, neutral, contradiction labels");
  }
  return normalized as NliLabel[];
}
function probabilities(logits: readonly number[], labels: NliLabel[]): VerificationProbabilities {
  if (logits.length !== 3 || !logits.every(x => typeof x === "number" && Number.isFinite(x))) {
    throw new TypeError("Invalid NLI logits");
  }
  const max = Math.max(...logits), weights = logits.map(x => Math.exp(x-max));
  const sum = weights.reduce((a,b)=>a+b,0);
  const p: VerificationProbabilities = { supported:0, contradicted:0, insufficient:0 };
  for(let i=0;i<3;i++)p[MAP[labels[i]]]=weights[i]/sum;
  return p;
}
function winner(p: VerificationProbabilities): VerificationVerdict {
  // A tie is not positive evidence. Prefer insufficiency only if it is tied at the maximum.
  const max=Math.max(...LABELS.map(k=>p[k]));
  const tied=LABELS.filter(k=>Math.abs(p[k]-max)<1e-12);
  if(tied.length>1 && !tied.includes("insufficient")) throw new TypeError("Ambiguous tied NLI decision");
  return tied.includes("insufficient")?"insufficient":tied[0];
}
/** Three-way passage entailment, not discourse attribution or theological truth. */
export class NliVerifier implements Verifier {
  private readonly labels: NliLabel[];
  constructor(private readonly scorer: NliPairScorer) {
    this.labels=labelOrder(scorer.labels);
    if (!scorer.model?.trim() || !/^[a-f0-9]{64}$/.test(scorer.bundleSha256) ||
        !Number.isInteger(scorer.maxTokens) || scorer.maxTokens<1 || scorer.maxTokens>32768) throw new TypeError("Pinned NLI configuration required");
  }
  private async decide(premise:string, hypothesis:string) {
    const output=await this.scorer.score(premise,hypothesis);
    if(!Number.isInteger(output.inputTokens)||output.inputTokens<1||output.inputTokens>this.scorer.maxTokens)
      throw new RangeError("NLI input exceeds token window; no truncation permitted");
    const p=probabilities(output.logits,this.labels);
    return {p,verdict:winner(p),inputTokens:output.inputTokens};
  }
  async verify(input: VerifyClaimInput): Promise<Verification> {
    if(typeof input?.claim!=="string"||!input.claim.trim()||input.claim.length>8000||!Array.isArray(input.evidence)||
        input.evidence.length>8) throw new TypeError("Invalid NLI claim/evidence");
    const seen=new Set<string>();
    for(const e of input.evidence){
      if(!e||typeof e.id!=="string"||!e.id.trim()||seen.has(e.id)||typeof e.text!=="string"||!e.text.trim())
        throw new TypeError("Unique evidence IDs and text required");
      seen.add(e.id);
    }
    const premise=input.evidence.map(e=>e.text).join("\n\n");
    if(premise.length>32000)throw new RangeError("NLI evidence exceeds input limit");
    if(!input.evidence.length)return {claim:input.claim,verdict:"insufficient",confidence:1,
      probabilities:{supported:0,contradicted:0,insufficient:1},evidenceIds:[],provider:"deterministic-no-evidence",
      rubricFingerprint:NLI_RUBRIC_FINGERPRINT};
    const aggregate=await this.decide(premise,input.claim);
    const evidenceIds:string[]=[];
    if(aggregate.verdict!=="insufficient"){
      for(const e of input.evidence){
        const d=input.evidence.length===1?aggregate:await this.decide(e.text,input.claim);
        if(d.verdict===aggregate.verdict)evidenceIds.push(e.id);
      }
    }
    return {claim:input.claim,verdict:aggregate.verdict,probabilities:aggregate.p,confidence:aggregate.p[aggregate.verdict],
      evidenceIds,provider:"nli-local",model:this.scorer.model,rubricFingerprint:NLI_RUBRIC_FINGERPRINT,
      raw:{bundleSha256:this.scorer.bundleSha256,inputTokens:aggregate.inputTokens,requiresReview:true,
        task:"source_fidelity",calibrated:false}};
  }
}

/** Deterministic hash of a materialized local model directory, with no symlinks. */
export async function fingerprintNliBundle(directory:string):Promise<string> {
  if(!isAbsolute(directory))throw new TypeError("Absolute local model directory required");
  const root=await realpath(directory);
  const manifest: [string,string][]=[];
  async function walk(rel:string){
    const entries=await readdir(join(root,rel),{withFileTypes:true});
    for(const entry of entries){
      const path=rel?rel+"/"+entry.name:entry.name;
      if(entry.isSymbolicLink())throw new TypeError("Materialize model bundle without symlinks");
      if(entry.isDirectory())await walk(path);
      else if(entry.isFile()){
        const hash=createHash("sha256");
        for await(const chunk of createReadStream(join(root,path)))hash.update(chunk);
        manifest.push([path,hash.digest("hex")]);
      }else throw new TypeError("Unsupported model bundle entry");
    }
  }
  await walk("");
  if(!manifest.length)throw new TypeError("Empty model bundle");
  manifest.sort(([a],[b])=>a<b?-1:a>b?1:0);
  return createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
}
type Tensor={dims:number[];data:ArrayLike<number>};
type Tokenizer=(premise:string,opts:{text_pair:string;truncation:false;padding:false})=>{input_ids:Tensor;[key:string]:unknown};
type Model={config:{id2label:Record<string,string>;max_position_embeddings:number};(inputs:unknown):Promise<{logits:Tensor}>};
type Runtime={
  env:{version:string;allowRemoteModels:boolean;allowLocalModels:boolean;localModelPath:string};
  AutoTokenizer:{from_pretrained(name:string,opts:Record<string,unknown>):Promise<Tokenizer>};
  AutoModelForSequenceClassification:{from_pretrained(name:string,opts:Record<string,unknown>):Promise<Model>};
};
export interface LocalNliOptions {
  directory:string;
  bundleSha256:string;
  modelId:string;
  runtimeVersion:string;
  dtype:"q8"|"fp32";
}
/** Explicit opt-in, dedicated process only. Caller installs a pinned Transformers.js runtime. */
export async function loadLocalNliVerifier(runtime:unknown,options:LocalNliOptions):Promise<NliVerifier>{
  const r=runtime as Runtime;
  if(!r?.env||r.env.version!==options.runtimeVersion||!["q8","fp32"].includes(options.dtype)||
     !isAbsolute(options.directory)||!/^[a-f0-9]{64}$/.test(options.bundleSha256)||!options.modelId?.trim())
    throw new TypeError("Pinned local NLI runtime, model and bundle required");
  const dir=await realpath(options.directory);
  if(await fingerprintNliBundle(dir)!==options.bundleSha256)throw new TypeError("NLI bundle fingerprint mismatch");
  // Dedicated worker process: deliberately disable all remote model loading.
  r.env.allowRemoteModels=false;r.env.allowLocalModels=true;r.env.localModelPath=dirname(dir)+"/";
  const name=basename(dir);
  const opts={local_files_only:true};
  const tokenizer=await r.AutoTokenizer.from_pretrained(name,opts);
  const model=await r.AutoModelForSequenceClassification.from_pretrained(name,{...opts,dtype:options.dtype,device:"cpu"});
  const labels=Object.keys(model.config.id2label).sort().map(k=>model.config.id2label[k]);
  if(Object.keys(model.config.id2label).sort().join(",")!=="0,1,2")throw new TypeError("Unknown NLI label indexing");
  const maxTokens=model.config.max_position_embeddings;
  if(!Number.isInteger(maxTokens)||maxTokens<1||maxTokens>32768)throw new TypeError("Missing NLI context window");
  return new NliVerifier({model:options.modelId+"@sha256:"+options.bundleSha256+":transformers.js-"+options.runtimeVersion+":"+options.dtype+":cpu",bundleSha256:options.bundleSha256,
    labels,maxTokens,
    async score(premise,hypothesis){
      if(r.env.allowRemoteModels!==false)throw new TypeError("Remote model loading was re-enabled");
      const inputs=tokenizer(premise,{text_pair:hypothesis,truncation:false,padding:false});
      const dims=inputs.input_ids.dims;
      if(dims.length!==2||dims[0]!==1||!Number.isInteger(dims[1])||dims[1]<1||dims[1]>maxTokens)
        throw new RangeError("NLI token limit exceeded; no truncation");
      const out=await model(inputs);
      if(out.logits.dims.length!==2||out.logits.dims[0]!==1||out.logits.dims[1]!==3)
        throw new TypeError("Unexpected NLI output tensor");
      return {logits:Array.from(out.logits.data),inputTokens:dims[1]};
    }});
}
