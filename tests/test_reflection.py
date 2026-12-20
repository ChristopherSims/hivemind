"""Reflection: decided verifications become one proposed agent memory and optional draft playbook."""
import json
from pathlib import Path

import pytest

from hivemind import playbooks as pb
from hivemind import reflection as rf
from hivemind import verification as v
from hivemind.storage import digest, uid
from tests.capability_harness import admin_principal_id, install_capability, row_count

_DEFAULT = object()


class SyntheticRunner:
    def __init__(self, returncode=0, stdout=b"", stderr=b""):
        self.returncode, self.stdout, self.stderr = returncode, stdout, stderr

    def __call__(self, command):
        return self.returncode, self.stdout, self.stderr


def enable(world, playbook_propose=_DEFAULT, **extra):
    install_capability(world, pb, policy=pb.PlaybookPolicy(enabled=True))
    policy = rf.ReflectionPolicy(enabled=True, operator_principal_id=admin_principal_id(world),
                                 project_ids=(world.project,), **extra)
    if playbook_propose is _DEFAULT:
        playbook_propose = world.app.state.playbooks.propose_from_verification
    install_capability(world, rf, policy=policy, playbook_propose=playbook_propose)
    return world


def tick(world, token=None, key=None, status=200, **body):
    return world.call("POST", f"projects/{world.project}/reflections:tick", body,
                      token=token, key=key, status=status)


def install_verification(world):
    root = Path(world.app.state.store.directory) / "workspace"
    root.mkdir(exist_ok=True)
    verifier = v.TrustedVerifier(root, {"suite": ["pytest", "-q"]},
                                 runner=SyntheticRunner(stdout=b"3 passed\n"))
    install_capability(world, v, verifier=verifier)


def start_verification_task(world, *, title="Fix login", description="Repair the login flow.",
                            report=None):
    worker = world.agent("Builder")
    token = world.credential(worker)
    run = world.run(worker, token)
    scope = world.scope(f"tasks/reflect/{uid('scope')}", paths=["export"])
    task = world.call("POST", "tasks", {"project_id": world.project, "title": title,
                                        "description": description, "scope_ids": [scope["id"]]})
    world.claim(worker, run, scope, token)
    active = world.call("POST", f"tasks/{task['id']}:start",
                        {"expected_revision": task["revision"], "run_id": run["id"]}, token)
    checkpoint = world.call("POST", f"tasks/{task['id']}:checkpoint", {
        "expected_revision": active["revision"], "run_id": run["id"],
        "execution_id": active["execution"]["id"], "checkpoint_id": uid("checkpoint"),
        "status": "completed", "progress": 100, "summary": "Export implemented",
        "report": report if report is not None else {
            "risks": ["Flaky upstream"], "blockers": ["Waiting on review"]}}, token)
    return worker, token, run, checkpoint


def submit_verification(world, token, task, run,
                        summary="Export implemented; unit tests reported passing"):
    return world.call("POST", "verifications", {
        "task_id": task["id"], "run_id": run["id"], "execution_id": task["execution"]["id"],
        "completion_claimed": True, "summary": summary, "artifact_refs": [],
        "test_evidence": []}, token)


def assign_reviewer(world, verification, reviewer):
    return world.call("POST", f"verifications/{verification['id']}:assign-reviewer",
                      {"expected_revision": verification["revision"],
                       "reviewer_agent_id": reviewer["id"]})


def trusted_check(world, verification):
    return world.call("POST", f"verifications/{verification['id']}:check",
                      {"expected_revision": verification["revision"], "check_name": "suite",
                       "artifact_paths": []})


def decide(world, verification, decision="verified", reason="Independent review", **extra):
    return world.call("POST", f"verifications/{verification['id']}:decide",
                      {"expected_revision": verification["revision"], "decision": decision,
                       "reason": reason, **extra})


def decided_verification(world, *, decision="verified", reason="Independent review",
                         title="Fix login", description="Repair the login flow.",
                         correction_items=None):
    install_verification(world)
    worker, token, run, task = start_verification_task(world, title=title, description=description)
    verification = submit_verification(world, token, task, run)
    reviewer = world.agent("Reviewer")
    verification = assign_reviewer(world, verification, reviewer)
    if decision == "verified":
        verification = trusted_check(world, verification)
    extra = {"correction_items": correction_items} if correction_items is not None else {}
    verification = decide(world, verification, decision=decision, reason=reason, **extra)
    return worker, token, task, verification


