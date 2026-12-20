"""Floor supervisor: assigned-task dispatch, overdue conversation escalation, standup reminders."""
import json
import time

import pytest

from hivemind import floor_supervisor as fs
from hivemind.storage import uid
from tests.capability_harness import admin_principal_id, install_capability, row_count


def enable(world, **extra):
    policy = fs.SupervisorPolicy(enabled=True, operator_principal_id=admin_principal_id(world),
                                 project_ids=(world.project,), **extra)
    install_capability(world, fs, policy=policy)
    return world


@pytest.fixture
def sup(world):
    return enable(world)


def tick(world, token=None, key=None, status=200, **body):
    return world.call("POST", f"projects/{world.project}/supervisor:tick", body,
                      token=token, key=key, status=status)


def assigned_task(world, agent, title="Assigned work", project=None):
    project = project or world.project
    task = world.call("POST", "tasks", {"project_id": project, "title": title})
    store = world.app.state.store
    with store.transaction():
        body = {**task, "scheduling": {**(task.get("scheduling") or {}),
                                       "assigned_agent_id": agent["id"]}}
        return store.save("task", project, store.raw(task["id"])["owner"], body,
                          expected=task["revision"])


def create_workflow(world, sender, receiver, token, deadline_seconds=60):
    return world.call("POST", "conversation-requests", {
        "project_id": world.project, "message_id": uid("msg"), "from_agent": sender["id"],
        "to": receiver["id"], "thread_id": uid("thread"),
        "content": {"media_type": "text/plain", "text": "Please confirm the contract."},
        "response_deadline_seconds": deadline_seconds}, token=token)


def edit_workflow(world, workflow, **fields):
    store = world.app.state.store
    with store.transaction():
        row = store.raw(workflow["id"])
        body = {**json.loads(row["body"]), **fields}
        return store.save("conversation_request", world.project, row["owner"], body,
                          expected=row["revision"])


def agent_principal_id(world, agent):
    row = world.app.state.store.db.execute(
        "SELECT id FROM principals WHERE agent=? ORDER BY rowid DESC LIMIT 1",
        (agent["id"],)).fetchone()
    assert row is not None
    return row["id"]


def test_disabled_blocks_tick_and_reports_status(world):
    status = world.call("GET", f"projects/{world.project}/supervisor")
    assert status["enabled"] is False and status["last_report"] is None
    world.call("POST", f"projects/{world.project}/supervisor:tick", {}, status=409)
    assert world.app.state.floor_supervisor.scheduled_tick() is None
    assert world.call("GET", f"projects/{world.project}/supervisor")["last_report"] is None


def test_status_reports_policy(sup):
    status = sup.call("GET", f"projects/{sup.project}/supervisor")
    assert status == {"enabled": True, "project_id": sup.project, "dispatch_limit": 8,
                      "escalate_conversations": True, "standup_reminders": False,
                      "last_report": None}


def test_tick_is_operator_only(sup):
    agent = sup.agent("Plain")
    token = sup.credential(agent)
    tick(sup, token=token, status=403)
    observer = sup.credential(role="observer")
    tick(sup, token=observer, status=403)
    # Project members may still read the status shape, like other capability reads.
    assert sup.call("GET", f"projects/{sup.project}/supervisor", token=token)["enabled"] is True


