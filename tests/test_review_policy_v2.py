"""Reviewer policy v2: exclusion, recusal, per-tick workload cap and workload stats."""

import json
from types import SimpleNamespace

import pytest

from conftest import World
from hivemind import review_automation as ra
from hivemind.api import hash_token
from hivemind.storage import uid


def principal_id(world, token):
    return world.app.state.store.db.execute(
        "SELECT id FROM principals WHERE token_hash=?", (hash_token(token),)).fetchone()[0]


def reviewer(world, name):
    agent = world.agent(name)
    token = world.credential(agent)
    return agent, token, principal_id(world, token)


def pending_verification(world, title="Implement export", agent=None, token=None, run=None,
                         test_evidence=None, paths=None):
    """A completed execution with one pending verification."""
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


def assign(world, body, reviewer_agent, token=None, expected_revision=None):
    return world.call("POST", f"verifications/{body['id']}:assign-reviewer",
                      {"expected_revision": body["revision"] if expected_revision is None
                       else expected_revision,
                       "reviewer_agent_id": reviewer_agent["id"]}, token)


def decide(world, body, token, decision="verified", reason="Independent review",
           expected_revision=None, **overrides):
    return world.call("POST", f"verifications/{body['id']}:decide",
                      {"expected_revision": body["revision"] if expected_revision is None
                       else expected_revision,
                       "decision": decision, "reason": reason, **overrides}, token)


def check(world, body, token=None, name="unit"):
    return world.call("POST", f"verifications/{body['id']}:check",
                      {"expected_revision": body["revision"], "check_name": name,
                       "artifact_paths": []}, token)


def recuse(world, body, token=None, key=None, expected_revision=None):
    return world.call("POST", f"verifications/{body['id']}:recuse",
                      {"expected_revision": body["revision"] if expected_revision is None
                       else expected_revision}, token, key)


def error_code(world, method, path, body=None, token=None, status=200):
    response = world.client.request(method, "/v1/" + path, json=body, headers={
        "Authorization": "Bearer " + (token or world.owner),
        "Idempotency-Key": uid("key")})
    assert response.status_code == status, response.text
    return response.json()["error"]["code"]


def install_passing_verifier(world):
    def run(name, paths):
        return SimpleNamespace(as_record=lambda: {"name": name, "ok": True})
    world.app.state.trusted_verifier = SimpleNamespace(run=run)


def configure_automation(world, reviewer_principal_ids, **policy):
    install_passing_verifier(world)
    world.app.state.review_automation.policy = ra.ReviewPolicy(
        enabled=True, reviewer_principal_ids=tuple(reviewer_principal_ids),
        checks=("unit",), **policy)


# ---------------------------------------------------------------------------
# ReviewPolicy validation
# ---------------------------------------------------------------------------

def test_review_policy_bounds():
    with pytest.raises(ValueError):
        ra.ReviewPolicy(max_reviews_per_reviewer_per_tick=0)
    with pytest.raises(ValueError):
        ra.ReviewPolicy(max_reviews_per_reviewer_per_tick=17)
    with pytest.raises(ValueError):
        ra.ReviewPolicy(max_reviews_per_reviewer_per_tick=True)
    with pytest.raises(ValueError):
        ra.ReviewPolicy(excluded_reviewer_agent_ids=tuple("x" * 129))
    with pytest.raises(ValueError):
        ra.ReviewPolicy(excluded_reviewer_agent_ids=("agt_a", "agt_a"))
    with pytest.raises(ValueError):
        ra.ReviewPolicy(excluded_reviewer_agent_ids=("",))
    with pytest.raises(ValueError):
        ra.ReviewPolicy(excluded_reviewer_agent_ids=["agt_a"])
    policy = ra.ReviewPolicy(reviewer_principal_ids=("p1", "p2"),
                             excluded_reviewer_agent_ids=("agt_a",))
    assert policy.max_reviews_per_reviewer_per_tick == 2
    assert policy.excluded_reviewer_agent_ids == ("agt_a",)
    assert ra.ReviewPolicy().max_reviews_per_reviewer_per_tick == 2
    assert ra.ReviewPolicy(max_reviews_per_reviewer_per_tick=16).max_reviews_per_reviewer_per_tick == 16