def save_verification(world, *, agent_id, task_id, status="verified", checks=None,
                      reason="Trusted checks passed", summary="Work reported done.",
                      corrections=None, project_id=None, **overrides):
    project = project_id or world.project
    store = world.app.state.store
    review = {"decision": status, "reason": reason, "trust": "independent_review"} \
        if reason is not None else None
    body = {
        "id": uid("verification"), "project_id": project, "task_id": task_id,
        "title": "Verification for task",
        "content": {"media_type": "text/plain", "text": summary},
        "agent_id": agent_id, "status": status,
        "reported": {"completion_claimed": True, "summary": summary,
                     "reported_by_agent_id": agent_id, "trust": "self_reported",
                     "objective": False},
        "checks": [{"name": "unit", "ok": True}] if checks is None else checks,
        "test_evidence": [], "evidence_refs": [], "review": review,
        "corrections": corrections if corrections is not None else {
            "cycles": 0, "open_ids": [], "resolved_ids": []},
    }
    body.update(overrides)
    with store.transaction():
        return store.save("verification", project, admin_principal_id(world), body)


def agent_principal_id(world, agent):
    row = world.app.state.store.db.execute(
        "SELECT id FROM principals WHERE agent=? ORDER BY rowid DESC LIMIT 1",
        (agent["id"],)).fetchone()
    assert row is not None
    return row["id"]


def test_disabled_by_default_shape_and_tick_refusal(world):
    assert world.call("GET", f"projects/{world.project}/reflections") == {
        "enabled": False, "records": []}
    error = world.call("POST", f"projects/{world.project}/reflections:tick", {}, status=409)
    assert error["error"]["code"] == "reflection_disabled"
    assert world.app.state.reflection.scheduled_tick() is None


def test_operator_gating_and_non_member_404_order(world):
    world = enable(world)
    agent = world.agent("Plain")
    agent_token = world.credential(agent)
    denied = tick(world, token=agent_token, status=403)
    assert denied["error"]["code"] == "operator_required"
    observer = world.credential(role="observer")
    denied = tick(world, token=observer, status=403)
    assert denied["error"]["code"] == "operator_required"
    human = world.credential(role="human")
    denied = tick(world, token=human, status=403)
    assert denied["error"]["code"] == "operator_must_be_admin"
    allowed = tick(world)
    assert allowed["project_id"] == world.project and allowed["created"] == []
    assert world.call("GET", f"projects/{world.project}/reflections",
                      token=agent_token)["enabled"] is True
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?,?)",
                         ("project_other", "Other"))
    outsider = world.credential(role="agent", project="project_other")
    world.call("GET", f"projects/{world.project}/reflections", token=outsider, status=404)
    tick(world, token=outsider, status=404)
    install_capability(world, rf, policy=rf.ReflectionPolicy())
    world.call("GET", f"projects/{world.project}/reflections", token=outsider, status=404)
    tick(world, token=outsider, status=404)
    tick(world, status=409)
    assert world.call("GET", f"projects/{world.project}/reflections") == {
        "enabled": False, "records": []}


