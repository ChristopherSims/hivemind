"""Governed trigger rules: canonical event -> one allowlisted action.

Opt-in and default off. A rule names one event kind, a strict match filter and one
action from a closed allowlist. A bounded per-project scan fires each
(rule, source resource, revision) at most once, recorded as a canonical
``trigger_firing``. Rules never carry prompts, shell strings, URLs or model calls.

Honest limits: a scan observes the latest revision of each source row whose
``resources.seq`` lies in (cursor, snapshot]; intermediate revisions between ticks
may be skipped. Tick and dry-run are explicit; the background runner only ticks
the projects named in ``TriggerPolicy.project_ids``.
"""
from __future__ import annotations

import json
import time
from dataclasses import dataclass
from typing import Literal

from fastapi import Depends, Header, Query
from pydantic import Field, model_validator

from .models import ID, Model
from .scheduling import scheduling_defaults
from .storage import Problem, digest, now, uid

RULE_KIND = "trigger_rule"
FIRING_KIND = "trigger_firing"
CURSOR_KIND = "trigger_cursor"
WATCHED = {"task.status_changed": "task", "verification.decided": "verification",
           "memory_dispute.created": "memory_dispute"}
MAX_RULES = 64
MAX_CURSOR_SCAN = 100
AGENT_SCAN_LIMIT = 1000


@dataclass(frozen=True)
class TriggerPolicy:
    enabled: bool = False
    operator_principal_id: str | None = None
    project_ids: tuple[str, ...] = ()
    interval_seconds: float = 5.0
    max_rules_per_project: int = MAX_RULES
    max_firings_per_tick: int = 32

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
        if isinstance(self.max_rules_per_project, bool) or \
                not isinstance(self.max_rules_per_project, int) or \
                self.max_rules_per_project < 1 or self.max_rules_per_project > MAX_RULES:
            raise ValueError("max_rules_per_project out of range")
        if isinstance(self.max_firings_per_tick, bool) or \
                not isinstance(self.max_firings_per_tick, int) or \
                self.max_firings_per_tick < 1 or self.max_firings_per_tick > 64:
            raise ValueError("max_firings_per_tick out of range")
        if not (isinstance(self.interval_seconds, (int, float))
                and not isinstance(self.interval_seconds, bool)
                and 0 <= self.interval_seconds <= 300):
            raise ValueError("interval_seconds out of range")
        if len(self.project_ids) > 20 or len(set(self.project_ids)) != len(self.project_ids):
            raise ValueError("project_ids must be at most 20 unique ids")


class RuleMatch(Model):
    task_status: Literal["completed", "failed", "paused"] | None = None
    verification_decision: Literal["verified", "rejected", "needs_corrections"] | None = None
    agent_id: ID | None = None


class TriggerAction(Model):
    type: Literal["create_task", "notify_agent"]
    title: str | None = Field(default=None, min_length=1, max_length=160)
    description: str | None = Field(default=None, min_length=1, max_length=4000)
    playbook_id: ID | None = None
    assigned_agent_id: ID | None = None
    priority: Literal["low", "medium", "high", "urgent"] | None = None
    agent_id: ID | None = None
    message: str | None = Field(default=None, min_length=1, max_length=1000)

    @model_validator(mode="after")
    def shape(self):
        if self.type == "create_task":
            if not self.playbook_id and (not self.title or not self.description):
                raise ValueError("create_task requires title and description or a playbook_id")
            if self.agent_id is not None or self.message is not None:
                raise ValueError("create_task accepts no agent_id or message")
        else:
            if not self.agent_id or not self.message:
                raise ValueError("notify_agent requires agent_id and message")
            if self.title or self.description or self.assigned_agent_id or self.priority \
                    or self.playbook_id:
                raise ValueError("notify_agent accepts agent_id and message only")
        return self


class TriggerRuleCreate(Model):
    title: str = Field(min_length=1, max_length=160)
    event: Literal["task.status_changed", "verification.decided", "memory_dispute.created"]
    match: RuleMatch = Field(default_factory=RuleMatch)
    action: TriggerAction
    enabled: bool = True

    @model_validator(mode="after")
    def coherent(self):
        if not self.title.strip():
            raise ValueError("title cannot be blank")
        if self.event == "task.status_changed":
            if self.match.task_status is None or self.match.verification_decision is not None:
                raise ValueError("task.status_changed requires match.task_status only")
        elif self.event == "verification.decided":
            if self.match.verification_decision is None or self.match.task_status is not None:
                raise ValueError("verification.decided requires match.verification_decision only")
        elif self.match.task_status is not None or self.match.verification_decision is not None \
                or self.match.agent_id is not None:
            raise ValueError("memory_dispute.created accepts no match filters")
        return self


