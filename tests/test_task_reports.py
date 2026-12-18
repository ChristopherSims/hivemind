"""Structured checkpoint reports: self-reported evidence, never verification."""

import pytest

from hivemind.storage import uid


def setup(world, key="tasks/report", paths=None):
    agent = world.agent("Report worker")
    token = world.credential(agent)
    run = world.run(agent, token)
    scope = world.scope(key, paths=paths or ["export"])
    task = world.call("POST", "tasks", {
        "project_id": world.project, "title": "Report export", "scope_ids": [scope["id"]]})
    world.claim(agent, run, scope, token)
    active = world.call("POST", f"tasks/{task['id']}:start", {
        "expected_revision": task["revision"], "run_id": run["id"]}, token)
    return agent, token, run, active


def checkpoint(task, run, **overrides):
    return {"expected_revision": task["revision"], "run_id": run["id"],
            "execution_id": task["execution"]["id"], "checkpoint_id": uid("checkpoint"),
            "status": "running", "progress": 40, "summary": "Report checkpoint", **overrides}


def full_report():
    return {
        "commit_sha": "0123456789abcdef0123456789abcdef01234567",
        "changed_files": ["src/app.py", "tests/test_app.py"],
        "checks": [
            {"name": "unit", "status": "passed", "exit_code": 0},
            {"name": "lint", "status": "skipped"},
        ],
        "risks": ["Integration suite was not run"],
        "blockers": ["Waiting on upstream fixture"],
    }


def test_report_is_accepted_and_stored_in_the_checkpoint(world):
    _, token, run, task = setup(world)
    report = full_report()
    progress = world.call("POST", f"tasks/{task['id']}:checkpoint",
                          checkpoint(task, run, report=report), token, key="report")
    stored = progress["execution"]["checkpoint"]["report"]
    assert stored["commit_sha"] == report["commit_sha"]
    assert stored["changed_files"] == report["changed_files"]
    assert stored["checks"] == [
        {"name": "unit", "status": "passed", "exit_code": 0},
        {"name": "lint", "status": "skipped"},
    ]
    assert stored["risks"] == report["risks"]
    assert stored["blockers"] == report["blockers"]

    detail = world.call("GET", f"tasks/{task['id']}", token=token)
    assert detail["execution"]["checkpoint"]["report"] == stored
    assert detail["execution"]["progress"] == 40


def test_report_defaults_and_paths_are_normalized(world):
    _, token, run, task = setup(world)
    progress = world.call("POST", f"tasks/{task['id']}:checkpoint",
                          checkpoint(task, run, report={"commit_sha": "abcdef1"}), token)
    report = progress["execution"]["checkpoint"]["report"]
    assert report == {"commit_sha": "abcdef1", "changed_files": [], "checks": [],
                      "risks": [], "blockers": []}

    minimal = world.call("POST", f"tasks/{task['id']}:checkpoint", checkpoint(progress, run, report={
        "changed_files": ["src\\nested\\file.py"]}), token)
    assert minimal["execution"]["checkpoint"]["report"]["changed_files"] == ["src/nested/file.py"]


def test_checkpoint_without_report_stays_valid(world):
    _, token, run, task = setup(world)
    progress = world.call("POST", f"tasks/{task['id']}:checkpoint", checkpoint(task, run), token)
    assert progress["execution"]["checkpoint"].get("report") is None
    assert progress["execution"]["checkpoint"]["summary"] == "Report checkpoint"


@pytest.mark.parametrize("report", [
    {"commit_sha": "ABCDEF1"},
    {"commit_sha": "abc123"},
    {"commit_sha": "xyz1234"},
    {"commit_sha": ""},
    {"commit_sha": "a" * 65},
    {"changed_files": ["a.py"] * 65},
    {"changed_files": [""]},
    {"changed_files": ["../escape.py"]},
    {"changed_files": ["/etc/passwd"]},
    {"changed_files": ["C:\\secret.txt"]},
    {"changed_files": ["bad\x00path.py"]},
    {"changed_files": ["x" * 4097]},
    {"checks": [{"name": "unit", "status": "passed"}] * 33},
    {"checks": [{"name": "unit", "status": "pass"}]},
    {"checks": [{"name": "unit", "status": "unknown", "exit_code": -1}]},
    {"checks": [{"name": "unit", "status": "unknown", "exit_code": 256}]},
    {"checks": [{"name": "unit", "status": "unknown", "exit_code": "0"}]},
    {"checks": [{"name": "unit", "status": "passed", "command": "pytest -q"}]},
    {"checks": [{"name": "", "status": "passed"}]},
    {"checks": [{"name": "x" * 129, "status": "passed"}]},
    {"risks": [""]},
    {"risks": ["x" * 1025]},
    {"risks": ["risk"] * 17},
    {"blockers": [""]},
    {"blockers": ["x" * 1025]},
    {"blockers": ["blocker"] * 17},
    {"unknown": True},
    {"command": "rm -rf /"},
    {"token": "secret"},
])
def test_invalid_reports_are_rejected(world, report):
    _, token, run, task = setup(world)
    world.call("POST", f"tasks/{task['id']}:checkpoint",
               checkpoint(task, run, report=report), token, status=422)
    detail = world.call("GET", f"tasks/{task['id']}", token=token)
    assert detail["execution"].get("checkpoint") is None


