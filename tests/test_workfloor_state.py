"""Workfloor state history, stale-run reaper, cleanup routes, and automation."""

import json
import time

import pytest

from hivemind import workfloor_state as ws
from hivemind.api import hash_token
from hivemind.migrations import SCHEMA_VERSION, apply_migrations
from hivemind.model_wiring import integration_options
from hivemind.storage import now, uid


def _store(world):
    return world.app.state.store


def _service(world):
    return world.app.state.service


def _admin(world):
    with _store(world).lock:
        row = _store(world).db.execute(
            "SELECT * FROM principals WHERE role='admin' AND project=? ORDER BY rowid LIMIT 1",
            (world.project,)).fetchone()
    return dict(row)


def _mutate_resource(world, resource_id, kind, **changes):
    store = _store(world)
    with store.transaction():
        row = store.raw(resource_id, kind)
        body = json.loads(row["body"])
        body.update(changes)
        store.db.execute("UPDATE resources SET body=? WHERE id=?",
                         (json.dumps(body), resource_id))


def _mutate_run(world, run_id, **changes):
    _mutate_resource(world, run_id, "run", **changes)


def _resource_body(world, resource_id):
    return json.loads(_store(world).raw(resource_id)["body"])


def _lease_body(world, lease_id):
    return json.loads(_store(world).raw(lease_id, "nexus_lease")["body"])


def _lease(world, agent, token, run):
    return world.call("POST", f"projects/{world.project}/nexus:acquire",
                      {"agent_id": agent["id"], "run_id": run["id"]}, token)


def _history(world, suffix="", token=None, status=200):
    return world.call("GET", f"projects/{world.project}/workfloor-state-history{suffix}",
                      token=token, status=status)


def _control(world, lease, run, action="pause"):
    return world.call("POST", "controls", {
        "project_id": world.project, "target_run_id": run["id"], "action": action,
        "target_run_revision": run["control_revision"],
        "coordinator_epoch": lease["coordinator_epoch"], "reason": "workfloor test"},
        key=uid("key"))


def _insert_history(world, agent_id, state, reason, observed_at, **extra):
    store = _store(world)
    with store.transaction():
        store.db.execute(
            "INSERT INTO agent_state_history"
            "(project,agent,state,reason,run_id,run_status,presence,task_id,progress,observed_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)",
            (world.project, agent_id, state, reason, extra.get("run_id"),
             extra.get("run_status"), extra.get("presence"), extra.get("task_id"),
             extra.get("progress"), observed_at))


@pytest.mark.parametrize(("status", "presence", "run_id", "run_status", "expected"), [
    ("running", "online", "run_1", "running", ("working", "run_running")),
    ("blocked", "online", "run_1", "running", ("attention", "run_status_blocked")),
    ("waiting_input", "online", "run_1", "running", ("attention", "run_status_waiting_input")),
    ("paused", "online", "run_1", "running", ("attention", "run_status_paused")),
    ("failed", "online", "run_1", "running", ("attention", "run_status_failed")),
    ("running", "stale", "run_1", "running", ("attention", "run_heartbeat_stale")),
    ("running", "offline", "run_1", "running", ("attention", "run_heartbeat_offline")),
    ("completed", "online", "run_1", "completed", ("idle", "heartbeat_online")),
    ("completed", "stale", "run_1", "completed", ("idle", "heartbeat_stale")),
    ("completed", "offline", "run_1", "completed", ("offline", "heartbeat_offline")),
    ("idle", "online", None, None, ("idle", "heartbeat_online")),
    ("idle", "stale", None, None, ("idle", "heartbeat_stale")),
    ("idle", "offline", None, None, ("offline", "heartbeat_offline")),
    ("idle", "unknown", None, None, ("unknown", "presence_unknown")),
])
def test_derive_state_branches(status, presence, run_id, run_status, expected):
    assert ws.derive_state(status=status, presence=presence, run_id=run_id,
                           run_status=run_status) == expected


