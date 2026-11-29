import unittest
from types import SimpleNamespace
from anyjev_decider_gateway import fingerprint, process_request

CONFIG = {"level": "L0", "prior": "content_free"}
ITEM = {"state": "synthetic", "question": "synthetic?", "kind": "choice",
        "options": ["supported", "contradicted", "insufficient"]}


class GatewayTests(unittest.TestCase):
    def request(self, item=ITEM):
        return {"gatewayFingerprint": fingerprint(CONFIG), "items": [item]}

    def fake(self, item):
        return SimpleNamespace(level="L0", answer="supported",
            distribution={"supported": .8, "contradicted": .1, "insufficient": .1},
            diagnostics={"answer_mass": .5, "permutations": 3, "prior_method": "content_free",
                         "prior_strength": 1, "order_flip_raw": .5, "order_flip_l0": 0})

    def test_serializes_actual_level_and_diagnostics(self):
        out = process_request(self.request(), CONFIG, self.fake)
        self.assertEqual(out["decisions"][0]["level"], "L0")
        self.assertEqual(out["decisions"][0]["diagnostics"]["permutations"], 3)
        self.assertNotIn("route", out["decisions"][0])

    def test_mismatch_prevents_inference(self):
        req = self.request()
        req["gatewayFingerprint"] = "wrong"
        with self.assertRaises(ValueError):
            process_request(req, CONFIG, lambda _: self.fail("inference called"))

    def test_invalid_result_rejected(self):
        def fake(item):
            d = self.fake(item)
            d.level = "raw"
            return d
        with self.assertRaises(ValueError):
            process_request(self.request(), CONFIG, fake)

    def test_invalid_options(self):
        with self.assertRaises(ValueError):
            process_request(self.request(dict(ITEM, options=["supported"] * 3)), CONFIG, self.fake)


if __name__ == "__main__":
    unittest.main()