def test_status_last_report_scoped_to_requested_project_and_operator(world):
    other = world.call("POST", "projects", {"title": "Other floor"})["project_id"]
    outside = world.call("POST", "projects", {"title": "Outside floor"})["project_id"]
    agent_one = world.agent("One")
    run_one = world.run(agent_one)
    task_one = assigned_task(world, agent_one, title="One work")
    agent_two = world.call("POST", "agents", {"project_id": other, "display_name": "Two"})
    run_two = world.call("POST", "runs", {"project_id": other, "agent_id": agent_two["id"]})
    task_two = assigned_task(world, agent_two, title="Two work", project=other)
    policy = fs.SupervisorPolicy(enabled=True, operator_principal_id=admin_principal_id(world),
                                 project_ids=(world.project, other), interval_seconds=0.0)
    install_capability(world, fs, policy=policy)
    report = world.app.state.floor_supervisor.scheduled_tick()
    by_project = {item["project_id"]: item for item in report}
    assert [entry["task_id"] for entry in by_project[world.project]["dispatched"]] == [
        task_one["id"]]
    assert [entry["task_id"] for entry in by_project[other]["dispatched"]] == [task_two["id"]]
    # Admin sees only the matching project's entry, never the other project's ids.
    admin_one = world.call("GET", f"projects/{world.project}/supervisor")
    assert admin_one["last_report"] == by_project[world.project]
    text_one = json.dumps(admin_one)
    for secret in (task_two["id"], run_two["id"], agent_two["id"], other):
        assert secret not in text_one
    admin_two = world.call("GET", f"projects/{other}/supervisor")
    assert admin_two["last_report"] == by_project[other]
    text_two = json.dumps(admin_two)
    for secret in (task_one["id"], run_one["id"], agent_one["id"], world.project):
        assert secret not in text_two
    # A project outside policy.project_ids never exposes a report entry.
    admin_outside = world.call("GET", f"projects/{outside}/supervisor")
    assert admin_outside["last_report"] is None
    # Non-operator project members get policy summary fields but no report entry.
    token_two = world.credential(agent_two, project=other)
    status_two = world.call("GET", f"projects/{other}/supervisor", token=token_two)
    assert status_two["last_report"] is None
    status_two_text = json.dumps(status_two)
    for secret in (task_one["id"], run_one["id"], agent_one["id"], task_two["id"],
                   run_two["id"]):
        assert secret not in status_two_text
    world.call("GET", f"projects/{world.project}/supervisor", token=token_two, status=404)
    token_one = world.credential(agent_one)
    status_one = world.call("GET", f"projects/{world.project}/supervisor", token=token_one)
    assert status_one["last_report"] is None
    status_one_text = json.dumps(status_one)
    for secret in (task_two["id"], run_two["id"], agent_two["id"]):
        assert secret not in status_one_text


def test_configured_operator_principal_sees_own_project_report_only(world):
    operator = world.agent("Operator")
    token = world.credential(operator)
    operator_id = agent_principal_id(world, operator)
    world.run(operator, token)
    task = assigned_task(world, operator, title="Operator work")
    plain = world.agent("Plain")
    plain_token = world.credential(plain)
    policy = fs.SupervisorPolicy(enabled=True, operator_principal_id=operator_id,
                                 project_ids=(world.project,), interval_seconds=0.0)
    install_capability(world, fs, policy=policy)
    report = world.app.state.floor_supervisor.scheduled_tick()
    assert [entry["task_id"] for entry in report[0]["dispatched"]] == [task["id"]]
    status = world.call("GET", f"projects/{world.project}/supervisor", token=token)
    assert status["last_report"] == report[0]
    plain_status = world.call("GET", f"projects/{world.project}/supervisor",
                              token=plain_token)
    assert plain_status["last_report"] is None
    assert task["id"] not in json.dumps(plain_status)


def test_non_member_gets_404_when_enabled_and_disabled(world):
    sup = enable(world)
    store = sup.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?,?)",
                         ("project_other", "Other"))
    outsider = sup.credential(role="agent", project="project_other")
    sup.call("GET", f"projects/{sup.project}/supervisor", token=outsider, status=404)
    tick(sup, token=outsider, status=404)
    install_capability(sup, fs, policy=fs.SupervisorPolicy())
    sup.call("GET", f"projects/{sup.project}/supervisor", token=outsider, status=404)
    tick(sup, token=outsider, status=404)
    tick(sup, status=409)