def test_review_automation_config_loads_and_coerces_policy(tmp_path):
    from hivemind.model_wiring import integration_options
    path = tmp_path / "integrations.json"
    path.write_text(json.dumps({"review_automation": {
        "enabled": True, "reviewer_principal_ids": ["principal_a", "principal_b"],
        "checks": ["unit", "lint"], "operator_principal_id": "principal_a",
        "interval_seconds": 15,
        "excluded_reviewer_agent_ids": ["agent_blocked", "agent_other"],
        "max_reviews_per_reviewer_per_tick": 4}}), encoding="utf-8")
    policy = integration_options(path)["review_automation"]["policy"]
    assert policy.enabled is True
    assert policy.reviewer_principal_ids == ("principal_a", "principal_b")
    assert policy.checks == ("unit", "lint")
    assert policy.operator_principal_id == "principal_a"
    assert policy.interval_seconds == 15
    assert policy.excluded_reviewer_agent_ids == ("agent_blocked", "agent_other")
    assert policy.max_reviews_per_reviewer_per_tick == 4


def test_review_automation_config_without_new_fields_still_loads(tmp_path):
    from hivemind.model_wiring import integration_options
    path = tmp_path / "integrations.json"
    path.write_text(json.dumps({"review_automation": {
        "enabled": True, "reviewer_principal_ids": ["principal_a"],
        "checks": ["unit"], "operator_principal_id": None,
        "interval_seconds": 30.0}}), encoding="utf-8")
    policy = integration_options(path)["review_automation"]["policy"]
    assert policy.reviewer_principal_ids == ("principal_a",)
    assert policy.checks == ("unit",)
    assert policy.operator_principal_id is None
    assert policy.excluded_reviewer_agent_ids == ()
    assert policy.max_reviews_per_reviewer_per_tick == 2


@pytest.mark.parametrize("section", [
    "not-an-object",
    ["not", "an", "object"],
    {"enabled": "true"},
    {"enabled": 1},
    {"reviewer_principal_ids": "principal_a"},
    {"reviewer_principal_ids": ["ok", ""]},
    {"reviewer_principal_ids": ["ok", "ok"]},
    {"reviewer_principal_ids": ["x" * 129]},
    {"reviewer_principal_ids": ["p"] * 129},
    {"reviewer_principal_ids": [1]},
    {"checks": "unit"},
    {"checks": ["ok", 1]},
    {"checks": [""]},
    {"operator_principal_id": ""},
    {"operator_principal_id": 5},
    {"interval_seconds": True},
    {"interval_seconds": 0},
    {"interval_seconds": 3601},
    {"interval_seconds": "30"},
    {"excluded_reviewer_agent_ids": "agent"},
    {"excluded_reviewer_agent_ids": [""]},
    {"excluded_reviewer_agent_ids": ["a", "a"]},
    {"excluded_reviewer_agent_ids": ["x" * 129]},
    {"excluded_reviewer_agent_ids": ["agent"] * 129},
    {"excluded_reviewer_agent_ids": [1]},
    {"max_reviews_per_reviewer_per_tick": 0},
    {"max_reviews_per_reviewer_per_tick": 17},
    {"max_reviews_per_reviewer_per_tick": True},
    {"max_reviews_per_reviewer_per_tick": 1.0},
    {"max_reviews_per_reviewer_per_tick": "2"},
    {"unknown": True},
])
def test_review_automation_config_rejects_malformed_policy(tmp_path, section):
    from hivemind.model_wiring import integration_options
    path = tmp_path / "bad.json"
    path.write_text(json.dumps({"review_automation": section}), encoding="utf-8")
    with pytest.raises(ValueError, match="Invalid review automation configuration"):
        integration_options(path)


# ---------------------------------------------------------------------------
# Recusal
# ---------------------------------------------------------------------------

