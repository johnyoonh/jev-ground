import { describe, expect, it, vi } from "vitest";
import { AnyJevVerifier } from "../src/providers/anyjev.js";
const input = { claim: "synthetic claim", evidence: [{ id: "e1", text: "synthetic passage" }] };
const decision = { answer: "supported", probs: { supported: .8, contradicted: .1, insufficient: .1 }, route: "one_forward" };
const good = () => Response.json({ decisions: [decision] });
function client(fetchImpl: typeof fetch, timeoutMs = 1000) {
  return new AnyJevVerifier({ checkpoint: "fixture", fetchImpl, timeoutMs });
}
describe("AnyJev bounded transport", () => {
  it("rejects a stalled header request, even if injected fetch ignores abort", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
    await expect(client(fetchImpl, 15).verify(input)).rejects.toMatchObject({ code: "ANYJEV_TIMEOUT" });
    expect(fetchImpl.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
  it("times out a stalled body and releases its reader", async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    await expect(client(async () => new Response(stream), 15).verify(input)).rejects.toMatchObject({ code: "ANYJEV_TIMEOUT" });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(stream.locked).toBe(false);
  });
  it("rejects cancellation before admission and isolates concurrent caller cancellation", async () => {
    const controller = new AbortController();
    let calls = 0;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => {
      if (++calls === 1) return new Promise(() => {});
      return good();
    });
    const v = client(fetchImpl);
    const first = v.verify(input, { signal: controller.signal });
    const checked = expect(first).rejects.toMatchObject({ code: "ANYJEV_CANCELLED" });
    const second = v.verify(input);
    controller.abort();
    await checked;
    await expect(second).resolves.toMatchObject({ verdict: "supported" });
    await expect(v.verify(input, { signal: controller.signal })).rejects.toMatchObject({ code: "ANYJEV_CANCELLED" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("sanitizes interrupted streams and rejects invalid UTF-8, JSON and oversize bodies", async () => {
    const broken = new ReadableStream({ start(c) { c.error(new Error("private content")); } });
    await expect(client(async () => new Response(broken)).verify(input)).rejects.toMatchObject({ code: "ANYJEV_TRANSPORT", message: "ANYJEV_TRANSPORT" });
    for (const body of ["{", "x".repeat(65_537), Uint8Array.of(0xff)]) {
      await expect(client(async () => new Response(body)).verify(input)).rejects.toMatchObject({ code: "ANYJEV_RESPONSE_INVALID" });
    }
  });
  it("cancels a late response after the request deadline", async () => {
    let finish!: (value: Response) => void;
    const cancel = vi.fn();
    const v = client(() => new Promise<Response>(resolve => { finish = resolve; }), 15);
    await expect(v.verify(input)).rejects.toMatchObject({ code: "ANYJEV_TIMEOUT" });
    finish(new Response(new ReadableStream({ cancel })));
    await Promise.resolve();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
  it("does not claim stock Tacit attests decision identity", async () => {
    const v = client(async () => good());
    expect((await v.verify(input)).raw).toMatchObject({ decisionIdentityVerified: false, decisionIdentityMode: "positional" });
    expect(() => new AnyJevVerifier({ checkpoint: "fixture", requireDecisionIdentity: true })).toThrow("strict decision identity");
  });
});