def test_unknown_top_level_checkpoint_fields_are_rejected(world):
    _, token, run, task = setup(world)
    for extra in ({"command": "echo hi"}, {"token": "secret"}, {"report_extra": {}}):
        world.call("POST", f"tasks/{task['id']}:checkpoint",
                   checkpoint(task, run, **extra), token, status=422)


def test_reusing_checkpoint_id_with_changed_report_conflicts(world):
    _, token, run, task = setup(world)
    body = checkpoint(task, run, report=full_report())
    progress = world.call("POST", f"tasks/{task['id']}:checkpoint", body, token, key="report")
    assert world.call("POST", f"tasks/{task['id']}:checkpoint", body, token, key="report") == progress

    replay = {**body, "expected_revision": progress["revision"]}
    assert world.call("POST", f"tasks/{task['id']}:checkpoint", replay, token)["revision"] == progress["revision"]

    changed = {**replay, "report": {**full_report(), "risks": ["Different risk"]}}
    conflict = world.call("POST", f"tasks/{task['id']}:checkpoint", changed, token, status=409)
    assert conflict["error"]["code"] == "checkpoint_id_conflict"

    removed = {**replay}
    removed.pop("report")
    conflict = world.call("POST", f"tasks/{task['id']}:checkpoint", removed, token, status=409)
    assert conflict["error"]["code"] == "checkpoint_id_conflict"

    detail = world.call("GET", f"tasks/{task['id']}", token=token)
    assert detail["execution"]["checkpoint"]["report"]["risks"] == full_report()["risks"]


def test_report_never_makes_a_task_verified(world):
    _, token, run, task = setup(world)
    completed = world.call("POST", f"tasks/{task['id']}:checkpoint", checkpoint(
        task, run, status="completed", progress=100, summary="Done", report=full_report()), token)
    assert completed["status"] == "completed"
    assert completed["execution"]["checkpoint"]["report"]["checks"][0]["status"] == "passed"

    detail = world.call("GET", f"tasks/{task['id']}", token=token)
    assert detail["status"] == "completed"
    assert detail.get("verified") is not True
    assert detail.get("independently_verified") is not True

    submitted = world.call("POST", "verifications", {
        "task_id": task["id"], "run_id": run["id"],
        "execution_id": task["execution"]["id"], "completion_claimed": True,
        "summary": "Reported completion", "artifact_refs": []}, token)
    assert submitted["status"] == "pending" and submitted["effective_status"] == "pending"
    assert submitted["reported"]["trust"] == "self_reported"
    assert submitted["reported"]["objective"] is False
    assert submitted["independently_verified"] is False
    assert submitted["test_evidence"] == []
    assert "report" not in submitted["reported"]


def test_report_evidence_refs_are_pinned_and_redacted_with_the_checkpoint(world):
    _, token, run, task = setup(world)
    proof = world.post("Report evidence")
    body = checkpoint(task, run, report=full_report(),
                      evidence_refs=[{"kind": "board_post", "id": proof["id"]}])
    progress = world.call("POST", f"tasks/{task['id']}:checkpoint", body, token, key="evidence-report")
    ref = progress["execution"]["checkpoint"]["evidence_refs"][0]
    assert ref == {"kind": "board_post", "id": proof["id"], "revision": proof["revision"]}
    assert progress["execution"]["checkpoint"]["report"] == full_report()

    world.call("DELETE", f"posts/{proof['id']}", {"expected_revision": proof["revision"]})
    detail = world.call("GET", f"tasks/{task['id']}", token=token)
    checkpoint_view = detail["execution"]["checkpoint"]
    assert checkpoint_view["evidence_unavailable"] is True
    assert "report" not in checkpoint_view and "summary" not in checkpoint_view
    cached = world.call("POST", f"tasks/{task['id']}:checkpoint", body, token, key="evidence-report")
    assert cached["execution"]["checkpoint"]["evidence_unavailable"] is True
    assert "report" not in cached["execution"]["checkpoint"]

    second = setup(world, f"tasks/stale/{uid('scope')}", paths=["stale-export"])
    _, second_token, second_run, second_task = second
    stale_proof = world.post("Stale report evidence")
    stale = checkpoint(second_task, second_run, report=full_report(),
                       evidence_refs=[{"kind": "board_post", "id": stale_proof["id"], "revision": 99}])
    denied = world.call("POST", f"tasks/{second_task['id']}:checkpoint", stale, second_token, status=409)
    assert denied["error"]["code"] == "stale_evidence"