def test_recusal_clears_assignment_and_blocks_reassignment(world):
    seeded = pending_verification(world)
    verification, producer_token = seeded["verification"], seeded["token"]
    reviewer_a, token_a, _ = reviewer(world, "Reviewer A")
    reviewer_b, _, _ = reviewer(world, "Reviewer B")
    outsider = world.agent("Outsider")
    outsider_token = world.credential(outsider)
    observer_token = world.credential(role="observer")

    assert verification["recused_reviewer_agent_ids"] == []
    assigned = assign(world, verification, reviewer_a, producer_token)
    assert assigned["reviewer_agent_id"] == reviewer_a["id"]

    # Only the assigned reviewer or an administrator may recuse.
    for denied_token in (producer_token, outsider_token, observer_token):
        assert error_code(world, "POST", f"verifications/{verification['id']}:recuse",
                          {"expected_revision": assigned["revision"]}, denied_token,
                          403) == "forbidden"
    still_assigned = world.call("GET", f"verifications/{verification['id']}", token=producer_token)
    assert still_assigned["reviewer_agent_id"] == reviewer_a["id"]
    assert still_assigned["recused_reviewer_agent_ids"] == []

    recused = recuse(world, assigned, token_a, key="recuse-reviewer-a")
    assert recused["reviewer_agent_id"] is None
    assert recused["assignment"] is None
    assert recused["recused_reviewer_agent_ids"] == [reviewer_a["id"]]
    assert recused["status"] == "pending" and recused["effective_status"] == "pending"
    assert recused["independently_verified"] is False
    assert recused["evidence_refs"] == verification["evidence_refs"]
    assert recused["task_id"] == verification["task_id"]
    assert recused["revision"] == assigned["revision"] + 1

    # Recusal leaves the producing task and its self-reported state untouched.
    task = world.call("GET", f"tasks/{seeded['task']['id']}", token=producer_token)
    assert task["status"] == "completed" and task["revision"] == seeded["task"]["revision"]

    # Replaying the same Idempotency-Key returns the recorded result.
    assert recuse(world, assigned, token_a, key="recuse-reviewer-a") == recused

    # The recused agent cannot be assigned again; another independent agent can.
    assert error_code(world, "POST", f"verifications/{verification['id']}:assign-reviewer",
                      {"expected_revision": recused["revision"],
                       "reviewer_agent_id": reviewer_a["id"]}, producer_token,
                      409) == "reviewer_recused"
    reassigned = assign(world, recused, reviewer_b, producer_token)
    assert reassigned["reviewer_agent_id"] == reviewer_b["id"]
    assert reassigned["recused_reviewer_agent_ids"] == [reviewer_a["id"]]


