"""Workspace decisions. Predictions never run in a store transaction."""
import json
import time
from collections import Counter
from threading import BoundedSemaphore
from typing import Literal

from fastapi import Depends, Header, Query
from pydantic import Field

from . import models as m
from .capabilities import replace_routes
from .decision_engine import MODES, PAIR, STRATEGIES, DecisionPolicy, Engine, Limit, warm_embedded
from .models import ID, Model
from .scheduling import Scheduling
from .storage import Problem, digest, uid

PRIORITY_LABELS = ("routine", "normal", "high", "urgent")
PRIORITY_GROUPS = ("urgent", "high", "normal", "routine", "unranked")
BLOCKER_ESCALATIONS = {
    "dependency": ("dependency_owner", "dependency_review"),
    "permission": ("authorized_administrator", "permission_review"),
    "technical": ("specialist", "operator_attention"),
    "clarification": ("nexus", "operator_attention"),
}
HANDOFF_OWNERS = {
    "continue": "current_owner", "defer": "current_owner",
    "delegate": "eligible_specialist", "nexus": "nexus", "human": "human_review",
}
CONTEXT_TASK_FIELDS = ("title", "description", "objective", "statement", "status", "deadline", "due_date")
CONTEXT_CANDIDATE_FIELDS = ("title", "description", "summary", "text", "objective", "statement",
                            "status", "deadline", "due_date")


def _bounded_document(item, fields, memory=False):
    doc = {key: item[key][:1500] for key in fields if isinstance(item.get(key), str)}
    segments = item.get("content") or item.get("segments")
    if isinstance(segments, dict) and segments.get("segments"):
        segments = segments["segments"]
    if isinstance(segments, list):
        doc["text"] = " ".join(segment.get("text", "") for segment in segments
                               if isinstance(segment, dict) and segment.get("type") == "text")[:1500]
    elif isinstance(segments, dict) and isinstance(segments.get("text"), str):
        doc["text"] = segments["text"][:1500]
    if memory:
        validity = item.get("validity") if isinstance(item.get("validity"), dict) else {}
        bounded = {
            "scope_kind": item.get("scope_kind"), "scope_owner_id": item.get("scope_owner_id"),
            "created_at": item.get("created_at"), "updated_at": item.get("updated_at"),
            "valid_from": validity.get("valid_from"), "valid_until": validity.get("valid_until")}
        for key, value in bounded.items():
            if isinstance(value, str) and value:
                doc[key] = value[:64]
    return doc


def _content_text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        text = value.get("text")
        if isinstance(text, str):
            return text
        segments = value.get("segments")
        if isinstance(segments, list):
            return " ".join(segment.get("text", "") for segment in segments
                            if isinstance(segment, dict) and segment.get("type") == "text")
    return ""


def _source_query(item):
    parts = []
    for key in ("title", "description", "objective", "text"):
        if isinstance(item.get(key), str):
            parts.append(item[key])
    content = item.get("content")
    if isinstance(content, str):
        parts.append(content)
    elif isinstance(content, dict):
        parts.append(_content_text(content))
    return " ".join(part for part in parts if part).strip()[:512]


def _candidate_metadata(strategy, ref, item):
    meta = {"kind": ref.kind, "id": ref.id, "revision": ref.revision,
            "title": str(item.get("title") or "")[:500]}
    if strategy == "duplicate":
        return meta
    for key in ("created_at", "updated_at", "scope_kind", "scope_owner_id"):
        value = item.get(key)
        if isinstance(value, str) and value:
            meta[key] = value[:64]
    validity = item.get("validity")
    if isinstance(validity, dict):
        bounded = {key: value[:64] for key in ("valid_from", "valid_until")
                   if isinstance((value := validity.get(key)), str) and value}
        if bounded:
            meta["validity"] = bounded
    return meta


def _triage_document(verification):
    reported = verification.get("reported") if isinstance(verification.get("reported"), dict) else {}
    summary = reported.get("summary") if isinstance(reported.get("summary"), str) else ""
    if not summary:
        summary = _content_text(verification.get("content"))
    evidence = []
    for item in (verification.get("test_evidence") or [])[:16]:
        if isinstance(item, dict):
            outcome = item.get("outcome")
            evidence.append({"name": str(item.get("name") or "")[:128],
                             "outcome": outcome if isinstance(outcome, str) else None})
    kinds = sorted({str(ref.get("kind"))[:64] for ref in (verification.get("evidence_refs") or [])
                    if isinstance(ref, dict) and isinstance(ref.get("kind"), str)})[:16]
    status = verification.get("status")
    task_id = verification.get("task_id")
    return {
        "title": str(verification.get("title") or "")[:500],
        "status": status if isinstance(status, str) else None,
        "summary": str(summary or "")[:1500],
        "test_evidence": evidence,
        "evidence_kinds": kinds,
        "task_id": task_id if isinstance(task_id, str) else None,
    }


class DecisionSource(Model):
    kind: ID
    id: ID
    revision: int = Field(ge=1)


class EvaluateDecision(Model):
    strategy: ID
    source: DecisionSource
    other: DecisionSource | None = None


class DecisionSettings(Model):
    expected_revision: int = Field(ge=0)
    profile: ID
    mode: Literal["off", "shadow", "advisory", "automatic"]
    strategies: dict[str, str] = Field(default_factory=dict, max_length=13)
    background: bool = False


class ProfileTest(Model):
    profile: ID


class RecipientPreview(Model):
    text: str = Field(min_length=1, max_length=2000)


class PriorityPreview(Model):
    limit: int = Field(default=6, ge=2, le=12)


class CandidateRequest(Model):
    source: DecisionSource
    limit: int = Field(default=4, ge=1, le=6)


