"""Post-task reflection: decided verifications become proposed agent memories.

Opt-in and default off. No model calls. A deterministic tick reads decided verification
rows, writes at most one proposed, agent-private memory per verification revision (the
task is pinned as evidence) and, for verified work, optionally asks an injected
playbook_propose hook for one draft playbook. Humans still review and verify; reflection
never verifies a task, verifies a memory, or approves a playbook.
"""
from __future__ import annotations

import json
import time
from dataclasses import dataclass

from fastapi import Depends, Header, Query
from pydantic import Field

from . import models as m
from .models import Model
from .storage import Problem, digest, now, uid

RECORD_KIND = "reflection_record"
DECIDED = ("verified", "needs_corrections", "rejected")
MAX_TEXT = 4000
MAX_SCAN = 200
MAX_CHECKS_RENDERED = 16
MAX_CORRECTION_ITEMS = 16


@dataclass(frozen=True)
class ReflectionPolicy:
    enabled: bool = False
    operator_principal_id: str | None = None
    project_ids: tuple[str, ...] = ()
    interval_seconds: float = 30.0
    max_proposals_per_tick: int = 8
    playbooks: bool = True

    def __post_init__(self):
        if not isinstance(self.enabled, bool):
            raise ValueError("enabled must be a boolean")
        if self.operator_principal_id is not None and (
                not isinstance(self.operator_principal_id, str)
                or not self.operator_principal_id
                or len(self.operator_principal_id) > 128):
            raise ValueError("operator_principal_id must be a non-empty string or None")
        if not isinstance(self.project_ids, tuple) or any(
                not isinstance(entry, str) or not entry for entry in self.project_ids):
            raise ValueError("project_ids must be a tuple of non-empty strings")
        if isinstance(self.max_proposals_per_tick, bool) or \
                not isinstance(self.max_proposals_per_tick, int) or \
                not 1 <= self.max_proposals_per_tick <= 64:
            raise ValueError("max_proposals_per_tick out of range")
        if not (isinstance(self.interval_seconds, (int, float))
                and not isinstance(self.interval_seconds, bool)
                and 0 <= self.interval_seconds <= 3600):
            raise ValueError("interval_seconds out of range")
        if not isinstance(self.playbooks, bool):
            raise ValueError("playbooks must be a boolean")
        if len(self.project_ids) > 20 or len(set(self.project_ids)) != len(self.project_ids):
            raise ValueError("project_ids must be at most 20 unique ids")


class ReflectionTick(Model):
    limit: int | None = Field(default=None, ge=1, le=64)


def _producer_agent(verification):
    value = verification.get("agent_id")
    if isinstance(value, str) and value.strip():
        return value
    return None


def _clean(value, limit):
    if not isinstance(value, str):
        return ""
    return value.strip()[:limit]


def _bounded_bytes(text, limit=MAX_TEXT):
    raw = text.encode("utf-8")
    if len(raw) <= limit:
        return text
    return raw[:limit].decode("utf-8", "ignore")


def reflection_text(task, verification, correction_items=()):
    """Deterministic bounded evidence text; total over malformed field types."""
    task = task if isinstance(task, dict) else {}
    verification = verification if isinstance(verification, dict) else {}
    title = _clean(task.get("title"), 512) or "Untitled task"
    status = _clean(verification.get("status"), 64) or "unknown"
    lines = [f"Task: {title}"[:512], f"Outcome: {status}"]
    review = verification.get("review")
    if isinstance(review, dict):
        reason = _clean(review.get("reason"), 1024)
        if reason:
            lines.append(f"Review reason: {reason}"[:1024])
    reported = verification.get("reported")
    summary = _clean(reported.get("summary"), 1024) if isinstance(reported, dict) else ""
    if not summary:
        summary = _clean(verification.get("summary"), 1024)
    if summary:
        lines.append(f"Producer summary: {summary}"[:1024])
    checks = verification.get("checks")
    if isinstance(checks, list):
        rendered = []
        for item in checks:
            if len(rendered) >= MAX_CHECKS_RENDERED:
                break
            if not isinstance(item, dict):
                continue
            name = _clean(item.get("name"), 128)
            ok = item.get("ok")
            if not name or type(ok) is not bool:
                continue
            rendered.append(f"{name}={'pass' if ok else 'fail'}")
        if rendered:
            lines.append("Trusted checks: " + ", ".join(rendered)[:512])
    corrections = verification.get("corrections")
    open_ids = corrections.get("open_ids") if isinstance(corrections, dict) else None
    open_ids = [entry for entry in open_ids
                if isinstance(entry, str) and entry] if isinstance(open_ids, list) else []
    raw_items = correction_items if isinstance(correction_items, (list, tuple)) else ()
    items = [item.strip()[:1024] for item in raw_items
             if isinstance(item, str) and item.strip()][:MAX_CORRECTION_ITEMS]
    if items:
        lines.append("Corrections requested: " + "; ".join(items)[:1024])
    elif open_ids:
        lines.append(f"Corrections requested: {len(open_ids)}")
    execution = task.get("execution")
    checkpoint = execution.get("checkpoint") if isinstance(execution, dict) else None
    if isinstance(checkpoint, dict):
        checkpoint_summary = _clean(checkpoint.get("summary"), 1024)
        if checkpoint_summary:
            lines.append(f"Checkpoint: {checkpoint_summary}"[:1024])
        report = checkpoint.get("report")
        if isinstance(report, dict):
            for label, key in (("Risks", "risks"), ("Blockers", "blockers")):
                values = report.get(key)
                if not isinstance(values, list):
                    continue
                cleaned = [item.strip()[:1024] for item in values
                           if isinstance(item, str) and item.strip()][:16]
                if cleaned:
                    lines.append(f"{label}: " + "; ".join(cleaned)[:1024])
    return _bounded_bytes("\n".join(lines))