def test_recusal_fences_missing_assignment_revision_and_decided_status(world):
    seeded = pending_verification(world)
    verification, producer_token = seeded["verification"], seeded["token"]
    reviewer_a, token_a, _ = reviewer(world, "Reviewer A")

    # No assigned reviewer: an administrator gets reviewer_not_assigned; the
    # producer still cannot recuse someone else's review.
    assert error_code(world, "POST", f"verifications/{verification['id']}:recuse",
                      {"expected_revision": verification["revision"]}, None,
                      409) == "reviewer_not_assigned"
    assert error_code(world, "POST", f"verifications/{verification['id']}:recuse",
                      {"expected_revision": verification["revision"]}, producer_token,
                      403) == "forbidden"

    assigned = assign(world, verification, reviewer_a, producer_token)
    # Stale expected_revision is a conflict and does not mutate the assignment.
    assert error_code(world, "POST", f"verifications/{verification['id']}:recuse",
                      {"expected_revision": assigned["revision"] - 1}, token_a,
                      412) == "revision_conflict"
    assert world.call("GET", f"verifications/{verification['id']}",
                      token=producer_token)["reviewer_agent_id"] == reviewer_a["id"]

    # Needs corrections remains recusable; an administrator may act for the
    # assigned reviewer and the recused id is the assigned reviewer agent.
    requested = decide(world, assigned, token_a, decision="needs_corrections",
                       reason="Incomplete", correction_items=["Finish the export"])
    assert requested["status"] == "needs_corrections"
    resolved_assignment = recuse(world, requested, token=None)
    assert resolved_assignment["reviewer_agent_id"] is None
    assert resolved_assignment["recused_reviewer_agent_ids"] == [reviewer_a["id"]]
    assert resolved_assignment["status"] == "needs_corrections"
    assert resolved_assignment["corrections"]["open_ids"] == requested["corrections"]["open_ids"]

    # Terminal decisions (verified and rejected) cannot be recused.
    install_passing_verifier(world)
    producer, producer_token, run = seeded["agent"], seeded["token"], seeded["run"]
    second = pending_verification(world, agent=producer, token=producer_token, run=run)["verification"]
    second_assigned = assign(world, second, reviewer_a, world.owner)
    second_checked = check(world, second_assigned)
    verified = decide(world, second_checked, token_a, decision="verified",
                      reason="Checked")
    assert verified["status"] == "verified"
    assert error_code(world, "POST", f"verifications/{second['id']}:recuse",
                      {"expected_revision": verified["revision"]}, token_a,
                      409) == "verification_decided"
    assert error_code(world, "POST", f"verifications/{second['id']}:recuse",
                      {"expected_revision": verified["revision"]}, None,
                      409) == "verification_decided"

    third = pending_verification(world, agent=producer, token=producer_token, run=run)["verification"]
    third_assigned = assign(world, third, reviewer_a, world.owner)
    rejected = decide(world, third_assigned, token_a, decision="rejected",
                      reason="Not proven")
    assert rejected["status"] == "rejected"
    assert error_code(world, "POST", f"verifications/{third['id']}:recuse",
                      {"expected_revision": rejected["revision"]}, token_a,
                      409) == "verification_decided"
    unchanged = world.call("GET", f"verifications/{third['id']}")
    assert unchanged["status"] == "rejected" and unchanged["reviewer_agent_id"] == reviewer_a["id"]
    assert unchanged["recused_reviewer_agent_ids"] == []


def test_recuse_idempotent_replay_recomputes_evidence_redaction(world):
    producer = world.agent("Producer")
    producer_token = world.credential(producer)
    run = world.run(producer, producer_token)
    scope = world.scope(f"tasks/verify/{uid('scope')}", paths=["export"])
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Recusal replay",
                                        "scope_ids": [scope["id"]]})
    world.claim(producer, run, scope, producer_token)
    active = world.call("POST", f"tasks/{task['id']}:start",
                        {"expected_revision": task["revision"], "run_id": run["id"]},
                        producer_token)
    completed = world.call("POST", f"tasks/{task['id']}:checkpoint", {
        "expected_revision": active["revision"], "run_id": run["id"],
        "execution_id": active["execution"]["id"], "checkpoint_id": uid("checkpoint"),
        "status": "completed", "progress": 100, "summary": "Export implemented"}, producer_token)
    artifact = world.call("POST", "artifacts", {
        "project_id": world.project, "title": "Export artifact",
        "content": {"media_type": "text/plain", "text": "export result"},
        "run_id": run["id"]}, producer_token)
    refs = [{"kind": "artifact", "id": artifact["id"], "revision": artifact["revision"]}]
    verification = world.call("POST", "verifications", {
        "task_id": completed["id"], "run_id": run["id"],
        "execution_id": completed["execution"]["id"], "completion_claimed": True,
        "summary": "Export implemented", "artifact_refs": refs,
        "test_evidence": [{"name": "unit", "outcome": "pass",
                           "detail": "reported by the agent"}]}, producer_token)
    reviewer_a, token_a, _ = reviewer(world, "Reviewer A")
    assigned = assign(world, verification, reviewer_a, producer_token)
    recused = recuse(world, assigned, token_a, key="recuse-replay")
    assert recused["evidence_available"] is True and recused["evidence_unavailable"] is False
    assert recused["test_evidence"]

    store = world.app.state.store
    row = store.raw(artifact["id"])
    with store.transaction():
        store.save("artifact", row["project"], row["owner"],
                   {**json.loads(row["body"]), "title": "Tampered artifact"})
    fresh = world.call("GET", f"verifications/{verification['id']}", token=token_a)
    assert fresh["evidence_available"] is False and fresh["evidence_unavailable"] is True
    assert fresh["test_evidence"] == [] and fresh["effective_status"] == "pending"

    # The cached command receipt is re-viewed for the current evidence state.
    replayed = recuse(world, assigned, token_a, key="recuse-replay")
    assert replayed == fresh