def test_verified_real_flow_produces_memory_and_draft_playbook_once(world):
    world = enable(world, interval_seconds=0.0)
    worker, token, task, verification = decided_verification(
        world, reason="Trusted checks passed")
    first = tick(world)
    assert len(first["created"]) == 1
    entry = first["created"][0]
    assert entry["verification_id"] == verification["id"]
    assert entry["record_id"] == digest(["reflection", verification["id"],
                                         verification["revision"]])
    memory = world.call("GET", f"memories/{entry['memory_id']}", token=token)
    assert memory["status"] == "proposed" and memory["origin"] == "extracted"
    assert memory["scope_kind"] == "agent" and memory["scope_owner_id"] == worker["id"]
    assert memory["private"] is True and memory["labels"] == ["reflection"]
    assert memory["title"] == "Lesson: Fix login"
    text = memory["content"]["text"]
    assert text.startswith("Task: Fix login")
    assert "Outcome: verified" in text
    assert "Review reason: Trusted checks passed" in text
    assert "Producer summary: Export implemented; unit tests reported passing" in text
    assert "Trusted checks: suite=pass" in text
    assert "Checkpoint: Export implemented" in text
    assert "Risks: Flaky upstream" in text
    assert "Blockers: Waiting on review" in text
    assert len(text.encode("utf-8")) <= 4000
    assert memory["evidence_refs"] == [
        {"kind": "task", "id": task["id"], "revision": task["revision"]}]
    assert memory["extraction"]["method"] == "reflection-v1"
    assert memory["extraction"]["agent_id"] == worker["id"]
    assert memory["extraction"]["verification_id"] == verification["id"]
    assert memory["extraction"]["source_revision"] == verification["revision"]
    playbook = world.call("GET", f"playbooks/{entry['playbook_id']}")
    assert playbook["status"] == "draft"
    assert playbook["acceptance_checks"] == ["suite"]
    assert playbook["instructions"] == "Repair the login flow."
    assert playbook["proposal"] == {
        "task_id": task["id"], "task_revision": task["revision"],
        "verification_id": verification["id"]}
    # A fresh install (simulating a restarted process) must not duplicate anything.
    world = enable(world, interval_seconds=0.0)
    second = tick(world)
    assert second["created"] == []
    assert row_count(world, "reflection_record") == 1
    assert row_count(world, "memory", world.project) == 1
    assert row_count(world, "playbook", world.project) == 1
    listed = world.call("GET", f"projects/{world.project}/reflections")
    assert listed["enabled"] is True and len(listed["records"]) == 1
    assert listed["records"][0]["id"] == entry["record_id"]


@pytest.mark.parametrize("decision,reason,extra", [
    ("needs_corrections", "Please add tests", {"correction_items": ["Add regression tests"]}),
    ("rejected", "Wrong approach", {}),
])
def test_non_verified_decisions_make_memory_only(world, decision, reason, extra):
    world = enable(world, interval_seconds=0.0)
    worker, token, task, verification = decided_verification(
        world, decision=decision, reason=reason, **extra)
    result = tick(world)
    assert len(result["created"]) == 1
    entry = result["created"][0]
    assert entry["playbook_id"] is None
    memory = world.call("GET", f"memories/{entry['memory_id']}", token=token)
    assert memory["status"] == "proposed" and memory["origin"] == "extracted"
    assert memory["labels"] == ["reflection"]
    assert memory["scope_kind"] == "agent" and memory["scope_owner_id"] == worker["id"]
    text = memory["content"]["text"]
    assert f"Outcome: {decision}" in text
    assert f"Review reason: {reason}" in text
    if decision == "needs_corrections":
        assert "Corrections requested: Add regression tests" in text
    assert row_count(world, "playbook", world.project) == 0
    assert row_count(world, "reflection_record") == 1


def test_pending_verification_is_not_processed(world):
    world = enable(world, interval_seconds=0.0)
    install_verification(world)
    worker, token, run, task = start_verification_task(world)
    submit_verification(world, token, task, run)
    result = tick(world)
    assert result["created"] == [] and result["skipped"] == []
    assert row_count(world, "reflection_record") == 0
    assert row_count(world, "memory", world.project) == 0


def test_missing_producer_missing_task_and_malformed_row_are_tolerated(world):
    world = enable(world, interval_seconds=0.0)
    worker = world.agent("Builder")
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Fix login"})
    no_producer = save_verification(world, agent_id=None, task_id=task["id"])
    no_task = save_verification(world, agent_id=worker["id"], task_id="task_missing")
    malformed = save_verification(world, agent_id=worker["id"], task_id=task["id"],
                                  checks="not-a-list", review="not-a-dict",
                                  corrections=["not", "a", "dict"], reported={"summary": 7})
    good = save_verification(world, agent_id=worker["id"], task_id=task["id"])
    result = tick(world)
    reasons = {item["verification_id"]: item["reason"] for item in result["skipped"]}
    assert reasons[no_producer["id"]] == "no_producer"
    assert reasons[no_task["id"]] == "task_unavailable"
    created = {item["verification_id"]: item for item in result["created"]}
    assert set(created) == {malformed["id"], good["id"]}
    assert created[good["id"]]["playbook_id"]
    assert created[malformed["id"]]["playbook_id"] is None
    memory = world.call("GET", f"memories/{created[malformed['id']]['memory_id']}")
    assert memory["status"] == "proposed"
    text = memory["content"]["text"]
    assert text.startswith("Task: Fix login") and "Outcome: verified" in text
    assert "not-a-list" not in text and len(text.encode("utf-8")) <= 4000


