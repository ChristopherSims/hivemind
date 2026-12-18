import time

from hivemind.storage import now, uid
from test_task_execution import checkpoint, start


def binding(runtime="hermes", role="writer"):
    return {"runtime": runtime, "mode": "interactive", "role": role}


def create_run(world, agent, runtime="hermes", token=None, status=200, **extra):
    return world.call("POST", "runs", {
        "project_id": world.project, "agent_id": agent["id"],
        "runtime_binding": binding(runtime), **extra}, token, status=status)


def change_status(world, agent, run, token, status):
    current = world.call("GET", f"runs/{run['id']}")
    response = world.call("POST", "events:batch", {"events": [{
        "event_id": uid("evt"), "type": "hivemind.context.run.status_changed",
        "agent_id": agent["id"], "run_id": run["id"], "project_id": world.project,
        "occurred_at": now(),
        "source": {"source_id": uid("source"), "kind": "runtime_hook", "sequence": 0,
                   "attribution": "confirmed"},
        "data": {"status": status, "expected_revision": current["control_revision"]},
    }]}, token)
    assert response[0]["accepted"]
    return world.call("GET", f"runs/{run['id']}")


def release(world, run, revision, token=None, key=None, reason="Move Emily between runtimes", status=200):
    return world.call("POST", f"runs/{run['id']}:release", {
        "expected_control_revision": revision,
        "reason": reason,
    }, token, key=key, status=status)


def mutate_run(world, run_id, **changes):
    import json

    store = world.app.state.store
    with store.transaction():
        row = store.raw(run_id, "run")
        body = json.loads(row["body"])
        body.update(changes)
        store.save("run", row["project"], row["owner"], body, expected=row["revision"])


def test_release_requires_operator_and_rejects_live_run(world):
    agent = world.agent("Emily")
    token = world.credential(agent)
    run = create_run(world, agent, token=token)

    forbidden = release(world, run, run["control_revision"], token, status=403)
    assert forbidden["error"]["code"] == "operator_required"
    observer = world.credential(role="observer")
    release(world, run, run["control_revision"], observer, status=403)

    live = release(world, run, run["control_revision"], status=409)
    assert live["error"]["code"] == "run_release_active"
    stored = world.call("GET", f"runs/{run['id']}")
    assert stored["status"] == "running"
    assert stored["control_revision"] == run["control_revision"]
    assert stored["runtime_binding"]["state"] == "active"
    assert "runtime_release" not in stored


def test_release_paused_run_fences_old_execution_and_replays_idempotently(world):
    agent = world.agent("Emily")
    token = world.credential(agent)
    run = create_run(world, agent, token=token)
    scope = world.scope("tasks/handoff", paths=["src"])
    task = world.call("POST", "tasks", {
        "project_id": world.project, "title": "Implement handoff", "scope_ids": [scope["id"]]})
    claim = world.claim(agent, run, scope, token)
    active = start(world, task, run, token)
    proof = world.post("Hermes checkpoint evidence", token=token)
    payload = checkpoint(active, run, summary="Hermes work before switch",
                         evidence_refs=[{"kind": "board_post", "id": proof["id"]}])
    progress = world.call("POST", f"tasks/{task['id']}:checkpoint", payload, token)
    paused = change_status(world, agent, run, token, "paused")
    assert paused["status"] == "paused"
    before_task = world.call("GET", f"tasks/{task['id']}")

    released = release(world, run, paused["control_revision"], key="release-hermes",
                       reason="Move Emily from Hermes to Codex")
    assert released["status"] == "cancelled"
    assert released["control_revision"] == paused["control_revision"] + 1
    assert released["runtime_binding"]["state"] == "released"
    assert released["runtime_binding"]["released_at"]
    assert released["runtime_release"]["reason"] == "Move Emily from Hermes to Codex"
    assert released["runtime_release"]["from_status"] == "paused"

    replay = release(world, run, paused["control_revision"], key="release-hermes",
                     reason="Move Emily from Hermes to Codex")
    assert replay == released
    conflict = release(world, run, paused["control_revision"], key="release-hermes",
                       reason="A different reason", status=409)
    assert conflict["error"]["code"] == "idempotency_conflict"
    stale = release(world, run, paused["control_revision"], key="release-hermes-again", status=412)
    assert stale["error"]["code"] == "revision_conflict"

    after_task = world.call("GET", f"tasks/{task['id']}")
    assert after_task["status"] == "running"
    assert after_task["execution"]["id"] == before_task["execution"]["id"]
    assert after_task["execution"]["progress"] == 40
    assert after_task["execution"]["checkpoint"]["summary"] == "Hermes work before switch"
    assert after_task["execution"]["checkpoint"]["id"] == progress["execution"]["checkpoint"]["id"]
    claims = world.call("GET", f"work-claims?project_id={world.project}", token=token)
    assert [item["id"] for item in claims if item["run_id"] == run["id"]] == [claim["id"]]
    assert claims[0]["state"] == "active"
    fenced = world.call("POST", f"tasks/{task['id']}:checkpoint",
                        checkpoint(after_task, run, progress=60, summary="Old harness writes"),
                        token, status=409)
    assert fenced["error"]["code"] == "task_not_running"
    permit = world.call("POST", f"runs/{run['id']}/permits:check",
                        {"scope_ids": [scope["id"]]}, token, status=403)
    assert permit["error"]["code"] == "mutation_not_permitted"


