"""Reusable task playbooks: approved templates applied to canonical tasks.

Opt-in and default off. A playbook is a draft until an operator approves it; applying an
approved playbook creates an ordinary queued task pinned to the playbook id and revision.
Suggestions are deterministic token-overlap ranking with no model calls. Proposal from a
verification creates a draft only and never approves itself.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from fastapi import Depends, Header, Query
from pydantic import Field, ValidationError, field_validator, model_validator

from .models import ID, Model
from .scheduling import scheduling_defaults
from .storage import Problem, digest, uid

KIND = "playbook"
STATUSES = ("draft", "approved", "archived")
MAX_CHECKS = 16
MAX_CHECK_LENGTH = 512
MAX_CAPABILITIES = 32
MAX_QUERY_TOKENS = 64
MAX_SUGGESTIONS = 5
_TOKEN = re.compile(r"[a-z0-9]{3,}")
_STOPWORDS = frozenset((
    "the", "and", "for", "with", "that", "this", "from", "into", "are", "was", "were",
    "has", "have", "had", "not", "but", "you", "your", "can", "will", "all", "any",
    "its", "our", "out", "use", "how", "when", "then", "than", "them", "they", "there",
    "here", "what", "which", "who", "why", "also", "over", "under", "after", "before",
    "during", "about", "above", "below", "between", "through", "while", "where", "been",
    "being", "does", "did", "doing", "done", "each", "more", "most", "some", "such",
    "only", "own", "same", "too", "very", "just", "should", "could", "would", "must",
    "may", "might", "shall", "need",
))


@dataclass(frozen=True)
class PlaybookPolicy:
    enabled: bool = False

    def __post_init__(self):
        if not isinstance(self.enabled, bool):
            raise ValueError("enabled must be a boolean")


class PlaybookFields(Model):
    title: str = Field(min_length=1, max_length=160)
    summary: str | None = Field(default=None, max_length=2000)
    instructions: str = Field(min_length=1, max_length=8000)
    acceptance_checks: list[str] = Field(default_factory=list, max_length=MAX_CHECKS)
    required_capabilities: list[str] = Field(default_factory=list, max_length=MAX_CAPABILITIES)
    suggested_runtime: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def bounded(self):
        if not self.title.strip() or not self.instructions.strip():
            raise ValueError("title and instructions cannot be blank")
        for item in self.acceptance_checks:
            if not item.strip() or len(item) > MAX_CHECK_LENGTH:
                raise ValueError("acceptance checks are 1..512 characters")
        if len(set(self.required_capabilities)) != len(self.required_capabilities):
            raise ValueError("required_capabilities must be unique")
        return self


class PlaybookCreate(PlaybookFields):
    pass


class PlaybookUpdate(Model):
    expected_revision: int = Field(ge=1)
    title: str | None = Field(default=None, min_length=1, max_length=160)
    summary: str | None = Field(default=None, max_length=2000)
    instructions: str | None = Field(default=None, min_length=1, max_length=8000)
    acceptance_checks: list[str] | None = Field(default=None, max_length=MAX_CHECKS)
    required_capabilities: list[str] | None = Field(default=None, max_length=MAX_CAPABILITIES)
    suggested_runtime: str | None = Field(default=None, max_length=64)


class PlaybookRevision(Model):
    expected_revision: int = Field(ge=1)


class PlaybookApply(Model):
    expected_revision: int = Field(ge=1)
    title: str | None = Field(default=None, min_length=1, max_length=512)
    assigned_agent_id: ID | None = None

    @field_validator("title")
    @classmethod
    def title_not_blank(cls, value):
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("title cannot be blank")
        return stripped


def _tokens(text):
    return set(_TOKEN.findall((text or "").lower()))


def _clean_text(value):
    return value if isinstance(value, str) else ""


def _proposal_inputs(project_id, task, verification):
    """Validate and normalize propose_from_verification inputs, or return None.

    Total over malformed input: every shape check rejects rather than raising.
    """
    if not isinstance(project_id, str) or not project_id:
        return None
    if not isinstance(task, dict) or not isinstance(verification, dict):
        return None
    if task.get("project_id") != project_id or verification.get("project_id") != project_id:
        return None
    task_id = task.get("id")
    if not isinstance(task_id, str) or not task_id.strip():
        return None
    task_title = task.get("title")
    if not isinstance(task_title, str) or not task_title.strip():
        return None
    revision = task.get("revision")
    if type(revision) is not int or revision < 1:
        return None
    description = task.get("description")
    if description is not None and not isinstance(description, str):
        return None
    verification_id = verification.get("id")
    if verification_id is not None and not isinstance(verification_id, str):
        return None
    title = task_title.strip()[:160]
    instructions = (description or "").strip() or f"Complete the task again: {title}."
    raw_checks = verification.get("checks")
    if raw_checks is None:
        raw_checks = []
    if not isinstance(raw_checks, list):
        return None
    checks, seen_checks = [], set()
    for check in raw_checks:
        if not isinstance(check, dict) or check.get("ok") is not True:
            continue
        name = check.get("name")
        if not isinstance(name, str) or not name.strip() or len(name) > MAX_CHECK_LENGTH:
            continue
        if name in seen_checks:
            continue
        seen_checks.add(name)
        checks.append(name)
        if len(checks) >= MAX_CHECKS:
            break
    raw_capabilities = task.get("required_capabilities")
    if raw_capabilities is None:
        raw_capabilities = []
    if not isinstance(raw_capabilities, list) or \
            any(not isinstance(name, str) for name in raw_capabilities):
        return None
    capabilities, seen_capabilities = [], set()
    for name in raw_capabilities:
        if not name.strip() or name in seen_capabilities:
            continue
        seen_capabilities.add(name)
        capabilities.append(name)
        if len(capabilities) >= MAX_CAPABILITIES:
            break
    return (task_id, revision, title, instructions, verification_id, checks, capabilities)


def _live_agent(store, principal, project_id, agent_id):
    try:
        agent = store.get(agent_id, principal, "agent")
    except Problem:
        return None
    if agent.get("project_id") not in (None, project_id) or agent.get("demo_ephemeral") \
            or agent.get("status") in ("deleted", "inactive", "terminated"):
        return None
    return agent


class Playbooks:
    def __init__(self, service, policy: PlaybookPolicy):
        self.service = service
        self.store = service.store
        self.policy = policy

    def _require_enabled(self):
        if not self.policy.enabled:
            raise Problem("playbooks_disabled", 409)

    def _operator(self, principal, project_id):
        self.service.project_access(principal, project_id)
        if principal["role"] not in ("admin", "human"):
            raise Problem("forbidden", 403)

    def _view(self, playbook):
        view = dict(playbook)
        view.pop("owner_principal_id", None)
        return view

    def list(self, principal, project_id, status=None):
        self.service.project_access(principal, project_id)
        if not self.policy.enabled:
            return {"enabled": False, "playbooks": []}
        items = [self._view(item) for item in self.store.list(KIND, project_id, principal, 200)]
        if status is not None:
            items = [item for item in items if item["status"] == status]
        return {"enabled": True, "playbooks": items}

    def get(self, principal, playbook_id):
        book = self.store.get(playbook_id, principal, KIND)
        self._require_enabled()
        return self._view(book)

    def create(self, principal, project_id, body: PlaybookCreate):
        self.service.project_access(principal, project_id)
        self._require_enabled()
        self._operator(principal, project_id)
        saved = self.service.create(principal, KIND, {
            "id": uid(KIND), "project_id": project_id, **body.model_dump(exclude_none=True),
            "status": "draft", "owner_principal_id": principal["id"],
        })
        return self._view(saved)

    def update(self, principal, playbook_id, body: PlaybookUpdate):
        book = self.store.get(playbook_id, principal, KIND)
        project_id = book["project_id"]
        self._require_enabled()
        self._operator(principal, project_id)
        if book["status"] == "archived":
            raise Problem("playbook_archived", 409)
        for field in ("title", "summary", "instructions", "acceptance_checks",
                      "required_capabilities", "suggested_runtime"):
            value = getattr(body, field)
            if value is not None:
                if field in ("title", "instructions") and not value.strip():
                    raise Problem("invalid_request", 422)
                book[field] = value
        candidate = {key: book.get(key) for key in PlaybookFields.model_fields}
        for key in ("acceptance_checks", "required_capabilities"):
            if candidate.get(key) is None:
                candidate[key] = []
        try:
            PlaybookFields.model_validate(candidate)
        except ValidationError as error:
            raise Problem("invalid_request", 422) from error
        book["status"] = "draft"
        owner = self.store.raw(playbook_id)["owner"]
        clean = {key: value for key, value in book.items()
                 if key not in ("revision", "updated_at", "ingestion_seq")}
        saved = self.store.save(KIND, project_id, owner, clean, expected=body.expected_revision)
        return self._view(saved)

    def set_status(self, principal, playbook_id, body: PlaybookRevision, status):
        book = self.store.get(playbook_id, principal, KIND)
        self._require_enabled()
        self._operator(principal, book["project_id"])
        if book["status"] == "archived" and status != "archived":
            raise Problem("playbook_archived", 409)
        book["status"] = status
        owner = self.store.raw(playbook_id)["owner"]
        clean = {key: value for key, value in book.items()
                 if key not in ("revision", "updated_at", "ingestion_seq")}
        saved = self.store.save(KIND, book["project_id"], owner, clean,
                                expected=body.expected_revision)
        return self._view(saved)

    def approve(self, principal, playbook_id, body):
        return self.set_status(principal, playbook_id, body, "approved")

    def archive(self, principal, playbook_id, body):
        return self.set_status(principal, playbook_id, body, "archived")

    def apply(self, principal, playbook_id, body: PlaybookApply):
        book = self.store.get(playbook_id, principal, KIND)
        project_id = book["project_id"]
        self._require_enabled()
        self._operator(principal, project_id)
        if book["revision"] != body.expected_revision:
            raise Problem("revision_conflict", 412)
        if book["status"] != "approved":
            raise Problem("playbook_not_approved", 409)
        if body.assigned_agent_id and _live_agent(self.store, principal, project_id,
                                                  body.assigned_agent_id) is None:
            raise Problem("agent_unavailable", 422)
        description = book["instructions"]
        checks = book.get("acceptance_checks") or []
        if checks:
            description += "\n\n## Acceptance checks\n" + "\n".join(
                f"- {item}" for item in checks)
        task = self.service.create(principal, "task", {
            "id": uid("task"), "project_id": project_id,
            "title": (body.title or book["title"])[:512], "description": description[:65536],
            "scope_ids": [], "required_capabilities": list(book.get("required_capabilities") or []),
            "status": "queued",
            "scheduling": {**scheduling_defaults(), "assigned_agent_id": body.assigned_agent_id},
            "playbook": {"playbook_id": book["id"], "revision": book["revision"],
                         "title": book["title"]},
        })
        return task

    def delete(self, principal, playbook_id, expected_revision):
        book = self.store.get(playbook_id, principal, KIND)
        self._require_enabled()
        self._operator(principal, book["project_id"])
        self.store.delete(playbook_id, principal, expected_revision)
        return {"playbook_id": playbook_id, "deleted": True}

    def suggest(self, principal, project_id, query):
        self.service.project_access(principal, project_id)
        if not self.policy.enabled:
            return {"enabled": False, "suggestions": []}
        wanted = sorted(_tokens(query) - _STOPWORDS)[:MAX_QUERY_TOKENS]
        if not wanted:
            return {"enabled": True, "suggestions": []}
        wanted_set = set(wanted)
        ranked = []
        for book in self.store.list(KIND, project_id, principal, 200):
            if book.get("status") != "approved":
                continue
            haystack = _tokens(" ".join(filter(None, (
                book.get("title"), book.get("summary"), book.get("instructions")))))
            score = len(wanted_set & haystack)
            if score:
                ranked.append((-score, book["id"], self._view(book)))
        ranked.sort(key=lambda item: (item[0], item[1]))
        return {"enabled": True, "suggestions": [item[2] for item in ranked[:MAX_SUGGESTIONS]]}

    def propose_from_verification(self, principal, project_id, task, verification):
        """Create at most one deterministic draft playbook from verified task work."""
        try:
            prepared = _proposal_inputs(project_id, task, verification)
        except Exception:
            return None
        if prepared is None:
            return None
        task_id, revision, title, instructions, verification_id, checks, capabilities = prepared
        identity = digest(["playbook-proposal", task_id, revision])
        row = self.store.db.execute(
            "SELECT deleted FROM resources WHERE id=?", (identity,)).fetchone()
        if row is not None:
            return None if row["deleted"] else identity
        try:
            self.service.create(principal, KIND, {
                "id": identity, "project_id": project_id, "title": title,
                "summary": f"Proposed from verified task {task_id}.",
                "instructions": instructions[:8000], "acceptance_checks": checks,
                "required_capabilities": capabilities, "suggested_runtime": None,
                "status": "draft", "owner_principal_id": principal["id"],
                "proposal": {"task_id": task_id, "task_revision": revision,
                             "verification_id": verification_id},
            })
        except Problem as error:
            if error.code == "resource_deleted":
                return None
            raise
        return identity


def install(app, service, principal, command, envelope, *, policy=None, **options):
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    policy = policy or PlaybookPolicy()
    domain = Playbooks(service, policy)
    app.state.playbooks = domain

    @app.get("/v1/projects/{project_id}/playbooks")
    def playbook_list(project_id: str, status: Literal["draft", "approved", "archived"] | None = None,
                      p=Depends(principal)):
        return envelope(domain.list(p, project_id, status))

    @app.get("/v1/projects/{project_id}/playbooks:suggest")
    def playbook_suggest(project_id: str, q: str = Query(..., max_length=500), p=Depends(principal)):
        return envelope(domain.suggest(p, project_id, q))

    @app.post("/v1/projects/{project_id}/playbooks")
    async def playbook_create(project_id: str, body: PlaybookCreate, p=Depends(principal),
                              idempotency_key: str | None = Header(None)):
        return command(p, "playbook-create:" + project_id, idempotency_key, body,
                       lambda: domain.create(p, project_id, body))

    @app.get("/v1/playbooks/{playbook_id}")
    def playbook_get(playbook_id: str, p=Depends(principal)):
        return envelope(domain.get(p, playbook_id))

    @app.patch("/v1/playbooks/{playbook_id}")
    async def playbook_update(playbook_id: str, body: PlaybookUpdate, p=Depends(principal),
                              idempotency_key: str | None = Header(None)):
        return command(p, "playbook-update:" + playbook_id, idempotency_key, body,
                       lambda: domain.update(p, playbook_id, body))

    @app.post("/v1/playbooks/{playbook_id}:approve")
    async def playbook_approve(playbook_id: str, body: PlaybookRevision, p=Depends(principal),
                               idempotency_key: str | None = Header(None)):
        return command(p, "playbook-approve:" + playbook_id, idempotency_key, body,
                       lambda: domain.approve(p, playbook_id, body))

    @app.post("/v1/playbooks/{playbook_id}:archive")
    async def playbook_archive(playbook_id: str, body: PlaybookRevision, p=Depends(principal),
                               idempotency_key: str | None = Header(None)):
        return command(p, "playbook-archive:" + playbook_id, idempotency_key, body,
                       lambda: domain.archive(p, playbook_id, body))

    @app.post("/v1/playbooks/{playbook_id}:apply")
    async def playbook_apply(playbook_id: str, body: PlaybookApply, p=Depends(principal),
                             idempotency_key: str | None = Header(None)):
        return command(p, "playbook-apply:" + playbook_id, idempotency_key, body,
                       lambda: domain.apply(p, playbook_id, body))

    @app.delete("/v1/playbooks/{playbook_id}")
    async def playbook_delete(playbook_id: str, expected_revision: int = Query(..., ge=1),
                              p=Depends(principal), idempotency_key: str | None = Header(None)):
        return command(p, "playbook-delete:" + playbook_id, idempotency_key,
                       {"expected_revision": expected_revision},
                       lambda: domain.delete(p, playbook_id, expected_revision))

    return {"endpoints": ["POST /v1/projects/{project_id}/playbooks"]}