def test_reflection_text_is_total_deterministic_and_byte_bounded():
    text = rf.reflection_text({"title": 7, "execution": "bad"},
                              {"status": ["x"], "checks": "nope", "review": 5,
                               "corrections": [], "reported": "bad"})
    assert text.startswith("Task: Untitled task")
    assert "Outcome: unknown" in text
    assert len(text.encode("utf-8")) <= 4000
    big_task = {"title": "u" * 512, "execution": {"checkpoint": {
        "summary": "u" * 1024,
        "report": {"risks": ["u" * 1024], "blockers": ["u" * 1024]}}}}
    big_verification = {"status": "verified", "reported": {"summary": "u" * 1024},
                        "review": {"reason": "u" * 1024},
                        "checks": [{"name": "u" * 128, "ok": True}],
                        "corrections": {"open_ids": []}}
    first = rf.reflection_text(big_task, big_verification)
    second = rf.reflection_text(big_task, big_verification)
    assert first == second and len(first.encode("utf-8")) <= 4000
    multibyte = rf.reflection_text(
        {"title": "\u00fc" * 512, "execution": {"checkpoint": {
            "summary": "\u00fc" * 1024,
            "report": {"risks": ["\u00fc" * 1024], "blockers": ["\u00fc" * 1024]}}}},
        {"status": "verified", "reported": {"summary": "\u00fc" * 1024},
         "review": {"reason": "\u00fc" * 1024},
         "checks": [{"name": "\u00fc" * 128, "ok": True}], "corrections": {"open_ids": []}})
    assert multibyte == rf.reflection_text(
        {"title": "\u00fc" * 512, "execution": {"checkpoint": {
            "summary": "\u00fc" * 1024,
            "report": {"risks": ["\u00fc" * 1024], "blockers": ["\u00fc" * 1024]}}}},
        {"status": "verified", "reported": {"summary": "\u00fc" * 1024},
         "review": {"reason": "\u00fc" * 1024},
         "checks": [{"name": "\u00fc" * 128, "ok": True}], "corrections": {"open_ids": []}})
    assert len(multibyte.encode("utf-8")) <= 4000


def test_tick_limit_caps_and_replays_idempotently(world):
    world = enable(world, interval_seconds=0.0)
    worker = world.agent("Builder")
    task_a = world.call("POST", "tasks", {"project_id": world.project, "title": "Task A"})
    task_b = world.call("POST", "tasks", {"project_id": world.project, "title": "Task B"})
    first_verification = save_verification(world, agent_id=worker["id"], task_id=task_a["id"])
    second_verification = save_verification(world, agent_id=worker["id"], task_id=task_b["id"])
    first = tick(world, limit=1)
    assert len(first["created"]) == 1
    second = tick(world)
    assert len(second["created"]) == 1
    assert {first["created"][0]["verification_id"],
            second["created"][0]["verification_id"]} == {first_verification["id"],
                                                          second_verification["id"]}
    third = tick(world)
    assert third["created"] == []
    assert row_count(world, "reflection_record") == 2
    for bad in ({"limit": 0}, {"limit": 65}, {"limit": True}, {"unexpected": True}):
        tick(world, status=422, **bad)
    key = uid("key")
    replay_first = tick(world, key=key)
    replay_second = tick(world, key=key)
    assert replay_second == replay_first


def test_playbook_hook_runs_only_for_verified_with_loaded_bodies_and_handles_none(world):
    worker = world.agent("Builder")
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Fix login"})
    verified = save_verification(world, agent_id=worker["id"], task_id=task["id"],
                                 status="verified")
    save_verification(world, agent_id=worker["id"], task_id=task["id"], status="rejected")
    calls = []

    def hook(principal, project_id, task_body, verification_body):
        calls.append((principal, project_id, task_body, verification_body))
        return None

    world = enable(world, playbook_propose=hook, interval_seconds=0.0)
    result = tick(world)
    assert len(result["created"]) == 2
    assert all(item["playbook_id"] is None for item in result["created"])
    assert len(calls) == 1
    principal, project_id, task_body, verification_body = calls[0]
    assert principal["role"] == "admin" and project_id == world.project
    assert task_body["id"] == task["id"] and task_body["project_id"] == world.project
    assert task_body["revision"] >= 1
    assert verification_body["id"] == verified["id"]
    assert verification_body["project_id"] == world.project
    assert verification_body["status"] == "verified"


