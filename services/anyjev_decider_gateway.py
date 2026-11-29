"""Research-only local AnyJev 0.3.0 Decider gateway. No automatic model downloads."""
import argparse
import hashlib
import importlib.metadata
import json
import math
import re
import socket
from http.server import BaseHTTPRequestHandler, HTTPServer

VERSION = "0.3.0"
LABELS = {"supported", "contradicted", "insufficient"}
MAX_BYTES = 128_000
MAX_ITEMS = 9


def canonical(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


def fingerprint(config):
    return hashlib.sha256(canonical(config).encode()).hexdigest()


def file_sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def item_fingerprint(item):
    data = [item["state"], item["question"], item["options"], item["kind"]]
    return hashlib.sha256(canonical(data).encode("utf-8")).hexdigest()


def validate_request(req, expected):
    if (not isinstance(req, dict) or set(req) != {"protocol", "gatewayFingerprint", "items"}
            or req["protocol"] != "anyjev-decider-v2"):
        raise ValueError("request shape")
    if req["gatewayFingerprint"] != expected:
        raise ValueError("configuration mismatch")
    items = req["items"]
    if not isinstance(items, list) or not 1 <= len(items) <= MAX_ITEMS:
        raise ValueError("batch size")
    seen = set()
    for item in items:
        if not isinstance(item, dict) or set(item) != {"state", "question", "options", "kind", "decisionId", "inputSha256"}:
            raise ValueError("item shape")
        opts = item["options"]
        if (item["kind"] != "choice" or not isinstance(opts, list) or len(opts) != 3
                or not all(isinstance(x, str) for x in opts) or set(opts) != LABELS):
            raise ValueError("options")
        if (not isinstance(item["state"], str) or not 1 <= len(item["state"]) <= 64_000
                or not isinstance(item["question"], str) or not 1 <= len(item["question"]) <= 2_000):
            raise ValueError("state/question bounds")
        decision_id = item["decisionId"]
        if (not isinstance(decision_id, str) or not re.fullmatch(
                r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", decision_id)
                or decision_id in seen or item["inputSha256"] != item_fingerprint(item)):
            raise ValueError("decision identity")
        seen.add(decision_id)
    return items


def prob(x):
    x = float(x)
    if not math.isfinite(x) or x < 0 or x > 1.000001:
        raise ValueError("invalid diagnostic probability")
    return min(x, 1.0)


def serialize_decision(decision, config):
    level = config["level"]
    if decision.level != level:
        raise ValueError("wrong level")
    d = decision.diagnostics
    permutations = int(d["permutations"])
    if permutations != (3 if level == "L0" else 1):
        raise ValueError("rotation count")
    prior = d.get("prior_method", "none")
    strength = float(d.get("prior_strength", 0))
    if prior != config["prior"] or strength != (1 if prior == "content_free" else 0):
        raise ValueError("prior mismatch")
    probs = {k: prob(v) for k, v in decision.distribution.items()}
    if (set(probs) != LABELS or abs(sum(probs.values()) - 1) > .01
            or decision.answer not in LABELS or probs[decision.answer] + 1e-6 < max(probs.values())):
        raise ValueError("invalid decision distribution")
    diag = {"answer_mass": prob(d["answer_mass"]), "permutations": permutations,
            "prior_method": prior, "prior_strength": int(strength)}
    if level == "L0":
        for key in ("order_flip_raw", "order_flip_l0"):
            diag[key] = prob(d[key])
    return {"answer": decision.answer, "probs": probs, "level": level, "diagnostics": diag}


def process_request(req, config, decide):
    expected = fingerprint(config)
    items = validate_request(req, expected)
    results = []
    for item in items:
        decision = serialize_decision(decide(item), config)
        results.append({**decision, "decisionId": item["decisionId"], "inputSha256": item["inputSha256"]})
    return {"protocol": "anyjev-decider-v2", "config": config,
            "gatewayFingerprint": expected, "decisions": results}


def make_server(port, config, decide):
    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(15)

        def log_message(self, *_):
            pass

        def reply(self, code, obj):
            data = canonical(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError, socket.timeout):
                # The client may have timed out; do not log source content or retry.
                pass

        def do_POST(self):
            if (self.path != "/v1/decide" or self.headers.get("Host") != f"127.0.0.1:{self.server.server_port}"
                    or self.headers.get("Origin") is not None or self.headers.get("Transfer-Encoding")
                    or self.headers.get("Content-Type", "").split(";")[0] != "application/json"):
                self.reply(400, {"error": "invalid request"})
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 1 <= size <= MAX_BYTES:
                    raise ValueError("size")
                raw = self.rfile.read(size)
                if len(raw) != size:
                    raise ValueError("truncated")
                req = json.loads(raw)
                validate_request(req, fingerprint(config))
            except (ValueError, UnicodeError, socket.timeout):
                self.reply(400, {"error": "invalid request"})
                return
            try:
                result = process_request(req, config, decide)
            except Exception:
                self.reply(502, {"error": "decision failed"})
                return
            self.reply(200, result)

    return HTTPServer(("127.0.0.1", port), Handler)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--gguf", required=True)
    p.add_argument("--sha256", required=True)
    p.add_argument("--llama-version", required=True)
    p.add_argument("--port", type=int, default=8101)
    p.add_argument("--level", choices=("raw", "L0"), default="L0")
    p.add_argument("--prior", choices=("none", "content_free"))
    p.add_argument("--context", type=int, default=4096)
    p.add_argument("--gpu-layers", type=int, default=-1)
    a = p.parse_args()
    prior = a.prior or ("content_free" if a.level == "L0" else "none")
    if a.level == "raw" and prior != "none":
        p.error("raw level cannot use prior correction")
    if not 1 <= a.port <= 65535 or not 512 <= a.context <= 32768 or a.gpu_layers < -1:
        p.error("invalid runtime bounds")
    if importlib.metadata.version("anyjev") != VERSION or importlib.metadata.version("llama-cpp-python") != a.llama_version:
        p.error("installed dependency version mismatch")
    actual = file_sha256(a.gguf)
    if actual != a.sha256:
        p.error("model checksum mismatch")
    from anyjev import Decider, Question
    from anyjev.backends.llamacpp import LlamaCppBackend
    backend = LlamaCppBackend(a.gguf, n_ctx=a.context, n_gpu_layers=a.gpu_layers)
    decider = Decider(backend, level=a.level, prior=prior,
                      prior_strength=1.0 if prior == "content_free" else 0.0,
                      adaptive_shifts=False, canonical_order=a.level == "L0")
    config = {"anyjevVersion": VERSION, "backend": "llama.cpp",
              "llamaVersion": a.llama_version, "modelSha256": actual,
              "context": a.context, "gpuLayers": a.gpu_layers,
              "level": a.level, "prior": prior, "adaptiveShifts": False,
              "canonicalOrder": a.level == "L0", "priorStrength": int(prior == "content_free")}
    def decide(item):
        q = Question.choice(item["question"], item["options"], name="factuality")
        return decider.decide(item["state"], [q], require=a.level)["factuality"]
    print(canonical({"gatewayFingerprint": fingerprint(config), "config": config}), flush=True)
    server = make_server(a.port, config, decide)
    try:
        server.serve_forever()
    finally:
        server.server_close()
        backend.close()


if __name__ == "__main__":
    main()
