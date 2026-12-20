"""Floor supervisor: bounded ticks that dispatch assigned queued work, escalate overdue
tracked conversations, and optionally queue standup reminders.

Opt-in and default off. It adds no runtime: dispatch is canonical
``Scheduling.dispatch_exact`` (claims, budgets, routing, controls and execution fences
all still decide), escalation is ``Conversations.escalate``, and reminders are ordinary
queued tasks. It never starts runs, never impersonates an agent, and never retries a
refused dispatch inside the same tick.

Honest limits: only tasks with ``status == "queued"`` and an explicit
``scheduling.assigned_agent_id`` are dispatch candidates; unassigned backlog stays
pull-only. Conversation escalation and standup reminders require an admin operator
because ``Conversations.escalate`` represents the request's sender; with any other
operator those steps record ``forbidden`` in ``skipped`` and never raise.
"""
from __future__ import annotations

import json
import time
from dataclasses import dataclass

from fastapi import Depends, Header
from pydantic import Field

from .models import Model
from .scheduling import Scheduling, TaskDispatch, scheduling_defaults
from .storage import Problem, uid

MAX_DISPATCH = 64
AGENT_SCAN_LIMIT = 1000


@dataclass(frozen=True)
class SupervisorPolicy:
    enabled: bool = False
    operator_principal_id: str | None = None
    project_ids: tuple[str, ...] = ()
    interval_seconds: float = 10.0
    dispatch_limit: int = 8
    escalate_conversations: bool = True
    standup_reminders: bool = False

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
        if isinstance(self.dispatch_limit, bool) or \
                not isinstance(self.dispatch_limit, int) or \
                not 1 <= self.dispatch_limit <= MAX_DISPATCH:
            raise ValueError("dispatch_limit out of range")
        if not (isinstance(self.interval_seconds, (int, float))
                and not isinstance(self.interval_seconds, bool)
                and 0 <= self.interval_seconds <= 300):
            raise ValueError("interval_seconds out of range")
        if not isinstance(self.escalate_conversations, bool):
            raise ValueError("escalate_conversations must be a boolean")
        if not isinstance(self.standup_reminders, bool):
            raise ValueError("standup_reminders must be a boolean")
        if len(self.project_ids) > 20 or len(set(self.project_ids)) != len(self.project_ids):
            raise ValueError("project_ids must be at most 20 unique ids")


class SupervisorTick(Model):
    dispatch_limit: int | None = Field(default=None, ge=1, le=MAX_DISPATCH)
    conversations_limit: int = Field(default=8, ge=1, le=32)
    standup_limit: int = Field(default=50, ge=1, le=100)


def _live_agents(store, principal, project_id):
    """Bounded live-agent query; same shape as timers._live_agents (do not import private helpers)."""
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind='agent' AND project=? AND deleted=0 "
        "ORDER BY seq LIMIT ?", (project_id, AGENT_SCAN_LIMIT)).fetchall()
    agents = []
    for row in rows:
        if not store.visible(row, principal):
            continue
        body = json.loads(row["body"])
        if not body.get("id") or body.get("demo_ephemeral"):
            continue
        if body.get("status") in ("deleted", "inactive", "terminated"):
            continue
        agents.append(body)
    agents.sort(key=lambda agent: ((agent.get("display_name") or ""), agent["id"]))
    return agents


