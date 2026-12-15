# Hosted decision verifiers (experimental)
 
The existing Jev provider remains unchanged. The text-only HostedDecisionVerifier supports Liquid d1.2 / d1.2-ultra / d1.3 / d1.3-ultra, OpenAI gpt-6-luna Decisions, and Gemini gemini-decision-1. The adapter uses the official REST schemas, not the chat-completions endpoint. Sources (checked 2026-12-15):
 
- Liquid: https://docs.liquid.ai/lfm/models/d1
- OpenAI: https://developers.openai.com/api/reference/resources/decisions/methods/create
- Gemini: https://aistudio.google.com/docs/decisions-api
 
Use a separate provider API key. Before live requests review data rights, exact recipient, retention, regional controls and account-side billing limits. Developer API credits and Cloud/Vertex credits are not necessarily interchangeable. No live call is made by import or CI. No media is supported. This release has a one-request-per-claim interface with verdict and evidence-attribution questions together; cross-claim batching is deferred. Do not interpret provider confidence as calibrated across providers.
 
Example (explicitly authorized data only):
 
    import { HostedDecisionVerifier, ProviderCallBudget } from "jev-ground";
    const verifier = new HostedDecisionVerifier({
      provider: "liquid",
      model: "d1.2-ultra",
      apiKey: process.env.LIQUID_API_KEY,
      live: true,
      budget: new ProviderCallBudget({
        maxRequests: 10, maxEstimatedTokens: 1000000,
        maxEstimatedCostUsd: 1, maxWallClockMs: 120000
      }),
      usdPerMillionEstimatedTokens: 0.042 // review effective current rate first
    });
    const result = await verifier.verify({
      claim: "The meeting is on Monday.",
      evidence: [{id: "e0", text: "The meeting is scheduled for Monday."}]
    });
 
The adapter transmits minimal text and omits caller evidence IDs and metadata. It checks exactly three probabilities, winner consistency, typed attribution, and identity of question answers; missing attribution on a non-insufficient verdict, refusals, HTTP errors, and mismatched model IDs throw. Gemini's documented envelope does not echo the model. The adapter retains requested ID and identity status in raw, leaves resolved model absent when not returned, and does not assert immutable checkpoint identity. Hosted models may change in place; do not use persistent caches for unpinned hosted checkpoints. Cost estimates are deliberately conservative byte-based planning estimates, not billed tokens or a guaranteed spend cap. Raw usage is normalized where fields exist; missing usage is not assumed to be zero. Inspect actual account charges after the first synthetic canary. No live validation or performance results are claimed by fixture tests.
