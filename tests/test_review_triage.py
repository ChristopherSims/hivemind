"""Advisory triage preview tests for independent review automation.

The preview must explain what automation would do (pending verifications, eligible reviewers,
required checks, optional triage suggestion) without assigning a reviewer, running a check or
recording a decision. Triage output is advisory evidence only, and a missing or refusing
decisions service must never fail the preview.
"""

import inspect
import json
import time
from types import SimpleNamespace

from conftest import World
from hivemind.api import hash_token
from hivemind.review_automation import ReviewPolicy
from hivemind.storage import Problem, uid

PREVIEW_ITEM_NOTE = ("Advisory preview only. No reviewer was assigned, no check run, "
                     "no decision recorded.")
PREVIEW_NOTE = "Preview only: reviewers, checks and triage suggestions were not applied."


def principal_id(world, token):
    return world.app.state.store.db.execute(
        "SELECT id FROM principals WHERE token_hash=?", (hash_token(token),)).fetchone()[0]


def reviewer(world, name):
    agent = world.agent(name)
    token = world.credential(agent)
    return agent, principal_id(world, token)


def pending_verification(world, title="Implement export", agent=None, token=None, run=None,
                         test_evidence=None, paths=None):
    """A completed, self-reported execution with one pending verification."""
    if agent is None:
        agent = world.agent("Producer")
        token = world.credential(agent)
        run = world.run(agent, token)
    scope = world.scope(f"tasks/verify/{uid('scope')}", paths=paths or ["export"])
    task = world.call("POST", "tasks", {"project_id": world.project, "title": title,
                                        "scope_ids": [scope["id"]]})
    world.claim(agent, run, scope, token)
    active = world.call("POST", f"tasks/{task['id']}:start",
                        {"expected_revision": task["revision"], "run_id": run["id"]}, token)
    completed = world.call("POST", f"tasks/{task['id']}:checkpoint", {
        "expected_revision": active["revision"], "run_id": run["id"],
        "execution_id": active["execution"]["id"], "checkpoint_id": uid("checkpoint"),
        "status": "completed", "progress": 100, "summary": "Export implemented"}, token)
    verification = world.call("POST", "verifications", {
        "task_id": completed["id"], "run_id": run["id"],
        "execution_id": completed["execution"]["id"], "completion_claimed": True,
        "summary": "Export implemented; unit tests reported passing", "artifact_refs": [],
        "test_evidence": test_evidence if test_evidence is not None else [
            {"name": "unit", "outcome": "pass", "detail": "reported by the agent"}]}, token)
    return {"agent": agent, "token": token, "run": run, "task": completed,
            "verification": verification}


def raw_verification(world, identifier):
    return json.loads(world.app.state.store.raw(identifier)["body"])


def store_counts(world):
    db = world.app.state.store.db
    return {table: db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in ("resources", "commands", "events", "versions")}


def preview(world, **overrides):
    return world.call("POST", "review-automation:preview", {"project_id": world.project, **overrides})