def test_playbook_hook_skipped_when_policy_disabled_or_hook_absent(world):
    worker = world.agent("Builder")
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Fix login"})
    save_verification(world, agent_id=worker["id"], task_id=task["id"], status="verified")
    calls = []

    def exploding(*args, **kwargs):
        calls.append(args)
        raise AssertionError("hook must not run")

    world = enable(world, playbook_propose=exploding, playbooks=False, interval_seconds=0.0)
    result = tick(world)
    assert len(result["created"]) == 1
    assert result["created"][0]["playbook_id"] is None
    assert calls == []
    task_two = world.call("POST", "tasks", {"project_id": world.project, "title": "Second"})
    save_verification(world, agent_id=worker["id"], task_id=task_two["id"], status="verified")
    world = enable(world, playbook_propose=None, interval_seconds=0.0)
    second = tick(world)
    assert len(second["created"]) == 1
    assert second["created"][0]["playbook_id"] is None


def test_playbook_hook_failure_is_not_swallowed_or_committed(world):
    worker = world.agent("Builder")
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Fix login"})
    save_verification(world, agent_id=worker["id"], task_id=task["id"], status="verified")

    def hook(*args, **kwargs):
        raise RuntimeError("secret hook detail")

    world = enable(world, playbook_propose=hook, interval_seconds=0.0)
    store = world.app.state.store
    principal = dict(store.db.execute(
        "SELECT * FROM principals WHERE id=?", (admin_principal_id(world),)).fetchone())
    domain = world.app.state.reflection.domain
    with pytest.raises(RuntimeError):
        world.app.state.service.mutate(
            principal, "reflection-tick:" + world.project, uid("key"),
            {"project_id": world.project, "limit": 8},
            lambda: domain.tick(principal, world.project, rf.ReflectionTick(limit=8)))
    assert row_count(world, "memory", world.project) == 0
    assert row_count(world, "reflection_record") == 0


def test_reflection_memory_human_review_notifies_producer(world):
    world = enable(world, interval_seconds=0.0)
    worker = world.agent("Builder")
    worker_token = world.credential(worker)
    other = world.agent("Other")
    other_token = world.credential(other)
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Fix login"})
    save_verification(world, agent_id=worker["id"], task_id=task["id"], status="verified")
    result = tick(world)
    memory_id = result["created"][0]["memory_id"]
    memory = world.call("GET", f"memories/{memory_id}", token=worker_token)
    assert memory["status"] == "proposed" and memory["private"] is True
    world.call("GET", f"memories/{memory_id}", token=other_token, status=404)
    world.call("POST", f"memories/{memory_id}:verify",
               {"expected_revision": memory["revision"]})
    notices = world.call("GET", f"agents/{worker['id']}/notifications?project_id={world.project}",
                         token=worker_token)
    assert len(notices) == 1
    assert notices[0]["type"] == "memory_review"
    assert notices[0]["decision"] == "verify"
    assert notices[0]["memory_id"] == memory_id
    assert notices[0]["current_memory_status"] == "verified"
    assert "content" not in notices[0]
    reviewed = world.call("GET", f"memories/{memory_id}", token=worker_token)
    assert reviewed["status"] == "verified"


def test_background_runner_requires_configured_operator(world):
    install_capability(world, rf, policy=rf.ReflectionPolicy(enabled=True))
    with pytest.raises(rf.Problem) as error:
        world.app.state.reflection.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"
    install_capability(world, rf, policy=rf.ReflectionPolicy(
        enabled=True, operator_principal_id=admin_principal_id(world), project_ids=()))
    with pytest.raises(rf.Problem) as error:
        world.app.state.reflection.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"
    install_capability(world, rf, policy=rf.ReflectionPolicy(
        enabled=True, operator_principal_id="principal_missing",
        project_ids=(world.project,)))
    with pytest.raises(rf.Problem) as error:
        world.app.state.reflection.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"