def test_dispatches_assigned_queued_task_to_live_idle_run_once(sup):
    agent = sup.agent("Builder")
    run = sup.run(agent)
    task = assigned_task(sup, agent)
    result = tick(sup)
    assert len(result["dispatched"]) == 1
    entry = result["dispatched"][0]
    assert entry["task_id"] == task["id"] and entry["run_id"] == run["id"]
    assert entry["execution_id"]
    detail = sup.call("GET", f"tasks/{task['id']}")
    assert (detail.get("execution") or {}).get("run_id") == run["id"]
    assert detail["status"] == "running"
    assert sup.call("GET", f"runs/{run['id']}")["task_id"] == task["id"]
    second = tick(sup)
    assert second["dispatched"] == []


def test_unassigned_task_is_not_dispatched(sup):
    agent = sup.agent("Builder")
    sup.run(agent)
    task = sup.call("POST", "tasks", {"project_id": sup.project, "title": "Pull only"})
    result = tick(sup)
    assert result["dispatched"] == []
    detail = sup.call("GET", f"tasks/{task['id']}")
    assert detail.get("execution") is None and detail["status"] == "queued"


def test_assigned_task_without_live_run_is_reported_not_dispatched(sup):
    agent = sup.agent("Builder")
    assigned_task(sup, agent)
    result = tick(sup)
    assert result["dispatched"] == []
    assert result["skipped"][0]["reason"] == "no_live_run"


def test_busy_and_terminal_runs_are_not_dispatch_targets(sup):
    agent = sup.agent("Builder")
    run = sup.run(agent)
    busy = assigned_task(sup, agent, title="First")
    first = tick(sup)
    assert [entry["task_id"] for entry in first["dispatched"]] == [busy["id"]]
    waiting = assigned_task(sup, agent, title="Second")
    second = tick(sup)
    assert second["dispatched"] == []
    assert {"task_id": waiting["id"], "reason": "no_live_run"} in second["skipped"]
    store = sup.app.state.store
    with store.transaction():
        row = store.raw(run["id"])
        body = {**json.loads(row["body"]), "status": "completed", "task_id": None}
        store.save("run", sup.project, row["owner"], body, expected=row["revision"])
    third = tick(sup)
    assert third["dispatched"] == []
    assert {"task_id": waiting["id"], "reason": "no_live_run"} in third["skipped"]


def test_dispatch_refusal_from_canonical_claim_conflict_is_skipped(sup):
    scope = sup.scope("website/conflict")
    agent = sup.agent("Builder")
    token = sup.credential(agent)
    sup.run(agent, token)
    holder = sup.agent("Holder")
    holder_token = sup.credential(holder)
    holder_run = sup.run(holder, holder_token)
    sup.claim(holder, holder_run, scope, holder_token)
    task = sup.call("POST", "tasks", {"project_id": sup.project,
                                      "title": "Conflicting work", "scope_ids": [scope["id"]]})
    store = sup.app.state.store
    with store.transaction():
        body = {**task, "scheduling": {**(task.get("scheduling") or {}),
                                       "assigned_agent_id": agent["id"]}}
        task = store.save("task", sup.project, store.raw(task["id"])["owner"], body,
                          expected=task["revision"])
    result = tick(sup)
    assert result["dispatched"] == []
    assert {"task_id": task["id"], "reason": "claim_conflict"} in result["skipped"]
    detail = sup.call("GET", f"tasks/{task['id']}")
    assert detail["status"] == "queued" and detail.get("execution") is None


def test_overdue_conversation_is_escalated_exactly_once(sup):
    sender = sup.agent("Sender")
    receiver = sup.agent("Receiver")
    sender_token = sup.credential(sender)
    workflow = create_workflow(sup, sender, receiver, sender_token)
    edit_workflow(sup, workflow, response_deadline=time.time() - 5)
    first = tick(sup)
    assert [item["request_id"] for item in first["escalated"]] == [workflow["id"]]
    assert first["escalated"][0]["escalation_id"]
    second = tick(sup)
    assert second["escalated"] == []
    assert row_count(sup, "conversation_escalation", sup.project) == 1
    detail = sup.call("GET", f"conversation-requests/{workflow['id']}")
    assert detail["state"] == "escalated" and detail["escalation_id"]