def test_project_entries_presence_matches_studio_thresholds(world):
    agent = world.agent("Thresholds")
    token = world.credential(agent)
    run = world.run(agent, token)
    service, admin = _service(world), _admin(world)
    stamp = time.time()

    _mutate_run(world, run["id"], last_seen_at=stamp - 5)
    entry = {item["agent_id"]: item for item in
             ws.project_entries(service, admin, world.project, now=stamp)}[agent["id"]]
    assert (entry["presence"], entry["state"], entry["reason"]) == ("online", "working", "run_running")

    _mutate_run(world, run["id"], last_seen_at=stamp - 20)
    entry = {item["agent_id"]: item for item in
             ws.project_entries(service, admin, world.project, now=stamp)}[agent["id"]]
    assert (entry["presence"], entry["state"], entry["reason"]) == (
        "stale", "attention", "run_heartbeat_stale")

    _mutate_run(world, run["id"], last_seen_at=stamp - 40)
    entry = {item["agent_id"]: item for item in
             ws.project_entries(service, admin, world.project, now=stamp)}[agent["id"]]
    assert (entry["presence"], entry["state"], entry["reason"]) == (
        "offline", "attention", "run_heartbeat_offline")

    _mutate_run(world, run["id"], status="completed", last_seen_at=stamp)
    entry = {item["agent_id"]: item for item in
             ws.project_entries(service, admin, world.project, now=stamp)}[agent["id"]]
    assert (entry["state"], entry["reason"]) == ("idle", "heartbeat_online")


def test_terminal_run_without_heartbeat_is_unknown_like_studio(world):
    agent = world.agent("No heartbeat")
    token = world.credential(agent)
    run = world.run(agent, token)
    store = _store(world)
    with store.transaction():
        row = store.raw(run["id"], "run")
        body = json.loads(row["body"])
        body["status"] = "completed"
        body.pop("last_seen_at", None)
        store.db.execute("UPDATE resources SET body=? WHERE id=?", (json.dumps(body), run["id"]))

    studio = world.call("GET", f"projects/{world.project}/agent-studio")
    entry = next(item for item in studio["agents"] if item["id"] == agent["id"])
    assert entry["presence"] == "unknown"
    assert entry["run_id"] == run["id"]

    service, admin = _service(world), _admin(world)
    derived = {item["agent_id"]: item for item in
               ws.project_entries(service, admin, world.project)}[agent["id"]]
    assert derived["presence"] == "unknown"
    assert (derived["state"], derived["reason"]) == ("unknown", "presence_unknown")


def test_record_states_records_first_tick_dedupes_and_tracks_transition(world):
    worker = world.agent("Worker")
    token = world.credential(worker)
    run = world.run(worker, token)
    idle = world.agent("Idle")
    service, admin = _service(world), _admin(world)
    stamp = time.time()

    first = ws.record_states(service, admin, world.project, now=stamp)
    assert len(first) == 2
    by_agent = {row["agent_id"]: row for row in first}
    working = by_agent[worker["id"]]
    assert (working["state"], working["reason"]) == ("working", "run_running")
    assert working["run_id"] == run["id"]
    assert working["run_status"] == "running"
    assert working["presence"] == "online"
    assert working["observed_at"] == stamp
    offline = by_agent[idle["id"]]
    assert (offline["state"], offline["reason"]) == ("offline", "heartbeat_offline")
    assert offline["run_id"] is None
    assert offline["observed_at"] == stamp

    assert ws.record_states(service, admin, world.project, now=stamp + 1) == []

    _mutate_run(world, run["id"], last_seen_at=stamp - 100)
    changed = ws.record_states(service, admin, world.project, now=stamp + 2)
    assert len(changed) == 1
    row = changed[0]
    assert row["agent_id"] == worker["id"]
    assert (row["state"], row["reason"]) == ("attention", "run_heartbeat_offline")
    assert row["observed_at"] == stamp + 2
    assert ws.record_states(service, admin, world.project, now=stamp + 3) == []


def test_prune_history_removes_only_expired_rows(world):
    agent = world.agent("Pruned")
    service = _service(world)
    stamp = time.time()
    _insert_history(world, agent["id"], "offline", "heartbeat_offline", stamp - 100_000)
    _insert_history(world, agent["id"], "working", "run_running", stamp - 10)

    removed = ws.prune_history(service, world.project, now=stamp, retention_seconds=86_400)
    assert removed == 1
    remaining = _store(world).db.execute(
        "SELECT state, observed_at FROM agent_state_history WHERE project=? ORDER BY observed_at",
        (world.project,)).fetchall()
    assert len(remaining) == 1
    assert remaining[0]["state"] == "working"
    assert remaining[0]["observed_at"] == stamp - 10


