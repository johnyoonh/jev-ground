#!/usr/bin/env node
import { parseArgs } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import {
  HostedDecisionVerifier, HOSTED_DECISION_RUBRIC_FINGERPRINT, JevVerifier, JEV_RUBRIC_FINGERPRINT,
  ProviderCallBudget, loadJsonlDataset, runMatchedDecisionComparison,
} from "../dist/index.js";
const opts=parseArgs({options:{
  live:{type:"boolean"},help:{type:"boolean"},dataset:{type:"string"},providers:{type:"string"},rates:{type:"string"},
  "max-examples":{type:"string",default:"20"},"max-requests":{type:"string",default:"80"},
  "max-estimated-tokens":{type:"string"},"max-estimated-usd":{type:"string"},"max-runtime-ms":{type:"string",default:"300000"},
  output:{type:"string",default:".cache/jev-ground/matched-decisions.json"},
},strict:true}).values;
const fail=m=>{throw new Error(m)};
const positive=(s,name,integer=false)=>{
  const n=Number(s);
  if(!Number.isFinite(n)||n<=0||(integer&&!Number.isSafeInteger(n)))fail("Invalid "+name);
  return n;
};
const pairs=s=>{
  if(!s)fail("Explicit provider/model or price list required");
  const entries=s.split(",").map(x=>x.split("="));
  if(entries.some(x=>x.length!==2||!x[0].trim()||!x[1].trim())||new Set(entries.map(x=>x[0])).size!==entries.length)
    fail("Invalid or duplicate provider mapping");
  return entries;
};
async function main(){
  if(opts.help){
    console.log("Offline: node scripts/compare_hosted_decisions.mjs [--output .cache/report.json]\nLive: --live --dataset PATH --providers jev=EXACT_VERSION,liquid=d1.2-ultra,... --rates jev=REVIEWED_USD_PER_MTOK,liquid=... --max-estimated-tokens N --max-estimated-usd N --max-examples 20 --max-requests 80\nSee docs/matched-hosted-decisions.md.");
    return;
  }
  let items,providers,budget;
  if(!opts.live){
    if(opts.dataset||opts.providers||opts.rates) fail("Offline mode uses canned controls only; custom datasets require explicit live authorization.");
    items=[
      {id:"control-support",claim:"A meeting is Monday.",evidence:[{id:"e0",text:"A meeting is Monday."}],goldVerdict:"supported",metadata:{goldEvidenceIds:["e0"]}},
      {id:"control-contradiction",claim:"A meeting is Tuesday.",evidence:[{id:"e0",text:"A meeting is Monday, not Tuesday."}],goldVerdict:"contradicted",metadata:{goldEvidenceIds:["e0"]}},
      {id:"control-insufficiency",claim:"A meeting is Monday.",evidence:[{id:"e0",text:"There is a meeting."}],goldVerdict:"insufficient",metadata:{goldEvidenceIds:[]}},
    ];
    const byClaim=new Map(items.map(i=>[JSON.stringify([i.claim,i.evidence]),i.goldVerdict]));
    providers=["fixture-reference","fixture-abstaining"].map((id,index)=>({
      id,requestedModel:id,rubricFingerprint:createHash("sha256").update(id).digest("hex"),
      verifier:{async verify({claim,evidence}){
        const gold=byClaim.get(JSON.stringify([claim,evidence]));
        const verdict=index===1?"insufficient":gold;
        const probabilities=Object.fromEntries(["supported","contradicted","insufficient"].map(v=>[v,v===verdict?0.9:0.05]));
        return {claim,verdict,probabilities,confidence:0.9,evidenceIds:verdict==="insufficient"?[]:[evidence[0].id]};
      }},
    }));
  }else{
    if(process.env.JEV_GROUND_HOSTED_AUTHORIZATION!=="rights-retention-spend-reviewed")
      fail("Review exact recipients, dataset rights, retention, and account-side billing caps; set JEV_GROUND_HOSTED_AUTHORIZATION explicitly.");
    if(!opts.dataset)fail("--dataset required for live execution");
    const selected=pairs(opts.providers),rates=new Map(pairs(opts.rates));
    const maxExamples=positive(opts["max-examples"],"max-examples",true);
    if(maxExamples>500)fail("Initial comparison limited to 500 examples");
    const maxRequests=positive(opts["max-requests"],"max-requests",true);
    const maxEstimatedCostUsd=positive(opts["max-estimated-usd"],"max-estimated-usd");
    if(maxEstimatedCostUsd>5)fail("Initial estimated spend limit is $5; account-side caps still required");
    if(selected.length<2||selected.some(([id])=>!["jev","liquid","openai","gemini"].includes(id)||!rates.has(id)))fail("Select at least two supported providers with explicit rates");
    items=(await loadJsonlDataset(opts.dataset)).slice(0,maxExamples);
    if(maxRequests<items.length*selected.length)fail("Request cap smaller than the planned matched sample");
    budget=new ProviderCallBudget({maxRequests,maxEstimatedCostUsd,
      maxEstimatedTokens:positive(opts["max-estimated-tokens"],"max-estimated-tokens",true),
      maxWallClockMs:positive(opts["max-runtime-ms"],"max-runtime-ms",true)});
    providers=selected.map(([id,model])=>{
      const rate=positive(rates.get(id),"USD/MTok for "+id);
      const key=process.env[({jev:"TYPESAFE_API_KEY",liquid:"LIQUID_API_KEY",openai:"OPENAI_API_KEY",gemini:"GEMINI_API_KEY"})[id]];
      if(!key?.trim())fail("Missing API key for "+id);
      if(id==="jev"){
        if(!/^jev-\d+(?:\.\d+)+$/.test(model))fail("Exact Jev model version required");
        return {id,requestedModel:model,rubricFingerprint:JEV_RUBRIC_FINGERPRINT,
          verifier:new JevVerifier({apiKey:key,model,beforeRequest:info=>{
            const estimatedTokens=(info.payloadChars*4+128)*info.questionCount;
            budget.reserve({estimatedTokens,estimatedCostUsd:estimatedTokens*rate/1e6});
          }})};
      }
      return {id,requestedModel:model,rubricFingerprint:HOSTED_DECISION_RUBRIC_FINGERPRINT,
        verifier:new HostedDecisionVerifier({provider:id,model,apiKey:key,live:true,budget,usdPerMillionEstimatedTokens:rate})};
    });
  }
  // Refuse existing output before any calls; reserve the output path exclusively.
  await mkdir(dirname(opts.output),{recursive:true,mode:0o700});
  await writeFile(opts.output,JSON.stringify({state:"started",mode:opts.live?"live":"offline_fixture"})+"\n",{flag:"wx",mode:0o600});
  const report=await runMatchedDecisionComparison({mode:opts.live?"live":"offline_fixture",items,providers});
  await writeFile(opts.output,JSON.stringify({...report,budget:budget?.snapshot??null},null,2)+"\n");
  console.log("Mode:",report.mode,"matched:",report.commonScored,"/",report.datasetSize,"output:",opts.output);
  if(report.providers.some(p=>p.all.failed))process.exitCode=1;
}
main().catch(()=>{console.error("Comparison blocked or failed; inspect the documented arguments, budget, credentials and output path. No secret/provider error bodies printed.");process.exitCode=1;});