def test_only_overdue_open_workflows_are_escalated(sup):
    sender = sup.agent("Sender")
    receiver = sup.agent("Receiver")
    sender_token = sup.credential(sender)
    early = create_workflow(sup, sender, receiver, sender_token, deadline_seconds=600)
    answered = create_workflow(sup, sender, receiver, sender_token, deadline_seconds=600)
    edit_workflow(sup, answered, state="answered", response_deadline=time.time() - 5)
    cancelled = create_workflow(sup, sender, receiver, sender_token, deadline_seconds=600)
    edit_workflow(sup, cancelled, state="cancelled", response_deadline=time.time() - 5)
    due = create_workflow(sup, sender, receiver, sender_token, deadline_seconds=600)
    edit_workflow(sup, due, response_deadline=time.time() - 5)
    first = tick(sup)
    assert [item["request_id"] for item in first["escalated"]] == [due["id"]]
    assert early["id"] not in [item["request_id"] for item in first["escalated"]]
    second = tick(sup)
    assert second["escalated"] == []
    assert row_count(sup, "conversation_escalation", sup.project) == 1


def test_non_admin_operator_escalation_records_forbidden_without_raising(world):
    sender = world.agent("Sender")
    receiver = world.agent("Receiver")
    sender_token = world.credential(sender)
    receiver_token = world.credential(receiver)
    workflow = create_workflow(world, sender, receiver, sender_token, deadline_seconds=600)
    edit_workflow(world, workflow, response_deadline=time.time() - 5)
    install_capability(world, fs, policy=fs.SupervisorPolicy(
        enabled=True, operator_principal_id=agent_principal_id(world, receiver),
        project_ids=(world.project,)))
    result = tick(world, token=receiver_token)
    assert result["escalated"] == []
    assert result["conversation_skipped"] == [
        {"request_id": workflow["id"], "reason": "forbidden"}]
    assert row_count(world, "conversation_escalation", world.project) == 0


def test_non_admin_operator_dispatches_only_its_own_agents_runs(world):
    builder = world.agent("Builder")
    other = world.agent("Other")
    builder_token = world.credential(builder)
    world.run(builder)
    install_capability(world, fs, policy=fs.SupervisorPolicy(
        enabled=True, operator_principal_id=agent_principal_id(world, builder),
        project_ids=(world.project,)))
    mine = assigned_task(world, builder, title="Mine")
    theirs = assigned_task(world, other, title="Theirs")
    result = tick(world, token=builder_token)
    assert [entry["task_id"] for entry in result["dispatched"]] == [mine["id"]]
    assert {"task_id": theirs["id"], "reason": "no_live_run"} in result["skipped"]


def test_tick_validates_body_and_supports_idempotent_replay(sup):
    tick(sup, dispatch_limit=0, status=422)
    tick(sup, conversations_limit=33, status=422)
    tick(sup, unexpected=True, status=422)
    key = uid("key")
    first = tick(sup, key=key)
    replay = tick(sup, key=key)
    assert replay == first
    tick(sup, key=key, dispatch_limit=2, status=409)


def test_standup_reminders_create_one_task_per_agent_per_period(sup):
    worker = sup.agent("Writer")
    sup = enable(sup, standup_reminders=True)
    first = tick(sup)
    assert [item["agent_id"] for item in first["standups"]] == [worker["id"]]
    entry = first["standups"][0]
    task = sup.call("GET", f"tasks/{entry['task_id']}")
    assert task["status"] == "queued"
    assert task["scheduling"]["assigned_agent_id"] == worker["id"]
    assert task["supervisor"]["agent_id"] == worker["id"]
    assert task["supervisor"]["period_start"]
    second = tick(sup)
    assert second["standups"] == []
    assert row_count(sup, "task", sup.project) == 1


def test_standup_reminders_require_the_opt_in(sup):
    sup.agent("Writer")
    result = tick(sup)
    assert result["standups"] == []
    assert row_count(sup, "task", sup.project) == 0


