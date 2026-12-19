"""Bounded typed decisions. Only trusted installation config selects a transport."""
import http.client
import json
import math
import threading
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from typing import Literal

from pydantic import Field, model_validator

from .models import Model

MODES = ("off", "shadow", "advisory", "automatic")
STRATEGIES = {
    "agent_routing": ("task", "Select the best qualified worker", ""),
    "complexity": ("task taskboard_task", "Estimate reasoning and review needs", "routine standard complex ambiguous sensitive"),
    "priority": ("task taskboard_task", "Assess urgency using explicit deadlines and impact", "routine normal high urgent"),
    "decomposition": ("goal task taskboard_task", "Choose a planning approach", "single split clarify"),
    "blocker": ("task", "Classify the blocker", "dependency permission technical clarification"),
    "handoff": ("task", "Suggest next ownership action", "continue defer delegate nexus human"),
    "memory_classification": ("memory", "Suggest a memory label", "fact preference decision procedure observation"),
    "retention": ("memory", "Suggest retention review", "temporary candidate review"),
    "conflict": ("memory", "Compare statements considering scope and time", "compatible conflicting uncertain"),
    "review": ("artifact task", "Suggest review depth", "routine specialist human"),
    "chat": ("message workfloor_message", "Classify message intent", "question instruction update escalation"),
    "duplicate": ("task memory taskboard_task", "Compare objectives and scope", "duplicate related unrelated"),
    "context": ("task", "Assess relevance of the second item to the first", "relevant irrelevant uncertain"),
}
PAIR = {"conflict", "duplicate", "context"}


class Profile(Model):
    model: str = Field(default="convaiinnovations/laya", min_length=1, max_length=128)
    revision: str = Field(min_length=1, max_length=128)
    port: int | None = Field(default=None, ge=1024, le=65535, strict=True)
    directory: str | None = None
    strategies: list[str] = Field(default_factory=lambda: list(STRATEGIES))


class Limit(Model):
    enabled: bool = False
    max_mode: Literal["shadow", "advisory", "automatic"] = "shadow"
    min_confidence: float = Field(default=0.85, ge=0, le=1, allow_inf_nan=False)
    min_margin: float = Field(default=0.0, ge=0, le=1, allow_inf_nan=False)


class DecisionPolicy(Model):
    enabled: bool = False
    allow_model_calls: bool = False
    default_profile: str = "laya-local"
    profiles: dict[str, Profile] = Field(default_factory=dict, max_length=16)
    strategies: dict[str, Limit] = Field(default_factory=dict)
    reasoning_profiles: dict[Literal["routine", "standard", "complex"], str] = Field(default_factory=dict)
    history_limit: int = Field(default=500, ge=50, le=5000)
    timeout_ms: int = Field(default=500, ge=50, le=10000)
    local_only: Literal[True] = True
    fallback: Literal["deterministic"] = "deterministic"

    @model_validator(mode="after")
    def check_registry(self):
        if self.profiles and self.default_profile not in self.profiles:
            raise ValueError("Missing default decision profile")
        for name, profile in self.profiles.items():
            if profile.directory:
                if (profile.model != "Tamkimd/tamev-micro-minilm" or profile.port is not None or
                        profile.revision != "c1b95679390911748aad57f634bed70e5f87a084"):
                    raise ValueError("Unsupported embedded profile")
            elif not profile.port:
                raise ValueError("Missing local model port")
            if not name or len(name) > 64 or set(profile.strategies) - STRATEGIES.keys():
                raise ValueError("Invalid decision profile")
        if self.strategies.keys() - STRATEGIES.keys():
            raise ValueError("Unknown decision strategy")
        return self


@lru_cache(maxsize=2)
def load_tamev(directory):
    import onnxruntime as ort
    from tokenizers import Tokenizer

    def verified(name, checksum):
        data = (Path(directory) / name).read_bytes()
        if sha256(data).hexdigest() != checksum:
            raise ValueError("Unexpected Tamev artifact")
        return data

    weights = verified("model_int8.onnx", "7f3ef06cf6c7eb677d9232ddd52decdb617616b6561413c375bbc1ae972240f0")
    tokens = verified("tokenizer.json", "754fbace50a65eb13073189fde35f561d96d630920b6a65bbf8dbadf9a4896c3")
    config = ort.SessionOptions()
    config.intra_op_num_threads = 2
    session = ort.InferenceSession(weights, config, providers=["CPUExecutionProvider"])
    tokenizers = [Tokenizer.from_buffer(tokens) for _ in range(2)]
    for tokenizer, length in zip(tokenizers, (128, 48), strict=True):
        tokenizer.enable_truncation(max_length=length)
        tokenizer.enable_padding()
    return session, tokenizers


