# Local three-way NLI baseline (source fidelity only)

The native NLI label space maps entailment to supported, contradiction to contradicted, neutral to insufficient. Do not use a zero-shot classification pipeline over label names; score the actual premise/hypothesis pair using the model's classification head. Do not use this adapter for discourse attribution, confessional silence or person-level judgments.

Candidate: [Xenova/DeBERTa-v3-large-mnli-fever-anli-ling-wanli](https://huggingface.co/Xenova/DeBERTa-v3-large-mnli-fever-anli-ling-wanli/blob/main/config.json), whose checked config declares entailment=0, neutral=1, contradiction=2 and a 512-token window. Review the original MIT model card and specific converted artifact license/revision separately. Materialize a pinned ONNX snapshot locally without symlinks, including tokenizer/config and the selected weight file, outside git. Record license and upstream revision. Install a pinned optional Transformers.js runtime (the 3.7.2 source API was checked); do not add a dependency or download model weights implicitly.

Run in a dedicated process, since Transformers.js env controls are global:

```js
import * as runtime from '@huggingface/transformers';
import { fingerprintNliBundle, loadLocalNliVerifier } from 'jev-ground';
const directory = '/absolute/path/to/pinned/model';
const actual = await fingerprintNliBundle(directory);
// Compare actual to a separately recorded, reviewed manifest hash before inference.
const verifier = await loadLocalNliVerifier(runtime,{
  directory, bundleSha256: process.env.REVIEWED_MODEL_BUNDLE_SHA256,
  modelId: 'Xenova/DeBERTa-v3-large-mnli-fever-anli-ling-wanli',
  runtimeVersion: '3.7.2', dtype: 'q8',
});
```

The loader rejects nonlocal models, fingerprint mismatches, unknown label maps, malformed logits and token overflow before native inference. Passage IDs reflect independently matching passage verdicts; joint-only support may return no IDs. Local runtime and actual model inference remain untested here. Probabilities are uncalibrated; synthetic tests are not model accuracy. For longer evidence, use separately validated passage selection or route to a reasoning verifier rather than truncate. Keep source-fidelity gold and speaker-attribution gold distinct. Binary MiniCheck/HHEM scores must use a separate support-only contract; no mapping to contradiction. See issue #5 and TheoVerify #39.