class TriggerRuleUpdate(Model):
    expected_revision: int = Field(ge=1)
    title: str | None = Field(default=None, min_length=1, max_length=160)
    enabled: bool | None = None
    action: TriggerAction | None = None


class TriggerTick(Model):
    limit: int = Field(default=8, ge=1, le=64)


def _live_agents(store, principal, project_id):
    """Bounded live-agent query; same shape as timers._live_agents."""
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind='agent' AND project=? AND deleted=0 "
        "ORDER BY seq LIMIT ?", (project_id, AGENT_SCAN_LIMIT)).fetchall()
    agents = []
    for row in rows:
        if not store.visible(row, principal):
            continue
        body = json.loads(row["body"])
        if body.get("id"):
            agents.append(body)
    agents.sort(key=lambda agent: ((agent.get("display_name") or ""), agent["id"]))
    return agents


def _live_agent(store, principal, project_id, agent_id):
    for agent in _live_agents(store, principal, project_id):
        if agent["id"] == agent_id:
            return agent
    return None


def _cursor_id(project_id):
    return "trigger_cursor_" + project_id


def _rule_body(rule):
    return {key: value for key, value in rule.items()
            if key not in ("revision", "updated_at", "ingestion_seq")}


class TriggerRules:
    def __init__(self, service, policy: TriggerPolicy):
        self.service = service
        self.store = service.store
        self.policy = policy

    def _require_enabled(self):
        if not self.policy.enabled:
            raise Problem("trigger_rules_disabled", 409)

    def _operator(self, principal, project_id):
        self.service.project_access(principal, project_id)
        if principal["role"] not in ("admin", "human") and \
                principal["id"] != self.policy.operator_principal_id:
            raise Problem("operator_required", 403)

    def _view(self, rule):
        view = dict(rule)
        view.pop("owner_principal_id", None)
        return view

    def _approved_playbook(self, principal, project_id, playbook_id):
        """Resolve an approved playbook in this project, or raise playbook_unavailable."""
        try:
            row = self.store.raw(playbook_id, "playbook")
        except Problem:
            raise Problem("playbook_unavailable", 422) from None
        if not self.store.visible(row, principal):
            raise Problem("playbook_unavailable", 422)
        try:
            book = json.loads(row["body"])
        except (TypeError, ValueError):
            raise Problem("playbook_unavailable", 422) from None
        if not isinstance(book, dict) or book.get("id") != playbook_id \
                or book.get("project_id") != project_id or book.get("status") != "approved":
            raise Problem("playbook_unavailable", 422)
        if not isinstance(book.get("title"), str) or not book["title"].strip() \
                or not isinstance(book.get("instructions"), str) \
                or not book["instructions"].strip():
            raise Problem("playbook_unavailable", 422)
        checks = [item for item in (book.get("acceptance_checks") or [])
                  if isinstance(item, str) and item.strip()]
        capabilities = [item for item in (book.get("required_capabilities") or [])
                        if isinstance(item, str) and item.strip()]
        return {"id": book["id"], "revision": row["revision"], "title": book["title"],
                "instructions": book["instructions"], "acceptance_checks": checks,
                "required_capabilities": capabilities}

    def _validate_action(self, principal, project_id, action):
        if action.type == "create_task":
            if action.assigned_agent_id:
                if _live_agent(self.store, principal, project_id, action.assigned_agent_id) is None:
                    raise Problem("agent_unavailable", 422)
            if action.playbook_id:
                self._approved_playbook(principal, project_id, action.playbook_id)
        if action.type == "notify_agent":
            if _live_agent(self.store, principal, project_id, action.agent_id) is None:
                raise Problem("agent_unavailable", 422)

    def list(self, principal, project_id):
        self.service.project_access(principal, project_id)
        if not self.policy.enabled:
            return {"enabled": False, "rules": []}
        rules = self.store.list(RULE_KIND, project_id, principal, 200)
        return {"enabled": True, "rules": [self._view(rule) for rule in rules]}

    def create(self, principal, project_id, body: TriggerRuleCreate):
        self.service.project_access(principal, project_id)
        self._require_enabled()
        self._operator(principal, project_id)
        count = self.store.db.execute(
            "SELECT count(*) FROM resources WHERE kind=? AND project=? AND deleted=0",
            (RULE_KIND, project_id)).fetchone()[0]
        if count >= self.policy.max_rules_per_project:
            raise Problem("trigger_rule_limit", 422)
        self._validate_action(principal, project_id, body.action)
        saved = self.service.create(principal, RULE_KIND, {
            "id": uid(RULE_KIND), "project_id": project_id, "title": body.title.strip(),
            "event": body.event, "match": body.match.model_dump(exclude_none=True),
            "action": body.action.model_dump(exclude_none=True), "enabled": body.enabled,
            "owner_principal_id": principal["id"],
            "created_seq": self.store.project(project_id)["seq"],
        })
        return self._view(saved)

    def update(self, principal, rule_id, body: TriggerRuleUpdate):
        rule = self.store.get(rule_id, principal, RULE_KIND)
        project_id = rule["project_id"]
        self._require_enabled()
        self._operator(principal, project_id)
        if body.title is not None:
            if not body.title.strip():
                raise Problem("invalid_request", 422)
            rule["title"] = body.title.strip()
        if body.enabled is not None:
            rule["enabled"] = body.enabled
        if body.action is not None:
            self._validate_action(principal, project_id, body.action)
            rule["action"] = body.action.model_dump(exclude_none=True)
        owner = self.store.raw(rule_id)["owner"]
        saved = self.store.save(RULE_KIND, project_id, owner, _rule_body(rule),
                                expected=body.expected_revision)
        return self._view(saved)

    def delete(self, principal, rule_id, expected_revision):
        rule = self.store.get(rule_id, principal, RULE_KIND)
        project_id = rule["project_id"]
        self._require_enabled()
        self._operator(principal, project_id)
        row = self.store.raw(rule_id)
        if principal["role"] != "admin" and row["owner"] != principal["id"]:
            raise Problem("forbidden", 403)
        self.store.delete(rule_id, principal, expected_revision)
        return {"rule_id": rule_id, "deleted": True}

    def _matches(self, rule, body):
        match = rule.get("match") or {}
        event = rule["event"]
        if event == "task.status_changed":
            if body.get("status") != match.get("task_status"):
                return False
            if match.get("agent_id") and \
                    (body.get("scheduling") or {}).get("assigned_agent_id") != match["agent_id"]:
                return False
            return True
        if event == "verification.decided":
            if body.get("status") != match.get("verification_decision"):
                return False
            if match.get("agent_id") and body.get("agent_id") != match["agent_id"]:
                return False
            return True
        return event == "memory_dispute.created"

    def _apply(self, principal, project_id, rule, action, source_kind, row, firing_id):
        outcome, result_id, error_code = "applied", None, None
        try:
            if action["type"] == "create_task":
                agent_id = action.get("assigned_agent_id")
                if agent_id and _live_agent(self.store, principal, project_id, agent_id) is None:
                    raise Problem("agent_unavailable", 422)
                title = action.get("title")
                description = action.get("description")
                capabilities = []
                pinned = None
                if action.get("playbook_id"):
                    book = self._approved_playbook(principal, project_id, action["playbook_id"])
                    title = title or book["title"]
                    description = description or book["instructions"]
                    if book["acceptance_checks"]:
                        description += "\n\n## Acceptance checks\n" + "\n".join(
                            f"- {item}" for item in book["acceptance_checks"])
                    capabilities = list(book["required_capabilities"])
                    pinned = {"playbook_id": book["id"], "revision": book["revision"],
                              "title": book["title"]}
                body = {
                    "id": uid("task"), "project_id": project_id,
                    "title": (title or "")[:512], "description": (description or "")[:65536],
                    "scope_ids": [], "required_capabilities": capabilities, "status": "queued",
                    "scheduling": {**scheduling_defaults(), "assigned_agent_id": agent_id},
                    "priority": action.get("priority") or "medium",
                    "trigger": {"rule_id": rule["id"], "firing_id": firing_id,
                                "source_kind": source_kind, "source_id": row["id"],
                                "source_revision": row["revision"]},
                }
                if pinned:
                    body["playbook"] = pinned
                task = self.service.create(principal, "task", body)
                result_id = task["id"]
            else:
                if _live_agent(self.store, principal, project_id, action["agent_id"]) is None:
                    raise Problem("agent_unavailable", 422)
                notice = self.service.create(principal, "notification", {
                    "project_id": project_id, "recipient_agent_id": action["agent_id"],
                    "type": "trigger_notice", "subject_id": row["id"],
                    "subject_kind": source_kind, "subject_revision": row["revision"],
                    "state": "available", "message": action["message"],
                    "expires_at": time.time() + 86400,
                }, private=action["agent_id"])
                result_id = notice["id"]
        except Problem as error:
            outcome = "skipped" if error.code == "agent_unavailable" else "failed"
            error_code = error.code
        firing = {
            "id": firing_id, "project_id": project_id, "rule_id": rule["id"],
            "event": rule["event"], "source_kind": source_kind, "source_id": row["id"],
            "source_revision": row["revision"], "trigger_seq": row["seq"],
            "action": action["type"], "outcome": outcome, "result_id": result_id,
            "error_code": error_code, "fired_at": now(),
        }
        self.store.save(FIRING_KIND, project_id, principal["id"], firing,
                        private=row["private_agent"], history=False, index=False)
        return {"rule_id": rule["id"], "firing_id": firing_id, "outcome": outcome,
                "result_id": result_id, "source_kind": source_kind, "source_id": row["id"],
                "source_revision": row["revision"], "action": action["type"]}

    def scan(self, principal, project_id, *, apply: bool, limit: int = 8):
        self.service.project_access(principal, project_id)
        self._require_enabled()
        self._operator(principal, project_id)
        rules = [rule for rule in self.store.list(RULE_KIND, project_id, principal, 200)
                 if rule.get("enabled")]
        rules.sort(key=lambda item: item["id"])
        cursor_row = None
        try:
            cursor_row = self.store.raw(_cursor_id(project_id))
        except Problem:
            cursor_row = None
        cursors = dict((json.loads(cursor_row["body"]).get("cursors") or {}) if cursor_row else {})
        snapshot_seq = self.store.project(project_id)["seq"]
        fired, planned, duplicates, truncated = [], [], 0, False
        changed = False
        budget = min(limit, self.policy.max_firings_per_tick)
        for rule in rules:
            kind = WATCHED[rule["event"]]
            start = cursors.get(rule["id"], rule.get("created_seq", snapshot_seq))
            rows = self.store.db.execute(
                "SELECT * FROM resources WHERE project=? AND kind=? "
                "AND deleted=0 AND seq>? AND seq<=? ORDER BY seq LIMIT ?",
                (project_id, kind, start, snapshot_seq, MAX_CURSOR_SCAN)).fetchall()
            scanned_to = start
            exhausted = False
            for row in rows:
                if not self.store.visible(row, principal):
                    scanned_to = max(scanned_to, row["seq"])
                    continue
                body = json.loads(row["body"])
                if self._matches(rule, body):
                    firing_id = digest(["trigger-firing", rule["id"], kind, row["id"], row["revision"]])
                    exists = True
                    try:
                        self.store.raw(firing_id)
                    except Problem:
                        exists = False
                    if exists:
                        duplicates += 1
                    elif not apply:
                        ready = True
                        action = rule["action"]
                        try:
                            self._validate_action(principal, project_id,
                                                  TriggerAction.model_validate(action))
                        except Problem:
                            ready = False
                        planned.append({
                            "rule_id": rule["id"], "title": rule["title"],
                            "action": action["type"], "source_kind": kind,
                            "source_id": row["id"], "source_revision": row["revision"],
                            "would_fire": ready,
                            **({} if ready else {"skip_reason": "target_unavailable"}),
                        })
                    elif len(fired) >= budget:
                        truncated = True
                        exhausted = True
                        break
                    else:
                        fired.append(self._apply(principal, project_id, rule, rule["action"],
                                                 kind, row, firing_id))
                scanned_to = max(scanned_to, row["seq"])
            if apply and scanned_to != start:
                cursors[rule["id"]] = scanned_to
                changed = True
            if exhausted:
                break
        if apply and changed:
            body = {"id": _cursor_id(project_id), "project_id": project_id, "cursors": cursors}
            if cursor_row:
                existing = json.loads(cursor_row["body"])
                self.store.save(CURSOR_KIND, project_id, cursor_row["owner"],
                                {**existing, **body}, expected=cursor_row["revision"],
                                history=False, index=False)
            else:
                self.store.save(CURSOR_KIND, project_id, principal["id"], body,
                                history=False, index=False)
        return {"project_id": project_id, "as_of_seq": snapshot_seq, "evaluated": len(rules),
                "fired": fired, "planned": planned, "duplicates": duplicates,
                "truncated": truncated}

    def tick(self, principal, project_id, body: TriggerTick):
        return self.scan(principal, project_id, apply=True, limit=body.limit)

    def _source_visible(self, principal, firing):
        source_kind = firing.get("source_kind")
        source_id = firing.get("source_id")
        if not isinstance(source_id, str):
            return False
        try:
            row = self.store.raw(source_id)
        except Problem:
            return False
        if row["kind"] != source_kind:
            return False
        return self.store.visible(row, principal)

    def firings(self, principal, project_id, limit=50):
        self.service.project_access(principal, project_id)
        bound = max(1, min(int(limit), 200))
        rows = self.store.list(FIRING_KIND, project_id, principal, 1000)
        visible = [item for item in rows if self._source_visible(principal, item)]
        return {"firings": visible[:bound]}

    def firing(self, principal, firing_id):
        firing = self.store.get(firing_id, principal, FIRING_KIND)
        if not self._source_visible(principal, firing):
            raise Problem("not_found", 404)
        return firing