class FloorSupervisor:
    def __init__(self, service, policy: SupervisorPolicy):
        self.service = service
        self.store = service.store
        self.policy = policy

    def _require_enabled(self):
        if not self.policy.enabled:
            raise Problem("supervisor_disabled", 409)

    def _is_operator(self, principal):
        return principal["role"] in ("admin", "human") or \
            principal["id"] == self.policy.operator_principal_id

    def _operator(self, principal, project_id):
        self.service.project_access(principal, project_id)
        if not self._is_operator(principal):
            raise Problem("operator_required", 403)

    def status(self, principal, project_id, runner=None):
        self.service.project_access(principal, project_id)
        last_report = None
        if self._is_operator(principal) and project_id in self.policy.project_ids:
            reports = getattr(runner, "last_report", None) or []
            last_report = next((item for item in reports
                                if isinstance(item, dict)
                                and item.get("project_id") == project_id), None)
        return {"enabled": self.policy.enabled, "project_id": project_id,
                "dispatch_limit": self.policy.dispatch_limit,
                "escalate_conversations": self.policy.escalate_conversations,
                "standup_reminders": self.policy.standup_reminders,
                "last_report": last_report}

    def _live_runs(self, principal, project_id):
        agents = {agent["id"]: agent for agent in _live_agents(self.store, principal, project_id)}
        runs = []
        for run in self.store.list("run", project_id, principal, 500):
            if run["status"] not in ("running", "idle") or run.get("task_id"):
                continue
            if run["agent_id"] not in agents:
                continue
            try:
                self.service.represent(principal, run["agent_id"])
            except Problem:
                continue
            runs.append(run)
        return sorted(runs, key=lambda item: (str(item.get("created_at")), item["id"]))

    def _dispatch(self, principal, project_id, limit):
        scheduling = Scheduling(self.service)
        runs = self._live_runs(principal, project_id)
        used, dispatched, skipped = set(), [], []
        tasks = [task for task in self.store.list("task", project_id, principal, 1000)
                 if task.get("status") == "queued"
                 and (task.get("scheduling") or {}).get("assigned_agent_id")]
        tasks.sort(key=lambda item: (str(item.get("created_at")), item["id"]))
        for task in tasks:
            if len(dispatched) >= limit:
                break
            assigned = task["scheduling"]["assigned_agent_id"]
            run = next((item for item in runs
                        if item["agent_id"] == assigned and item["id"] not in used), None)
            if run is None:
                skipped.append({"task_id": task["id"], "reason": "no_live_run"})
                continue
            try:
                result = scheduling.dispatch_exact(
                    principal, project_id,
                    TaskDispatch(agent_id=assigned, run_id=run["id"]), task["id"])
            except Problem as error:
                skipped.append({"task_id": task["id"], "reason": error.code})
                continue
            if result.get("task"):
                used.add(run["id"])
                dispatched.append({
                    "task_id": task["id"], "run_id": run["id"], "agent_id": assigned,
                    "execution_id": (result["task"].get("execution") or {}).get("id")})
            elif result.get("conflict"):
                skipped.append({"task_id": task["id"], "reason": "claim_conflict"})
            elif result.get("deferral"):
                skipped.append({"task_id": task["id"], "reason": "deferred"})
            else:
                skipped.append({"task_id": task["id"], "reason": "not_dispatched"})
        return dispatched, skipped

    def _escalate(self, principal, project_id, limit):
        from .conversations import ConversationEscalation, Conversations
        conversations = Conversations(self.service)
        escalated, skipped = [], []
        moment = time.time()
        for workflow in self.store.list("conversation_request", project_id, principal, 200):
            if len(escalated) >= limit:
                break
            if workflow.get("state") != "open" or workflow.get("escalation_id"):
                continue
            deadline = workflow.get("response_deadline")
            if deadline is None or moment < float(deadline):
                continue
            try:
                result = conversations.escalate(
                    principal, workflow["id"], ConversationEscalation(
                        expected_revision=workflow["revision"],
                        reason="Response deadline passed"))
                escalated.append({"request_id": workflow["id"],
                                  "escalation_id": result.get("escalation_id")})
            except Problem as error:
                skipped.append({"request_id": workflow["id"], "reason": error.code})
        return escalated, skipped

    def _standups(self, principal, project_id, limit):
        from .standup import (SETTINGS_KIND, SETTINGS_PREFIX, UPDATE_KIND, current_period,
                              default_settings)
        try:
            settings = self.store.get(SETTINGS_PREFIX + project_id, principal, SETTINGS_KIND)
        except Problem:
            settings = default_settings(project_id)
        if not settings.get("enabled", True):
            return []
        period_start = current_period(settings)["start"]
        briefs = {item.get("agent_id") for item in self.store.list(UPDATE_KIND, project_id,
                                                                   principal, 500)
                  if item.get("period_start") == period_start and item.get("agent_id")}
        reminded = {(item.get("supervisor") or {}).get("agent_id")
                    for item in self.store.list("task", project_id, principal, 1000)
                    if (item.get("supervisor") or {}).get("period_start") == period_start}
        candidates = [agent for agent in _live_agents(self.store, principal, project_id)
                      if not agent.get("demo") and not agent.get("demo_ephemeral")
                      and agent.get("status") not in ("deleted", "inactive", "terminated")
                      and agent["id"] not in briefs and agent["id"] not in reminded]
        created = []
        for agent in candidates[:limit]:
            task = self.service.create(principal, "task", {
                "id": uid("task"), "project_id": project_id, "title": "Post your standup brief",
                "description": ("Write your standup brief in markdown (Done, Next, Blockers) and "
                                "post it with POST /v1/agents/<agent id>/standups."),
                "scope_ids": [], "required_capabilities": [], "status": "queued",
                "scheduling": {**scheduling_defaults(), "assigned_agent_id": agent["id"]},
                "supervisor": {"agent_id": agent["id"], "period_start": period_start},
            })
            created.append({"task_id": task["id"], "agent_id": agent["id"]})
        return created

    def tick(self, principal, project_id, request: SupervisorTick, runner=None):
        self.service.project_access(principal, project_id)
        self._require_enabled()
        self._operator(principal, project_id)
        limit = request.dispatch_limit or self.policy.dispatch_limit
        dispatched, skipped = self._dispatch(principal, project_id, min(limit, MAX_DISPATCH))
        escalated, conversation_skipped = ([], [])
        if self.policy.escalate_conversations:
            escalated, conversation_skipped = self._escalate(
                principal, project_id, request.conversations_limit)
        standups = []
        if self.policy.standup_reminders:
            standups = self._standups(principal, project_id, request.standup_limit)
        return {"project_id": project_id, "dispatched": dispatched, "skipped": skipped,
                "escalated": escalated, "conversation_skipped": conversation_skipped,
                "standups": standups}