def test_background_runner_reads_fresh_operator_and_rejects_bad_operator_agent(world):
    operator = world.agent("Operator")
    world.credential(operator)
    operator_id = agent_principal_id(world, operator)
    store = world.app.state.store
    with store.transaction():
        store.db.execute("UPDATE principals SET role='admin' WHERE id=?", (operator_id,))
    worker = world.agent("Builder")
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Fix login"})
    save_verification(world, agent_id=worker["id"], task_id=task["id"], status="verified")
    install_capability(world, pb, policy=pb.PlaybookPolicy(enabled=True))
    policy = rf.ReflectionPolicy(enabled=True, operator_principal_id=operator_id,
                                 project_ids=(world.project,), interval_seconds=0.0)
    install_capability(world, rf, policy=policy,
                       playbook_propose=world.app.state.playbooks.propose_from_verification)
    runner = world.app.state.reflection
    report = runner.scheduled_tick()
    assert report and report[0]["created"]
    assert runner.last_report == report
    with store.transaction():
        store.db.execute("UPDATE resources SET deleted=1 WHERE id=?", (operator["id"],))
    with pytest.raises(rf.Problem) as error:
        runner.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"
    operator_two = world.agent("Operator two")
    world.credential(operator_two)
    operator_two_id = agent_principal_id(world, operator_two)
    with store.transaction():
        store.db.execute("UPDATE principals SET role='admin' WHERE id=?", (operator_two_id,))
    install_capability(world, rf, policy=rf.ReflectionPolicy(
        enabled=True, operator_principal_id=operator_two_id,
        project_ids=(world.project,), interval_seconds=0.0))
    with store.transaction():
        row = store.raw(operator_two["id"])
        body = {**json.loads(row["body"]), "status": "inactive"}
        store.save("agent", world.project, row["owner"], body, expected=row["revision"])
    with pytest.raises(rf.Problem) as error:
        world.app.state.reflection.scheduled_tick()
    assert error.value.code == "configured_operator_unavailable"


def test_background_runner_ticks_only_policy_projects_and_contains_problem_errors(world):
    world = enable(world, interval_seconds=0.0)
    worker = world.agent("Builder")
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Fix login"})
    verification = save_verification(world, agent_id=worker["id"], task_id=task["id"],
                                     status="verified")
    other = world.call("POST", "projects", {"title": "Other floor"})["project_id"]
    other_agent = world.call("POST", "agents", {"project_id": other, "display_name": "Other"})
    other_task = world.call("POST", "tasks", {"project_id": other, "title": "Other work"})
    save_verification(world, agent_id=other_agent["id"], task_id=other_task["id"],
                      status="verified", project_id=other)
    install_capability(world, pb, policy=pb.PlaybookPolicy(enabled=True))
    policy = rf.ReflectionPolicy(enabled=True, operator_principal_id=admin_principal_id(world),
                                 project_ids=("project_missing", world.project),
                                 interval_seconds=0.0)
    install_capability(world, rf, policy=policy,
                       playbook_propose=world.app.state.playbooks.propose_from_verification)
    report = world.app.state.reflection.scheduled_tick()
    assert report[0] == {"project_id": "project_missing", "error": "not_found", "status": 404}
    assert report[1]["project_id"] == world.project
    assert [item["verification_id"] for item in report[1]["created"]] == [verification["id"]]
    assert not any(item.get("project_id") == other for item in report)
    assert row_count(world, "reflection_record", other) == 0
    assert row_count(world, "memory", other) == 0