def test_recusal_list_is_unique_and_bounded(world):
    verification = pending_verification(world)["verification"]
    recused_ids = []
    current = verification
    for index in range(16):
        agent = world.agent(f"Reviewer {index}")
        assigned = assign(world, current, agent)
        current = recuse(world, assigned)
        recused_ids.append(agent["id"])
        assert current["recused_reviewer_agent_ids"] == recused_ids
        assert len(set(current["recused_reviewer_agent_ids"])) == len(recused_ids)
        assert current["reviewer_agent_id"] is None

    extra = world.agent("Reviewer 16")
    assigned = assign(world, current, extra)
    assert error_code(world, "POST", f"verifications/{verification['id']}:recuse",
                      {"expected_revision": assigned["revision"]}, None,
                      422) == "recusal_limit_reached"
    remaining = world.call("GET", f"verifications/{verification['id']}")
    assert remaining["reviewer_agent_id"] == extra["id"]
    assert remaining["recused_reviewer_agent_ids"] == recused_ids


# ---------------------------------------------------------------------------
# Auto-review eligibility and workload cap
# ---------------------------------------------------------------------------

def test_auto_review_skips_excluded_and_recused_reviewers(world):
    producer = world.agent("Producer")
    producer_token = world.credential(producer)
    run = world.run(producer, producer_token)
    reviewer_a, _, reviewer_a_principal = reviewer(world, "Reviewer A")
    reviewer_b, reviewer_b_token, reviewer_b_principal = reviewer(world, "Reviewer B")

    first = pending_verification(world, title="First review", agent=producer,
                                 token=producer_token, run=run)["verification"]
    configure_automation(world, (reviewer_a_principal, reviewer_b_principal),
                         excluded_reviewer_agent_ids=(reviewer_a["id"],))
    ticked = world.call("POST", "review-automation:tick", {"project_id": world.project})
    assert ticked["results"] == [{"id": first["id"], "state": "verified",
                                  "correction_ids": []}]
    decided = world.call("GET", f"verifications/{first['id']}", token=producer_token)
    assert decided["status"] == "verified" and decided["reviewer_agent_id"] == reviewer_b["id"]

    # A fresh pending verification whose only non-excluded reviewer recuses
    # waits instead of being decided by an excluded or recused agent.
    second = pending_verification(world, title="Second review", agent=producer,
                                  token=producer_token, run=run)["verification"]
    assigned = assign(world, second, reviewer_b, producer_token)
    recused = recuse(world, assigned, reviewer_b_token)
    assert recused["reviewer_agent_id"] is None
    assert recused["recused_reviewer_agent_ids"] == [reviewer_b["id"]]

    ticked = world.call("POST", "review-automation:tick", {"project_id": world.project})
    assert ticked["results"] == [{"id": second["id"],
                                  "state": "waiting_independent_reviewer"}]
    waiting = world.call("GET", f"verifications/{second['id']}", token=producer_token)
    assert waiting["status"] == "pending" and waiting["reviewer_agent_id"] is None
    assert waiting["review"] is None and waiting["checks"] == []