def test_history_requires_auth_and_returns_newest_first_shape(world):
    response = world.client.get(f"/v1/projects/{world.project}/workfloor-state-history")
    assert response.status_code == 401

    worker = world.agent("Hist")
    token = world.credential(worker)
    run = world.run(worker, token)
    service, admin = _service(world), _admin(world)
    base = time.time()
    _mutate_run(world, run["id"], last_seen_at=0)
    ws.record_states(service, admin, world.project, now=base - 1000)
    _mutate_run(world, run["id"], last_seen_at=base)
    ws.record_states(service, admin, world.project, now=base)

    payload = _history(world)
    assert payload["project_id"] == world.project
    assert isinstance(payload["generated_at"], float)
    states = payload["states"]
    assert len(states) == 2
    assert [row["observed_at"] for row in states] == [base, base - 1000]
    assert [row["state"] for row in states] == ["working", "attention"]
    assert set(states[0]) == {"agent_id", "state", "reason", "run_id", "run_status",
                              "presence", "task_id", "progress", "observed_at"}
    assert states[0]["agent_id"] == worker["id"]
    assert states[0]["run_id"] == run["id"]
    assert states[0]["run_status"] == "running"
    assert states[0]["presence"] == "online"


def test_history_agent_filter_unknown_agent_and_since_seconds(world):
    worker = world.agent("Filtered")
    other = world.agent("Other")
    token = world.credential(worker)
    run = world.run(worker, token)
    service, admin = _service(world), _admin(world)
    base = time.time()
    _mutate_run(world, run["id"], last_seen_at=0)
    ws.record_states(service, admin, world.project, now=base - 1000)
    _mutate_run(world, run["id"], last_seen_at=base)
    ws.record_states(service, admin, world.project, now=base)

    filtered = _history(world, f"?agent_id={worker['id']}")
    assert filtered["states"]
    assert all(row["agent_id"] == worker["id"] for row in filtered["states"])
    other_rows = _history(world, f"?agent_id={other['id']}")
    assert other_rows["states"]
    assert all(row["agent_id"] == other["id"] for row in other_rows["states"])
    assert all(row["agent_id"] != worker["id"] for row in other_rows["states"])

    missing = _history(world, "?agent_id=agent_missing", status=404)
    assert missing["error"]["code"] == "not_found"

    recent = _history(world, "?since_seconds=60")
    assert [row["observed_at"] for row in recent["states"]] == [base]
    assert all(row["agent_id"] == worker["id"] for row in recent["states"])


def test_history_limit_is_respected_and_clamped(world):
    agent = world.agent("Limits")
    service, admin = _service(world), _admin(world)
    base = time.time()
    store = _store(world)
    with store.transaction():
        for index in range(520):
            store.db.execute(
                "INSERT INTO agent_state_history"
                "(project,agent,state,reason,observed_at) VALUES(?,?,?,?,?)",
                (world.project, agent["id"], "idle", "heartbeat_online", base + index))

    page = _history(world, "?limit=2")
    assert [row["observed_at"] for row in page["states"]] == [base + 519, base + 518]
    assert len(ws.history(service, admin, world.project, limit=9999)["states"]) == 500
    assert len(ws.history(service, admin, world.project, limit=3)["states"]) == 3
    assert len(ws.history(service, admin, world.project, limit=0)["states"]) == 1
    _history(world, "?limit=0", status=422)
    _history(world, "?limit=501", status=422)


def test_reap_stale_run_releases_bound_runtime(world):
    agent = world.agent("Emily")
    run = world.call("POST", "runs", {
        "project_id": world.project, "agent_id": agent["id"],
        "runtime_binding": {"runtime": "hermes", "mode": "interactive", "role": "writer"},
    })
    old = time.time() - 5000
    _mutate_run(world, run["id"], last_seen_at=old)
    service, admin = _service(world), _admin(world)
    reaped = ws.reap_stale_runs(service, admin, world.project)
    assert [item["run_id"] for item in reaped] == [run["id"]]
    stored = world.call("GET", f"runs/{run['id']}")
    assert stored["runtime_binding"]["state"] == "released"
    assert stored["runtime_binding"]["released_at"]


def test_reap_stale_runs_cancels_stale_run_expires_lease_and_audits(world):
    nexus = world.agent("Nexus")
    token = world.credential(nexus, coordinator=True)
    run = world.run(nexus, token)
    lease = _lease(world, nexus, token, run)
    service, admin = _service(world), _admin(world)
    assert service.lease(admin, world.project)["id"] == lease["id"]

    old = time.time() - 5000
    _mutate_run(world, run["id"], last_seen_at=old)
    reaped = ws.reap_stale_runs(service, admin, world.project)
    assert [item["run_id"] for item in reaped] == [run["id"]]

    stored = world.call("GET", f"runs/{run['id']}")
    assert stored["status"] == "cancelled"
    assert stored["control_revision"] == run["control_revision"] + 1
    assert stored["stale_reaped"]["reason"] == "stale_heartbeat"
    assert stored["stale_reaped"]["last_seen_at"] == old
    assert isinstance(stored["stale_reaped"]["at"], float)

    audit = _store(world).db.execute(
        "SELECT * FROM audit WHERE operation='reap_stale_run' AND resource=?",
        (run["id"],)).fetchall()
    assert len(audit) == 1
    assert audit[0]["principal"] == admin["id"]

    assert _lease_body(world, lease["id"])["state"] == "expired"
    assert service.lease(admin, world.project) is None
    assert _store(world).db.execute(
        "SELECT COUNT(*) FROM audit WHERE operation='reap_stale_run'").fetchone()[0] == 1
    assert ws.reap_stale_runs(service, admin, world.project) == []


