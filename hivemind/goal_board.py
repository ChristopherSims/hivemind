"""Bounded, authorized goal board reads for the dashboard.

A goal's *state* (draft/active/blocked/completed/failed) and its ready/held task
split are derived from its current plan, which the canonical ``GET /goals`` list
does not compute. Asking for each goal separately would be N+1 reads of the same
project under one lock, so this module exposes one bounded aggregate instead.

It is strictly read-only: every handler reauthenticates through
``app.state.authenticate_request`` inside ``service.store.lock``, re-checks project
access, and binds the read to ``app.state.checked_snapshot`` when a cursor is
supplied. Nothing here mutates canonical state or registers a command route.

Visibility is inherited, never reimplemented:

- Goals are listed through ``store.list``/``store.visible`` and re-authorized with
  ``GoalOrchestration.view``, so revision records whose plan/task ids the caller
  can no longer read are redacted exactly as the canonical detail read does.
- A goal whose detail read raises is omitted rather than shown with guessed state.
- Task counts and ready/held splits come from the orchestration projection; no
  progress or completion is inferred from timestamps or silence.

Mutations (create, revise, tick, propose) remain on their canonical endpoints.
"""

from fastapi import Depends, Query, Request

from .storage import Problem

GOAL_LIMIT_MAX = 200
SCAN_LIMIT = 200
SAMPLE_TASK_LIMIT = 12


def _task_brief(task):
    """Only fields the board renders, all already authorized by the projection."""
    return {
        "id": task.get("id"),
        "title": task.get("title"),
        "status": task.get("status"),
        "dispatchable": bool(task.get("dispatchable")),
        "dependencies_met": bool(task.get("dependencies_met")),
        "assigned_agent_id": task.get("assigned_agent_id"),
        "run_id": (task.get("execution") or {}).get("run_id"),
    }


def board(service, principal, project_id, limit):
    """One bounded page of visible goals with derived state and plan summary."""
    orchestration = getattr(service, "goal_orchestration", None)
    if orchestration is None:
        raise Problem("goal_orchestration_unavailable", 503)
    goals = service.store.list("goal", project_id, principal, SCAN_LIMIT)
    truncated = len(goals) >= SCAN_LIMIT
    items = []
    for goal in goals:
        if len(items) >= limit:
            truncated = True
            break
        try:
            view = orchestration.view(principal, goal["id"])
        except Problem as exc:
            # Only a visibility refusal (the goal stopped being readable between
            # the list and the detail read) is a skip. Anything else — a transient
            # store error, an unavailable dependency gate — must fail the request:
            # swallowing it would report goals as simply absent.
            if exc.status != 404:
                raise
            continue
        tasks = view.get("tasks") or []
        body = view.get("goal") or {}
        items.append({
            "id": view["id"],
            "title": body.get("title"),
            "statement": body.get("statement"),
            "state": view.get("state", "draft"),
            "plan_id": body.get("current_plan_id"),
            "plan_revision": body.get("plan_revision"),
            # The canonical resource revision is what ``POST /goals/{id}:revise``
            # requires as ``expected_revision``. Carrying it here is what lets the
            # board drive a revision without a second per-goal read.
            "revision": body.get("revision"),
            "epoch": body.get("epoch"),
            "hold": body.get("hold"),
            "task_count": len(tasks),
            "tasks_by_status": _by_status(tasks),
            "ready": len(view.get("ready") or []),
            "held": len(view.get("held") or []),
            "decomposition": (body.get("decomposition") or {}).get("mode"),
            "revision_count": len(body.get("revisions") or []),
            "tasks": [_task_brief(task) for task in tasks[:SAMPLE_TASK_LIMIT]],
            "created_by_agent": body.get("created_by_agent"),
            "created_at": body.get("created_at"),
        })
    by_state = {}
    for item in items:
        by_state[item["state"]] = by_state.get(item["state"], 0) + 1
    return {
        "project_id": project_id,
        "goals": items,
        "goal_count": len(items),
        "counts": {"total": len(items), "by_state": by_state,
                   "ready_tasks": sum(item["ready"] for item in items),
                   "held_tasks": sum(item["held"] for item in items)},
        "limits": {"goals": limit, "scan": SCAN_LIMIT, "tasks_sampled": SAMPLE_TASK_LIMIT},
        "truncated": truncated,
    }


def _by_status(tasks):
    counts = {}
    for task in tasks:
        status = task.get("status", "queued")
        counts[status] = counts.get(status, 0) + 1
    return counts


def install(app, service, principal, command, envelope, **_options):
    """Register the read-only goal board; reinstall replaces only this route."""
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    app.state.goal_board = {"available": True}

    @app.get("/v1/projects/{project_id}/goal-board")
    async def goal_board(request: Request, project_id: str,
                         limit: int = Query(100, ge=1, le=GOAL_LIMIT_MAX),
                         snapshot_cursor: str | None = Query(None, pattern="^[0-9a-f]{64}$"),
                         p=Depends(principal)):
        """Authorized, bounded goals with derived state, ready/held counts."""
        with service.store.lock:
            p = app.state.authenticate_request(request)
            service.project_access(p, project_id)
            payload = board(service, p, project_id, limit)
            cursor = app.state.checked_snapshot(p, project_id, snapshot_cursor)
            return envelope({**payload, "snapshot_cursor": cursor})

    return {"endpoints": ["GET /v1/projects/{project_id}/goal-board"], "models": []}
