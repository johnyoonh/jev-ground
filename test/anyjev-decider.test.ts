import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { AnyJevDeciderVerifier } from "../src/providers/anyjev.js";
const checkpoint = "a".repeat(64);
const config = { adaptiveShifts: false, anyjevVersion: "0.3.0", backend: "llama.cpp", canonicalOrder: true,
  context: 4096, gpuLayers: -1, level: "L0", llamaVersion: "fixture", modelSha256: checkpoint, prior: "content_free", priorStrength: 1 };
const gatewayFingerprint = createHash("sha256").update(JSON.stringify(config)).digest("hex");
const decision = { answer: "supported", probs: { supported: .8, contradicted: .1, insufficient: .1 }, level: "L0",
  diagnostics: { answer_mass: .7, permutations: 3, prior_method: "content_free", prior_strength: 1, order_flip_raw: .3, order_flip_l0: 0 } };
const envelope = { protocol: "anyjev-decider-v1", gatewayFingerprint, config, decisions: [decision] };
const input = { claim: "synthetic", evidence: [{ id: "e1", text: "synthetic passage" }] };
function client(value: unknown) {
  return new AnyJevDeciderVerifier({ checkpoint, decider: { level: "L0", prior: "content_free", gatewayFingerprint },
    fetchImpl: vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(value))) });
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