def test_standup_reminder_suppressed_by_existing_brief(sup):
    worker = sup.agent("Writer")
    token = sup.credential(worker)
    sup = enable(sup, standup_reminders=True)
    brief = sup.call("POST", f"agents/{worker['id']}/standups",
                     {"markdown": "Done: shipped the contract review"}, token=token)
    assert brief["period_start"]
    result = tick(sup)
    assert result["standups"] == []
    assert row_count(sup, "task", sup.project) == 0


def test_standup_reminders_skip_demo_agents(sup):
    worker = sup.agent("Writer")
    demo = sup.agent("Demo writer")
    store = sup.app.state.store
    with store.transaction():
        row = store.raw(demo["id"])
        body = {**json.loads(row["body"]), "demo": True}
        store.save("agent", sup.project, row["owner"], body, expected=row["revision"])
    sup = enable(sup, standup_reminders=True)
    result = tick(sup)
    assert [item["agent_id"] for item in result["standups"]] == [worker["id"]]
    assert row_count(sup, "task", sup.project) == 1
    tasks = sup.call("GET", f"tasks?project_id={sup.project}")
    assert all((task.get("scheduling") or {}).get("assigned_agent_id") != demo["id"]
               for task in tasks)


def test_standup_limit_filters_briefed_agents_before_capping(sup):
    alpha = sup.agent("Alpha")
    zeta = sup.agent("Zeta")
    token = sup.credential(alpha)
    sup = enable(sup, standup_reminders=True)
    sup.call("POST", f"agents/{alpha['id']}/standups",
             {"markdown": "Done: brief"}, token=token)
    result = tick(sup, standup_limit=1)
    assert [item["agent_id"] for item in result["standups"]] == [zeta["id"]]
    assert row_count(sup, "task", sup.project) == 1


def test_standup_reminder_ignores_briefs_from_other_periods(sup):
    worker = sup.agent("Writer")
    token = sup.credential(worker)
    sup = enable(sup, standup_reminders=True)
    brief = sup.call("POST", f"agents/{worker['id']}/standups",
                     {"markdown": "Done: old work"}, token=token)
    store = sup.app.state.store
    with store.transaction():
        row = store.raw(brief["id"])
        body = {**json.loads(row["body"]), "period_start": "1970-01-01T00:00:00Z"}
        store.save("standup_update", sup.project, row["owner"], body,
                   expected=row["revision"])
    result = tick(sup)
    assert [item["agent_id"] for item in result["standups"]] == [worker["id"]]


def test_standup_reminder_respects_disabled_cadence(sup):
    sup.agent("Writer")
    sup.call("PUT", f"projects/{sup.project}/standup-settings", {"enabled": False})
    sup = enable(sup, standup_reminders=True)
    result = tick(sup)
    assert result["standups"] == []
    assert row_count(sup, "task", sup.project) == 0


def test_background_runner_dispatches_with_configured_operator(world):
    sup = enable(world, interval_seconds=0.0)
    agent = sup.agent("Builder")
    sup.run(agent)
    assigned_task(sup, agent)
    report = sup.app.state.floor_supervisor.scheduled_tick()
    assert report and report[0]["project_id"] == sup.project
    assert len(report[0]["dispatched"]) == 1
    status = sup.call("GET", f"projects/{sup.project}/supervisor")
    assert status["last_report"] == report[0]
    assert status["last_report"]["project_id"] == sup.project
    tasks = sup.call("GET", f"tasks?project_id={sup.project}")
    assert any((task.get("execution") or {}).get("id") for task in tasks)


def test_background_runner_requires_operator(world):
    install_capability(world, fs, policy=fs.SupervisorPolicy(
        enabled=True, operator_principal_id=None, project_ids=(world.project,)))
    with pytest.raises(fs.Problem) as error:
        world.app.state.floor_supervisor.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"
    install_capability(world, fs, policy=fs.SupervisorPolicy(
        enabled=True, operator_principal_id="principal_missing",
        project_ids=(world.project,)))
    with pytest.raises(fs.Problem) as error:
        world.app.state.floor_supervisor.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"
    install_capability(world, fs, policy=fs.SupervisorPolicy(
        enabled=True, operator_principal_id=admin_principal_id(world)))
    with pytest.raises(fs.Problem) as error:
        world.app.state.floor_supervisor.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"


