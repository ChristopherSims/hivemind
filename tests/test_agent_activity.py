import json

from hivemind.storage import now, uid
from test_task_execution import checkpoint, setup, start


def test_agents_include_live_task_checkpoint_and_all_run_context(world):
    agent, token, run, _, task = setup(world)
    active = start(world, task, run, token)
    world.call("POST", f"tasks/{task['id']}:checkpoint", checkpoint(active, run), token)
    auxiliary = world.run(agent, token)
    roster = world.call("GET", f"agents?project_id={world.project}", token=token)
    entry = next(item for item in roster if item["id"] == agent["id"])
    assert entry["status"] == "running"
    assert entry["current_task"]["id"] == task["id"]
    assert entry["current_task"]["progress"] == 40
    assert entry["summary"] == "Export implementation in progress"
    assert entry["context"]["run_id"] == run["id"]
    assert {item["run_id"] for item in entry["context"]["runs"]} == {run["id"], auxiliary["id"]}
    assert entry["context"]["presence"] == "online"
    assert entry["display_name"] == agent["display_name"]


def test_roster_never_leaks_private_task_or_derived_run_summary(world):
    agent, token, run, _, task = setup(world)
    active = start(world, task, run, token)
    world.call("POST", f"tasks/{task['id']}:checkpoint", checkpoint(active, run, summary="PRIVATE"), token)
    other = world.agent("Reader")
    reader = world.credential(other)
    store = world.app.state.store
    with store.transaction():
        store.db.execute("UPDATE resources SET private_agent=? WHERE id=?", (agent["id"], task["id"]))
        body = store.get(run["id"], {"role": "admin"})
        body["summary"] = {"text": "PRIVATE", "origin": "agent_reported"}
        store.db.execute("UPDATE resources SET body=? WHERE id=?", (json.dumps(body), run["id"]))
    roster = world.call("GET", f"agents?project_id={world.project}", token=reader)
    entry = next(item for item in roster if item["id"] == agent["id"])
    assert entry["current_task"] is None and entry["summary"] is None
    assert "PRIVATE" not in json.dumps(entry)
    assert task["id"] not in json.dumps(entry)


def test_completion_clears_current_task_and_no_run_agents_have_idle_context(world):
    agent, token, run, _, task = setup(world)
    active = start(world, task, run, token)
    world.call("POST", f"tasks/{task['id']}:checkpoint",
               checkpoint(active, run, status="completed", progress=100), token)
    idle = world.agent("No run")
    roster = world.call("GET", f"agents?project_id={world.project}", token=token)
    entries = {item["id"]: item for item in roster}
    assert entries[agent["id"]]["current_task"] is None
    assert entries[idle["id"]]["context"]["runs"] == []
    assert entries[idle["id"]]["status"] == "idle"


def test_bound_writer_keeps_legacy_auxiliary_run_context(world):
    agent = world.agent("Emily")
    auxiliary = world.run(agent)
    writer = world.call("POST", "runs", {
        "project_id": world.project, "agent_id": agent["id"],
        "runtime_binding": {"runtime": "hermes", "mode": "interactive", "role": "writer"},
    })
    roster = world.call("GET", f"agents?project_id={world.project}")
    entry = next(item for item in roster if item["id"] == agent["id"])
    assert entry["context"]["run_id"] == writer["id"]
    assert {item["run_id"] for item in entry["context"]["runs"]} == {writer["id"], auxiliary["id"]}


def test_completed_bound_writer_releases_binding_and_roster_uses_replacement(world):
    agent = world.agent("Emily")
    first = world.call("POST", "runs", {
        "project_id": world.project, "agent_id": agent["id"],
        "runtime_binding": {"runtime": "hermes", "mode": "interactive", "role": "writer"},
    })
    token = world.credential(agent)
    world.call("POST", "events:batch", {"events": [{
        "event_id": uid("evt"), "type": "hivemind.context.run.ended",
        "agent_id": agent["id"], "run_id": first["id"], "project_id": world.project,
        "occurred_at": now(),
        "source": {"source_id": uid("source"), "kind": "runtime_hook", "sequence": 0,
                   "attribution": "confirmed"},
        "data": {"status": "completed", "expected_revision": first["control_revision"]},
    }]}, token)
    assert world.call("GET", f"runs/{first['id']}")["runtime_binding"]["state"] == "released"
    replacement = world.call("POST", "runs", {
        "project_id": world.project, "agent_id": agent["id"],
        "runtime_binding": {"runtime": "codex", "mode": "interactive", "role": "writer"},
    })
    roster = world.call("GET", f"agents?project_id={world.project}", token=token)
    entry = next(item for item in roster if item["id"] == agent["id"])
    assert entry["context"]["run_id"] == replacement["id"]
    assert {item["run_id"] for item in entry["context"]["runs"]} == {
        first["id"], replacement["id"]}
    assert entry["status"] == "running"


SAFE_BINDING_KEYS = {"runtime", "mode", "role", "state", "model", "adapter_version"}