def test_release_allows_stale_heartbeat_and_terminal_run(world):
    stale_agent = world.agent("Stale Emily")
    stale_token = world.credential(stale_agent)
    stale_run = create_run(world, stale_agent, token=stale_token)
    mutate_run(world, stale_run["id"], last_seen_at=time.time() - 31)
    released = release(world, stale_run, stale_run["control_revision"])
    assert released["status"] == "cancelled"
    assert released["runtime_binding"]["state"] == "released"
    assert released["runtime_release"]["from_status"] == "running"

    done_agent = world.agent("Done Emily")
    done_token = world.credential(done_agent)
    done_run = create_run(world, done_agent, token=done_token)
    response = world.call("POST", "events:batch", {"events": [{
        "event_id": uid("evt"), "type": "hivemind.context.run.ended",
        "agent_id": done_agent["id"], "run_id": done_run["id"], "project_id": world.project,
        "occurred_at": now(),
        "source": {"source_id": uid("source"), "kind": "runtime_hook", "sequence": 0,
                   "attribution": "confirmed"},
        "data": {"status": "completed", "expected_revision": done_run["control_revision"]},
    }]}, done_token)
    assert response[0]["accepted"]
    terminal = world.call("GET", f"runs/{done_run['id']}")
    released = release(world, done_run, terminal["control_revision"])
    assert released["status"] == "cancelled"
    assert released["control_revision"] == terminal["control_revision"] + 1
    assert released["runtime_binding"]["state"] == "released"
    assert released["runtime_release"]["from_status"] == "completed"


def test_nexus_lease_blocks_run_release_until_explicit_release(world):
    emily = world.agent("Emily Nexus")
    token = world.credential(emily, coordinator=True)
    run = create_run(world, emily, token=token)
    lease = world.call("POST", f"projects/{world.project}/nexus:acquire",
                       {"agent_id": emily["id"], "run_id": run["id"]}, token)
    assert lease["coordinator_epoch"] >= 1
    paused = change_status(world, emily, run, token, "paused")

    other = world.agent("Other Nexus")
    other_token = world.credential(other, coordinator=True)
    other_run = create_run(world, other, token=other_token)
    blocked_acquire = world.call("POST", f"projects/{world.project}/nexus:acquire",
                                 {"agent_id": other["id"], "run_id": other_run["id"]},
                                 other_token, status=409)
    assert blocked_acquire["error"]["code"] == "coordinator_already_active"

    blocked = release(world, run, paused["control_revision"], status=409)
    assert blocked["error"]["code"] == "nexus_lease_active"
    unchanged = world.call("GET", f"runs/{run['id']}")
    assert unchanged["status"] == "paused"
    assert unchanged["runtime_binding"]["state"] == "active"

    world.call("POST", f"projects/{world.project}/nexus:release", {}, token)
    released = release(world, run, paused["control_revision"])
    assert released["status"] == "cancelled"
    assert released["runtime_binding"]["state"] == "released"

    codex = create_run(world, emily, runtime="codex", token=token)
    new_lease = world.call("POST", f"projects/{world.project}/nexus:acquire",
                           {"agent_id": emily["id"], "run_id": codex["id"]}, token)
    assert new_lease["coordinator_epoch"] > lease["coordinator_epoch"]
    stale_epoch = world.call("POST", "controls", {
        "project_id": world.project, "target_run_id": run["id"], "action": "cancel",
        "target_run_revision": released["control_revision"],
        "coordinator_epoch": lease["coordinator_epoch"], "reason": "Old harness tries to cancel",
    }, token, status=409)
    assert stale_epoch["error"]["code"] == "stale_coordinator_epoch"
    terminal_target = world.call("POST", "controls", {
        "project_id": world.project, "target_run_id": run["id"], "action": "cancel",
        "target_run_revision": released["control_revision"],
        "coordinator_epoch": new_lease["coordinator_epoch"], "reason": "Cancel released run",
    }, token, status=409)
    assert terminal_target["error"]["code"] == "terminal_run"