def test_background_runner_ticks_only_policy_projects_and_contains_errors(world):
    sup = enable(world, interval_seconds=0.0)
    agent = sup.agent("Builder")
    sup.run(agent)
    assigned_task(sup, agent)
    other = world.call("POST", "projects", {"title": "Other floor"})["project_id"]
    other_agent = world.call("POST", "agents", {"project_id": other,
                                                "display_name": "Other"})
    world.call("POST", "runs", {"project_id": other, "agent_id": other_agent["id"]})
    other_task = assigned_task(world, other_agent, title="Other work", project=other)
    policy = fs.SupervisorPolicy(enabled=True,
                                 operator_principal_id=admin_principal_id(world),
                                 project_ids=("project_missing", world.project),
                                 interval_seconds=0.0)
    install_capability(world, fs, policy=policy)
    report = world.app.state.floor_supervisor.scheduled_tick()
    errors = [item for item in report if item.get("project_id") == "project_missing"]
    assert len(errors) == 1 and errors[0]["error"] == "not_found"
    successes = [item for item in report if item.get("project_id") == world.project]
    assert len(successes) == 1 and len(successes[0]["dispatched"]) == 1
    assert not any(item.get("project_id") == other for item in report)
    assert world.call("GET", f"tasks/{other_task['id']}").get("execution") is None


def test_background_runner_contains_generic_errors_and_continues(world, monkeypatch):
    sup = enable(world, interval_seconds=0.0)
    agent = sup.agent("Builder")
    sup.run(agent)
    task = assigned_task(sup, agent)
    broken = world.call("POST", "projects", {"title": "Broken floor"})["project_id"]
    policy = fs.SupervisorPolicy(enabled=True,
                                 operator_principal_id=admin_principal_id(world),
                                 project_ids=(broken, world.project), interval_seconds=0.0)
    install_capability(world, fs, policy=policy)
    runner = world.app.state.floor_supervisor
    original = runner.domain.tick

    def flaky(principal, project, body, runner=None):
        if project == broken:
            raise RuntimeError("secret operator detail")
        return original(principal, project, body, runner=runner)

    monkeypatch.setattr(runner.domain, "tick", flaky)
    report = runner.scheduled_tick()
    assert report[0] == {"project_id": broken, "error": "RuntimeError"}
    assert "secret" not in json.dumps(report)
    assert report[1]["project_id"] == world.project
    assert [entry["task_id"] for entry in report[1]["dispatched"]] == [task["id"]]
    assert runner.last_report == report
    status = world.call("GET", f"projects/{world.project}/supervisor")
    assert status["last_report"] == report[1]


def test_background_runner_rejects_deleted_missing_or_inactive_operator_agent(world):
    store = world.app.state.store
    deleted = world.agent("Deleted operator")
    world.credential(deleted)
    deleted_id = agent_principal_id(world, deleted)
    with store.transaction():
        store.db.execute("UPDATE resources SET deleted=1 WHERE id=?", (deleted["id"],))
    install_capability(world, fs, policy=fs.SupervisorPolicy(
        enabled=True, operator_principal_id=deleted_id, project_ids=(world.project,),
        interval_seconds=0.0))
    with pytest.raises(fs.Problem) as error:
        world.app.state.floor_supervisor.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"
    missing = world.agent("Missing operator")
    world.credential(missing)
    missing_id = agent_principal_id(world, missing)
    with store.transaction():
        store.db.execute("UPDATE principals SET agent=? WHERE id=?",
                         ("agent_missing", missing_id))
    install_capability(world, fs, policy=fs.SupervisorPolicy(
        enabled=True, operator_principal_id=missing_id, project_ids=(world.project,),
        interval_seconds=0.0))
    with pytest.raises(fs.Problem) as error:
        world.app.state.floor_supervisor.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"
    inactive = world.agent("Inactive operator")
    world.credential(inactive)
    inactive_id = agent_principal_id(world, inactive)
    with store.transaction():
        row = store.raw(inactive["id"])
        body = {**json.loads(row["body"]), "status": "inactive"}
        store.save("agent", world.project, row["owner"], body, expected=row["revision"])
    install_capability(world, fs, policy=fs.SupervisorPolicy(
        enabled=True, operator_principal_id=inactive_id, project_ids=(world.project,),
        interval_seconds=0.0))
    with pytest.raises(fs.Problem) as error:
        world.app.state.floor_supervisor.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"
    assert world.app.state.floor_supervisor.last_report is None


