import { describe, expect, it, vi } from "vitest";
import { AnyJevVerifier, InvalidAnyJevResponseError } from "../src/providers/anyjev.js";

const supported = { answer: "supported", probs: { supported: .9, contradicted: .04, insufficient: .06 }, route: "one_forward" };
const insufficient = { answer: "insufficient", probs: { supported: .1, contradicted: .1, insufficient: .8 }, route: "cot" };
const example = { claim: "A claim", evidence: [{ id: "a", text: "Evidence A", metadata: { secret: "not transmitted" } }, { id: "b", text: "Evidence B" }] };
function mock(decisions: unknown[]) {
  return vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ decisions })));
}
function verifier(fetchImpl: typeof fetch) {
  return new AnyJevVerifier({ checkpoint: "test-checkpoint", fetchImpl });
}
describe("AnyJevVerifier (offline)", () => {
  it("validates aggregate and per-passage decisions without inventing citations", async () => {
    const fetchImpl = mock([supported, supported, insufficient]);
    const result = await verifier(fetchImpl).verify(example);
    expect(result.verdict).toBe("supported");
    expect(result.evidenceIds).toEqual(["a"]);
    expect(result.model).toBeUndefined();
    expect(result.raw).toMatchObject({ configuredCheckpoint: "test-checkpoint", modelIdentityAttested: false, requiresReview: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, request] = fetchImpl.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:8100/v1/decide");
    expect(request?.redirect).toBe("error");
    expect(request?.body).not.toContain("not transmitted");
    const items = JSON.parse(request?.body as string).items;
    expect(items).toHaveLength(3);
    expect(JSON.parse(items[2].state).evidence).toEqual([{ id: "b", text: "Evidence B" }]);
  });
  it("does not invent a supporting passage when only the combined evidence supports", async () => {
    const result = await verifier(mock([supported, insufficient, insufficient])).verify(example);
    expect(result.evidenceIds).toEqual([]);
  });
  it("returns deterministic insufficiency without contacting the gateway", async () => {
    const fetchImpl = mock([]);
    expect((await verifier(fetchImpl).verify({ claim: "claim", evidence: [] })).verdict).toBe("insufficient");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("retains insufficient as evidence verdict and does not assign evidence IDs", async () => {
    expect((await verifier(mock([insufficient, supported, supported])).verify(example)).evidenceIds).toEqual([]);
  });
  it.each([
    [supported],
    [{ ...supported, probs: { supported: 2, contradicted: 0, insufficient: 0 } }, supported, supported],
    [{ ...supported, answer: "contradicted" }, supported, supported],
    [{ ...supported, route: "unknown" }, supported, supported],
    [{ ...supported, probs: { supported: .9, contradicted: .1 } }, supported, supported],
  ].map(x => [x]))("rejects invalid decisions instead of mapping to insufficiency", async (decisions) => {
    await expect(verifier(mock(decisions)).verify(example)).rejects.toBeInstanceOf(InvalidAnyJevResponseError);
  });
  it("rejects duplicate evidence, oversized input and nonlocal endpoint before inference", async () => {
    const fetchImpl = mock([]);
    await expect(verifier(fetchImpl).verify({ ...example, evidence: [example.evidence[0], example.evidence[0]] })).rejects.toThrow();
    await expect(verifier(fetchImpl).verify({ ...example, claim: "x".repeat(8001) })).rejects.toThrow();
    expect(() => new AnyJevVerifier({ checkpoint: "test", endpoint: "https://example.org/v1/decide" })).toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it("cancels unsuccessful HTTP bodies without turning errors into verdicts", async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }), { status: 503 });
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(response);
    await expect(verifier(fetchImpl).verify(example)).rejects.toThrow("AnyJev gateway HTTP 503");
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it("does not swallow transport failures or blocked admission", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new Error("offline"));
    await expect(verifier(fetchImpl).verify(example)).rejects.toMatchObject({ code: "ANYJEV_TRANSPORT", message: "ANYJEV_TRANSPORT" });
    const v = new AnyJevVerifier({ checkpoint: "test", fetchImpl, beforeRequest: () => { throw new Error("budget"); } });
    await expect(v.verify(example)).rejects.toThrow("budget");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
