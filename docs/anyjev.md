# Experimental AnyJev provider (shadow use only)

[AnyJev](https://github.com/nokia-applied-research/AnyJev) provides typed decisions over open causal LMs. This adapter targets the stock **Tacit** gateway, not the training-free L0 Decider. The upstream package is Python (Apache-2.0); no Python package or model is vendored or installed by jev-ground. Review checkpoint and dependency licenses separately.

## Run a local experiment

Install a reviewed and pinned AnyJev version (upstream 0.3.0 documents this API) and compatible vLLM on a supported host. Pin the exact model revision, dependencies, gateway configuration and hardware in the experiment manifest.

    vllm serve morriszjm/Tacit-9B --host 127.0.0.1 --port 8000
    python -m anyjev.serve --model morriszjm/Tacit-9B --upstream http://127.0.0.1:8000/v1 --port 8100

These are illustrative upstream commands, not a tested local installation. The gateway is unauthenticated: do not bind it publicly, tunnel private evidence or use an untrusted upstream. On Mac, use a separately validated llama.cpp/L0 workflow when available rather than assuming vLLM works natively.

```ts
import { AnyJevVerifier, ShadowVerifier, MemoryTraceSink } from "jev-ground";
const verifier = new AnyJevVerifier({
  checkpoint: "record-exact-model-revision-and-config-here",
});
const shadow = new ShadowVerifier(verifier, {
  policy: { id: "anyjev-shadow-v1", rubricVersion: "anyjev-ground-v1" },
  traceSink: new MemoryTraceSink(),
});
// Use only public, rights-cleared evidence or synthetic engineering fixtures.
const result = await shadow.verify({
  claim: "The text states X.",
  evidence: [{ id: "example-1", text: "X is stated here." }],
});
```

The adapter validates typed results, probability sums, labels, routes, batch size and response bounds. It sends one aggregate decision and independent individual-passage decisions in one bounded request; a single passage needs only the aggregate. A passage ID is returned only when its verdict independently matches the aggregate supported/contradicted verdict. Multi-passage entailment can legitimately return no IDs; do not treat that as publishable support. Errors are errors, not evidence insufficiency. Missing evidence is handled deterministically. Evidence metadata is not transmitted; no raw gateway responses, state or evidence are logged by the adapter. The caller still owns upstream egress and retention.

The gateway does not attest a model identity. The configured checkpoint is recorded in research metadata, not reported as a resolved model. Do not persistently cache these decisions or enforce PASS/FAIL from the existing policy. AnyJev probabilities are conditional label readouts, not calibrated theological or factual truth probabilities. An adaptive reasoning cap can leave low-margin decisions unresolved. Always review findings until validated.

## Follow-up research

- Implement a separate locally served training-free Decider (raw vs L0; no-prior vs content-free/batch correction) with rotation diagnostics and model/checkpoint provenance.
- Compare evidence-label quality, joint attribution, order sensitivity, selective risk, latency, Korean/English and source-swapped controls on independently labeled data; do not report mock tests as model performance.
- Use explicit research-only integration in TheoVerify; do not replace deterministic confessional assessment or expose live calls to public visitors.

## Transport and identity boundary

The stock upstream Tacit gateway returns decisions in batch order without echoing request IDs or input fingerprints. This adapter retains that positional compatibility, explicitly sets `raw.decisionIdentityVerified=false`, and rejects `requireDecisionIdentity:true`. Do not use positional evidence attribution for a strict research run. Use the versioned Decider gateway for strict correlation. Each request has an independent deadline covering headers and body; `verify(input, {signal})` optionally cancels that request only. Transport, cancellation, timeout, HTTP and malformed-response failures reject, never become evidence insufficiency. Error messages omit upstream content. Cancellation releases the client response; it cannot guarantee that the local model has stopped computing.