def test_background_runner_contains_generic_errors_and_continues(world, monkeypatch):
    world = enable(world, interval_seconds=0.0)
    worker = world.agent("Builder")
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Fix login"})
    verification = save_verification(world, agent_id=worker["id"], task_id=task["id"],
                                     status="verified")
    broken = world.call("POST", "projects", {"title": "Broken floor"})["project_id"]
    policy = rf.ReflectionPolicy(enabled=True, operator_principal_id=admin_principal_id(world),
                                 project_ids=(broken, world.project), interval_seconds=0.0)
    install_capability(world, rf, policy=policy,
                       playbook_propose=world.app.state.playbooks.propose_from_verification)
    runner = world.app.state.reflection
    original = runner.domain.tick

    def flaky(principal, project, body):
        if project == broken:
            raise RuntimeError("secret operator detail")
        return original(principal, project, body)

    monkeypatch.setattr(runner.domain, "tick", flaky)
    report = runner.scheduled_tick()
    assert report[0] == {"project_id": broken, "error": "RuntimeError"}
    assert "secret" not in json.dumps(report)
    assert report[1]["project_id"] == world.project
    assert [item["verification_id"] for item in report[1]["created"]] == [verification["id"]]
    assert runner.last_report == report


def test_policy_rejects_malformed_types():
    for kwargs in ({"enabled": "true"}, {"enabled": 1},
                   {"operator_principal_id": 123}, {"operator_principal_id": ""},
                   {"operator_principal_id": "x" * 129},
                   {"project_ids": ["proj"]}, {"project_ids": ("ok", 1)},
                   {"project_ids": ("",)}, {"project_ids": ("proj", "proj")},
                   {"project_ids": tuple(f"p{index}" for index in range(21))},
                   {"interval_seconds": True}, {"interval_seconds": -1},
                   {"interval_seconds": 3601},
                   {"max_proposals_per_tick": True}, {"max_proposals_per_tick": 0},
                   {"max_proposals_per_tick": 65},
                   {"playbooks": "true"}, {"playbooks": 1}):
        with pytest.raises(ValueError):
            rf.ReflectionPolicy(**kwargs)
    policy = rf.ReflectionPolicy(enabled=True, operator_principal_id=None, project_ids=("proj",))
    assert policy.enabled is True and policy.max_proposals_per_tick == 8
    assert policy.playbooks is True and policy.interval_seconds == 30.0


def test_integration_config_parses_strict_policy(tmp_path):
    from hivemind import capabilities
    from hivemind.model_wiring import integration_options
    assert "reflection" in capabilities.FEATURE_MODULES
    path = tmp_path / "integration.json"
    path.write_text(json.dumps({"reflection": {"policy": {
        "enabled": True, "operator_principal_id": "p1", "project_ids": ["proj", "other"],
        "interval_seconds": 15, "max_proposals_per_tick": 4, "playbooks": False}}}))
    options = integration_options(path)
    policy = options["reflection"]["policy"]
    assert policy.enabled is True and policy.operator_principal_id == "p1"
    assert policy.project_ids == ("proj", "other")
    assert policy.interval_seconds == 15 and policy.max_proposals_per_tick == 4
    assert policy.playbooks is False
    for section in ({}, {"policy": {}}):
        path.write_text(json.dumps({"reflection": section}))
        parsed = integration_options(path)["reflection"]["policy"]
        assert parsed.enabled is False and parsed.project_ids == ()
    for section in ({"policy": {"enabled": True, "extra": 1}}, {"extra": 1},
                    {"policy": ["not", "an", "object"]}, "not-an-object", []):
        path.write_text(json.dumps({"reflection": section}))
        with pytest.raises(ValueError):
            integration_options(path)
    bad_policies = [
        {"enabled": "false"},
        {"enabled": 1},
        {"playbooks": "true"},
        {"playbooks": 0},
        {"enabled": True, "operator_principal_id": ""},
        {"enabled": True, "operator_principal_id": 12},
        {"enabled": True, "operator_principal_id": "x" * 129},
        {"enabled": True, "project_ids": "proj"},
        {"enabled": True, "project_ids": ["ok", 2]},
        {"enabled": True, "project_ids": [""]},
        {"enabled": True, "project_ids": ["ok"] * 21},
        {"enabled": True, "project_ids": ["ok", "ok"]},
        {"enabled": True, "interval_seconds": -1},
        {"enabled": True, "interval_seconds": 3601},
        {"enabled": True, "interval_seconds": True},
        {"enabled": True, "max_proposals_per_tick": 0},
        {"enabled": True, "max_proposals_per_tick": 65},
        {"enabled": True, "max_proposals_per_tick": True},
    ]
    for bad_policy in bad_policies:
        path.write_text(json.dumps({"reflection": {"policy": bad_policy}}))
        with pytest.raises(ValueError):
            integration_options(path)