def test_reap_leaves_fresh_and_terminal_runs_untouched(world):
    agent = world.agent("Runner")
    token = world.credential(agent)
    fresh = world.run(agent, token)
    terminal = world.run(agent, token)
    _mutate_run(world, terminal["id"], status="completed", last_seen_at=time.time() - 5000)
    service, admin = _service(world), _admin(world)

    assert ws.reap_stale_runs(service, admin, world.project) == []
    assert world.call("GET", f"runs/{fresh['id']}")["status"] == "running"
    stored = world.call("GET", f"runs/{terminal['id']}")
    assert stored["status"] == "completed"
    assert "stale_reaped" not in stored
    assert stored["control_revision"] == terminal["control_revision"]


def test_reap_expires_time_expired_active_lease(world):
    nexus = world.agent("Nexus")
    token = world.credential(nexus, coordinator=True)
    run = world.run(nexus, token)
    lease = _lease(world, nexus, token, run)
    service, admin = _service(world), _admin(world)
    _mutate_resource(world, lease["id"], "nexus_lease", expires_at=time.time() - 5)
    assert _lease_body(world, lease["id"])["state"] == "active"
    assert service.lease(admin, world.project) is None

    assert ws.reap_stale_runs(service, admin, world.project) == []
    assert _lease_body(world, lease["id"])["state"] == "expired"


def test_delete_run_requires_admin_and_current_revision(world):
    agent = world.agent("Target")
    token = world.credential(agent)
    run = world.run(agent, token)

    forbidden = world.call("DELETE", f"runs/{run['id']}",
                           {"expected_revision": run["revision"]}, token, status=403)
    assert forbidden["error"]["code"] == "administrator_required"

    anonymous = world.client.request("DELETE", f"/v1/runs/{run['id']}",
                                     json={"expected_revision": run["revision"]})
    assert anonymous.status_code == 401

    missing = world.call("DELETE", "runs/run_missing", {"expected_revision": 1}, status=404)
    assert missing["error"]["code"] == "not_found"

    conflict = world.call("DELETE", f"runs/{run['id']}",
                          {"expected_revision": run["revision"] + 5}, status=412)
    assert conflict["error"]["code"] == "revision_conflict"
    assert world.call("GET", f"runs/{run['id']}")["status"] == "running"


def test_delete_run_releases_lease_and_is_not_repeatable(world):
    nexus = world.agent("Nexus")
    token = world.credential(nexus, coordinator=True)
    run = world.run(nexus, token)
    lease = _lease(world, nexus, token, run)
    service, admin = _service(world), _admin(world)
    assert service.lease(admin, world.project)["id"] == lease["id"]

    result = world.call("DELETE", f"runs/{run['id']}",
                        {"expected_revision": run["revision"]})
    assert result["deleted"] is True
    assert result["derived_cleanup"] == "pending"
    world.call("GET", f"runs/{run['id']}", status=404)
    assert _lease_body(world, lease["id"])["state"] == "released"
    assert service.lease(admin, world.project) is None
    world.call("DELETE", f"runs/{run['id']}", {"expected_revision": run["revision"]},
               status=404)