def test_preview_lists_pending_with_eligible_reviewers_and_no_mutation(world):
    producer = world.agent("Producer")
    producer_token = world.credential(producer)
    producer_run = world.run(producer, producer_token)
    seeded = pending_verification(world, agent=producer, token=producer_token, run=producer_run)
    reviewer_a, reviewer_a_id = reviewer(world, "Reviewer A")
    reviewer_b, reviewer_b_id = reviewer(world, "Reviewer B")
    automation = world.app.state.review_automation
    world.app.state.service.decisions = None

    # A disabled policy is still reported honestly with the pending work it would leave alone.
    disabled = preview(world)
    assert disabled["policy"] == {
        "enabled": False, "required_checks": [], "reviewer_pool_size": 0,
        "independent_review_required": True, "self_review_excluded": True}
    assert disabled["note"] == PREVIEW_NOTE
    assert [item["verification_id"] for item in disabled["items"]] == [
        seeded["verification"]["id"]]
    assert disabled["items"][0]["eligible_reviewers"] == []

    automation.policy = ReviewPolicy(
        enabled=True, reviewer_principal_ids=(reviewer_b_id, reviewer_a_id), checks=("unit", "lint"))
    before = store_counts(world)
    result = preview(world)
    assert result["policy"] == {
        "enabled": True, "required_checks": ["unit", "lint"], "reviewer_pool_size": 2,
        "independent_review_required": True, "self_review_excluded": True}
    assert result["note"] == PREVIEW_NOTE
    assert len(result["items"]) == 1
    expected_reviewers = sorted([
        {"principal_id": reviewer_a_id, "agent_id": reviewer_a["id"], "display_name": "Reviewer A"},
        {"principal_id": reviewer_b_id, "agent_id": reviewer_b["id"], "display_name": "Reviewer B"},
    ], key=lambda entry: entry["agent_id"])
    assert result["items"][0] == {
        "verification_id": seeded["verification"]["id"],
        "task_id": seeded["task"]["id"],
        "title": seeded["verification"]["title"],
        "status": "pending",
        "producer_agent_id": producer["id"],
        "assigned_reviewer_agent_id": None,
        "eligible_reviewers": expected_reviewers,
        "required_checks": ["unit", "lint"],
        "triage": None,
        "evidence_available": True,
        "test_evidence": [{"name": "unit", "outcome": "pass"}],
        "note": PREVIEW_ITEM_NOTE,
    }
    assert "token_hash" not in json.dumps(result)

    # Nothing was assigned, checked, decided, recorded or written.
    assert store_counts(world) == before
    current = raw_verification(world, seeded["verification"]["id"])
    assert current["status"] == "pending" and current["reviewer_agent_id"] is None
    assert current["checks"] == [] and current["assignment"] is None and current["review"] is None
    assert current["revision"] == seeded["verification"]["revision"]
    store = world.app.state.store
    assert store.db.execute(
        "SELECT 1 FROM resources WHERE kind IN ('correction','decision_evaluation') "
        "AND deleted=0").fetchone() is None


def test_preview_requires_operator_role_and_project_access(world):
    seeded = pending_verification(world)
    reviewer_agent, reviewer_id = reviewer(world, "Reviewer")
    world.app.state.review_automation.policy = ReviewPolicy(
        enabled=False, reviewer_principal_ids=(reviewer_id,), checks=("unit",))
    agent_token = world.credential(world.agent("Caller"))

    denied = world.client.request(
        "POST", "/v1/review-automation:preview", json={"project_id": world.project},
        headers={"Authorization": "Bearer " + agent_token, "Idempotency-Key": uid("key")})
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "review_operator_required"
    world.call("POST", "review-automation:preview", {"project_id": world.project},
               token=world.credential(role="observer"), status=403)

    human = world.call("POST", "review-automation:preview", {"project_id": world.project},
                       token=world.credential(role="human"))
    assert human["policy"]["enabled"] is False
    assert [item["verification_id"] for item in human["items"]] == [seeded["verification"]["id"]]
    assert human["items"][0]["eligible_reviewers"] == [{
        "principal_id": reviewer_id, "agent_id": reviewer_agent["id"], "display_name": "Reviewer"}]

    other = uid("project")
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (other, "Other project"))
    other_human = world.call("POST", "review-automation:preview", {"project_id": other},
                             token=world.credential(role="human", project=other))
    assert other_human["items"] == []
    world.call("POST", "review-automation:preview", {"project_id": other},
               token=world.credential(role="human"), status=404)
    # An administrator may inspect any existing project, which has no pending work here.
    assert world.call("POST", "review-automation:preview", {"project_id": other})["items"] == []