class Decisions:
    def __init__(self, service, engine, app):
        self.app = app
        self.service = service
        self.store = service.store
        self.engine = engine
        self.policy = engine.policy
        self.polling = BoundedSemaphore()

    def access(self, p, project):
        self.service.project_access(p, project)
        if p["role"] != "admin" or not self.store.db.execute(
                "SELECT 1 FROM principals WHERE id=? AND role='admin'", (p["id"],)).fetchone():
            raise Problem("administrator_required", 403)

    def settings(self, p, project):
        rows = self.store.list("decision_settings", project, p, 1)
        stored = rows[0] if rows else {"revision": 0, "profile": self.policy.default_profile,
                                       "mode": "off", "strategies": {}}
        return {**stored, "effective": self.effective(stored)}

    def effective(self, settings):
        """Report the clamped mode each selected strategy would actually run at."""
        stale = settings.get("policy_digest") != digest(self.policy.model_dump())
        strategies = {}
        best = None
        for strategy in settings.get("strategies") or {}:
            limit = self.policy.strategies.get(strategy, Limit())
            ceiling = 3 if strategy == "agent_routing" else 2
            if stale:
                ceiling = 1
            entry = {"mode": None, "max_mode": MODES[min(MODES.index(limit.max_mode), ceiling)],
                     "min_confidence": limit.min_confidence, "min_margin": limit.min_margin,
                     "available": False}
            if settings.get("mode") != "off" and limit.enabled and strategy in STRATEGIES:
                try:
                    mode = self.resolve(settings, strategy)[2]
                except Problem:
                    mode = None
                if mode is not None:
                    entry["mode"] = mode
                    entry["available"] = True
                    if best is None or MODES.index(mode) > MODES.index(best):
                        best = mode
            strategies[strategy] = entry
        return {"mode": best or "off", "strategies": strategies}

    def profile(self, name):
        if not self.policy.enabled or not self.policy.allow_model_calls:
            raise Problem("feature_disabled", 403)
        if name not in self.policy.profiles:
            raise Problem("decision_profile_unavailable", 409)
        return self.policy.profiles[name]

    def resolve(self, settings, strategy):
        limit = self.policy.strategies.get(strategy, Limit())
        mode = settings["mode"]
        if mode == "off" or not limit.enabled or strategy not in settings["strategies"]:
            raise Problem("strategy_disabled", 403)
        name = settings["strategies"][strategy] or settings["profile"]
        profile = self.profile(name)
        if strategy not in profile.strategies:
            raise Problem("unsupported_strategy", 422)
        ceiling = 3 if strategy == "agent_routing" else 2
        if settings.get("policy_digest") != digest(self.policy.model_dump()):
            ceiling = 1
        return name, profile, MODES[min(MODES.index(mode), MODES.index(limit.max_mode), ceiling)]

    def configure(self, p, project, body):
        old = self.settings(p, project)
        if body.expected_revision != old["revision"]:
            raise Problem("revision_conflict", 412)
        if set(body.strategies) - set(STRATEGIES):
            raise Problem("invalid_strategy", 422)
        data = body.model_dump(exclude={"expected_revision"})
        if body.mode != "off":
            self.profile(body.profile)
            if not body.strategies:
                raise Problem("missing_strategy", 422)
            for strategy in body.strategies:
                self.resolve(data, strategy)
            if (old["profile"] != body.profile or old["strategies"] != body.strategies
                    or old.get("policy_digest") != digest(self.policy.model_dump())):
                data["mode"] = "shadow"
        return self.store.save("decision_settings", project, p["id"], {
            "id": old.get("id") or uid("decision_settings"), "project_id": project,
            "policy_digest": digest(self.policy.model_dump()), **data},
            expected=old["revision"] or None, index=False)

    def read(self, p, project, ref):
        item = self.service.reference(p, project, ref.id, ref.kind)
        if ref.kind == "memory" and not self.store.valid_memory(item, p):
            raise Problem("not_found", 404)
        if item["revision"] != ref.revision:
            raise Problem("revision_conflict", 412)
        return item

    def runtime_hint(self, p, task, choice):
        from .task_budgets import budget_dispatch_gate
        if choice in ("sensitive", "ambiguous"):
            return {"review": "human" if choice == "sensitive" else "nexus"}
        name = self.policy.reasoning_profiles.get(choice)
        provisioner = getattr(self.app.state, "worker_provisioner", None)
        if not name or not provisioner or not provisioner.policy.enabled:
            return None
        profile = provisioner.profiles.get(name)
        if not profile or profile.project_id != task["project_id"] or not profile.allow_model_calls:
            return None
        requirements = task.get("routing") or {}
        if (requirements.get("required_runtime") not in (None, profile.runtime)
                or requirements.get("strict_sandbox")
                or not set(requirements.get("required_tools", ())).issubset(profile.permissions.allowed_tools)):
            return None
        ledger = getattr(self.service, "task_budgets", None)
        if ledger and budget_dispatch_gate(ledger)(p, task, None):
            return None
        return {"profile": name, "runtime": profile.runtime, "model": profile.model}

    def projection(self, p, project, row):
        source = row["source"]
        item = self.service.reference(p, project, source["id"], source["kind"])
        origin = item.get("from") if source["kind"] in ("message", "workfloor_message") else None
        if source["kind"] == "task":
            origin = (item.get("execution") or {}).get("agent_id")
        if origin:
            try:
                self.service.reference(p, project, origin, "agent")
                row = {**row, "origin_agent_id": origin}
            except Problem:
                pass
        if source["kind"] != "task":
            return row
        task = item
        fresh = source["revision"] == task["revision"]
        if row["strategy"] == "complexity" and fresh:
            hint = self.runtime_hint(p, task, row["recommendation"])
            if hint:
                row = {**row, "reasoning": hint}
        if row["strategy"] == "blocker" and fresh and row.get("status") == "recommended":
            recommendation = row.get("recommendation")
            mapping = BLOCKER_ESCALATIONS.get(recommendation)
            if mapping:
                owner, action = mapping
                row = {**row, "escalation": {
                    "label": recommendation, "owner": owner, "request_action": action,
                    "note": "Advisory draft only: an operator must choose an owner and submit a request."}}
        if row["strategy"] == "handoff" and fresh and row.get("status") == "recommended":
            action = row.get("recommendation")
            owner_kind = HANDOFF_OWNERS.get(action)
            if owner_kind:
                execution = task.get("execution") or {}
                owner_id = execution.get("agent_id")
                if isinstance(owner_id, str) and owner_id:
                    try:
                        self.service.reference(p, project, owner_id, "agent")
                    except Problem:
                        owner_id = None
                else:
                    owner_id = None
                progress = execution.get("progress")
                row = {**row, "handoff": {
                    "action": action, "owner_kind": owner_kind,
                    "current_owner_agent_id": owner_id,
                    "progress_known": isinstance(progress, (int, float)) and not isinstance(progress, bool),
                    "checkpoint_available": bool(execution.get("checkpoint")),
                    "note": ("Advisory only. Ownership changes require the canonical task handoff "
                             "command and current lease/epoch/revision.")}}
        if row["strategy"] == "agent_routing":
            attempts = (task.get("scheduling") or {}).get("attempt_history", [])
            match = next((a for a in attempts if (a.get("dispatched_at") or "") >= row["updated_at"]), None)
            if match:
                self.service.reference(p, project, match["agent_id"], "agent")
                self.service.reference(p, project, match["run_id"], "run")
                row = {**row, "actual": {k: match.get(k) for k in ("agent_id", "run_id", "outcome")}}
        return row

    def snapshot(self, p, project, body):
        strategy = body.strategy
        settings = self.settings(p, project)
        name, profile, mode = self.resolve(settings, strategy)
        kinds, question, labels = STRATEGIES[strategy]
        if body.source.kind not in kinds.split() or (strategy in PAIR) != bool(body.other):
            raise Problem("invalid_decision_source", 422)
        refs = [body.source]
        items = [self.read(p, project, body.source)]
        if body.other:
            allowed = ("memory", "artifact", "task") if strategy == "context" else (body.source.kind,)
            if body.other.kind not in allowed or body.other.id == body.source.id:
                raise Problem("invalid_comparison", 422)
            refs.append(body.other)
            items.append(self.read(p, project, body.other))
        fields = ("title", "description", "summary", "text", "objective", "statement",
                  "status", "deadline", "due_date", "expires_at")
        documents = []
        memory_strategies = {"conflict", "duplicate", "retention", "memory_classification"}
        for ref, item in zip(refs, items, strict=True):
            doc = {key: item[key][:1500] for key in fields if isinstance(item.get(key), str)}
            segments = item.get("content") or item.get("segments")
            if isinstance(segments, dict) and segments.get("segments"):
                segments = segments["segments"]
            if isinstance(segments, list):
                doc["text"] = " ".join(s.get("text", "") for s in segments
                                       if isinstance(s, dict) and s.get("type") == "text")[:1500]
            elif isinstance(segments, dict) and isinstance(segments.get("text"), str):
                doc["text"] = segments["text"][:1500]
            if strategy in memory_strategies and ref.kind == "memory":
                validity = item.get("validity") if isinstance(item.get("validity"), dict) else {}
                bounded = {
                    "scope_kind": item.get("scope_kind"), "scope_owner_id": item.get("scope_owner_id"),
                    "created_at": item.get("created_at"), "updated_at": item.get("updated_at"),
                    "valid_from": validity.get("valid_from"), "valid_until": validity.get("valid_until")}
                for key, value in bounded.items():
                    if isinstance(value, str) and value:
                        doc[key] = value[:64]
            documents.append(doc)
        if strategy == "handoff":
            execution = items[0].get("execution") or {}
            documents[0]["reported_progress"] = execution.get("progress")
            documents[0]["checkpoint_available"] = bool(execution.get("checkpoint"))
        if strategy == "priority":
            schedule = items[0].get("scheduling") or {}
            priority = items[0].get("priority")
            if priority is None:
                priority = schedule.get("priority")
            documents[0]["priority"] = 0 if priority is None else priority
            documents[0]["dependency_count"] = len(items[0].get("depends_on") or [])
            blocked = getattr(self.service, "blocked_tasks", None)
            if blocked is not None and getattr(blocked.policy, "explain_enabled", False):
                try:
                    facts = blocked.explain(p, project, body.source.id)
                    recorded = facts.get("blockers") or []
                    documents[0]["blocker_codes"] = sorted({
                        entry["code"] for entry in recorded
                        if isinstance(entry, dict) and isinstance(entry.get("code"), str)})[:32]
                    documents[0]["blocker_count"] = len(recorded)
                except Exception:
                    pass
        if strategy == "blocker":
            blocked = self.service.blocked_tasks
            if not blocked.policy.explain_enabled:
                raise Problem("blocked_status_disabled", 409)
            facts = blocked.explain(p, project, body.source.id)
            documents[0]["blockers"] = [b["code"] for b in facts["blockers"]]
            if not documents[0]["blockers"]:
                raise Problem("no_recorded_blocker", 409)
        choices = {label: label for label in labels.split()}
        pairs = {}
        if strategy == "agent_routing":
            router = getattr(self.service, "capability_routing", None)
            if not router or not router.policy.enabled:
                raise Problem("routing_disabled", 409)
            ranked = router.choose(p, items[0])
            if ranked.get("candidates_truncated") or len(ranked["eligible"]) < 2:
                raise Problem("insufficient_candidates", 409)
            for i, candidate in enumerate(ranked["eligible"]):
                agent = self.service.reference(p, project, candidate["agent_id"], "agent")
                alias = f"worker{i}"
                choices[alias] = json.dumps([agent.get("description") or agent.get("display_name"),
                                             agent.get("supported_actions"), candidate["workload"],
                                             candidate["active_claims"]])[:512]
                pairs[alias] = {key: candidate[key] for key in ("agent_id", "run_id")}
        state = json.dumps(documents, ensure_ascii=False)
        stamp = digest([settings["revision"], self.policy.model_dump(), state, choices, pairs])
        return name, profile, mode, state, question, choices, pairs, stamp

    def evaluate(self, p, project, body, key):
        with self.store.lock:
            self.access(p, project)
        ticket = uid("evaluation")
        payload = body.model_dump(exclude_none=True)

        pending = []

        def reserve():
            pending.append(self.snapshot(p, project, body))
            return {"ticket": ticket, "reserved_at": time.time()}

        cached = self.service.mutate(p, "decision-reserve:" + project, key, payload, reserve)
        if cached["ticket"] != ticket:
            with self.store.lock:
                try:
                    return self.authorized(p, project, cached["ticket"])
                except Problem:
                    if time.time() - cached["reserved_at"] < 15:
                        raise Problem("decision_pending", 409) from None
                    raise Problem("decision_expired", 409) from None
        name, profile, mode, state, question, choices, pairs, stamp = pending[0]
        started = time.monotonic()
        result = self.engine.decide(profile, state, question, choices)
        elapsed = round((time.monotonic() - started) * 1000)
        choice = result.pop("choice", None)
        if pairs:
            # Never return aliases or other candidates' IDs from a historical snapshot.
            result.pop("scores", None)
        if mode == "automatic" and result["status"] == "recommended":
            limit = self.policy.strategies[body.strategy]
            if (result.get("confidence") is None or
                    result["confidence"] < limit.min_confidence):
                result = {"status": "abstained", "reason": "low_confidence"}
                choice = None
            elif limit.min_margin and result.get("margin", -1) < limit.min_margin:
                result = {"status": "abstained", "reason": "insufficient_margin"}
                choice = None

        def finish():
            self.access(p, project)
            try:
                current = self.snapshot(p, project, body)[-1]
            except Problem:
                current = None
            valid = current == stamp
            record = {"id": ticket, "project_id": project, **payload, "profile": name,
                      "model": profile.model, "model_revision": profile.revision, "mode": mode,
                      "latency_ms": elapsed, "snapshot": stamp, "timestamp": time.time(),
                      "baseline": pairs.get("worker0") if valid else None,
                      "recommendation": pairs.get(choice, choice) if valid else None,
                      **(result if valid else {"status": "stale"})}
            saved = self.store.save("decision_evaluation", project, p["id"], record, index=False)
            expired = self.store.db.execute(
                "SELECT id,revision FROM resources WHERE project=? AND kind='decision_evaluation' "
                "AND deleted=0 ORDER BY seq DESC LIMIT 10 OFFSET ?", (project, self.policy.history_limit)).fetchall()
            for old in expired:
                self.store.delete(old["id"], p, old["revision"])
            return saved

        return self.service.mutate(p, "decision-finish:" + project, key, payload, finish)

    def _clear_stale_internal_key(self, p, project, key):
        """Forget a completed deterministic evaluation whose retained row was pruned.

        Internal preview keys are stable across repeated clicks. If retention pruning
        removed the evaluation row after the command finished, replaying the same key would
        otherwise answer expired forever. Only completed (or older than the pending window)
        reservations with no live evaluation row are cleared; an in-flight reservation is
        never disturbed.
        """
        with self.store.lock:
            cached = self.store.db.execute(
                "SELECT response FROM commands WHERE principal=? AND operation=? AND key=?",
                (p["id"], "decision-reserve:" + project, key)).fetchone()
            if cached is None:
                return
            try:
                reservation = json.loads(cached["response"])
            except Exception:
                return
            ticket = reservation.get("ticket") if isinstance(reservation, dict) else None
            if not isinstance(ticket, str):
                return
            active = self.store.db.execute(
                "SELECT 1 FROM resources WHERE id=? AND kind='decision_evaluation' AND deleted=0",
                (ticket,)).fetchone()
            if active is not None:
                return
            finished = self.store.db.execute(
                "SELECT 1 FROM commands WHERE principal=? AND operation=? AND key=?",
                (p["id"], "decision-finish:" + project, key)).fetchone()
            reserved_at = reservation.get("reserved_at")
            fresh = (isinstance(reserved_at, (int, float))
                     and not isinstance(reserved_at, bool)
                     and time.time() - reserved_at < 15)
            if finished is None and fresh:
                return
            with self.store.transaction():
                self.store.db.execute(
                    "DELETE FROM commands WHERE principal=? AND operation IN (?,?) AND key=?",
                    (p["id"], "decision-reserve:" + project, "decision-finish:" + project,
                     key))

    def priority_preview(self, p, project, limit=6):
        with self.store.lock:
            self.access(p, project)
            settings = self.settings(p, project)
            self.resolve(settings, "priority")
            scheduling = getattr(self.service, "scheduling", None) or Scheduling(self.service)
            runnable = []
            for task in self.store.list("task", project, p, 200):
                if task.get("status") != "queued" or task.get("demo"):
                    continue
                schedule = task.get("scheduling") or {}
                if schedule.get("escalated") or schedule.get("state") in ("dispatched", "superseded"):
                    continue
                try:
                    if not scheduling._dispatchable(task) or not scheduling._dependencies_met(p, task):
                        continue
                except Problem:
                    continue
                runnable.append(task)
            if not runnable:
                raise Problem("insufficient_candidates", 409)
            if scheduling is not None and hasattr(scheduling, "_order_key"):
                order_key = scheduling._order_key
            else:
                def order_key(task):
                    return (-int(task.get("priority") or 0), int(task.get("plan_order") or 0),
                            int(task.get("ingestion_seq") or 0), task["id"])
            selected = sorted(runnable, key=order_key)[:limit]
        baseline, evaluations, buckets = [], {}, {}
        for task in selected:
            baseline.append(task["id"])
            source = DecisionSource(kind="task", id=task["id"], revision=task["revision"])
            request = EvaluateDecision(strategy="priority", source=source)
            key = digest(["priority-preview", project, settings["revision"],
                          digest(self.policy.model_dump()), task["id"], task["revision"]])
            self._clear_stale_internal_key(p, project, key)
            try:
                row = self.evaluate(p, project, request, key)
            except Problem as error:
                row = {"id": None, "status": "skipped", "recommendation": None,
                       "confidence": None, "reason": error.code}
            status = row.get("status")
            recommendation = row.get("recommendation")
            model_label = (recommendation
                           if status == "recommended" and recommendation in PRIORITY_LABELS else None)
            raw = task.get("priority")
            fixed = isinstance(raw, int) and not isinstance(raw, bool) and raw > 0
            operator_priority = raw if fixed else 0
            operator_label = PRIORITY_LABELS[min(3, max(0, raw))] if fixed else None
            if model_label is not None and operator_label is not None:
                group = (model_label
                         if PRIORITY_LABELS.index(model_label) >= PRIORITY_LABELS.index(operator_label)
                         else operator_label)
            elif model_label is not None:
                group = model_label
            elif operator_label is not None:
                group = operator_label
            else:
                group = "unranked"
            buckets.setdefault(group, []).append({
                "task_id": task["id"], "title": task.get("title") or "",
                "revision": task["revision"], "operator_priority": operator_priority,
                "model_recommendation": model_label, "model_status": status,
                "group": group, "confidence": row.get("confidence"), "decision_id": row.get("id"),
            })
            evaluations[task["id"]] = {
                "decision_id": row.get("id"), "status": status, "recommendation": model_label,
                "confidence": row.get("confidence"), "reason": row.get("reason")}
        groups = [{"group": name, "tasks": buckets[name]} for name in PRIORITY_GROUPS if buckets.get(name)]
        return {
            "advisory_only": True, "baseline": baseline, "groups": groups,
            "evaluations": evaluations,
            "note": "Advisory queue order only. No task was moved, prioritized, dispatched or modified.",
        }

    def _pair_candidates(self, p, project, source_ref, query, limit):
        bound = min(limit, 6)
        source_kind = source_ref.kind
        refs, seen = [], {source_ref.id}
        indexes = getattr(self.service, "indexes", None)
        if indexes is not None and source_kind in ("task", "memory"):
            try:
                found = indexes.search(p, m.SearchQuery(
                    project_id=project, query=query or source_ref.id, mode="lexical",
                    limit=10, resource_kinds=[source_kind]))
                for result in found.get("results") or []:
                    if result.get("kind") != source_kind:
                        continue
                    rid, revision = result.get("resource_id"), result.get("revision")
                    if not isinstance(rid, str) or not isinstance(revision, int) or rid in seen:
                        continue
                    seen.add(rid)
                    refs.append(DecisionSource(kind=source_kind, id=rid, revision=revision))
                    if len(refs) >= bound:
                        break
                if refs:
                    return refs
            except Exception:
                refs, seen = [], {source_ref.id}
        wanted = {token.strip(".,:;!?()[]{}\"'") for token in query.lower().split()}
        wanted = {token for token in wanted if len(token) > 1}
        try:
            with self.store.lock:
                items = self.store.list(source_kind, project, p, 20)
        except Exception:
            return refs
        for item in items:
            identity = item.get("id")
            if not isinstance(identity, str) or identity in seen:
                continue
            if wanted and not any(token in (_source_query(item) or "").lower() for token in wanted):
                continue
            seen.add(identity)
            refs.append(DecisionSource(kind=source_kind, id=identity, revision=item["revision"]))
            if len(refs) >= bound:
                break
        return refs

    def pair_suggestions(self, p, project, strategy, body):
        with self.store.lock:
            self.access(p, project)
            settings = self.settings(p, project)
            self.resolve(settings, strategy)
            if body.source.kind not in STRATEGIES[strategy][0].split():
                raise Problem("invalid_decision_source", 422)
            source = self.read(p, project, body.source)
        query = _source_query(source)
        refs = self._pair_candidates(p, project, body.source, query, body.limit)
        policy_digest = digest(self.policy.model_dump())
        candidates = []
        for ref in refs:
            with self.store.lock:
                try:
                    item = self.read(p, project, ref)
                except Problem:
                    continue
            request = EvaluateDecision(strategy=strategy, source=body.source, other=ref)
            key = digest([strategy + "-suggest", project, settings["revision"], policy_digest,
                          body.source.kind, body.source.id, body.source.revision,
                          ref.id, ref.revision])
            self._clear_stale_internal_key(p, project, key)
            try:
                row = self.evaluate(p, project, request, key)
            except Problem:
                continue
            try:
                with self.store.lock:
                    decision = self.authorized(p, project, row["id"])
            except Problem:
                continue
            candidates.append({"candidate": _candidate_metadata(strategy, ref, item), "decision": decision})
        return {
            "advisory_only": True, "strategy": strategy, "source": body.source.model_dump(),
            "candidates": candidates,
            "note": "Advisory suggestions only. No record was linked, merged, verified, closed or changed.",
        }

    def triage_review(self, p, project, verification):
        self.access(p, project)
        settings = self.settings(p, project)
        name, profile, mode = self.resolve(settings, "review")
        choices = {label: label for label in STRATEGIES["review"][2].split()}
        result = dict(self.engine.decide(profile, json.dumps([_triage_document(verification)]),
                                         STRATEGIES["review"][1], choices))
        choice = result.pop("choice", None)
        result["recommendation"] = (choice
                                    if result.get("status") == "recommended" and choice in choices else None)
        return {"profile": name, "mode": mode, **result}

    def context_rerank(self, project, requester_task, candidates, deadline):
        if not self.policy.enabled or not self.policy.allow_model_calls:
            return None
        if not isinstance(deadline, (int, float)) or isinstance(deadline, bool):
            return None
        try:
            row = self.store.db.execute(
                "SELECT body,owner,seq FROM resources WHERE kind='decision_settings' AND project=? "
                "AND deleted=0 ORDER BY seq DESC LIMIT 1", (project,)).fetchone()
        except Exception:
            return None
        if row is None:
            return None
        settings_seq = row["seq"]
        try:
            settings = json.loads(row["body"])
        except Exception:
            return None
        if not isinstance(settings, dict) or settings.get("mode") in (None, "off"):
            return None
        if self.store.db.execute(
                "SELECT 1 FROM principals WHERE id=? AND role='admin'", (row["owner"],)).fetchone() is None:
            return None
        if settings.get("policy_digest") != digest(self.policy.model_dump()):
            return {"applied": False, "skipped": "policy_changed"}
        strategies = settings.get("strategies") if isinstance(settings.get("strategies"), dict) else {}
        if "context" not in strategies:
            return None
        limit = self.policy.strategies.get("context", Limit())
        if not limit.enabled:
            return None
        name = strategies.get("context") or settings.get("profile")
        profile = self.policy.profiles.get(name) if isinstance(name, str) else None
        if profile is None or "context" not in profile.strategies:
            return {"applied": False, "skipped": "profile_unavailable"}
        mode = settings.get("mode")
        if mode not in MODES or limit.max_mode not in MODES:
            return None
        effective_mode = MODES[min(MODES.index(mode), MODES.index(limit.max_mode), 2)]
        if effective_mode == "shadow":
            return {"applied": False, "mode": "shadow", "skipped": "shadow_only"}
        if effective_mode not in ("advisory", "automatic"):
            return None
        if not isinstance(requester_task, dict) or not any(
                isinstance(requester_task.get(key), str) and requester_task.get(key)
                for key in ("title", "description", "objective", "statement")):
            return {"applied": False, "skipped": "no_requester_task"}
        if not isinstance(candidates, list) or not candidates:
            return None
        task_doc = _bounded_document(requester_task, CONTEXT_TASK_FIELDS)
        question = STRATEGIES["context"][1]
        choices = {"relevant": "relevant", "irrelevant": "irrelevant", "uncertain": "uncertain"}
        baseline = [entry["id"] for entry in candidates]
        reasons = {entry["id"]: "baseline_deadline" for entry in candidates}
        evaluated = valid = 0
        policy_timeout_ms = max(1, int(self.policy.timeout_ms))
        for entry in candidates[:8]:
            remaining = deadline - time.monotonic() - 0.05
            if remaining <= 0:
                break
            body = entry.get("body") if isinstance(entry.get("body"), dict) else {}
            candidate_doc = _bounded_document(body, CONTEXT_CANDIDATE_FIELDS,
                                              memory=entry.get("kind") == "memory")
            state = json.dumps([task_doc, candidate_doc], ensure_ascii=False)
            per_call_ms = max(1, min(policy_timeout_ms, int(remaining * 1000)))
            result = self.engine.decide(profile, state, question, choices,
                                        timeout_ms=per_call_ms)
            evaluated += 1
            status, choice = result.get("status"), result.get("choice")
            if status == "recommended" and choice == "relevant":
                reasons[entry["id"]] = "model_relevant"
                valid += 1
            elif status == "recommended" and choice == "uncertain":
                reasons[entry["id"]] = "model_uncertain"
                valid += 1
            elif status == "recommended" and choice == "irrelevant":
                reasons[entry["id"]] = "model_irrelevant"
                valid += 1
            else:
                reasons[entry["id"]] = "model_fallback"
        # Settings may have changed while inference was running. Never apply a stale
        # advisory rerank against a different mode, profile, policy or settings revision.
        try:
            latest = self.store.db.execute(
                "SELECT seq FROM resources WHERE kind='decision_settings' AND project=? "
                "AND deleted=0 ORDER BY seq DESC LIMIT 1", (project,)).fetchone()
        except Exception:
            return {"applied": False, "mode": effective_mode, "profile": name,
                    "skipped": "settings_unavailable", "reasons": reasons,
                    "order": baseline, "evaluated": evaluated}
        if latest is None or latest["seq"] != settings_seq:
            return {"applied": False, "mode": effective_mode, "profile": name,
                    "skipped": "settings_changed", "reasons": reasons,
                    "order": baseline, "evaluated": evaluated}
        if not valid:
            return {"applied": False, "mode": effective_mode, "profile": name,
                    "skipped": "no_recommendations", "reasons": reasons,
                    "order": baseline, "evaluated": evaluated}
        relevant = [cid for cid in baseline if reasons[cid] == "model_relevant"]
        irrelevant = [cid for cid in baseline if reasons[cid] == "model_irrelevant"]
        middle = [cid for cid in baseline if reasons[cid] not in ("model_relevant", "model_irrelevant")]
        return {"applied": True, "mode": effective_mode, "profile": name, "skipped": None,
                "reasons": reasons, "order": relevant + middle + irrelevant, "evaluated": evaluated}

    def authorized(self, p, project, identifier):
        row = self.service.reference(p, project, identifier, "decision_evaluation")
        for key in ("source", "other"):
            ref = row.get(key)
            if ref:
                self.service.reference(p, project, ref["id"], ref["kind"])
        for key in ("baseline", "recommendation"):
            pair = row.get(key)
            if isinstance(pair, dict):
                self.service.reference(p, project, pair["agent_id"], "agent")
                self.service.reference(p, project, pair["run_id"], "run")
        return self.projection(p, project, row)

    def recent(self, p, project, before=None, after=None, limit=200):
        self.access(p, project)
        rows = self.store.db.execute(
            "SELECT id FROM resources WHERE kind='decision_evaluation' AND project=? AND deleted=0 "
            "AND (? IS NULL OR seq < ?) AND (? IS NULL OR seq > ?) ORDER BY seq DESC LIMIT ?",
            (project, before, before, after, after, limit)).fetchall()
        visible = []
        for row in rows:
            try:
                visible.append(self.authorized(p, project, row["id"]))
            except Problem:
                continue
        return visible

    def background_request(self):
        """One bounded, explicitly enabled evaluation per pass. No implicit principal."""
        with self.store.lock:
            configs = self.store.db.execute(
                "SELECT project,owner,body FROM resources WHERE kind='decision_settings' AND deleted=0 "
                "AND json_extract(body,'$.background')=1 ORDER BY seq DESC LIMIT 64").fetchall()
            for row in configs:
                settings = json.loads(row["body"])
                if settings["mode"] == "off" or settings["policy_digest"] != digest(self.policy.model_dump()):
                    continue
                principal = self.store.db.execute(
                    "SELECT * FROM principals WHERE id=? AND role='admin'", (row["owner"],)).fetchone()
                if principal is None:
                    continue
                p, project = dict(principal), row["project"]
                for strategy in settings["strategies"]:
                    if strategy in PAIR or strategy not in STRATEGIES:
                        continue
                    for kind in STRATEGIES[strategy][0].split():
                        for item in self.store.list(kind, project, p, 12):
                            if item.get("demo") or (kind == "task" and item.get("status") != "queued"):
                                continue
                            request = EvaluateDecision(strategy=strategy, source=DecisionSource(
                                id=item["id"], kind=kind, revision=item["revision"]))
                            key = digest([project, settings["revision"], request.model_dump()])
                            if self.store.db.execute(
                                    "SELECT 1 FROM commands WHERE principal=? AND operation=? AND key=?",
                                    (p["id"], "decision-reserve:" + project, key)).fetchone():
                                continue
                            try:
                                self.snapshot(p, project, request)
                            except Problem:
                                continue
                            return p, project, request, key

    def scheduled_tick(self):
        if not self.polling.acquire(False):
            return
        try:
            request = self.background_request()
            if request:
                try:
                    self.evaluate(*request)
                except Problem:
                    pass
        finally:
            self.polling.release()

    def prepare_goal(self, p, goal_id, request, key, scheduled=False):
        """Preselect one ready task before the goal transaction, bounded by one deadline."""
        if not request.dispatch or p["role"] != "admin" or len(key or "") > 128:
            return
        if not key and not scheduled:
            return
        try:
            with self.store.lock:
                goal = self.store.get(goal_id, p, "goal")
                project = goal["project_id"]
                self.access(p, project)
                if not scheduled and self.store.db.execute(
                        "SELECT 1 FROM commands WHERE principal=? AND operation=? AND key=?",
                        (p["id"], "goals-tick:" + goal_id, key)).fetchone():
                    return
                if request.expected_epoch not in (None, goal["epoch"]) or goal.get("hold"):
                    return
                if request.coordinator_epoch is not None:
                    self.service.coordinator(p, project, request.coordinator_epoch)
                settings = self.settings(p, project)
                if self.resolve(settings, "agent_routing")[2] != "automatic":
                    return
                _, tasks = self.service.goal_orchestration._plan_view(p, goal)
                task = next((item for item in tasks if item["dependencies_met"] and item["dispatchable"]), None)
                if not task:
                    return
                if scheduled:
                    # Deterministic per-input tick key plus a 30s wall-clock bucket: an unchanged
                    # goal yields the same ticket, so evaluate() replays its decision-reserve
                    # ledger entry instead of calling the provider again.
                    key = digest(["goal-tick", project, goal_id, goal.get("plan_revision"),
                                  goal["revision"], goal.get("epoch"), settings["revision"],
                                  self.policy.model_dump(), task["id"], task["revision"],
                                  int(time.time() // 30)])
                source = DecisionSource(kind="task", id=task["id"], revision=task["revision"])
                evaluation = EvaluateDecision(strategy="agent_routing", source=source)
                ticket = digest(["goal", goal_id, key, request.model_dump()])
            self.evaluate(p, project, evaluation, ticket)
        except Exception:
            # Existing tick code independently enforces all command and dispatch gates.
            return

    def order(self, p, task, candidates):
        """Use a recent exact recommendation only inside existing dispatch gates."""
        if not self.policy.enabled or p["role"] != "admin":
            return candidates
        project = task["project_id"]
        try:
            self.access(p, project)
            rows = self.store.db.execute(
                "SELECT body FROM resources WHERE kind='decision_evaluation' AND project=? AND deleted=0 "
                "AND json_extract(body,'$.strategy')='agent_routing' "
                "AND json_extract(body,'$.source.id')=? ORDER BY seq DESC LIMIT 200",
                (project, task["id"])).fetchall()
        except Exception:
            return candidates
        now = time.time()
        for row in rows:
            try:
                evaluation = json.loads(row["body"])
            except Exception:
                continue
            source = evaluation.get("source")
            if not isinstance(source, dict) or source.get("id") != task["id"]:
                continue
            if evaluation.get("mode") != "automatic" or evaluation.get("status") != "recommended":
                # Newer manual/shadow/advisory decisions never suppress a fresh automatic one.
                continue
            timestamp = evaluation.get("timestamp")
            if not isinstance(timestamp, (int, float)) or not 0 <= now - timestamp < 30:
                return candidates
            try:
                request = EvaluateDecision(strategy="agent_routing", source=source)
                if self.snapshot(p, project, request)[-1] == evaluation.get("snapshot"):
                    recommendation = evaluation.get("recommendation")
                    run_id = recommendation.get("run_id") if isinstance(recommendation, dict) else None
                    if run_id:
                        return sorted(candidates, key=lambda c: c["run_id"] != run_id)
            except Exception:
                pass
            return candidates
        return candidates

    def event_cursor(self, p, project):
        """Seed cursor to the newest retained evaluation sequence (0 when none)."""
        self.access(p, project)
        row = self.store.db.execute(
            "SELECT MAX(seq) AS seq FROM resources WHERE kind='decision_evaluation' "
            "AND project=? AND deleted=0", (project,)).fetchone()
        return row["seq"] if row and row["seq"] is not None else 0

    def events_after(self, p, project, after, limit):
        """Oldest still-unseen visible evaluations after a cursor, in ascending order."""
        self.access(p, project)
        rows = self.store.db.execute(
            "SELECT id, seq FROM resources WHERE kind='decision_evaluation' AND project=? AND deleted=0 "
            "AND seq > ? ORDER BY seq ASC LIMIT ?", (project, after, limit)).fetchall()
        visible = []
        for row in rows:
            try:
                visible.append(self.authorized(p, project, row["id"]))
            except Problem:
                continue
        return visible, (rows[-1]["seq"] if rows else after)


def install(app, service, principal, command, envelope, policy=None, engine=None, **options):
    replace_routes(app, __name__)
    decisions = Decisions(service, engine or Engine(policy or DecisionPolicy()), app)
    service.decisions = decisions
    policy = decisions.policy
    app.state.decision_runner = decisions if policy.enabled and policy.allow_model_calls else None
    if policy.enabled and policy.allow_model_calls:
        warm_embedded(policy)
    base = "/v1/projects/{project_id}"

    @app.get("/v1/decision-engine/status")
    async def status(p=Depends(principal)):
        if p["role"] != "admin":
            raise Problem("administrator_required", 403)
        return envelope({"enabled": policy.enabled and policy.allow_model_calls,
                         "default_profile": policy.default_profile,
                         "profiles": {k: v.model_dump(exclude={"port", "directory"}) for k, v in policy.profiles.items()},
                         "strategies": {k: {"sources": STRATEGIES[k][0].split(), **v.model_dump()}
                                        for k, v in policy.strategies.items() if v.enabled}})

    @app.get(base + "/decision-settings")
    async def settings(project_id: str, p=Depends(principal)):
        decisions.access(p, project_id)
        settings = decisions.settings(p, project_id)
        if service.store.list("example_seed", project_id, p, 1):
            settings = {**settings, "demo_agents": [a["id"] for a in service.store.list("agent", project_id, p)
                                                   if a.get("demo") is True][:2]}
        return envelope(settings)

    @app.put(base + "/decision-settings")
    async def update(project_id: str, body: DecisionSettings, p=Depends(principal),
               idempotency_key: str | None = Header(None)):
        decisions.access(p, project_id)
        result = command(p, "decision-settings:" + project_id, idempotency_key, body,
                         lambda: decisions.configure(p, project_id, body))
        saved = result["data"]
        return {**result, "data": {**saved, "effective": decisions.effective(saved)}}

    @app.post(base + "/decision-settings:test")
    def probe(project_id: str, body: ProfileTest, p=Depends(principal)):
        with service.store.lock:
            decisions.access(p, project_id)
        start = time.monotonic()
        result = decisions.engine.decide(decisions.profile(body.profile), "A red apple",
                                         "What color is the apple?", {"red": "red", "blue": "blue"})
        return envelope({**result, "latency_ms": round((time.monotonic() - start) * 1000)})

    @app.post(base + "/decisions:evaluate")
    def evaluate(project_id: str, body: EvaluateDecision, p=Depends(principal),
                 idempotency_key: str | None = Header(None)):
        row = decisions.evaluate(p, project_id, body, idempotency_key)
        with service.store.lock:
            return envelope(decisions.authorized(p, project_id, row["id"]))

    @app.post(base + "/decisions:recipient")
    def recipient(project_id: str, body: RecipientPreview, p=Depends(principal)):
        with service.store.lock:
            decisions.access(p, project_id)
            settings = decisions.settings(p, project_id)
            _, profile, mode = decisions.resolve(settings, "chat")
            if mode != "advisory":
                raise Problem("advisory_required", 403)
            roster = {f"recipient{i}": item for i, item in enumerate(
                service.store.list("agent", project_id, p, 32))}
            if not roster:
                raise Problem("no_recipients", 409)
        options = {k: (v["display_name"] + " " + (v.get("description") or ""))[:450] for k, v in roster.items()}
        result = decisions.engine.decide(profile, body.text, "Choose the best recipient", options)
        intent_choices = {label: label for label in STRATEGIES["chat"][2].split()}
        try:
            intent_result = decisions.engine.decide(profile, body.text, STRATEGIES["chat"][1], intent_choices)
        except Exception:
            intent_result = {"status": "fallback", "reason": "invalid_or_unavailable"}
        intent = intent_result.pop("choice", None) if intent_result.get("status") == "recommended" else None
        intent_status = {"status": intent_result.get("status"), "reason": intent_result.get("reason")}
        with service.store.lock:
            if settings["revision"] != decisions.settings(p, project_id)["revision"]:
                raise Problem("revision_conflict", 412)
            if result["status"] == "recommended":
                agent = roster[result.pop("choice")]
                decisions.read(p, project_id, DecisionSource(kind="agent", id=agent["id"], revision=agent["revision"]))
                result["agent_id"] = agent["id"]
            result["intent"] = intent
            result["intent_status"] = intent_status
        return envelope(result)

    @app.post(base + "/decisions:priority")
    def priority(project_id: str, body: PriorityPreview, p=Depends(principal)):
        return envelope(decisions.priority_preview(p, project_id, body.limit))

    @app.post(base + "/decisions:duplicates")
    def duplicates(project_id: str, body: CandidateRequest, p=Depends(principal)):
        return envelope(decisions.pair_suggestions(p, project_id, "duplicate", body))

    @app.post(base + "/decisions:conflicts")
    def conflicts(project_id: str, body: CandidateRequest, p=Depends(principal)):
        return envelope(decisions.pair_suggestions(p, project_id, "conflict", body))

    @app.get(base + "/decisions")
    async def listing(project_id: str, before: int | None = None, limit: int = Query(50, ge=1, le=200),
                p=Depends(principal)):
        return envelope(decisions.recent(p, project_id, before=before, limit=limit))

    @app.get(base + "/decisions:metrics")
    async def metrics(project_id: str, p=Depends(principal)):
        rows = decisions.recent(p, project_id)
        latencies = sorted(r["latency_ms"] for r in rows)
        outcomes = [r for r in rows if r.get("actual") and r.get("recommendation")]
        return envelope({"count": len(rows), "statuses": Counter(r["status"] for r in rows),
                         "by_strategy": Counter(r["strategy"] for r in rows),
                         "by_profile": Counter(r["profile"] for r in rows),
                         "observed_assignments": len(outcomes),
                         "matching_assignments": sum(r["actual"]["run_id"] == r["recommendation"]["run_id"]
                                                     for r in outcomes),
                         "p95_ms": latencies[(95 * len(rows) - 1) // 100] if rows else None,
                         "mean_latency_ms": sum(r["latency_ms"] for r in rows) / len(rows) if rows else None})

    @app.get(base + "/decisions:events")
    async def events(project_id: str, after: int | None = None, limit: int = Query(200, ge=1, le=200),
                     p=Depends(principal)):
        if after is None:
            return envelope({"cursor": decisions.event_cursor(p, project_id), "events": []})
        rows, last = decisions.events_after(p, project_id, after, limit)
        return envelope({"cursor": rows[-1]["ingestion_seq"] if rows else last, "events": [
            {"decision_id": r["id"], "strategy": r["strategy"], "status": r["status"], "mode": r["mode"],
             "origin_agent_id": r.get("origin_agent_id"),
             "agent_id": r["recommendation"]["agent_id"] if isinstance(r["recommendation"], dict) else None}
            for r in rows]})

    @app.get(base + "/decisions/{decision_id}")
    async def detail(project_id: str, decision_id: str, p=Depends(principal)):
        decisions.access(p, project_id)
        return envelope(decisions.authorized(p, project_id, decision_id))

    evaluate.hivemind_detached_work = True
    probe.hivemind_detached_work = True
    recipient.hivemind_detached_work = True
    priority.hivemind_detached_work = True
    duplicates.hivemind_detached_work = True
    conflicts.hivemind_detached_work = True
