"""Intake triage: untrusted project text -> operator-reviewed task draft -> canonical task.

Opt-in and default off. Drafts are deterministic extraction only (no model calls) and
write nothing. create-task requires an explicit body and a matching current source
revision, pins the source in the task's ``intake`` block, and goes through the shared
command/idempotency seam. Nothing is ever created automatically from chat or standups.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from fastapi import Depends, Header
from pydantic import Field

from .models import ID, Model
from .scheduling import scheduling_defaults
from .storage import Problem, uid

SOURCE_KINDS = ("board_post", "standup_update", "taskboard_task")


@dataclass(frozen=True)
class IntakePolicy:
    enabled: bool = False

    def __post_init__(self):
        if not isinstance(self.enabled, bool):
            raise ValueError("enabled must be a boolean")


class IntakeSource(Model):
    kind: Literal["board_post", "standup_update", "taskboard_task"]
    id: ID
    revision: int = Field(ge=1)


class IntakeDraftRequest(Model):
    source: IntakeSource


class IntakeCreate(Model):
    source: IntakeSource
    expected_source_revision: int = Field(ge=1)
    title: str = Field(min_length=1, max_length=512)
    description: str = Field(default="", max_length=65536)
    priority: Literal["low", "medium", "high", "urgent"] = "medium"
    scope_ids: list[ID] = Field(default_factory=list, max_length=32)
    required_capabilities: list[str] = Field(default_factory=list, max_length=32)
    assigned_agent_id: ID | None = None


def _content_text(content):
    text = (content or {}).get("text")
    if text:
        return text
    parts = []
    for segment in (content or {}).get("segments") or []:
        if segment.get("kind") == "text":
            parts.append(segment.get("text") or "")
        elif segment.get("kind") == "agent_mention":
            parts.append("@" + (segment.get("agent_id") or ""))
    return " ".join(part for part in parts if part).strip()


def _live_agent(store, principal, project_id, agent_id):
    try:
        agent = store.get(agent_id, principal, "agent")
    except Problem:
        return None
    if agent.get("project_id") not in (None, project_id) or agent.get("demo_ephemeral") \
            or agent.get("status") in ("deleted", "inactive", "terminated"):
        return None
    return agent


class Intake:
    def __init__(self, service, policy: IntakePolicy):
        self.service = service
        self.store = service.store
        self.policy = policy

    def _require_enabled(self):
        if not self.policy.enabled:
            raise Problem("intake_disabled", 409)

    def _operator(self, principal, project_id):
        self.service.project_access(principal, project_id)
        if principal["role"] not in ("admin", "human"):
            raise Problem("forbidden", 403)

    def _source(self, principal, project_id, source):
        try:
            row = self.store.raw(source.id)
        except Problem:
            raise Problem("not_found", 404) from None
        if row["project"] != project_id or row["deleted"] != 0 or row["kind"] != source.kind:
            raise Problem("not_found", 404)
        if not self.store.visible(row, principal):
            raise Problem("not_found", 404)
        if row["revision"] != source.revision:
            raise Problem("stale_source", 409)
        return self.store.get(source.id, principal, source.kind)

    def _text(self, kind, body):
        if kind == "board_post":
            return _content_text(body.get("content"))
        if kind == "standup_update":
            return (body.get("markdown") or "").strip()
        title = (body.get("title") or "").strip()
        description = (body.get("description") or "").strip()
        return "\n\n".join(part for part in (title, description) if part)

    def draft(self, principal, project_id, request: IntakeDraftRequest):
        self.service.project_access(principal, project_id)
        self._require_enabled()
        self._operator(principal, project_id)
        body = self._source(principal, project_id, request.source)
        text = self._text(request.source.kind, body)
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        title = (lines[0].lstrip("#-*> ").strip() if lines else "")[:120] or "Untitled intake"
        return {"source": {"kind": request.source.kind, "id": request.source.id,
                           "revision": request.source.revision},
                "draft": {"title": title, "description": text[:4000],
                          "suggested_priority": "medium", "required_capabilities": [],
                          "note": "Draft only. No task was created."}}

    def create_task(self, principal, project_id, body: IntakeCreate):
        self.service.project_access(principal, project_id)
        self._require_enabled()
        self._operator(principal, project_id)
        self._source(principal, project_id, body.source)
        if body.source.revision != body.expected_source_revision:
            raise Problem("stale_source", 409)
        if not body.title.strip():
            raise Problem("invalid_request", 422)
        for scope_id in body.scope_ids:
            self.service.reference(principal, project_id, scope_id, "scope")
        if body.assigned_agent_id and _live_agent(
                self.store, principal, project_id, body.assigned_agent_id) is None:
            raise Problem("agent_unavailable", 422)
        return self.service.create(principal, "task", {
            "id": uid("task"), "project_id": project_id, "title": body.title.strip(),
            "description": body.description, "priority": body.priority,
            "scope_ids": list(body.scope_ids),
            "required_capabilities": list(body.required_capabilities), "status": "queued",
            "scheduling": {**scheduling_defaults(), "assigned_agent_id": body.assigned_agent_id},
            "intake": {"source_kind": body.source.kind, "source_id": body.source.id,
                       "source_revision": body.source.revision},
        })


def install(app, service, principal, command, envelope, *, policy=None, **options):
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    policy = policy or IntakePolicy()
    domain = Intake(service, policy)

    @app.post("/v1/projects/{project_id}/intake:draft")
    def intake_draft(project_id: str, body: IntakeDraftRequest, p=Depends(principal)):
        return envelope(domain.draft(p, project_id, body))

    @app.post("/v1/projects/{project_id}/intake:create-task")
    async def intake_create(project_id: str, body: IntakeCreate, p=Depends(principal),
                            idempotency_key: str | None = Header(None)):
        return command(p, "intake-create-task:" + project_id, idempotency_key, body,
                       lambda: domain.create_task(p, project_id, body))

    return {"endpoints": ["POST /v1/projects/{project_id}/intake:create-task"]}