def test_preview_never_selects_producer_as_its_own_reviewer(world):
    producer = world.agent("Producer")
    producer_token = world.credential(producer)
    producer_run = world.run(producer, producer_token)
    seeded = pending_verification(world, agent=producer, token=producer_token, run=producer_run)
    producer_principal = principal_id(world, producer_token)
    human_principal = principal_id(world, world.credential(role="human"))
    world.app.state.review_automation.policy = ReviewPolicy(
        enabled=True, reviewer_principal_ids=(producer_principal, human_principal), checks=("unit",))
    world.app.state.service.decisions = None

    result = preview(world)
    item = result["items"][0]
    assert item["verification_id"] == seeded["verification"]["id"]
    assert item["producer_agent_id"] == producer["id"]
    assert item["eligible_reviewers"] == []
    assert item["required_checks"] == ["unit"]
    # The configured pool is reported as configured, even though none of it is eligible here.
    assert result["policy"]["reviewer_pool_size"] == 2


def test_preview_omits_removed_invalid_and_foreign_reviewer_principals(world):
    seeded = pending_verification(world)
    valid_agent, valid_id = reviewer(world, "Valid reviewer")
    observer_agent = world.agent("Observer reviewer")
    observer_id = principal_id(world, world.credential(role="observer", agent=observer_agent))
    dangling_id = principal_id(world, world.credential({"id": "agent_missing"}, role="agent"))
    other = uid("project")
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (other, "Other project"))
    other_admin = world.credential(role="admin", project=other)
    foreign_agent = world.call("POST", "agents", {"project_id": other,
                                                  "display_name": "Foreign reviewer"},
                               token=other_admin)
    foreign_id = principal_id(world, world.credential(agent=foreign_agent, project=other))
    world.app.state.review_automation.policy = ReviewPolicy(
        enabled=True,
        reviewer_principal_ids=("principal_missing", observer_id, foreign_id, valid_id, dangling_id),
        checks=("unit",))
    world.app.state.service.decisions = None

    result = preview(world)
    item = result["items"][0]
    assert item["verification_id"] == seeded["verification"]["id"]
    expected = sorted([
        {"principal_id": valid_id, "agent_id": valid_agent["id"], "display_name": "Valid reviewer"},
        # A principal whose agent resource is gone is still a reviewer, named by its id.
        {"principal_id": dangling_id, "agent_id": "agent_missing", "display_name": "agent_missing"},
    ], key=lambda entry: entry["agent_id"])
    assert item["eligible_reviewers"] == expected
    listed = {entry["principal_id"] for entry in item["eligible_reviewers"]}
    assert observer_id not in listed and foreign_id not in listed and "principal_missing" not in listed
    assert result["policy"]["reviewer_pool_size"] == 5


def test_preview_route_offloads_work_and_bounds_total_triage_time(world):
    pending_verification(world, title="First review", paths=["first"])
    pending_verification(world, title="Second review", paths=["second"])
    automation = world.app.state.review_automation
    automation.policy = ReviewPolicy(enabled=True)
    route = next(item for item in world.app.routes
                 if getattr(item, "path", None) == "/v1/review-automation:preview")
    assert not inspect.iscoroutinefunction(route.endpoint)
    calls = []

    def slow_triage(*args):
        calls.append(1)
        time.sleep(0.2)
        return {"status": "recommended", "recommendation": "specialist"}

    world.app.state.service.decisions = SimpleNamespace(
        triage_review=slow_triage, policy=SimpleNamespace(timeout_ms=100))
    result = preview(world)
    assert len(result["items"]) == 2
    triages = [item["triage"] for item in result["items"]]
    assert {"status": "recommended", "recommendation": "specialist"} in triages
    assert {"unavailable": True, "reason": "preview_deadline"} in triages
    assert len(calls) == 1


