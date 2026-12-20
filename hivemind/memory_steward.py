"""Read-only memory steward: deterministic duplicate-wording clusters for operator review.

Opt-in and default off. It reads visible verified memories, tokenizes title and content
with a lowercase [a-z0-9]{4,} regex, and groups pairs whose Jaccard overlap meets the
requested threshold. It never creates disputes, merges, verifies, rejects or invalidates
a memory; operators act through the existing memory lifecycle endpoints.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass

from fastapi import Depends, Query

from .storage import Problem

MAX_MEMORIES = 500
MIN_CLUSTER_SIZE = 2
MIN_TOKENS = 3
MAX_SHARED_TOKENS = 32
DEFAULT_THRESHOLD = 0.5
MIN_THRESHOLD = 0.1
MAX_THRESHOLD = 1.0
DEFAULT_LIMIT = 20
MIN_LIMIT = 1
MAX_LIMIT = 50
_OPERATOR_ROLES = ("admin", "human")
_TOKEN = re.compile(r"[a-z0-9]{4,}")


@dataclass(frozen=True)
class MemoryStewardPolicy:
    enabled: bool = False

    def __post_init__(self):
        if not isinstance(self.enabled, bool):
            raise ValueError("enabled must be a boolean")


def _tokens(text):
    return set(_TOKEN.findall((text or "").lower()))


def _text(memory):
    content = memory.get("content") or {}
    if content.get("text"):
        return content["text"]
    return " ".join(segment.get("text") or "" for segment in content.get("segments") or []
                    if segment.get("kind") == "text")


class MemorySteward:
    def __init__(self, service, policy: MemoryStewardPolicy):
        self.service = service
        self.store = service.store
        self.policy = policy

    @staticmethod
    def _threshold(value):
        if (isinstance(value, bool) or not isinstance(value, (int, float))
                or not math.isfinite(value) or not MIN_THRESHOLD <= value <= MAX_THRESHOLD):
            raise Problem("invalid_request", 422)
        return float(value)

    @staticmethod
    def _limit(value):
        if isinstance(value, bool) or not isinstance(value, int) \
                or not MIN_LIMIT <= value <= MAX_LIMIT:
            raise Problem("invalid_request", 422)
        return value

    def suggestions(self, principal, project_id, threshold=DEFAULT_THRESHOLD, limit=DEFAULT_LIMIT):
        # Authority ordering: membership (404) -> operator role (403) -> bounds (422) ->
        # disabled shape, so a non-member never learns whether the steward is enabled.
        self.service.project_access(principal, project_id)
        if principal["role"] not in _OPERATOR_ROLES:
            raise Problem("forbidden", 403)
        threshold = self._threshold(threshold)
        limit = self._limit(limit)
        if not self.policy.enabled:
            return {"enabled": False, "clusters": []}
        items = []
        # store.list applies visibility, evidence validity and activity; memory_state
        # folds in expiry, not-yet-valid, disputes and invalidation. Only verified rows.
        for memory in self.store.list("memory", project_id, principal, MAX_MEMORIES):
            if self.store.memory_state(memory) != "verified":
                continue
            tokens = _tokens((memory.get("title") or "") + " " + _text(memory))
            if len(tokens) >= MIN_TOKENS:
                items.append((memory, tokens))
        parent = {memory["id"]: memory["id"] for memory, _ in items}

        def find(item):
            while parent[item] != item:
                parent[item] = parent[parent[item]]
                item = parent[item]
            return item

        pairs = []
        for index, (left, left_tokens) in enumerate(items):
            for right, right_tokens in items[index + 1:]:
                union = left_tokens | right_tokens
                if not union:
                    continue
                score = len(left_tokens & right_tokens) / len(union)
                if score >= threshold:
                    parent[find(right["id"])] = find(left["id"])
                    pairs.append((left["id"], right["id"], left_tokens & right_tokens))
        groups = {}
        for memory, _ in items:
            groups.setdefault(find(memory["id"]), []).append(memory)
        clusters = []
        for members in groups.values():
            if len(members) < MIN_CLUSTER_SIZE:
                continue
            ids = sorted(member["id"] for member in members)
            shared = set()
            for left_id, right_id, overlap in pairs:
                if left_id in ids and right_id in ids:
                    shared |= overlap
            clusters.append({
                "memory_ids": ids,
                "titles": [member.get("title", "") for member in
                           sorted(members, key=lambda item: item["id"])],
                "shared_tokens": sorted(shared)[:MAX_SHARED_TOKENS],
            })
        clusters.sort(key=lambda item: item["memory_ids"][0])
        return {"enabled": True, "threshold": float(threshold), "clusters": clusters[:limit]}


def install(app, service, principal, command, envelope, *, policy=None, **options):
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    policy = policy or MemoryStewardPolicy()
    domain = MemorySteward(service, policy)
    app.state.memory_steward = domain

    @app.get("/v1/projects/{project_id}/memory-steward:suggestions")
    def memory_steward_suggestions(project_id: str,
                                   threshold: float = Query(DEFAULT_THRESHOLD,
                                                            ge=MIN_THRESHOLD, le=MAX_THRESHOLD),
                                   limit: int = Query(DEFAULT_LIMIT, ge=MIN_LIMIT, le=MAX_LIMIT),
                                   p=Depends(principal)):
        return envelope(domain.suggestions(p, project_id, threshold, limit))

    return {"endpoints": ["GET /v1/projects/{project_id}/memory-steward:suggestions"]}