def test_roster_exposes_safe_binding_summary_for_bound_run(world):
    agent = world.agent("Emily")
    run = world.call("POST", "runs", {
        "project_id": world.project, "agent_id": agent["id"],
        "runtime_binding": {
            "runtime": "hermes", "mode": "interactive", "role": "writer",
            "model": "model-x", "adapter_version": "1.2.3",
        },
    })
    store = world.app.state.store
    with store.transaction():
        stored = store.get(run["id"], {"role": "admin"})
        stored["runtime_binding"].update({
            "token": "SECRET-TOKEN", "workspace_path": "/private/workspace",
            "capabilities": ["shell"], "binding_id": "binding_secret",
            "started_at": "2026-01-01T00:00:00Z", "released_at": None,
            "superseded_by_run_id": None,
        })
        store.db.execute("UPDATE resources SET body=? WHERE id=?",
                         (json.dumps(stored), run["id"]))
    roster = world.call("GET", f"agents?project_id={world.project}")
    entry = next(item for item in roster if item["id"] == agent["id"])
    expected = {"runtime": "hermes", "mode": "interactive", "role": "writer",
                "state": "active", "model": "model-x", "adapter_version": "1.2.3"}
    assert entry["context"]["runtime_binding"] == expected
    run_entry = next(item for item in entry["context"]["runs"] if item["run_id"] == run["id"])
    assert run_entry["runtime_binding"] == expected
    assert set(run_entry["runtime_binding"]) == SAFE_BINDING_KEYS
    serialized = json.dumps(entry)
    for leaked in ("SECRET-TOKEN", "/private/workspace", "binding_secret"):
        assert leaked not in serialized


def test_roster_legacy_and_idle_runs_report_null_runtime_binding(world):
    agent = world.agent("Legacy")
    run = world.run(agent)
    idle = world.agent("No run")
    roster = world.call("GET", f"agents?project_id={world.project}")
    entries = {item["id"]: item for item in roster}
    legacy = entries[agent["id"]]
    assert legacy["context"]["runtime_binding"] is None
    run_entry = next(item for item in legacy["context"]["runs"] if item["run_id"] == run["id"])
    assert run_entry["runtime_binding"] is None
    assert entries[idle["id"]]["context"]["runtime_binding"] is None


def test_roster_private_bound_run_does_not_leak_binding(world):
    agent = world.agent("Emily")
    run = world.call("POST", "runs", {
        "project_id": world.project, "agent_id": agent["id"],
        "runtime_binding": {"runtime": "hermes", "mode": "interactive", "role": "writer"},
    })
    reader = world.credential(world.agent("Reader"))
    store = world.app.state.store
    with store.transaction():
        store.db.execute("UPDATE resources SET private_agent=? WHERE id=?",
                         (agent["id"], run["id"]))
    roster = world.call("GET", f"agents?project_id={world.project}", token=reader)
    entry = next(item for item in roster if item["id"] == agent["id"])
    assert entry["context"]["runs"] == []
    assert entry["context"]["runtime_binding"] is None
    assert run["id"] not in json.dumps(entry)
    assert "hermes" not in json.dumps(entry)
    admin_entry = next(item for item in world.call(
        "GET", f"agents?project_id={world.project}") if item["id"] == agent["id"])
    assert admin_entry["context"]["runtime_binding"]["runtime"] == "hermes"


def test_roster_binding_summary_follows_run_selection_and_released_state(world):
    agent = world.agent("Emily")
    token = world.credential(agent)
    run = world.call("POST", "runs", {
        "project_id": world.project, "agent_id": agent["id"],
        "runtime_binding": {"runtime": "hermes", "mode": "interactive", "role": "writer"},
    }, token)
    scope = world.scope("tasks/export", paths=["export"])
    task = world.call("POST", "tasks", {
        "project_id": world.project, "title": "Implement export", "scope_ids": [scope["id"]]})
    world.claim(agent, run, scope, token)
    active = start(world, task, run, token)
    world.call("POST", f"tasks/{task['id']}:checkpoint", checkpoint(active, run), token)
    auxiliary = world.run(agent, token)
    roster = world.call("GET", f"agents?project_id={world.project}", token=token)
    entry = next(item for item in roster if item["id"] == agent["id"])
    # The task-bearing live bound run still wins over a newer unbound auxiliary run.
    assert entry["context"]["run_id"] == run["id"]
    assert entry["context"]["runtime_binding"]["runtime"] == "hermes"
    by_id = {item["run_id"]: item for item in entry["context"]["runs"]}
    assert by_id[run["id"]]["runtime_binding"]["state"] == "active"
    assert by_id[auxiliary["id"]]["runtime_binding"] is None
    world.call("POST", "events:batch", {"events": [{
        "event_id": uid("evt"), "type": "hivemind.context.run.ended",
        "agent_id": agent["id"], "run_id": run["id"], "project_id": world.project,
        "occurred_at": now(),
        "source": {"source_id": uid("source"), "kind": "runtime_hook", "sequence": 0,
                   "attribution": "confirmed"},
        "data": {"status": "completed", "expected_revision": run["control_revision"]},
    }]}, token)
    roster = world.call("GET", f"agents?project_id={world.project}", token=token)
    entry = next(item for item in roster if item["id"] == agent["id"])
    # The live unbound auxiliary run is now selected; released history keeps its state.
    assert entry["context"]["run_id"] == auxiliary["id"]
    assert entry["context"]["runtime_binding"] is None
    by_id = {item["run_id"]: item for item in entry["context"]["runs"]}
    assert by_id[run["id"]]["runtime_binding"]["state"] == "released"


def test_v1_discovery_and_routes_replace_old_api_prefix(world):
    discovery = world.client.get("/.well-known/hivemind").json()
    assert discovery["api_base"] == "/v1"
    assert discovery["agent_tool_context"]["url"] == "/v1/tool-context"
    assert world.client.get("/v0.1/agents").status_code == 404
    assert not any(route.path.startswith("/v0.1/") for route in world.app.routes)
