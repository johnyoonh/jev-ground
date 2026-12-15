import { describe, expect, it, vi } from "vitest";
import { HostedDecisionVerifier, HostedDecisionResponseError } from "../src/providers/hosted-decisions.js";
import { ProviderCallBudget } from "../src/resilience/budget.js";
import type { HostedDecisionProvider } from "../src/providers/hosted-decisions.js";

const input = { claim: "A is true.", evidence: [{ id: "private-id", text: "A is true.", metadata: { secret: "not-sent" } }] };
const probabilities = { supported: .9, contradicted: .05, insufficient: .05 };
const choice = { type: "choice", choice: "supported", confidence: .87, probabilities };
const models = { liquid: "d1.2-ultra", openai: "gpt-6-luna", gemini: "gemini-decision-1" };
function result(provider: HostedDecisionProvider) {
  if (provider === "openai") return { model: models.openai, answers: [
    { ...choice, name: "factuality", probabilities: Object.entries(probabilities).map(([value,probability]) => ({ value,probability })) },
    { type: "predicate", name: "ev_0", probability: .95 },
  ], usage: { input_tokens: 100, output_tokens: 0, total_tokens: 100 } };
  return { ...(provider === "liquid" ? { model: models.liquid } : {}),
    answers: { factuality: choice, ev_0: { type: "noul", noul: .95 } },
    usage: { total_input_tokens: 100, total_output_tokens: 0, total_tokens: 100 } };
}
function setup(provider: HostedDecisionProvider, response: unknown = result(provider), limit = 2) {
  const budget = new ProviderCallBudget({ maxRequests: limit, maxEstimatedTokens: 1000000, maxEstimatedCostUsd: 5, maxWallClockMs: 10000 });
  const transport = vi.fn<typeof fetch>(async () => new Response(JSON.stringify(response)));
  const options = { provider, model: models[provider], apiKey: "test-key", live: true, budget, usdPerMillionEstimatedTokens: .1, transport };
  return { budget, transport, options, verifier: new HostedDecisionVerifier(options) };
}
describe("HostedDecisionVerifier", () => {
  it.each(["liquid","openai","gemini"] as const)("normalizes %s with typed attribution and no caller metadata", async provider => {
    const { verifier, transport, budget } = setup(provider);
    const output = await verifier.verify(input);
    expect(output).toMatchObject({ verdict: "supported", probabilities, confidence: .87, evidenceIds: ["private-id"], provider });
    expect(output.model).toBe(provider === "gemini" ? undefined : models[provider]);
    expect(output.raw).toMatchObject({ usage: { promptTokens: 100, completionTokens: 0, totalTokens: 100 } });
    const [url, init] = transport.mock.calls[0];
    expect(url).toBe(provider === "liquid" ? "https://api.liquid.ai/decisions/v1/systemone" :
      provider === "openai" ? "https://api.openai.com/v1/decisions" : "https://generativelanguage.googleapis.com/v1beta/decisions");
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe(models[provider]);
    expect(JSON.parse(body.state ?? body.input)).toEqual({ claim: input.claim, evidence: ["A is true."] });
    expect(JSON.stringify(body)).not.toContain("private-id");
    expect(JSON.stringify(body)).not.toContain("not-sent");
    expect(provider === "openai" ? body.questions[0].choices.map((c: { value: string }) => c.value) :
      Object.keys(body.questions.factuality.criteria)).toEqual(["supported","contradicted","insufficient"]);
    expect(init?.headers).toMatchObject(provider === "gemini" ? { "x-goog-api-key": "test-key" } : { Authorization: "Bearer test-key" });
    expect(init?.redirect).toBe("error");
    expect(budget.snapshot.requestsReserved).toBe(1);
  });
  it("fails closed on a malformed choice, refusal, missing attribution, or identity mismatch", async () => {
    for (const response of [
      { model: "wrong", answers: { factuality: choice, ev_0: { type: "noul", noul: .95 } } },
      { answers: { factuality: { ...choice, probabilities: { ...probabilities, supported: 1.1 } }, ev_0: { type: "noul", noul: .95 } } },
      { answers: { factuality: { ...choice, choice: "contradicted" }, ev_0: { type: "noul", noul: .95 } } },
      { answers: { factuality: choice } },
      { answers: { factuality: choice, ev_0: { type: "noul", noul: .1 } } },
      { answers: { factuality: { type: "refusal" }, ev_0: { type: "noul", noul: .95 } } },
    ]) await expect(setup("liquid", response).verifier.verify(input)).rejects.toBeInstanceOf(HostedDecisionResponseError);
    const x = result("openai");
    if (Array.isArray(x.answers)) x.answers.push(x.answers[0]);
    await expect(setup("openai", x).verifier.verify(input)).rejects.toBeInstanceOf(HostedDecisionResponseError);
  });
  it("blocks unapproved, over-budget and oversized requests; no-evidence does not call API", async () => {
    const { verifier, options, budget, transport } = setup("liquid", undefined, 1);
    expect(() => new HostedDecisionVerifier({ ...options, live: false })).toThrow();
    expect(() => new HostedDecisionVerifier({ ...options, model: "d1-latest" })).toThrow();
    const ultra = new HostedDecisionVerifier({ ...options, model: "d1.3-ultra", maxPayloadBytes: 20 });
    await expect(ultra.verify(input)).rejects.toThrow(/byte limit/);
    expect((await verifier.verify({ claim: input.claim, evidence: [] })).verdict).toBe("insufficient");
    expect(transport).not.toHaveBeenCalled();
    await verifier.verify(input);
    await expect(verifier.verify(input)).rejects.toThrow(/budget exhausted/);
    expect(budget.snapshot.requestsReserved).toBe(1);
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("does not retry or expose provider error bodies", async () => {
    const { verifier, transport, budget } = setup("gemini");
    transport.mockResolvedValueOnce(new Response("sensitive error body", { status: 429 }));
    await expect(verifier.verify(input)).rejects.toThrow("HTTP 429");
    expect(budget.snapshot.requestsReserved).toBe(1);
    expect(transport).toHaveBeenCalledTimes(1);
  });
});