def test_preview_filters_excluded_and_recused_reviewers(world):
    producer = world.agent("Producer")
    producer_token = world.credential(producer)
    run = world.run(producer, producer_token)
    reviewer_a, _, reviewer_a_principal = reviewer(world, "Reviewer A")
    reviewer_b, reviewer_b_token, reviewer_b_principal = reviewer(world, "Reviewer B")
    first = pending_verification(world, title="Preview exclusion", agent=producer,
                                 token=producer_token, run=run)
    configure_automation(world, (reviewer_a_principal, reviewer_b_principal),
                         excluded_reviewer_agent_ids=(reviewer_a["id"],))

    first_preview = world.call("POST", "review-automation:preview", {
        "project_id": world.project, "task_id": first["task"]["id"]})
    assert len(first_preview["items"]) == 1
    item = first_preview["items"][0]
    assert item["verification_id"] == first["verification"]["id"]
    assert [entry["agent_id"] for entry in item["eligible_reviewers"]] == [reviewer_b["id"]]
    assert item["eligible_reviewers"][0]["principal_id"] == reviewer_b_principal

    second = pending_verification(world, title="Preview recusal", agent=producer,
                                  token=producer_token, run=run)
    assigned = assign(world, second["verification"], reviewer_b, producer_token)
    recused = recuse(world, assigned, reviewer_b_token)
    assert recused["recused_reviewer_agent_ids"] == [reviewer_b["id"]]
    second_preview = world.call("POST", "review-automation:preview", {
        "project_id": world.project, "task_id": second["task"]["id"]})
    assert len(second_preview["items"]) == 1
    assert second_preview["items"][0]["eligible_reviewers"] == []


def test_per_tick_reviewer_cap_limits_decisions_and_reports_waiting(world):
    producer = world.agent("Producer")
    producer_token = world.credential(producer)
    run = world.run(producer, producer_token)
    reviewer_a, _, reviewer_a_principal = reviewer(world, "Reviewer A")
    pending = [pending_verification(world, title=f"Task {index}", agent=producer,
                                    token=producer_token, run=run)["verification"]
               for index in range(3)]
    configure_automation(world, (reviewer_a_principal,),
                         max_reviews_per_reviewer_per_tick=1)

    results = world.call("POST", "review-automation:tick",
                         {"project_id": world.project, "limit": 3})["results"]
    assert len(results) == 3
    assert [item["id"] for item in results] == [item["id"] for item in reversed(pending)]
    states = [item["state"] for item in results]
    assert states.count("verified") == 1
    assert states.count("waiting_independent_reviewer") == 2
    statuses = [world.call("GET", f"verifications/{item['id']}",
                           token=producer_token)["status"] for item in pending]
    assert statuses.count("verified") == 1 and statuses.count("pending") == 2
    decided = [world.call("GET", f"verifications/{item['id']}", token=producer_token)
               for item in pending]
    for entry in decided:
        if entry["status"] == "verified":
            assert entry["reviewer_agent_id"] == reviewer_a["id"]
        else:
            assert entry["reviewer_agent_id"] is None and entry["review"] is None

    # The cap is per tick: the next tick may decide one more pending review.
    second_tick = world.call("POST", "review-automation:tick",
                             {"project_id": world.project, "limit": 3})["results"]
    assert [item["state"] for item in second_tick].count("verified") == 1
    assert [item["state"] for item in second_tick].count("waiting_independent_reviewer") == 1


def test_per_tick_cap_tries_next_eligible_reviewer(world):
    producer = world.agent("Producer")
    producer_token = world.credential(producer)
    run = world.run(producer, producer_token)
    reviewer_a, _, reviewer_a_principal = reviewer(world, "Reviewer A")
    reviewer_b, _, reviewer_b_principal = reviewer(world, "Reviewer B")
    pending = [pending_verification(world, title=f"Task {index}", agent=producer,
                                    token=producer_token, run=run)["verification"]
               for index in range(2)]
    configure_automation(world, (reviewer_a_principal, reviewer_b_principal),
                         max_reviews_per_reviewer_per_tick=1)

    results = world.call("POST", "review-automation:tick",
                         {"project_id": world.project, "limit": 2})["results"]
    assert [item["state"] for item in results] == ["verified", "verified"]
    entries = [world.call("GET", f"verifications/{item['id']}", token=producer_token)
               for item in pending]
    assert {entry["reviewer_agent_id"] for entry in entries} == {
        reviewer_a["id"], reviewer_b["id"]}
    assert len({entry["reviewer_agent_id"] for entry in entries}) == 2