def test_hermes_to_codex_same_agent_resume_preserves_identity(world):
    emily = world.agent("Emily")
    token = world.credential(emily)
    scope = world.scope("tasks/export", paths=["export"])
    task = world.call("POST", "tasks", {
        "project_id": world.project, "title": "Implement export", "scope_ids": [scope["id"]]})
    hermes = create_run(world, emily, runtime="hermes", token=token)
    assert hermes["runtime_binding"]["runtime"] == "hermes"
    old_claim = world.claim(emily, hermes, scope, token)
    active = start(world, task, hermes, token)
    proof = world.post("Hermes checkpoint evidence", token=token)
    payload = checkpoint(active, hermes, summary="Export checkpoint from Hermes",
                         evidence_refs=[{"kind": "board_post", "id": proof["id"]}])
    progress = world.call("POST", f"tasks/{task['id']}:checkpoint", payload, token)
    memory = world.call("POST", "memories", {
        "project_id": world.project, "title": "Emily durable note",
        "scope_kind": "agent", "scope_owner_id": emily["id"],
        "content": {"media_type": "text/plain", "text": "Export approach stays with Emily"},
        "evidence_refs": [{"kind": "board_post", "id": proof["id"],
                           "revision": proof["revision"]}],
    }, token)
    nadia = world.agent("Nadia")
    nadia_token = world.credential(nadia)
    message = world.call("POST", "messages", {
        "message_id": uid("msg"), "project_id": world.project,
        "from": nadia["id"], "to": emily["id"], "type": "inform",
        "thread_id": uid("thread"),
        "content": {"media_type": "text/plain", "text": "Please finish the export in Codex"},
    }, nadia_token)
    assert message["to"] == emily["id"]

    paused = change_status(world, emily, hermes, token, "paused")
    released = release(world, hermes, paused["control_revision"], key="release-hermes",
                       reason="Move Emily from Hermes to Codex")
    assert released["status"] == "cancelled"
    assert released["runtime_binding"]["state"] == "released"
    assert released["control_revision"] == paused["control_revision"] + 1

    current_task = world.call("GET", f"tasks/{task['id']}")
    old_blocked = world.call("POST", f"tasks/{task['id']}:checkpoint",
                             checkpoint(current_task, hermes, progress=60,
                                        summary="Old Hermes run writes"),
                             token, status=409)
    assert old_blocked["error"]["code"] == "task_not_running"
    world.call("POST", f"runs/{hermes['id']}/permits:check",
               {"scope_ids": [scope["id"]]}, token, status=403)
    claims = world.call("GET", f"work-claims?project_id={world.project}", token=token)
    assert [item["id"] for item in claims if item["run_id"] == hermes["id"]] == [old_claim["id"]]

    released_claim = world.call("DELETE", f"work-claims/{old_claim['id']}",
                                {"expected_revision": old_claim["revision"]}, token)
    assert released_claim["state"] == "released"
    codex = create_run(world, emily, runtime="codex", token=token)
    assert codex["runtime_binding"]["runtime"] == "codex"
    assert codex["runtime_binding"]["state"] == "active"
    assert codex["id"] != hermes["id"]
    codex_claim = world.claim(emily, codex, scope, token)
    assert codex_claim["run_id"] == codex["id"]

    current_task = world.call("GET", f"tasks/{task['id']}")
    recovered = world.call("POST", f"tasks/{task['id']}:start", {
        "expected_revision": current_task["revision"], "run_id": codex["id"], "recover": True,
    }, token)
    assert recovered["execution"]["id"] != active["execution"]["id"]
    assert recovered["execution"]["agent_id"] == emily["id"]
    assert recovered["execution"]["run_id"] == codex["id"]
    assert recovered["execution"]["progress"] == 40
    assert recovered["execution"]["checkpoint"]["id"] == progress["execution"]["checkpoint"]["id"]
    assert recovered["execution"]["checkpoint"]["summary"] == "Export checkpoint from Hermes"
    assert recovered["execution"]["checkpoint"]["evidence_refs"][0]["id"] == proof["id"]
    assert recovered["status"] == "running"

    old_fenced = world.call("POST", f"tasks/{task['id']}:checkpoint",
                            checkpoint(recovered, hermes, progress=80,
                                       summary="Old Hermes execution writes again"),
                            token, status=409)
    assert old_fenced["error"]["code"] == "stale_task_execution"
    fetched_memory = world.call("GET", f"memories/{memory['id']}", token=token)
    assert fetched_memory["scope_owner_id"] == emily["id"]
    fetched_message = world.call("GET", f"messages/{message['id']}", token=token)
    assert fetched_message["to"] == emily["id"]
    fetched_task = world.call("GET", f"tasks/{task['id']}", token=token)
    assert fetched_task["execution"]["agent_id"] == emily["id"]
    bindings = world.call("GET", f"agents/{emily['id']}/bindings?project_id={world.project}")
    by_run = {item["run_id"]: item for item in bindings["bindings"]}
    assert by_run[hermes["id"]]["runtime"] == "hermes"
    assert by_run[hermes["id"]]["state"] == "released"
    assert by_run[codex["id"]]["runtime"] == "codex"
    assert by_run[codex["id"]]["state"] == "active"

    duplicate = create_run(world, emily, runtime="droid", token=token, status=409)
    assert duplicate["error"]["code"] == "agent_writer_active"
