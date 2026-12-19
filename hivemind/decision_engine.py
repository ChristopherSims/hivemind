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
TAMEV_MODEL = "Tamkimd/tamev-micro-minilm"
TAMEV_REVISION = "c1b95679390911748aad57f634bed70e5f87a084"
LAYA_MODEL = "convaiinnovations/laya"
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
    model: str = Field(default=LAYA_MODEL, min_length=1, max_length=128)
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
                if profile.model == TAMEV_MODEL:
                    supported = profile.port is None and profile.revision == TAMEV_REVISION
                elif profile.model == LAYA_MODEL:
                    # Embedded Laya pins a full 40-character commit of the local checkout.
                    supported = (profile.port is None and len(profile.revision) == 40
                                 and all(char in "0123456789abcdef" for char in profile.revision))
                else:
                    supported = False
                if not supported:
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


@lru_cache(maxsize=2)
def load_laya(directory):
    """Load a pinned local Laya checkout once. The lock serializes one agent's predictions."""
    root = Path(directory)
    if not root.is_dir():
        raise ValueError("Missing local Laya checkout")
    import laya

    return laya.load(str(root)), threading.Lock()


def normalize_laya(answer):
    """Map a Laya answer to the engine contract: normalized option scores and Jev confidence.

    Laya returns option `probabilities` (including the abstain option) and several confidence
    fields. Scores are normalized to sum to one and confidence prefers the Jev-compatible
    `x_jev_confidence`, then laya.confidence.jev_confidence, then `answer_confidence`, then
    Laya's own `confidence`.
    """
    if not isinstance(answer, dict) or not isinstance(answer.get("choice"), str):
        raise ValueError("Invalid Laya answer")
    result = {"choice": answer["choice"]}
    probabilities = answer.get("probabilities")
    if probabilities is None:
        if isinstance(answer.get("scores"), dict):
            result["scores"] = answer["scores"]
    else:
        if (not isinstance(probabilities, dict) or not probabilities
                or any(type(value) not in (int, float) or not math.isfinite(value) or value < 0
                       for value in probabilities.values())):
            raise ValueError("Invalid Laya probabilities")
        total = sum(probabilities.values())
        if total <= 0:
            raise ValueError("Invalid Laya probabilities")
        result["scores"] = {key: value / total for key, value in probabilities.items()}
    confidence = answer.get("x_jev_confidence")
    if confidence is None:
        try:
            from laya.confidence import jev_confidence
            confidence = jev_confidence(answer)
        except Exception:
            confidence = None
    if confidence is None:
        confidence = answer.get("answer_confidence", answer.get("confidence"))
    if confidence is not None:
        result["confidence"] = confidence
    return result


def warm_embedded(policy):
    """Load embedded Laya checkpoints off the request path; never blocks server startup."""
    def work():
        for profile in policy.profiles.values():
            if profile.directory and profile.model == LAYA_MODEL:
                try:
                    load_laya(profile.directory)
                except Exception:
                    continue

    threading.Thread(target=work, name="decision-model-warmup", daemon=True).start()


def predict(profile, state, question, options, timeout):
    if profile.directory and profile.model == LAYA_MODEL:
        agent, lock = load_laya(profile.directory)
        with lock:
            answer = agent.predict(state, {"selection": {
                "type": "choice", "instructions": question, "criteria": options}})
        return normalize_laya(answer["answers"]["selection"])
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
        # Fixed per-option-count scaling exponents applied before renormalising. An unlisted
        # option count keeps the raw probabilities; see docs/decisions.md.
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
        return normalize_laya(json.loads(raw)["answers"]["selection"])
    finally:
        connection.close()


class Engine:
    def __init__(self, policy, provider=predict):
        self.policy = policy
        self.provider = provider
        self.slots = threading.BoundedSemaphore(2)

    def decide(self, profile, state, question, choices, timeout_ms=None):
        if not self.policy.enabled or not self.policy.allow_model_calls:
            return {"status": "fallback", "reason": "disabled"}
        # The concurrency slot is held for the whole provider call. A timeout returns the
        # fallback below, but the late provider thread keeps its slot until `work` finally
        # finishes, so a stuck provider cannot be reused as a free slot.
        if not self.slots.acquire(False):
            return {"status": "fallback", "reason": "busy"}
        result = []
        effective_timeout = self.policy.timeout_ms if timeout_ms is None else timeout_ms
        timeout = effective_timeout / 1000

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
                        # A provider's confidence may be a separate calibrated scalar (Laya and
                        # Jev report one that differs from the top probability), so only the
                        # distribution's own shape and the argmax agreement are enforced here.
                        if (not isinstance(scores, dict) or scores.keys() != choices.keys() | {"abstain"}
                                or any(type(v) not in (int, float) or not 0 <= v <= 1 for v in scores.values())
                                or not math.isclose(sum(scores.values()), 1, abs_tol=1e-4)
                                or scores[choice] < max(scores.values())):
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
