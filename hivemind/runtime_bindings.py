"""Strict runtime binding contract for interactive harnesses and managed runtimes.

A binding names either an interactive harness (canonicalized through the harness
registry) or an explicitly configured managed runtime factory. Terminal run
transitions release active bindings through ``release_binding``; the read route
is registered by ``install`` with no import-time FastAPI or store side effects.
"""
from collections.abc import Mapping
import json
import time

from fastapi import Depends, Header, Query

from .agent_activity import last_seen_at
from .harness.registry import canonical_harness_id, harness_ids
from .models import RunRelease, RuntimeBinding
from .runtime_registry import RUNTIME_FACTORIES
from .storage import Problem, now, uid

INTERACTIVE = frozenset(harness_ids())
MANAGED = frozenset(RUNTIME_FACTORIES)
TERMINAL_RUN = {"completed", "failed", "cancelled"}

DEFAULT_BINDINGS_LIMIT = 32
MAX_BINDINGS_LIMIT = 100
MAX_BINDINGS_SCAN = 1000


def validate_runtime_binding(binding):
    """Validate and normalize a runtime binding or binding mapping."""
    if isinstance(binding, RuntimeBinding):
        model = binding
    elif isinstance(binding, Mapping):
        model = RuntimeBinding.model_validate(dict(binding))
    else:
        raise ValueError("Runtime binding must be a RuntimeBinding or mapping")
    if model.mode == "interactive":
        runtime = canonical_harness_id(model.runtime)
        if runtime not in INTERACTIVE:
            raise ValueError("Unknown interactive runtime binding")
        if runtime == model.runtime:
            return model
        return model.model_copy(update={"runtime": runtime})
    if model.mode == "managed":
        if model.runtime not in MANAGED:
            raise ValueError("Unknown managed runtime binding")
        return model
    raise ValueError("Unknown runtime binding mode")


def binding_runtime_ids():
    """Return sorted unique runtime ids accepted by interactive or managed bindings."""
    return sorted(INTERACTIVE | MANAGED)


def active_writer_run_id(store, project_id, agent_id, limit=200):
    """Return an active managed writer run id for this agent, or None.

    Bounded lookup over the project/agent run slice. Legacy unbound runs and
    terminal runs never count as active writers.
    """
    row = store.db.execute(
        "SELECT id FROM resources WHERE project=? AND kind='run' AND deleted=0"
        " AND json_extract(body,'$.agent_id')=?"
        " AND json_extract(body,'$.runtime_binding.role')='writer'"
        " AND json_extract(body,'$.runtime_binding.state')='active'"
        " AND json_extract(body,'$.status') NOT IN ('completed','failed','cancelled')"
        " ORDER BY seq DESC LIMIT ?",
        (project_id, agent_id, max(1, min(int(limit), 1000))),
    ).fetchone()
    return row["id"] if row else None


def release_binding(run):
    """Mark a run's active runtime binding released in place and return the run.

    Missing, already released, or superseded bindings are left untouched; every
    other binding field is preserved.
    """
    if not isinstance(run, dict):
        return run
    binding = run.get("runtime_binding")
    if not isinstance(binding, dict) or binding.get("state") != "active":
        return run
    binding["state"] = "released"
    binding["released_at"] = now()
    return run


def release_run(service, principal, run_id, request):
    """Operator-only release of a run binding inside the command transaction.

    Requires a paused, terminal or heartbeat-stale run and rejects while an
    active Nexus lease belongs to the run or agent. Claims and task checkpoints
    are never modified here; callers release claims explicitly.
    """
    if principal["role"] not in ("admin", "human"):
        raise Problem("operator_required", 403)
    store = service.store
    row = store.raw(run_id, "run")
    service.project_access(principal, row["project"])
    run = store.get(run_id, principal, "run")
    if run.get("control_revision") != request.expected_control_revision:
        raise Problem("revision_conflict", 412)
    lease = service.lease(principal, row["project"])
    if lease and (lease.get("run_id") == run_id
                  or lease.get("agent_id") == run.get("agent_id")):
        raise Problem("nexus_lease_active", 409)
    previous = run.get("status")
    if previous not in TERMINAL_RUN and previous != "paused":
        seen = last_seen_at(run)
        if seen is None or seen > time.time() - 30:
            raise Problem("run_release_active", 409)
    run["status"] = "cancelled"
    run["control_revision"] = int(run.get("control_revision") or 0) + 1
    release_binding(run)
    run["runtime_release"] = {
        "at": now(), "by": principal["id"], "reason": request.reason,
        "from_status": previous,
    }
    result = store.save("run", row["project"], row["owner"], run, expected=row["revision"])
    store.db.execute("INSERT INTO audit VALUES(?,?,?,?,?)",
                     (uid("aud"), principal["id"], "release_run", run_id, now()))
    return result


def _binding_view(run):
    """Safe public binding projection: no credentials, tokens, or workspace paths."""
    binding = run.get("runtime_binding")
    if not isinstance(binding, Mapping):
        return None
    return {
        "run_id": run.get("id"),
        "runtime": binding.get("runtime"),
        "mode": binding.get("mode"),
        "role": binding.get("role"),
        "state": binding.get("state"),
        "started_at": binding.get("started_at"),
        "released_at": binding.get("released_at"),
        "adapter_version": binding.get("adapter_version"),
        "model": binding.get("model"),
        "superseded_by_run_id": binding.get("superseded_by_run_id"),
    }


def install(app, service, principal, command, envelope, **options):
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    store = getattr(getattr(app, "state", None), "store", None) or service.store

    @app.get("/v1/agents/{agent_id}/bindings")
    async def agent_bindings(
            agent_id: str, project_id: str,
            limit: int = Query(DEFAULT_BINDINGS_LIMIT, ge=1, le=MAX_BINDINGS_LIMIT),
            p=Depends(principal)):
        service.project_access(p, project_id)
        service.represent(p, agent_id)
        agent = store.get(agent_id, p, "agent")
        if agent["project_id"] != project_id:
            raise Problem("not_found", 404)
        rows = store.db.execute(
            "SELECT * FROM resources WHERE kind='run' AND project=? AND deleted=0"
            " AND json_extract(body,'$.agent_id')=?"
            " AND json_extract(body,'$.runtime_binding') IS NOT NULL"
            " ORDER BY COALESCE(json_extract(body,'$.runtime_binding.started_at'), '') DESC, id DESC LIMIT ?",
            (project_id, agent_id, MAX_BINDINGS_SCAN),
        ).fetchall()
        bindings = []
        for row in rows:
            if not store.visible(row, p):
                continue
            view = _binding_view(json.loads(row["body"]))
            if view is None:
                continue
            bindings.append(view)
            if len(bindings) >= limit:
                break
        return envelope({"project_id": project_id, "agent_id": agent_id,
                         "limit": limit, "bindings": bindings})

    @app.post("/v1/runs/{run_id}:release")
    async def run_release_route(run_id: str, body: RunRelease, p=Depends(principal),
                                idempotency_key: str | None = Header(None)):
        return command(p, "run-release:" + run_id, idempotency_key, body,
                       lambda: release_run(service, p, run_id, body))