# ---------------------------------------------------------------------------
# Reviewer workload stats
# ---------------------------------------------------------------------------

def test_reviewer_stats_counts_visible_project_decisions(world):
    producer = world.agent("Producer")
    producer_token = world.credential(producer)
    run = world.run(producer, producer_token)
    reviewer_a, reviewer_a_token, _ = reviewer(world, "Reviewer A")
    reviewer_b, reviewer_b_token, _ = reviewer(world, "Reviewer B")
    install_passing_verifier(world)

    first = pending_verification(world, title="Verified", agent=producer,
                                 token=producer_token, run=run)["verification"]
    first = assign(world, first, reviewer_a, producer_token)
    first = check(world, first)
    first = decide(world, first, reviewer_a_token, decision="verified", reason="Checked")
    assert first["status"] == "verified"

    second = pending_verification(world, title="Corrections", agent=producer,
                                  token=producer_token, run=run)["verification"]
    second = assign(world, second, reviewer_a, producer_token)
    second = decide(world, second, reviewer_a_token, decision="needs_corrections",
                    reason="Missing test", correction_items=["Add a test"])
    assert second["status"] == "needs_corrections"

    third = pending_verification(world, title="Pending private", agent=producer,
                                 token=producer_token, run=run)["verification"]
    third = assign(world, third, reviewer_a, producer_token)
    store = world.app.state.store
    with store.transaction():
        store.db.execute("UPDATE resources SET private_agent=? WHERE id=?",
                         (producer["id"], third["id"]))

    fourth = pending_verification(world, title="Rejected", agent=producer,
                                  token=producer_token, run=run)["verification"]
    fourth = assign(world, fourth, reviewer_b, producer_token)
    fourth = decide(world, fourth, reviewer_b_token, decision="rejected",
                    reason="Not proven")
    assert fourth["status"] == "rejected"
    pending_verification(world, title="Unassigned", agent=producer,
                         token=producer_token, run=run)

    stats = world.call("GET", f"projects/{world.project}/reviewer-stats")
    assert stats["project_id"] == world.project and stats["truncated"] is False
    expected = sorted([
        {"agent_id": reviewer_a["id"], "assigned": 3,
         "decisions": {"verified": 1, "rejected": 0, "needs_corrections": 1, "pending": 1}},
        {"agent_id": reviewer_b["id"], "assigned": 1,
         "decisions": {"verified": 0, "rejected": 1, "needs_corrections": 0, "pending": 0}},
    ], key=lambda item: item["agent_id"])
    assert stats["reviewers"] == expected
    assert "token_hash" not in str(stats)

    # Visibility is enforced for non-admin operators: the private pending row
    # is visible to an admin but not to a human operator.
    human_token = world.credential(role="human")
    human_stats = world.call("GET", f"projects/{world.project}/reviewer-stats", token=human_token)
    expected_human = sorted([
        {"agent_id": reviewer_a["id"], "assigned": 2,
         "decisions": {"verified": 1, "rejected": 0, "needs_corrections": 1, "pending": 0}},
        {"agent_id": reviewer_b["id"], "assigned": 1,
         "decisions": {"verified": 0, "rejected": 1, "needs_corrections": 0, "pending": 0}},
    ], key=lambda item: item["agent_id"])
    assert human_stats["reviewers"] == expected_human
    assert human_stats["truncated"] is False

    # Agents and observers are refused; non-members are refused before role.
    agent_token = world.credential(world.agent("Caller"))
    observer_token = world.credential(role="observer")
    for token in (agent_token, observer_token):
        assert error_code(world, "GET", f"projects/{world.project}/reviewer-stats",
                          token=token, status=403) == "review_operator_required"

    other = uid("project")
    with store.transaction():
        store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (other, "Other project"))
    other_admin_token = world.credential(role="admin", project=other)
    other_world = World(world.app, world.client, {"project_id": other, "token": other_admin_token})
    other_reviewer, other_reviewer_token, _ = reviewer(other_world, "Other Reviewer")
    other_verification = pending_verification(other_world, title="Other project task",
                                              paths=["export"])["verification"]
    other_assigned = assign(other_world, other_verification, other_reviewer)
    decide(other_world, other_assigned, other_reviewer_token, decision="rejected",
           reason="Other project decision")

    foreign = world.call("GET", f"projects/{other}/reviewer-stats", token=other_admin_token)
    assert foreign["project_id"] == other and foreign["truncated"] is False
    assert [entry["agent_id"] for entry in foreign["reviewers"]] == [other_reviewer["id"]]
    world_stats_again = world.call("GET", f"projects/{world.project}/reviewer-stats")
    assert world_stats_again["reviewers"] == expected
    assert other_reviewer["id"] not in {entry["agent_id"] for entry in world_stats_again["reviewers"]}

    # Non-members get 404 before any role check, even with a human token.
    other_human_token = world.credential(role="human", project=other)
    world.call("GET", f"projects/{world.project}/reviewer-stats",
               token=other_human_token, status=404)


