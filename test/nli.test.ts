import { describe, expect, it, vi } from "vitest";
import { NliVerifier } from "../src/providers/nli.js";
const evidence=[{id:"a",text:"passage one"},{id:"b",text:"passage two"}];
function scorer(results:number[][],tokens=10) {
  return {model:"fixture",bundleSha256:"a".repeat(64),labels:["entailment","neutral","contradiction"],maxTokens:512,
    score:vi.fn().mockImplementation(async()=>({logits:results.shift(),inputTokens:tokens}))};
}
describe("NLI baseline (synthetic only)",()=>{
  it("maps explicit config labels and evaluates passage attribution independently",async()=>{
    const s=scorer([[5,0,-2],[4,0,-2],[0,5,0]]);
    const r=await new NliVerifier(s).verify({claim:"claim",evidence});
    expect(r.verdict).toBe("supported");expect(r.evidenceIds).toEqual(["a"]);
    expect(s.score.mock.calls[0]).toEqual(["passage one\n\npassage two","claim"]);
    expect(r.probabilities.supported).toBeGreaterThan(.9);
  });
  it("does not turn neutral into contradiction",async()=>{
    const r=await new NliVerifier(scorer([[0,4,0]])).verify({claim:"claim",evidence});
    expect(r.verdict).toBe("insufficient");expect(r.evidenceIds).toEqual([]);
  });
  it("rejects ambiguous label mappings and malformed logits",async()=>{
    expect(()=>new NliVerifier({...scorer([]),labels:["LABEL_0","LABEL_1","LABEL_2"]})).toThrow();
    await expect(new NliVerifier(scorer([[NaN,0,0]])).verify({claim:"claim",evidence})).rejects.toThrow();
  });
  it("rejects oversize input, no evidence is deterministic",async()=>{
    const s=scorer([[3,0,0]],513),v=new NliVerifier(s);
    await expect(v.verify({claim:"claim",evidence})).rejects.toThrow("token window");
    expect((await v.verify({claim:"claim",evidence:[]})).verdict).toBe("insufficient");
    expect(s.score).toHaveBeenCalledTimes(1);
  });
});
