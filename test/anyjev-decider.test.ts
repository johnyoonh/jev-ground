import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AnyJevDeciderVerifier } from "../src/providers/anyjev.js";
const checkpoint = "a".repeat(64);
const config = { adaptiveShifts: false, anyjevVersion: "0.3.0", backend: "llama.cpp", canonicalOrder: true,
  context: 4096, gpuLayers: -1, level: "L0", llamaVersion: "fixture", modelSha256: checkpoint, prior: "content_free", priorStrength: 1 };
const gatewayFingerprint = createHash("sha256").update(JSON.stringify(config)).digest("hex");
const decision = { answer: "supported", probs: { supported: .8, contradicted: .1, insufficient: .1 }, level: "L0",
  diagnostics: { answer_mass: .7, permutations: 3, prior_method: "content_free", prior_strength: 1, order_flip_raw: .3, order_flip_l0: 0 } };
const envelope = { protocol: "anyjev-decider-v2", gatewayFingerprint, config, decisions: [decision] };
type RequestItem = { decisionId: string; inputSha256: string };
function respond(value: typeof envelope, options?: RequestInit) {
  const request = JSON.parse(options?.body as string);
  return { ...value, decisions: value.decisions.map((d, i) => ({
    ...d, decisionId: request.items[i]?.decisionId, inputSha256: request.items[i]?.inputSha256,
  })) };
}
const input = { claim: "synthetic", evidence: [{ id: "e1", text: "synthetic passage" }] };
function client(value: typeof envelope) {
  return new AnyJevDeciderVerifier({ checkpoint, decider: { level: "L0", prior: "content_free", gatewayFingerprint },
    fetchImpl: vi.fn<typeof fetch>().mockImplementation(async (_url, options) => Response.json(respond(value, options))) });
}
describe("AnyJev Decider protocol", () => {
  it("keeps raw/L0 separate from Tacit routes", async () => {
    const result = await client(envelope).verify(input);
    expect(result.provider).toBe("anyjev-decider");
    expect(result.raw).toMatchObject({ level: "L0", gatewayFingerprint, diagnostics: decision.diagnostics, requiresReview: true });
  });
  it.each([
    { ...envelope, gatewayFingerprint: "b".repeat(64) },
    { ...envelope, config: { ...config, context: 8192 } },
    { ...envelope, decisions: [{ ...decision, level: "raw" }] },
    { ...envelope, decisions: [{ ...decision, route: "cot" }] },
    { ...envelope, decisions: [{ ...decision, diagnostics: { ...decision.diagnostics, permutations: 1 } }] },
    { ...envelope, decisions: [{ ...decision, diagnostics: { ...decision.diagnostics, prior_method: "batch" } }] },
  ])("rejects configuration/level drift", async bad => {
    await expect(client(bad).verify(input)).rejects.toThrow();
  });
});


describe("Decider strict decision identity", () => {
  const multi = { claim: "synthetic", evidence: [{ id: "e1", text: "first" }, { id: "e2", text: "second" }] };
  function correlated(mutate: (rows: Record<string, unknown>[]) => Record<string, unknown>[]) {
    return new AnyJevDeciderVerifier({ checkpoint, decider: { level: "L0", prior: "content_free", gatewayFingerprint }, requireDecisionIdentity: true,
      fetchImpl: async (_url, options) => {
        const request = JSON.parse(options?.body as string);
        expect(request.protocol).toBe("anyjev-decider-v2");
        const no = { ...decision, answer: "insufficient", probs: { supported: .1, contradicted: .1, insufficient: .8 } };
        const rows = request.items.map((item: RequestItem, i: number) => ({
          ...(i === 2 ? no : decision), decisionId: item.decisionId, inputSha256: item.inputSha256,
        }));
        return Response.json({ ...envelope, decisions: mutate(rows) });
      } });
  }
  it("maps reversed responses by identity, including per-passage metadata", async () => {
    const result = await correlated(rows => rows.reverse()).verify(multi);
    expect(result.evidenceIds).toEqual(["e1"]);
    expect(result.raw).toMatchObject({ decisionIdentityVerified: true, decisionIdentityMode: "request-echo-v2",
      passageDecisions: [{ evidenceId: "e1", verdict: "supported" }, { evidenceId: "e2", verdict: "insufficient" }] });
  });
  it.each([
    (rows: Record<string, unknown>[]) => rows.slice(0, 2),
    (rows: Record<string, unknown>[]) => [rows[0], rows[0], rows[2]],
    (rows: Record<string, unknown>[]) => [{ ...rows[0], decisionId: "unknown" }, ...rows.slice(1)],
    (rows: Record<string, unknown>[]) => [{ ...rows[0], inputSha256: rows[1].inputSha256 }, ...rows.slice(1)],
    (rows: Record<string, unknown>[]) => [{ ...rows[0], decisionId: undefined }, ...rows.slice(1)],
  ])("rejects missing, duplicate or mismatched decision identity", async mutate => {
    await expect(correlated(mutate).verify(multi)).rejects.toMatchObject({ code: "ANYJEV_RESPONSE_INVALID" });
  });
});