class FloorSupervisorRunner:
    """Background runner: ticks only policy.project_ids under a freshly loaded operator."""

    def __init__(self, service, policy: SupervisorPolicy):
        self.service = service
        self.store = service.store
        self.policy = policy
        self.domain = FloorSupervisor(service, policy)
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
            body = SupervisorTick()
            try:
                report = self.service.mutate(
                    principal, "supervisor-tick:" + project, uid("supervisor_tick"),
                    {"project_id": project, **body.model_dump()},
                    lambda project=project, principal=principal, body=body:
                        self.domain.tick(principal, project, body, runner=self))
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


def install(app, service, principal, command, envelope, *, policy=None, **options):
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    policy = policy or SupervisorPolicy()
    domain = FloorSupervisor(service, policy)
    runner = FloorSupervisorRunner(service, policy)
    app.state.floor_supervisor = runner

    @app.get("/v1/projects/{project_id}/supervisor")
    def supervisor_status(project_id: str, p=Depends(principal)):
        return envelope(domain.status(p, project_id, runner))

    @app.post("/v1/projects/{project_id}/supervisor:tick")
    async def supervisor_tick(project_id: str, body: SupervisorTick, p=Depends(principal),
                              idempotency_key: str | None = Header(None)):
        return command(p, "supervisor-tick:" + project_id, idempotency_key, body,
                       lambda: domain.tick(p, project_id, body, runner))

    return {"endpoints": ["GET /v1/projects/{project_id}/supervisor",
                          "POST /v1/projects/{project_id}/supervisor:tick"]}