def test_reviewer_stats_truncates_at_1000_visible_rows(world):
    reviewer_agent = world.agent("Bulk reviewer")
    admin_principal = world.app.state.store.db.execute(
        "SELECT id FROM principals WHERE role='admin' ORDER BY id LIMIT 1").fetchone()[0]
    store = world.app.state.store

    def bulk(count, start=0, status="pending"):
        with store.transaction():
            for index in range(start, start + count):
                store.save("verification", world.project, admin_principal, {
                    "id": f"verification_bulk_{index}", "project_id": world.project,
                    "reviewer_agent_id": reviewer_agent["id"], "status": status,
                }, history=False, index=False)

    bulk(1000)
    exact = world.call("GET", f"projects/{world.project}/reviewer-stats")
    assert exact["truncated"] is False
    assert exact["reviewers"] == [{
        "agent_id": reviewer_agent["id"], "assigned": 1000,
        "decisions": {"verified": 0, "rejected": 0, "needs_corrections": 0, "pending": 1000}}]

    # The 1001st row is newest, so it is included in the bounded scan while one
    # older pending row falls outside the 1000-row sample.
    bulk(1, start=1000, status="verified")
    truncated = world.call("GET", f"projects/{world.project}/reviewer-stats")
    assert truncated["truncated"] is True
    assert truncated["reviewers"] == [{
        "agent_id": reviewer_agent["id"], "assigned": 1000,
        "decisions": {"verified": 1, "rejected": 0, "needs_corrections": 0, "pending": 999}}]


def test_reviewer_stats_bounds_raw_scan_and_reports_truncated(world, monkeypatch):
    monkeypatch.setattr(ra, "REVIEWER_STATS_RAW_SCAN_LIMIT", 5)
    reviewer_agent = world.agent("Bounded reviewer")
    admin_principal = world.app.state.store.db.execute(
        "SELECT id FROM principals WHERE role='admin' ORDER BY id LIMIT 1").fetchone()[0]
    store = world.app.state.store

    def bulk(count, prefix):
        with store.transaction():
            for index in range(count):
                store.save("verification", world.project, admin_principal, {
                    "id": f"verification_scan_{prefix}_{index}", "project_id": world.project,
                    "reviewer_agent_id": reviewer_agent["id"], "status": "pending",
                }, history=False, index=False)

    bulk(2, "visible")
    bulk(4, "private")
    producer = world.agent("Private owner")
    with store.transaction():
        for row in store.db.execute(
                "SELECT id FROM resources WHERE kind='verification' AND project=? "
                "ORDER BY seq DESC LIMIT 4", (world.project,)).fetchall():
            store.db.execute("UPDATE resources SET private_agent=? WHERE id=?",
                             (producer["id"], row["id"]))

    human_token = world.credential(role="human")
    stats = world.call("GET", f"projects/{world.project}/reviewer-stats", token=human_token)
    assert stats["truncated"] is True
    assert stats["reviewers"] == [{
        "agent_id": reviewer_agent["id"], "assigned": 1,
        "decisions": {"verified": 0, "rejected": 0, "needs_corrections": 0, "pending": 1}}]