def predict(profile, state, question, options, timeout):
    if profile.directory:
        import numpy as np
        session, (context, labels) = load_tamev(profile.directory)
        inputs = {}
        for prefix, encoded in (("ctx", [context.encode(state + "\n" + question)]),
                                ("opt", labels.encode_batch(list(options.values())))):
            for field, attr in (("input_ids", "ids"), ("attention_mask", "attention_mask")):
                data = np.array([getattr(row, attr) for row in encoded], dtype=np.int64)
                inputs[prefix + "_" + field] = data if prefix == "ctx" else data[None, :]
        probs = session.run(["probs"], inputs)[0][0].astype(np.float64)
        # TAMEV temperature calibration: the raw probability distribution is sharpened per
        # option count with empirically fitted exponents (more options need stronger
        # sharpening); an unlisted count keeps the raw probabilities.
        power = {2: .9241, 3: 1.1722, 4: .9025, 5: 1.3209, 14: 1.1383, 77: 2.7375}
        probs = np.maximum(probs, 1e-12) ** power.get(len(options), 1)
        best = int(probs.argmax())
        scores = dict(zip(options, (probs / probs.sum()).tolist(), strict=True))
        choice = list(options)[best]
        return {"choice": choice, "confidence": scores[choice], "scores": scores}
    connection = http.client.HTTPConnection("127.0.0.1", profile.port, timeout=timeout)
    try:
        payload = {"state": {"document": state}, "questions": {"selection": {
            "type": "choice", "instructions": question, "criteria": options}}}
        connection.request("POST", "/v1/systemone", json.dumps(payload), {"Content-Type": "application/json"})
        response = connection.getresponse()
        if response.status != 200:
            raise ValueError("Provider unavailable")
        raw = response.read(65537)
        if len(raw) > 65536:
            raise ValueError("Oversized answer")
        return json.loads(raw)["answers"]["selection"]
    finally:
        connection.close()


class Engine:
    def __init__(self, policy, provider=predict):
        self.policy = policy
        self.provider = provider
        self.slots = threading.BoundedSemaphore(2)

    def decide(self, profile, state, question, choices):
        if not self.policy.enabled or not self.policy.allow_model_calls:
            return {"status": "fallback", "reason": "disabled"}
        # The concurrency slot is held for the whole provider call. A timeout returns the
        # fallback below, but the late provider thread keeps its slot until `work` finally
        # finishes, so a stuck provider cannot be reused as a free slot.
        if not self.slots.acquire(False):
            return {"status": "fallback", "reason": "busy"}
        result = []
        timeout = self.policy.timeout_ms / 1000

        def work():
            try:
                answer = self.provider(profile, state, question,
                                       {**choices, "abstain": "Insufficient evidence"}, timeout)
                choice = answer["choice"]
                score = answer.get("confidence")
                if score is not None and (type(score) not in (int, float) or
                                          not math.isfinite(score) or not 0 <= score <= 1):
                    raise ValueError("Invalid confidence")
                if choice == "abstain":
                    result.append({"status": "abstained", "reason": "insufficient_evidence"})
                elif choice in choices:
                    recommendation = {"status": "recommended", "choice": choice, "confidence": score}
                    scores = answer.get("scores")
                    if scores is not None:
                        if (not isinstance(scores, dict) or scores.keys() != choices.keys() | {"abstain"}
                                or any(type(v) not in (int, float) or not 0 <= v <= 1 for v in scores.values())
                                or not math.isclose(sum(scores.values()), 1, abs_tol=1e-4)
                                or scores[choice] < max(scores.values())
                                or (score is not None and not math.isclose(scores[choice], score, abs_tol=1e-4))):
                            raise ValueError("Invalid option probabilities")
                        recommendation["margin"] = scores[choice] - max(
                            v for k, v in scores.items() if k != choice)
                        recommendation["scores"] = scores
                    result.append(recommendation)
                else:
                    raise ValueError("Unknown choice")
            except Exception:
                result.append({"status": "fallback", "reason": "invalid_or_unavailable"})
            finally:
                self.slots.release()

        thread = threading.Thread(target=work, daemon=True)
        thread.start()
        thread.join(timeout)
        return result[0] if result else {"status": "fallback", "reason": "timeout"}
