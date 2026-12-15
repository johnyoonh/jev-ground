# Matched hosted decision comparisons

This is an experimental text-only comparison, not an accuracy claim about any provider. The default offline run uses three invented controls and two canned verifiers. It does not call a model, send data, or spend credits.

    npm ci && npm run build
    node scripts/compare_hosted_decisions.mjs --output .cache/jev-ground/matched-offline.json

For live comparison, separately confirm the exact recipient of each dataset, the right to transmit it, provider retention/privacy terms, actual account-side billing caps, and eligibility of any credits. Never submit private chat, sermon, or employer content by default. Prepare a reviewed JSONL file using the existing BenchmarkItem schema. Optional metadata.goldEvidenceIds is a human-annotated set of local evidence IDs; leave it absent if unreviewed. Use a matched fixed, balanced, locked sample (first run 20 reviewed examples, then 200–500). No generated pseudo-gold. Use a separate locked evaluation split to compare policies after calibrating on development data.

Example shell structure (replace model/rates with exact currently available model IDs and caller-reviewed effective USD per million estimated tokens; these are estimates, not vendor billing caps):

    export JEV_GROUND_HOSTED_AUTHORIZATION=rights-retention-spend-reviewed
    node scripts/compare_hosted_decisions.mjs --live \
      --dataset data/normalized/reviewed.jsonl \
      --providers jev=jev-1.13.0,liquid=d1.2-ultra,openai=gpt-6-luna,gemini=gemini-decision-1 \
      --rates "$REVIEWED_PROVIDER_RATE_MAP" --max-examples 20 --max-requests 80 \
      --max-estimated-tokens 2000000 --max-estimated-usd 5 \
      --output .cache/jev-ground/matched-live.json

Use TYPESAFE_API_KEY, LIQUID_API_KEY, OPENAI_API_KEY and/or GEMINI_API_KEY for selected providers only; obtain separately and do not log or commit them. The rate map is comma-separated provider=number entries. The shared hard request-attempt gate and estimated token/cost budget apply across all selected providers, not per model. The deadline bounds admission of new calls, not already in-flight Jev SDK calls. No automatic retry wrapper or cache. An existing output path aborts before requests. Reports are private, contain case hashes and labels but not claim/evidence text; hashing IDs alone does not anonymize a dataset. Keep them outside public git history. Interrupted runs are not resumable in this initial CLI; use the existing checkpoint runner for independent experiments.

Report all rows and matched successful subset separately, with selection bias/coverage visible. False-support is supported predicted among non-supported gold (contradicted OR insufficient), with lower/upper bounds treating unknown negative outcomes as potentially wrong. Macro-F1, multiclass Brier and selected-label-probability 10-bin ECE use only valid predictions; no provider refusal is treated as insufficient. Non-abstained coverage excludes insufficient and failures. Selective risk uses non-insufficient judgments. Attribution exact-set accuracy/precision/recall require optional human labels; linked evidence counts alone do not demonstrate attribution correctness. Report valid-call latency and available usage, never infer actual invoice cost from missing fields. Empty evidence may be deterministically insufficient; report its count and avoid interpreting it as a provider capability. Confidence meanings differ; ECE uses predicted-label probabilities, not provider confidence. Model IDs/rubric and dataset fingerprint are recorded; aliases and missing resolved checkpoint identities limit reproducibility. Provider prompts share decision semantics but are not byte-identical.

Next: inspect first canaries, actual usage, account-side charges and egress policy; then execute the locked reviewed run and decide default routing by false support and coverage, not leaderboard score. No provider winner or live validation established by this PR.