def test_policy_rejects_malformed_types():
    for kwargs in ({"enabled": "true"}, {"enabled": 1},
                   {"operator_principal_id": 123}, {"operator_principal_id": ""},
                   {"operator_principal_id": "x" * 129},
                   {"project_ids": ["proj"]}, {"project_ids": ("ok", 1)},
                   {"project_ids": ("",)}, {"project_ids": ("proj", "proj")},
                   {"project_ids": tuple(f"p{index}" for index in range(21))},
                   {"dispatch_limit": True}, {"dispatch_limit": 0}, {"dispatch_limit": 65},
                   {"interval_seconds": True}, {"interval_seconds": -1},
                   {"interval_seconds": 301},
                   {"escalate_conversations": "true"}, {"escalate_conversations": 1},
                   {"standup_reminders": "false"}, {"standup_reminders": 0}):
        with pytest.raises(ValueError):
            fs.SupervisorPolicy(**kwargs)
    policy = fs.SupervisorPolicy(enabled=True, operator_principal_id=None,
                                 project_ids=("proj",))
    assert policy.enabled is True and policy.dispatch_limit == 8


def test_integration_config_parses_strict_policy(tmp_path):
    from hivemind.model_wiring import integration_options
    path = tmp_path / "integration.json"
    path.write_text(json.dumps({"floor_supervisor": {"policy": {
        "enabled": True, "operator_principal_id": "p1", "project_ids": ["proj"],
        "interval_seconds": 10, "dispatch_limit": 4, "escalate_conversations": False,
        "standup_reminders": True}}}))
    options = integration_options(path)
    policy = options["floor_supervisor"]["policy"]
    assert policy.project_ids == ("proj",)
    assert policy.dispatch_limit == 4 and policy.standup_reminders is True
    assert policy.escalate_conversations is False and policy.interval_seconds == 10
    for section in ({"policy": {"enabled": True, "extra": 1}}, {"extra": 1},
                    {"policy": ["not", "an", "object"]}, "not-an-object"):
        path.write_text(json.dumps({"floor_supervisor": section}))
        with pytest.raises(ValueError):
            integration_options(path)


def test_integration_config_rejects_malformed_policy(tmp_path):
    from hivemind.model_wiring import integration_options
    path = tmp_path / "integration.json"
    bad_policies = [
        {"enabled": "false"},
        {"enabled": 1},
        {"enabled": True, "operator_principal_id": ""},
        {"enabled": True, "operator_principal_id": 12},
        {"enabled": True, "operator_principal_id": "x" * 129},
        {"enabled": True, "project_ids": ["ok", 2]},
        {"enabled": True, "project_ids": "proj"},
        {"enabled": True, "project_ids": ["ok"] * 21},
        {"enabled": True, "dispatch_limit": 0},
        {"enabled": True, "dispatch_limit": 65},
        {"enabled": True, "dispatch_limit": True},
        {"enabled": True, "interval_seconds": -1},
        {"enabled": True, "interval_seconds": 301},
        {"enabled": True, "escalate_conversations": "false"},
        {"enabled": True, "standup_reminders": 1},
    ]
    for policy in bad_policies:
        path.write_text(json.dumps({"floor_supervisor": {"policy": policy}}))
        with pytest.raises(ValueError):
            integration_options(path)
    path.write_text(json.dumps({"floor_supervisor": {"policy": {
        "enabled": True, "operator_principal_id": None, "project_ids": ["proj"]}}}))
    assert integration_options(path)["floor_supervisor"]["policy"].operator_principal_id is None