class Reflection:
    def __init__(self, service, policy: ReflectionPolicy, playbook_propose=None):
        self.service = service
        self.store = service.store
        self.policy = policy
        self.playbook_propose = playbook_propose

    def _require_enabled(self):
        if not self.policy.enabled:
            raise Problem("reflection_disabled", 409)

    def _operator(self, principal, project_id):
        self.service.project_access(principal, project_id)
        role = principal.get("role")
        if role not in ("admin", "human") and \
                principal.get("id") != self.policy.operator_principal_id:
            raise Problem("operator_required", 403)
        if role != "admin":
            raise Problem("operator_must_be_admin", 403)

    def records(self, principal, project_id, limit=50):
        self.service.project_access(principal, project_id)
        if not self.policy.enabled:
            return {"enabled": False, "records": []}
        bounded = max(1, min(int(limit), 200))
        return {"enabled": True,
                "playbook_proposals": self.policy.playbooks and callable(self.playbook_propose),
                "records": self.store.list(RECORD_KIND, project_id, principal, bounded)}

    def _record_exists(self, record_id):
        row = self.store.db.execute(
            "SELECT 1 FROM resources WHERE id=?", (record_id,)).fetchone()
        return row is not None

    def _correction_items(self, principal, project_id, verification):
        corrections = verification.get("corrections")
        if not isinstance(corrections, dict):
            return []
        open_ids = corrections.get("open_ids")
        if not isinstance(open_ids, list):
            return []
        items = []
        for correction_id in open_ids[:MAX_CORRECTION_ITEMS]:
            if not isinstance(correction_id, str) or not correction_id:
                continue
            try:
                correction = self.store.get(correction_id, principal, "correction")
            except Problem:
                continue
            if correction.get("project_id") != project_id:
                continue
            entries = correction.get("items")
            if isinstance(entries, list):
                for entry in entries[:MAX_CORRECTION_ITEMS]:
                    if isinstance(entry, str) and entry.strip():
                        items.append(entry.strip()[:1024])
            if len(items) >= MAX_CORRECTION_ITEMS:
                break
        return items[:MAX_CORRECTION_ITEMS]

    def _create_memory(self, principal, project_id, producer, task, verification, text):
        task_title = _clean(task.get("title"), 512) or "task"
        request = m.MemoryCreate(
            project_id=project_id, scope_kind="agent", scope_owner_id=producer,
            title=("Lesson: " + task_title)[:512],
            content=m.Content(media_type="text/plain", text=text),
            evidence_refs=[m.Ref(kind="task", id=task["id"], revision=task["revision"])],
            labels=["reflection"])
        return self.service.memory(principal, request, extraction={
            "method": "reflection-v1", "agent_id": producer,
            "verification_id": verification["id"],
            "source_revision": verification["revision"]})

    def tick(self, principal, project_id, body: ReflectionTick):
        self.service.project_access(principal, project_id)
        self._require_enabled()
        self._operator(principal, project_id)
        limit = body.limit or self.policy.max_proposals_per_tick
        created, skipped = [], []
        for verification in self.store.list("verification", project_id, principal, MAX_SCAN):
            if len(created) >= limit:
                break
            if not isinstance(verification, dict):
                skipped.append({"verification_id": None, "reason": "malformed_verification"})
                continue
            if verification.get("status") not in DECIDED:
                continue
            verification_id = verification.get("id")
            revision = verification.get("revision")
            if (not isinstance(verification_id, str) or not verification_id
                    or type(revision) is not int or revision < 1):
                skipped.append({
                    "verification_id": verification_id if isinstance(verification_id, str)
                    else None, "reason": "malformed_verification"})
                continue
            record_id = digest(["reflection", verification_id, revision])
            if self._record_exists(record_id):
                continue
            producer = _producer_agent(verification)
            if not producer:
                skipped.append({"verification_id": verification_id, "reason": "no_producer"})
                continue
            try:
                producer_agent = self.store.get(producer, principal, "agent")
            except Problem:
                producer_agent = None
            if producer_agent is None or producer_agent.get("project_id") != project_id:
                skipped.append({"verification_id": verification_id, "reason": "no_producer"})
                continue
            task_id = verification.get("task_id")
            if not isinstance(task_id, str) or not task_id:
                skipped.append({"verification_id": verification_id, "reason": "task_unavailable"})
                continue
            try:
                task = self.store.get(task_id, principal, "task")
            except Problem:
                skipped.append({"verification_id": verification_id, "reason": "task_unavailable"})
                continue
            if task.get("project_id") != project_id:
                skipped.append({"verification_id": verification_id, "reason": "task_unavailable"})
                continue
            correction_items = self._correction_items(principal, project_id, verification)
            text = reflection_text(task, verification, correction_items=correction_items)
            try:
                memory = self._create_memory(
                    principal, project_id, producer, task, verification, text)
            except Problem as error:
                skipped.append({"verification_id": verification_id, "reason": error.code})
                continue
            playbook_id = None
            if self.policy.playbooks and verification["status"] == "verified" \
                    and callable(self.playbook_propose):
                proposed = self.playbook_propose(principal, project_id, task, verification)
                if isinstance(proposed, str) and proposed:
                    playbook_id = proposed
            record = {
                "id": record_id, "project_id": project_id,
                "verification_id": verification_id,
                "verification_revision": revision,
                "task_id": task["id"], "producer_agent_id": producer,
                "decision": verification["status"], "memory_id": memory["id"],
                "playbook_id": playbook_id, "text_sha256": digest(text), "created_at": now(),
            }
            self.store.save(RECORD_KIND, project_id, principal["id"], record,
                            history=False, index=False)
            created.append({"verification_id": verification_id, "memory_id": memory["id"],
                            "playbook_id": playbook_id, "record_id": record_id})
        return {"project_id": project_id, "created": created, "skipped": skipped}


