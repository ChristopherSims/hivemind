"""Operator relation command capability.

Records one association edge between two existing, caller-visible project
resources. The edge is an annotation only: it never edits, verifies, reorders
or reschedules either resource, and the response text never grants authority.

Route
-----
- ``POST /v1/projects/{project_id}/relations`` -- record a RELATED_TO or
  DUPLICATE_OF edge between two revision-pinned refs; idempotent by
  ``Idempotency-Key`` and by the deterministic relation id.

Allowed resource kinds are ``task``, ``taskboard_task``, ``memory``,
``artifact``, ``board_post`` and ``goal``. Only operators (admin or human
principals with project access) may record relations; agents and observers are
refused with 403.
"""
from __future__ import annotations

import json
from typing import Literal

from fastapi import Depends, Header
from pydantic import Field

from .models import ID, Model
from .storage import Problem, digest

ALLOWED_KINDS = frozenset(("task", "taskboard_task", "memory", "artifact", "board_post", "goal"))
RELATION_KINDS = ("RELATED_TO", "DUPLICATE_OF")
NOTE = "Association only. Records remain independent and unchanged."


class RelationRef(Model):
    """One revision-pinned endpoint of a relation."""
    kind: ID
    id: ID
    revision: int = Field(ge=1, strict=True)


class RelationCreate(Model):
    """Record an association between two existing project resources."""
    kind: Literal["RELATED_TO", "DUPLICATE_OF"]
    source: RelationRef
    target: RelationRef


def relation_id(project_id, source, target, kind):
    """Deterministic identity for one edge, independent of the idempotency key."""
    return digest(["relation", project_id, source.kind, source.id, target.kind, target.id, kind])


def _resolve(store, principal, project_id, ref):
    """Load one ref row and require it to be a live, visible, matching revision."""
    try:
        row = store.raw(ref.id)
    except Problem:
        raise Problem("not_found", 404) from None
    if row["project"] != project_id or row["deleted"] != 0 or row["kind"] != ref.kind:
        raise Problem("not_found", 404)
    if not store.visible(row, principal):
        raise Problem("not_found", 404)
    if row["revision"] != ref.revision:
        raise Problem("revision_conflict", 412)
    if row["kind"] == "memory" and not store.valid_memory(json.loads(row["body"]), principal):
        raise Problem("not_found", 404)
    return row


def check_relation(store, principal, project_id, body, *, require_edge=True):
    """Validate both refs without mutating; optionally require the edge to still exist."""
    if body.source.kind not in ALLOWED_KINDS or body.target.kind not in ALLOWED_KINDS:
        raise Problem("invalid_relation", 422)
    if body.source.id == body.target.id:
        raise Problem("invalid_relation", 422)
    if body.kind == "DUPLICATE_OF" and body.source.kind != body.target.kind:
        raise Problem("invalid_relation", 422)
    _resolve(store, principal, project_id, body.source)
    _resolve(store, principal, project_id, body.target)
    identity = relation_id(project_id, body.source, body.target, body.kind)
    existing = store.db.execute(
        "SELECT 1 FROM relations WHERE project=? AND source=? AND target=? AND kind=?",
        (project_id, body.source.id, body.target.id, body.kind)).fetchone()
    if require_edge and existing is None:
        raise Problem("not_found", 404)
    return identity, existing is not None


def create_relation(store, principal, project_id, body):
    """Validate both refs, then record the edge once without touching either resource."""
    identity, existing = check_relation(store, principal, project_id, body, require_edge=False)
    created = not existing
    if created:
        store.relate(project_id, body.source.id, body.target.id, body.kind)
    return {
        "id": identity,
        "project_id": project_id,
        "kind": body.kind,
        "source": {"kind": body.source.kind, "id": body.source.id, "revision": body.source.revision},
        "target": {"kind": body.target.kind, "id": body.target.id, "revision": body.target.revision},
        "created": created,
        "note": NOTE,
    }


def install(app, service, principal, command, envelope, **options):
    """Register the operator relation command route and mark the capability available."""
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    store = service.store
    app.state.relations = {"available": True}

    @app.post("/v1/projects/{project_id}/relations")
    async def relation_create(project_id: str, body: RelationCreate, p=Depends(principal),
                              idempotency_key: str | None = Header(None)):
        """Record an association edge between two visible project resources; idempotent by Idempotency-Key.

        Operator-only (admin or human with project access); agents and observers are refused.
        Both refs must be live, same-project, matching-kind, visible rows at the given revision.
        The edge is an annotation: neither resource is edited, verified or rescheduled.
        """
        def create():
            service.project_access(p, project_id)
            if p["role"] not in ("admin", "human"):
                raise Problem("forbidden", 403)
            return create_relation(store, p, project_id, body)
        return command(p, "relation:" + project_id, idempotency_key, body, create)

    return {"endpoints": ["POST /v1/projects/{project_id}/relations"],
            "models": [RelationCreate, RelationRef]}
