# Local training-free AnyJev Decider (research only)

Stacked on #33. Supports locally supplied, rights-cleared GGUF through AnyJev 0.3.0's llama.cpp backend. No weights are downloaded. Review model and dependency licenses, then install AnyJev 0.3.0 with its llama.cpp extra and a compatible, explicitly pinned llama-cpp-python version in a dedicated Python environment. Metal build configuration, GPU layers, model SHA-256 and exact package versions must be recorded.

    python services/anyjev_decider_gateway.py --gguf /path/model.gguf --sha256 <model-hash> --llama-version <installed-version>

The default L0 reads all three rotations with canonical option ordering and content-free prior correction. Use --prior none for the rotation-only ablation; --level raw for the single-pass control. Batch priors are deliberately unavailable in this editorial gateway: skewed genuine support frequencies must not be treated as model bias. No adaptive stopping until calibrated; the configuration fingerprint is printed at launch. This local service uses a numeric loopback bind, serial inference, bounded input and no content logs. Do not expose it publicly.

```ts
new AnyJevDeciderVerifier({ checkpoint: "<model-sha256>",
  decider: { level: "L0", prior: "content_free", gatewayFingerprint: "<printed-sha256>" } })
```

The provider checks the reported configuration hash, achieved level, rotations, prior, probabilities, and diagnostics. This is not cryptographic attestation of the running server. Use only a trusted local process. Low answer mass and cross-engine disagreement are review signals, not evidence of contradiction. Keep raw and L0 checkpoints/results separate; no persistent caching or automatic acceptance.

Offline gateway checks: python -m unittest discover -s services -p 'test_*gateway.py'. TypeScript: npm run typecheck && npm test && npm run build. Live hardware, upstream package compatibility, actual accuracy and licensing of specific checkpoints are not yet validated. Qwen3-8B, Tacit checkpoints and larger Tacitus/Gemma GGUF candidates require separate resource/license/model checks. The stock upstream Tacit HTTP gateway is vLLM-backed; it is not an MPS-native service.

For each matched, independently labeled claim, run raw with several option orders and L0 with prior none/content_free, identical evidence and model. Record exact model hash, diagnostics, elapsed time and outputs, report order disagreement denominators and selective risk by class. Do not score synthetic engineering fixtures. Batch-prior stress tests require an isolated benchmark process, not the editorial service. Source fidelity and speaker attribution need separate tasks and labels; this adapter only supplies three-way evidence judgments.

## Strict request/response identity (protocol v2)

Restart the local gateway and use the matching Node client together; v1 envelopes are intentionally rejected. Each aggregate/passage decision carries a fresh UUID and SHA-256 of the exact serialized state, question, option order and kind. The server validates all items before inference and echoes their identities; the client rejects missing, unknown, duplicate or mismatched identities and safely maps responses by ID even when reordered. This validates correlation with a trusted local gateway, not semantic correctness or model attestation. Per-passage verdicts/diagnostics and identity metadata are retained in private research output; never log or publish unreviewed records. Stock Tacit remains explicitly positional and cannot satisfy strict identity. A client abort does not guarantee the synchronous local inference process has stopped.