class ReflectionRunner:
    """Background runner: ticks only policy.project_ids under a freshly loaded operator."""

    def __init__(self, service, policy: ReflectionPolicy, playbook_propose=None):
        self.service = service
        self.store = service.store
        self.policy = policy
        self.domain = Reflection(service, policy, playbook_propose)
        self._next = 0.0
        self.last_report = None

    def _operator_principal(self):
        with self.store.lock:
            row = self.store.db.execute(
                "SELECT * FROM principals WHERE id=?",
                (self.policy.operator_principal_id,)).fetchone()
            if row is None:
                raise Problem("configured_operator_unavailable", 403)
            if row["agent"]:
                agent_row = self.store.db.execute(
                    "SELECT body FROM resources WHERE id=? AND kind='agent' AND deleted=0",
                    (row["agent"],)).fetchone()
                if agent_row is None:
                    raise Problem("configured_operator_unavailable", 403)
                try:
                    agent_body = json.loads(agent_row["body"])
                except (TypeError, ValueError):
                    raise Problem("configured_operator_unavailable", 403) from None
                if not isinstance(agent_body, dict) or agent_body.get("status") in (
                        "deleted", "inactive", "terminated"):
                    raise Problem("configured_operator_unavailable", 403)
            return dict(row)

    def scheduled_tick(self):
        if not self.policy.enabled:
            return None
        if not self.policy.operator_principal_id or not self.policy.project_ids:
            raise Problem("configured_operator_unavailable", 403)
        moment = time.monotonic()
        if moment < self._next:
            return None
        self._next = moment + self.policy.interval_seconds
        reports = []
        for project in self.policy.project_ids:
            principal = self._operator_principal()
            body = ReflectionTick(limit=self.policy.max_proposals_per_tick)
            try:
                report = self.service.mutate(
                    principal, "reflection-tick:" + project, uid("reflection_tick"),
                    {"project_id": project, **body.model_dump()},
                    lambda project=project, principal=principal, body=body:
                        self.domain.tick(principal, project, body))
            except Problem as error:
                reports.append({"project_id": project, "error": error.code,
                                "status": error.status})
                continue
            except Exception as error:
                reports.append({"project_id": project, "error": type(error).__name__})
                continue
            reports.append(report)
        self.last_report = reports
        return reports


def install(app, service, principal, command, envelope, *, policy=None,
            playbook_propose=None, **options):
    # playbook_propose is a Python installation option only; JSON configuration never
    # wires callables into this module.
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    policy = policy or ReflectionPolicy()
    # Routes and the background runner share one domain object so a hook bound later
    # (capabilities._wire_reflection_playbooks) reaches both the tick route and the runner.
    runner = ReflectionRunner(service, policy, playbook_propose)
    domain = runner.domain
    app.state.reflection = runner

    @app.get("/v1/projects/{project_id}/reflections")
    def reflection_list(project_id: str, limit: int = Query(50, ge=1, le=200),
                        p=Depends(principal)):
        return envelope(domain.records(p, project_id, limit))

    @app.post("/v1/projects/{project_id}/reflections:tick")
    async def reflection_tick(project_id: str, body: ReflectionTick, p=Depends(principal),
                              idempotency_key: str | None = Header(None)):
        return command(p, "reflection-tick:" + project_id, idempotency_key, body,
                       lambda: domain.tick(p, project_id, body))

    return {"endpoints": ["GET /v1/projects/{project_id}/reflections",
                          "POST /v1/projects/{project_id}/reflections:tick"]}