def test_delete_agent_admin_gate_active_run_queues_cancel_and_revokes_after_settle(world):
    agent = world.agent("Cleanup")
    token = world.credential(agent)
    run = world.run(agent, token)

    forbidden = world.call("DELETE", f"agents/{agent['id']}",
                           {"expected_revision": agent["revision"]}, token, status=403)
    assert forbidden["error"]["code"] == "administrator_required"

    pending = world.call("DELETE", f"agents/{agent['id']}",
                         {"expected_revision": agent["revision"]}, status=202)
    assert pending["deleted"] is False
    assert pending["pending"] is True
    assert pending["status"] == "delete_pending"
    assert pending["run_ids"] == [run["id"]]
    assert len(pending["control_ids"]) == 1
    control_id = pending["control_ids"][0]

    # The agent survives while its run is active and its credential still reads the command.
    world.call("GET", f"agents/{agent['id']}")
    controls = world.call("GET", f"agents/{agent['id']}/controls?project_id={world.project}",
                          token=token)
    assert [item["id"] for item in controls] == [control_id]
    control = controls[0]
    assert control["action"] == "cancel"
    assert control["admin_delete"] is True
    assert control["target_run_id"] == run["id"]
    assert control["state"] == "queued"
    assert control["lease_id"] is None

    acked = world.call("POST", f"controls/{control_id}:ack", {}, token=token,
                       key=f"ack-{control_id}")
    assert acked["state"] == "acknowledged"
    settled = world.call("POST", f"controls/{control_id}:result", {
        "outcome": "applied", "checkpoint_id": uid("checkpoint"),
        "observed_status": "cancelled",
    }, token=token, key=f"result-{control_id}")
    assert settled["state"] == "applied"
    assert world.call("GET", f"runs/{run['id']}")["status"] == "cancelled"

    # The applied cancel settled the run and finalized the pending deletion.
    world.call("GET", f"agents/{agent['id']}", status=404)
    assert _resource_body(world, "agentdeletion-" + agent["id"])["state"] == "completed"
    response = world.client.get(f"/v1/agents?project_id={world.project}",
                                headers={"Authorization": "Bearer " + token})
    assert response.status_code == 401
    world.call("DELETE", f"agents/{agent['id']}", {"expected_revision": agent["revision"]},
               status=404)


def test_delete_agent_pending_is_idempotent_and_keeps_revision_conflict(world):
    agent = world.agent("Repeat delete")
    token = world.credential(agent)
    run = world.run(agent, token)

    first = world.call("DELETE", f"agents/{agent['id']}",
                       {"expected_revision": agent["revision"]}, status=202)
    second = world.call("DELETE", f"agents/{agent['id']}",
                        {"expected_revision": agent["revision"]}, status=202)
    assert first["control_ids"] == second["control_ids"]

    store = _store(world)
    with store.lock:
        rows = store.db.execute(
            "SELECT body FROM resources WHERE kind='control' AND project=? AND deleted=0",
            (world.project,)).fetchall()
    active = [json.loads(row["body"]) for row in rows
              if json.loads(row["body"])["target_run_id"] == run["id"]
              and json.loads(row["body"])["state"] in ("queued", "acknowledged", "applying")]
    assert [item["id"] for item in active] == first["control_ids"]

    stale = world.call("DELETE", f"agents/{agent['id']}",
                       {"expected_revision": agent["revision"] + 5}, status=412)
    assert stale["error"]["code"] == "revision_conflict"
    world.call("GET", f"agents/{agent['id']}")


def test_delete_agent_failed_cancel_never_deletes_and_tick_finalizes_later(world):
    agent = world.agent("Cancel fails")
    token = world.credential(agent)
    run = world.run(agent, token)

    pending = world.call("DELETE", f"agents/{agent['id']}",
                         {"expected_revision": agent["revision"]}, status=202)
    control_id = pending["control_ids"][0]
    world.call("POST", f"controls/{control_id}:ack", {}, token=token, key="ack-fail")
    failed = world.call("POST", f"controls/{control_id}:result",
                        {"outcome": "failed"}, token=token, key="result-fail")
    assert failed["state"] == "failed"

    # A failed cancel leaves the agent, its token and the pending marker in place.
    world.call("GET", f"agents/{agent['id']}")
    world.call("GET", f"agents?project_id={world.project}", token=token)
    assert _resource_body(world, "agentdeletion-" + agent["id"])["state"] == "pending"

    tick = world.call("POST", f"projects/{world.project}/workfloor-state:tick", {})
    assert tick["deletions_finalized"] == []
    world.call("GET", f"agents/{agent['id']}")

    # Once the run becomes terminal, the tick finalizes deletion and revokes credentials.
    _mutate_run(world, run["id"], status="cancelled")
    tick = world.call("POST", f"projects/{world.project}/workfloor-state:tick", {})
    assert tick["deletions_finalized"] == [agent["id"]]
    world.call("GET", f"agents/{agent['id']}", status=404)
    response = world.client.get(f"/v1/agents?project_id={world.project}",
                                headers={"Authorization": "Bearer " + token})
    assert response.status_code == 401
    assert _resource_body(world, "agentdeletion-" + agent["id"])["state"] == "completed"


