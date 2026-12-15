import { describe,it,expect,vi } from "vitest";
import { runMatchedDecisionComparison } from "../src/benchmark/hosted-comparison.js";
import type { BenchmarkItem } from "../src/benchmark/types.js";
import type { VerificationVerdict,Verifier } from "../src/types.js";
const items:BenchmarkItem[]=[
  {id:"a",claim:"secret A",evidence:[{id:"ev",text:"secret evidence",metadata:{notSent:true}}],goldVerdict:"supported",metadata:{goldEvidenceIds:["ev"]}},
  {id:"b",claim:"secret B",evidence:[{id:"ev",text:"other"}],goldVerdict:"contradicted",metadata:{goldEvidenceIds:["ev"]}},
  {id:"c",claim:"secret C",evidence:[{id:"ev",text:"other"}],goldVerdict:"insufficient"},
];
function verifier(verdict:VerificationVerdict):Verifier{return {async verify({claim,evidence}){
  return {claim,verdict,probabilities:{supported:verdict==="supported"?.9:.05,contradicted:verdict==="contradicted"?.9:.05,insufficient:verdict==="insufficient"?.9:.05},confidence:.8,evidenceIds:verdict==="insufficient"?[]:[evidence[0].id]};
}};}
function spec(id:string,v:Verifier){return {id,requestedModel:id,rubricFingerprint:"test",verifier:v}}
describe("matched comparison",()=>{
  it("reports matched denominators, false-support, attribution, abstention and calibration without source text",async()=>{
    const spy=vi.fn(verifier("supported").verify);
    const r=await runMatchedDecisionComparison({mode:"offline_fixture",items,providers:[spec("a",{verify:spy}),spec("b",verifier("insufficient"))]});
    expect(r.commonScored).toBe(3);
    expect(r.providers[0].all.falseSupport).toMatchObject({count:2,validNegativeCount:2,rateAmongValidNegatives:1});
    expect(r.providers[0].all.attribution).toMatchObject({goldAnnotatedCount:2,exactSetAccuracy:1});
    expect(r.providers[1].all.nonAbstainedCoverage).toBe(0);
    expect(r.providers[0].all.calibration?.brierScore).toBeGreaterThan(0);
    expect(JSON.stringify(r)).not.toContain("secret");
    expect(spy.mock.calls[0][0].evidence).toEqual([{id:"ev",text:"secret evidence"}]);
  });
  it("blocks after failed preflight; excludes failure from verdict and computes worst-case bounds",async()=>{
    const broken=vi.fn(async()=>{throw Error("private provider failure")});
    const r=await runMatchedDecisionComparison({mode:"offline_fixture",items,providers:[spec("a",verifier("supported")),spec("b",{verify:broken})]});
    expect(broken).toHaveBeenCalledTimes(1);
    expect(r.commonScored).toBe(0);
    expect(r.providers[1].all.accuracy).toBeNull();
    expect(r.providers[1].all.falseSupport).toMatchObject({lowerBound:0,upperBound:1});
    expect(JSON.stringify(r)).not.toContain("private provider failure");
  });
  it("rejects forged labels and foreign evidence; marks them as errors",async()=>{
    const v=verifier("supported");
    const r=await runMatchedDecisionComparison({mode:"offline_fixture",items,providers:[spec("a",v),spec("b",{async verify(i){return {...await v.verify(i),evidenceIds:["foreign"]}}})]});
    expect(r.providers[1].all.errors).toMatchObject({invalid_result:1,not_attempted_preflight:2});
  });
});