class TriggerRunner:
    """Background runner: ticks only policy.project_ids under a freshly loaded operator."""

    def __init__(self, service, policy: TriggerPolicy):
        self.service = service
        self.store = service.store
        self.policy = policy
        self.domain = TriggerRules(service, policy)
        self._next = 0.0
        self.last_report = None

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
            with self.store.lock:
                row = self.store.db.execute(
                    "SELECT * FROM principals WHERE id=?",
                    (self.policy.operator_principal_id,)).fetchone()
            if row is None:
                raise Problem("configured_operator_unavailable", 403)
            principal = dict(row)
            body = TriggerTick(limit=8)
            try:
                report = self.service.mutate(
                    principal, "trigger-tick:" + project, uid("trigger_tick"),
                    {"project_id": project, **body.model_dump()},
                    lambda project=project, principal=principal, body=body:
                        self.domain.tick(principal, project, body))
            except Problem as error:
                reports.append({"project_id": project, "error": error.code,
                                "status": error.status})
                continue
            reports.append(report)
        self.last_report = reports
        return reports


def install(app, service, principal, command, envelope, *, policy=None, **options):
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    policy = policy or TriggerPolicy()
    domain = TriggerRules(service, policy)
    app.state.trigger_rules = TriggerRunner(service, policy)

    @app.get("/v1/projects/{project_id}/trigger-rules")
    def trigger_rule_list(project_id: str, p=Depends(principal)):
        return envelope(domain.list(p, project_id))

    @app.post("/v1/projects/{project_id}/trigger-rules")
    async def trigger_rule_create(project_id: str, body: TriggerRuleCreate, p=Depends(principal),
                                  idempotency_key: str | None = Header(None)):
        return command(p, "trigger-rule-create:" + project_id, idempotency_key, body,
                       lambda: domain.create(p, project_id, body))

    @app.patch("/v1/trigger-rules/{rule_id}")
    async def trigger_rule_update(rule_id: str, body: TriggerRuleUpdate, p=Depends(principal),
                                  idempotency_key: str | None = Header(None)):
        return command(p, "trigger-rule-update:" + rule_id, idempotency_key, body,
                       lambda: domain.update(p, rule_id, body))

    @app.delete("/v1/trigger-rules/{rule_id}")
    async def trigger_rule_delete(rule_id: str, expected_revision: int = Query(..., ge=1),
                                  p=Depends(principal), idempotency_key: str | None = Header(None)):
        return command(p, "trigger-rule-delete:" + rule_id, idempotency_key,
                       {"expected_revision": expected_revision},
                       lambda: domain.delete(p, rule_id, expected_revision))

    @app.post("/v1/projects/{project_id}/trigger-rules:tick")
    async def trigger_tick(project_id: str, body: TriggerTick, p=Depends(principal),
                           idempotency_key: str | None = Header(None)):
        return command(p, "trigger-tick:" + project_id, idempotency_key, body,
                       lambda: domain.tick(p, project_id, body))

    @app.post("/v1/projects/{project_id}/trigger-rules:dry-run")
    def trigger_dry_run(project_id: str, p=Depends(principal)):
        return envelope(domain.scan(p, project_id, apply=False))

    @app.get("/v1/projects/{project_id}/trigger-firings")
    def trigger_firings(project_id: str, limit: int = Query(50), p=Depends(principal)):
        return envelope(domain.firings(p, project_id, limit))

    @app.get("/v1/trigger-firings/{firing_id}")
    def trigger_firing_get(firing_id: str, p=Depends(principal)):
        return envelope(domain.firing(p, firing_id))

    return {"endpoints": ["POST /v1/projects/{project_id}/trigger-rules"]}