def test_delete_agent_pending_cancel_settles_lease_and_retires_controls(world):
    nexus = world.agent("Pending lease")
    token = world.credential(nexus, coordinator=True)
    run = world.run(nexus, token)
    lease = _lease(world, nexus, token, run)
    service, admin = _service(world), _admin(world)

    pending = world.call("DELETE", f"agents/{nexus['id']}",
                         {"expected_revision": nexus["revision"]}, status=202)
    control_id = pending["control_ids"][0]
    # The lease stays active until the harness cancels the run and deletion finalizes.
    assert _lease_body(world, lease["id"])["state"] == "active"
    controls = world.call("GET", f"agents/{nexus['id']}/controls?project_id={world.project}",
                          token=token)
    assert [item["id"] for item in controls] == [control_id]
    world.call("POST", f"controls/{control_id}:ack", {}, token=token, key="ack-lease")
    world.call("POST", f"controls/{control_id}:result", {
        "outcome": "applied", "checkpoint_id": uid("checkpoint"),
        "observed_status": "cancelled",
    }, token=token, key="result-lease")

    assert _lease_body(world, lease["id"])["state"] == "released"
    assert service.lease(admin, world.project) is None
    world.call("GET", f"agents/{nexus['id']}", status=404)
    assert _resource_body(world, control_id)["state"] == "applied"
    world.call("DELETE", f"agents/{nexus['id']}", {"expected_revision": nexus["revision"]},
               status=404)


def test_delete_agent_releases_active_lease(world):
    nexus = world.agent("Lease agent")
    token = world.credential(nexus, coordinator=True)
    run = world.run(nexus, token)
    lease = _lease(world, nexus, token, run)
    service, admin = _service(world), _admin(world)
    _mutate_run(world, run["id"], status="completed")

    result = world.call("DELETE", f"agents/{nexus['id']}",
                        {"expected_revision": nexus["revision"]})
    assert result["deleted"] is True
    assert _lease_body(world, lease["id"])["state"] == "released"
    assert service.lease(admin, world.project) is None


def test_workfloor_tick_route_requires_admin_reaps_and_records(world):
    worker = world.agent("Tick worker")
    token = world.credential(worker)
    run = world.run(worker, token)

    forbidden = world.call("POST", f"projects/{world.project}/workfloor-state:tick", {},
                           token, status=403)
    assert forbidden["error"]["code"] == "administrator_required"

    first = world.call("POST", f"projects/{world.project}/workfloor-state:tick", {})
    assert {"project_id", "at", "reaped", "recorded", "pruned"} <= set(first)
    assert first["project_id"] == world.project
    assert first["reaped"] == []
    assert first["pruned"] == 0
    assert [row["agent_id"] for row in first["recorded"]] == [worker["id"]]

    _mutate_run(world, run["id"], last_seen_at=time.time() - 1000)
    second = world.call("POST", f"projects/{world.project}/workfloor-state:tick", {})
    assert second["reaped"] == [run["id"]]
    assert len(second["recorded"]) == 1
    assert second["recorded"][0]["agent_id"] == worker["id"]
    assert (second["recorded"][0]["state"], second["recorded"][0]["reason"]) == (
        "offline", "heartbeat_offline")
    assert second["recorded"][0]["run_status"] == "cancelled"
    assert world.call("GET", f"runs/{run['id']}")["status"] == "cancelled"

    history = _history(world)
    assert history["states"][0]["observed_at"] == second["recorded"][0]["observed_at"]
    assert history["states"][0]["run_status"] == "cancelled"
    assert len(history["states"]) == 2


def test_workfloor_state_automation_installed_and_validates_config(world):
    automation = world.app.state.workfloor_state
    assert isinstance(automation, ws.WorkfloorStateAutomation)
    assert automation.enabled is True
    assert automation.interval_seconds == ws.DEFAULT_INTERVAL_SECONDS
    assert automation.stale_run_after_seconds == ws.DEFAULT_STALE_RUN_SECONDS
    assert automation.retention_seconds == ws.DEFAULT_RETENTION_SECONDS

    service = _service(world)
    for kwargs in ({"interval_seconds": 0},
                   {"stale_run_after_seconds": 30},
                   {"retention_seconds": 10}):
        with pytest.raises(ValueError):
            ws.WorkfloorStateAutomation(world.app, service, **kwargs)


def test_scheduled_tick_runs_project_once_then_throttles(world):
    agent = world.agent("Automation worker")
    automation = world.app.state.workfloor_state
    calls = []
    original = automation.tick_project

    def spy(principal, project_id, now=None):
        calls.append(project_id)
        return original(principal, project_id, now=now)

    automation.tick_project = spy
    automation._next_tick = 0
    automation.scheduled_tick()
    assert calls == [world.project]
    assert automation.last_run["project_id"] == world.project
    recorded = automation.last_run["recorded"]
    assert [row["agent_id"] for row in recorded] == [agent["id"]]
    count = _store(world).db.execute(
        "SELECT COUNT(*) FROM agent_state_history WHERE project=?",
        (world.project,)).fetchone()[0]
    assert count == 1

    automation.scheduled_tick()
    assert calls == [world.project]
    assert _store(world).db.execute(
        "SELECT COUNT(*) FROM agent_state_history WHERE project=?",
        (world.project,)).fetchone()[0] == 1


