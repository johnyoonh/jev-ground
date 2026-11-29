import hashlib
import json
import unittest
from types import SimpleNamespace

from anyjev_prior_benchmark import run_experiment, validate_manifest


def fixture(count=8, scope="passage"):
    text = "synthetic"
    span_hash = hashlib.sha256(text.encode()).hexdigest()
    rows = []
    for i in range(count):
        state = json.dumps({"claim": f"synthetic {i}", "evidence": [{"id": "span-a", "text": text}]})
        rows.append({"id": f"row-{i}", "independentUnitId": f"unit-{i}", "state": state,
                     "stateSha256": hashlib.sha256(state.encode()).hexdigest(),
                     "spans": [{"id": "span-a", "sha256": span_hash, "rightsStatus": "synthetic", "rightsReference": "fixture"}]})
    return {"schemaVersion": "anyjev-prior-ablation-v1", "kind": "synthetic_fixture",
            "groups": [{"id": "group-a", "scope": scope, "composition": "small_control" if count < 8 else "skewed_design", "rows": rows}]}


class Tests(unittest.TestCase):
    def fake(self, settings, calls):
        calls.append(settings)
        def decide(states, question, require):
            prior = settings["prior"]
            if prior == "batch" and len(states) < 8:
                prior = "none"
            diag = {"answer_mass": .5, "permutations": 3 if require == "L0" else 1,
                    "prior_method": prior, "prior_strength": {"none": 0, "batch": .75, "content_free": 1}[prior],
                    "order_flip_raw": .4, "order_flip_l0": 0}
            return [SimpleNamespace(level=require, answer="supported",
                       distribution={"supported": .8, "contradicted": .1, "insufficient": .1}, diagnostics=diag) for _ in states]
        return SimpleNamespace(decide_batch=decide, stats={"flat_prompts": 3})

    def run_fixture(self, n=8, shared=False, repeats=1):
        calls = []
        result = run_experiment(fixture(n), lambda **kw: self.fake(kw, calls), lambda *q: q, {"fixture": True},
                                shared_supported=shared, repeats=repeats, allow_synthetic=True)
        return result, calls

    def test_fresh_decider_and_full_rotations(self):
        r, calls = self.run_fixture(repeats=2)
        self.assertEqual(len(calls), 12)
        self.assertTrue(all(not x["adaptive_shifts"] and x["max_permutations"] == 3 for x in calls))
        self.assertEqual(r["sharedPrefix"], "unsupported")
        self.assertFalse(r["accuracyEligible"])
        batch = next(x for x in r["results"] if x["profile"] == "l0-batch")
        self.assertEqual(batch["runs"][0]["rows"][0]["diagnostics"]["priorMethod"], "batch")
        self.assertEqual(r["comparisons"][0]["matched"], 16)

    def test_small_batch_fallback_explicit(self):
        r, _ = self.run_fixture(3)
        batch = next(x for x in r["results"] if x["profile"] == "l0-batch")
        self.assertTrue(batch["runs"][0]["rows"][0]["diagnostics"]["priorFallback"])

    def test_shared_profile_requires_actual_capability(self):
        r, calls = self.run_fixture(shared=True)
        self.assertEqual(len(calls), 7)
        self.assertTrue(calls[-1]["shared_prefix"])
        self.assertEqual(r["sharedPrefix"], "supported")

    def test_rejects_synthetic_live_and_dependent_or_changed_inputs(self):
        with self.assertRaises(ValueError):
            validate_manifest(fixture())
        for mutate in (lambda rows: rows[1].update(independentUnitId=rows[0]["independentUnitId"]),
                       lambda rows: rows[0].update(state="changed")):
            m = fixture()
            mutate(m["groups"][0]["rows"])
            with self.assertRaises(ValueError):
                validate_manifest(m, allow_synthetic=True)

    def test_failure_is_not_insufficient_or_zero_disagreement(self):
        def broken(**kw):
            return SimpleNamespace(decide_batch=lambda *_args, **_kw: [], stats={})
        r = run_experiment(fixture(), broken, lambda *q: q, {}, allow_synthetic=True)
        self.assertEqual(r["results"][0]["runs"][0]["rows"][0]["status"], "provider_error")
        self.assertIsNone(r["comparisons"][0]["rate"])
        self.assertEqual(r["comparisons"][0]["unavailable"], 8)


if __name__ == "__main__":
    unittest.main()
