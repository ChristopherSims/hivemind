"""Current, authorized activity roster; reported status is not process attestation."""
import json
import math
import time

from .storage import Problem

MAX_RUNS_PER_AGENT = 32
TERMINAL = {"completed", "failed", "cancelled"}
BINDING_SUMMARY_FIELDS = ("runtime", "mode", "role", "state", "model", "adapter_version")


def binding_summary(run) -> dict | None:
    """Safe public runtime binding summary for a run.

    Only the fixed allowlisted scalar fields are projected; credentials, paths,
    capability lists and internal identifiers never leave the store here.
    """
    if not isinstance(run, dict):
        return None
    binding = run.get("runtime_binding")
    if not isinstance(binding, dict):
        return None
    summary = {}
    for field in BINDING_SUMMARY_FIELDS:
        value = binding.get(field)
        summary[field] = value if isinstance(value, str) and value.strip() else None
    return summary if summary["runtime"] is not None else None


def last_seen_at(run) -> float | None:
    """Safe ``last_seen_at`` accessor for a run body.

    Returns the timestamp only when it is a finite numeric value (never a bool);
    a missing, non-numeric or non-finite value yields ``None`` so presence is
    ``unknown`` rather than an exception or a fabricated age.
    """
    if not isinstance(run, dict):
        return None
    value = run.get("last_seen_at")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not math.isfinite(value):
        return None
    return value


def activity_roster(service, principal, project_id):
    store = service.store
    service.project_access(principal, project_id)
    result = []
    now = time.time()
    for agent in store.list("agent", project_id, principal):
        # Read the newest visible runs for this exact canonical agent/project.
        private = "" if principal["role"] == "admin" else " AND (private_agent IS NULL OR private_agent=?)"
        params = [project_id, agent["id"]]
        if private:
            params.append(principal.get("agent"))
        rows = store.db.execute(
            "SELECT * FROM resources WHERE project=? AND kind='run' AND deleted=0 "
            "AND json_extract(body,'$.agent_id')=?" + private +
            " ORDER BY seq DESC,id DESC LIMIT ?", (*params, MAX_RUNS_PER_AGENT + 1)).fetchall()
        runs = []
        for row in rows[:MAX_RUNS_PER_AGENT]:
            if not store.visible(row, principal):
                continue
            run = json.loads(row["body"])
            task = None
            task_id = run.get("task_id")
            if task_id and run["status"] not in TERMINAL:
                try:
                    candidate = store.get(task_id, principal, "task")
                    execution = candidate.get("execution")
                    if (candidate["project_id"] == project_id
                            and candidate["status"] not in TERMINAL
                            and (not execution or (
                                execution.get("run_id") == run["id"]
                                and execution.get("agent_id") == agent["id"]))):
                        checkpoint = (execution or {}).get("checkpoint") or {}
                        task = {"id": candidate["id"], "title": candidate["title"],
                                "status": candidate["status"], "revision": candidate["revision"],
                                "execution_id": (execution or {}).get("id"),
                                "progress": (execution or {}).get("progress"),
                                "summary": checkpoint.get("summary")}
                except Problem as error:
                    if error.status != 404:
                        raise
            # Never surface a task-derived run summary when its task is hidden/stale.
            summary = task["summary"] if task else None
            origin = "task_checkpoint" if summary is not None else None
            if summary is None and (task is not None or not task_id):
                reported = run.get("summary") or {}
                summary, origin = reported.get("text"), reported.get("origin")
            seen = last_seen_at(run)
            gap = None if seen is None else now - seen
            runs.append({"run_id": run["id"], "status": run["status"],
                         "presence": ("unknown" if gap is None else
                                      "offline" if gap >= 30 else "stale" if gap >= 15 else "online"),
                         "last_seen_at": seen, "current_task": task,
                         "summary": summary, "summary_origin": origin,
                         "runtime_binding": binding_summary(run)})
        # Prefer a task-bearing live run, then another live run, then latest terminal.
        current = next((r for r in runs if r["current_task"]), None)
        current = current or next((r for r in runs if r["status"] not in TERMINAL), None)
        current = current or (runs[0] if runs else None)
        context = {**(current or {"run_id": None, "status": "idle", "presence": "offline",
                                 "last_seen_at": None, "current_task": None, "summary": None,
                                 "summary_origin": None, "runtime_binding": None}),
                   "runs": runs, "runs_truncated": len(rows) > MAX_RUNS_PER_AGENT,
                   "authority": "canonical_reported_activity"}
        result.append({**agent, "status": context["status"],
                       "current_task": context["current_task"], "summary": context["summary"],
                       "context": context})
    return result