def test_migration_ten_creates_history_table_and_indexes_idempotently(world):
    store = _store(world)
    assert SCHEMA_VERSION == 10
    assert store.db.execute("PRAGMA user_version").fetchone()[0] == 10
    assert store.db.execute("SELECT max(version) FROM migrations").fetchone()[0] == 10
    indexes = {row["name"] for row in store.db.execute(
        "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='agent_state_history'"
    ).fetchall()}
    assert {"agent_state_history_agent", "agent_state_history_project"} <= indexes
    columns = {row["name"] for row in store.db.execute(
        "PRAGMA table_info(agent_state_history)").fetchall()}
    assert columns == {"id", "project", "agent", "state", "reason", "run_id", "run_status",
                       "presence", "task_id", "progress", "observed_at"}

    assert apply_migrations(store.db) == 10
    assert apply_migrations(store.db) == 10
    assert store.db.execute("PRAGMA user_version").fetchone()[0] == 10


def test_history_non_admin_sees_only_agents_visible_in_its_roster(world):
    visible = world.agent("Visible")
    hidden = world.agent("Hidden")
    token = world.credential(visible)
    store = _store(world)
    with store.transaction():
        store.db.execute("UPDATE resources SET private_agent=? WHERE id=?",
                         ("agent_elsewhere", hidden["id"]))
    base = time.time()
    _insert_history(world, visible["id"], "working", "run_running", base)
    _insert_history(world, hidden["id"], "offline", "heartbeat_offline", base + 1)

    payload = _history(world, token=token)
    assert payload["project_id"] == world.project
    assert isinstance(payload["generated_at"], float)
    assert set(payload) == {"project_id", "generated_at", "states"}
    assert [row["agent_id"] for row in payload["states"]] == [visible["id"]]
    assert set(payload["states"][0]) == {"agent_id", "state", "reason", "run_id", "run_status",
                                         "presence", "task_id", "progress", "observed_at"}
    error = _history(world, f"?agent_id={hidden['id']}", token=token, status=404)
    assert error["error"]["code"] == "not_found"


def test_scheduled_tick_records_across_two_projects(world):
    world.agent("First project agent")
    store = _store(world)
    second_project, second_admin, second_agent = uid("project"), uid("principal"), uid("agent")
    with store.transaction():
        store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)",
                         (second_project, "Second project"))
        store.db.execute("INSERT INTO principals VALUES(?,?,?,?,?,?,?)",
                         (second_admin, "hash_" + uid("token"), "admin", second_project,
                          None, 0, 1))
        store.save("agent", second_project, second_admin, {
            "id": second_agent, "project_id": second_project, "display_name": "Second agent",
            "description": "", "created_at": now()})

    automation = world.app.state.workfloor_state
    automation._next_tick = 0
    automation.scheduled_tick()
    counts = {row[0]: row[1] for row in store.db.execute(
        "SELECT project, COUNT(*) FROM agent_state_history GROUP BY project")}
    assert counts.get(world.project) == 1
    assert counts.get(second_project) == 1
    second_rows = store.db.execute(
        "SELECT agent, state FROM agent_state_history WHERE project=?",
        (second_project,)).fetchall()
    assert [(row["agent"], row["state"]) for row in second_rows] == [
        (second_agent, "offline")]


def test_reap_retires_queued_controls_bound_to_expired_lease(world):
    nexus = world.agent("Reap nexus", ["pause"])
    ntoken = world.credential(nexus, coordinator=True)
    nrun = world.run(nexus, ntoken)
    lease = _lease(world, nexus, ntoken, nrun)
    worker = world.agent("Reap target", ["pause"])
    wtoken = world.credential(worker)
    wrun = world.run(worker, wtoken)
    control = _control(world, lease, wrun, "pause")
    assert control["state"] == "queued"

    service, admin = _service(world), _admin(world)
    _mutate_run(world, nrun["id"], last_seen_at=time.time() - 5000)
    reaped = ws.reap_stale_runs(service, admin, world.project)
    assert [item["run_id"] for item in reaped] == [nrun["id"]]
    assert _lease_body(world, lease["id"])["state"] == "expired"
    retired = _resource_body(world, control["id"])
    assert retired["state"] == "superseded"