def test_preview_triage_is_advisory_for_admin_and_omitted_for_human(world):
    seeded = pending_verification(world)
    service = world.app.state.service

    service.decisions = None
    assert preview(world)["items"][0]["triage"] is None

    calls = []
    answer = {"profile": "laya-local", "mode": "advisory", "status": "recommended",
              "recommendation": {"reviewer_agent_id": "agent_example"}, "confidence": 0.91,
              "reason": "closest eligible reviewer", "margin": 0.4,
              "scores": {"agent_example": 0.9}}

    def triage_review(principal, project, verification):
        calls.append((principal["role"], project, verification["id"]))
        return answer

    service.decisions = SimpleNamespace(triage_review=triage_review)
    before = store_counts(world)
    result = preview(world)
    assert result["items"][0]["triage"] == answer
    assert calls == [("admin", world.project, seeded["verification"]["id"])]
    # The suggestion is never persisted and never changes the verification.
    assert store_counts(world) == before
    assert raw_verification(world, seeded["verification"]["id"])["revision"] == (
        seeded["verification"]["revision"])

    # Human operators do not call the admin-only triage service.
    human = world.call("POST", "review-automation:preview", {"project_id": world.project},
                       token=world.credential(role="human"))
    assert human["items"][0]["triage"] is None
    assert len(calls) == 1

    def refuse(*args):
        raise Problem("decision_engine_disabled", 409)

    service.decisions = SimpleNamespace(triage_review=refuse)
    refused = preview(world)
    assert refused["items"][0]["triage"] == {
        "unavailable": True, "reason": "decision_engine_disabled"}

    def explode(*args):
        raise RuntimeError("provider leaked secret-like text")

    service.decisions = SimpleNamespace(triage_review=explode)
    crashed = preview(world)
    assert crashed["items"][0]["triage"] == {"unavailable": True, "reason": "triage_failed"}
    assert "leaked" not in json.dumps(crashed)

    service.decisions = SimpleNamespace(triage_review=lambda *args: None)
    malformed = preview(world)
    assert malformed["items"][0]["triage"] == {"unavailable": True, "reason": "triage_failed"}
    assert store_counts(world) == before


def test_preview_limit_task_filter_status_and_project_isolation(world):
    producer = world.agent("Producer")
    token = world.credential(producer)
    run = world.run(producer, token)
    first = pending_verification(world, title="First task", agent=producer, token=token, run=run)
    second = pending_verification(world, title="Second task", agent=producer, token=token, run=run)
    third = pending_verification(world, title="Third task", agent=producer, token=token, run=run)
    world.app.state.service.decisions = None
    identifiers = {entry["verification"]["id"] for entry in (first, second, third)}

    everything = preview(world)
    assert len(everything["items"]) == 3
    assert {item["verification_id"] for item in everything["items"]} == identifiers
    limited = preview(world, limit=2)
    assert len(limited["items"]) == 2
    filtered = preview(world, task_id=second["task"]["id"])
    assert [item["verification_id"] for item in filtered["items"]] == [
        second["verification"]["id"]]
    assert filtered["items"][0]["task_id"] == second["task"]["id"]
    assert preview(world, task_id="task_unknown")["items"] == []
    world.call("POST", "review-automation:preview", {"project_id": world.project, "limit": 17},
               status=422)
    world.call("POST", "review-automation:preview", {"project_id": world.project, "limit": 0},
               status=422)

    # Decided verifications leave the pending preview.
    store = world.app.state.store
    row = store.raw(third["verification"]["id"])
    body = json.loads(row["body"])
    body["status"] = "verified"
    with store.transaction():
        store.save("verification", world.project, row["owner"], body, expected=row["revision"])
    after_decided = preview(world)
    assert {item["verification_id"] for item in after_decided["items"]} == (
        identifiers - {third["verification"]["id"]})

    # Another project's pending verification is never included, and non-admins are refused.
    other = uid("project")
    with store.transaction():
        store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (other, "Other project"))
    other_world = World(world.app, world.client, {
        "project_id": other, "token": world.credential(role="admin", project=other)})
    foreign = pending_verification(other_world, title="Foreign task")
    own_ids = {item["verification_id"] for item in preview(world)["items"]}
    assert foreign["verification"]["id"] not in own_ids
    foreign_items = other_world.call("POST", "review-automation:preview", {"project_id": other})
    assert [item["verification_id"] for item in foreign_items["items"]] == [
        foreign["verification"]["id"]]
    world.call("POST", "review-automation:preview", {"project_id": other},
               token=world.credential(role="human"), status=404)