def test_delete_run_retires_queued_controls(world):
    nexus = world.agent("Delete nexus", ["pause"])
    ntoken = world.credential(nexus, coordinator=True)
    nrun = world.run(nexus, ntoken)
    lease = _lease(world, nexus, ntoken, nrun)
    control = _control(world, lease, nrun, "pause")
    assert control["state"] == "queued"

    revision = _store(world).raw(nrun["id"], "run")["revision"]
    result = world.call("DELETE", f"runs/{nrun['id']}", {"expected_revision": revision})
    assert result["deleted"] is True
    assert _lease_body(world, lease["id"])["state"] == "released"
    assert _resource_body(world, control["id"])["state"] == "superseded"


def test_delete_agent_releases_lease_and_retires_queued_controls(world):
    nexus = world.agent("Delete lease nexus", ["pause"])
    ntoken = world.credential(nexus, coordinator=True)
    nrun = world.run(nexus, ntoken)
    lease = _lease(world, nexus, ntoken, nrun)
    worker = world.agent("Delete target", ["pause"])
    wtoken = world.credential(worker)
    wrun = world.run(worker, wtoken)
    control = _control(world, lease, wrun, "pause")
    assert control["state"] == "queued"
    _mutate_run(world, nrun["id"], status="completed")

    result = world.call("DELETE", f"agents/{nexus['id']}",
                        {"expected_revision": nexus["revision"]})
    assert result["deleted"] is True
    assert _lease_body(world, lease["id"])["state"] == "released"
    assert _resource_body(world, control["id"])["state"] == "superseded"


def test_delete_agent_removes_sessions_and_revokes_credential_records(world):
    agent = world.agent("Revoke me")
    token = world.credential(agent)
    run = world.run(agent, token)
    _mutate_run(world, run["id"], status="completed")
    store = _store(world)
    principal_id = store.db.execute(
        "SELECT id FROM principals WHERE token_hash=?", (hash_token(token),)).fetchone()[0]
    with store.transaction():
        store.db.execute(
            "INSERT INTO credential_records VALUES(?,?,?,?,?,?,?,?,?,?,?)",
            (principal_id, world.project, "agent", agent["id"], 0, 1, 1,
             "active", None, None, 0))
        store.db.execute("INSERT INTO sessions VALUES(?,?,?,?)",
                         ("session-" + principal_id, principal_id, "csrf", time.time() + 3600))

    result = world.call("DELETE", f"agents/{agent['id']}",
                        {"expected_revision": agent["revision"]})
    assert result["deleted"] is True
    assert result["principals_removed"] >= 1
    with store.lock:
        assert store.db.execute("SELECT COUNT(*) FROM sessions WHERE principal=?",
                                (principal_id,)).fetchone()[0] == 0
        record = store.db.execute(
            "SELECT state, revoked_at FROM credential_records WHERE principal=?",
            (principal_id,)).fetchone()
        assert record["state"] == "revoked" and record["revoked_at"]


def test_model_wiring_maps_workfloor_state_and_rejects_bad_config(tmp_path, world):
    config = {"workfloor_state": {
        "enabled": False, "interval_seconds": 30, "stale_run_after_seconds": 1200,
        "retention_seconds": 7200, "record_history": False, "reap_stale_runs": False}}
    path = tmp_path / "integrations.json"
    path.write_text(json.dumps(config), encoding="utf-8")
    options = integration_options(path)
    assert options["workfloor_state"] == config["workfloor_state"]
    automation = ws.WorkfloorStateAutomation(
        world.app, _service(world), **options["workfloor_state"])
    assert automation.enabled is False
    assert automation.interval_seconds == 30
    assert automation.stale_run_after_seconds == 1200
    assert automation.retention_seconds == 7200
    assert automation.record_history_enabled is False
    assert automation.reap_enabled is False

    path.write_text(json.dumps({"workfloor_state": {"unknown_key": 1}}), encoding="utf-8")
    with pytest.raises(ValueError):
        integration_options(path)

    path.write_text('{"workfloor_state": {"interval_seconds": NaN}}', encoding="utf-8")
    with pytest.raises(ValueError):
        integration_options(path)

    service = _service(world)
    for kwargs in ({"interval_seconds": float("nan")},
                   {"stale_run_after_seconds": float("inf")},
                   {"retention_seconds": True},
                   {"enabled": 1},
                   {"record_history": "yes"},
                   {"reap_stale_runs": 0}):
        with pytest.raises(ValueError):
            ws.WorkfloorStateAutomation(world.app, service, **kwargs)
