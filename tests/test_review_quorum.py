"""Multi-reviewer quorum: assignment cap, per-reviewer votes, automation and config.

The verification setup helpers (task, run, scope, claim, completion, submission) mirror
tests/test_task_verification.py and the reviewer-principal helpers mirror
tests/test_review_policy_v2.py, so every payload uses the canonical resource shapes.
"""

import json
from types import SimpleNamespace

import pytest

from capability_harness import admin_principal_id, install_capability
from hivemind import review_automation, verification
from hivemind.api import hash_token
from hivemind.review_automation import ReviewPolicy
from hivemind.storage import uid

VOTE_FIELDS = {"reviewer_agent_id", "decision", "reason", "decided_by_principal_id",
               "decided_at", "trust"}


def install_quorum(world, quorum=1):
    return install_capability(
        world, verification, policy=verification.VerificationPolicy(quorum=quorum))


def passing_verifier(world):
    world.app.state.trusted_verifier = SimpleNamespace(
        run=lambda name, paths: SimpleNamespace(as_record=lambda: {"name": name, "ok": True}))


def setup(world):
    """A completed, self-reported task execution owned by one producing agent."""
    agent = world.agent("Verification worker")
    token = world.credential(agent)
    run = world.run(agent, token)
    scope = world.scope("tasks/verify", paths=["export"])
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Implement export",
                                        "scope_ids": [scope["id"]]})
    world.claim(agent, run, scope, token)
    active = world.call("POST", f"tasks/{task['id']}:start",
                        {"expected_revision": task["revision"], "run_id": run["id"]}, token)
    completed = world.call("POST", f"tasks/{task['id']}:checkpoint", {
        "expected_revision": active["revision"], "run_id": run["id"],
        "execution_id": active["execution"]["id"], "checkpoint_id": uid("checkpoint"),
        "status": "completed", "progress": 100, "summary": "Export implemented"}, token)
    return agent, token, run, completed


def payload(task, run, refs=None, **overrides):
    return {"task_id": task["id"], "run_id": run["id"],
            "execution_id": (task.get("execution") or {}).get("id"),
            "completion_claimed": True, "summary": "Export implemented; unit tests reported passing",
            "artifact_refs": refs or [],
            "test_evidence": [{"name": "unit", "outcome": "pass", "detail": "reported by the agent"}],
            **overrides}


def submit(world, token, task, run, refs=None, key=None, status=200, **overrides):
    return world.call("POST", "verifications", payload(task, run, refs, **overrides), token, key, status)


def assign(world, body, reviewer, token=None, status=200):
    return world.call("POST", f"verifications/{body['id']}:assign-reviewer",
                      {"expected_revision": body["revision"], "reviewer_agent_id": reviewer["id"]},
                      token, status=status)


def check(world, body, name="suite", token=None, status=200):
    return world.call("POST", f"verifications/{body['id']}:check",
                      {"expected_revision": body["revision"], "check_name": name,
                       "artifact_paths": []}, token, status=status)


def decide(world, body, token, decision="verified", reason="Independent review", status=200, **overrides):
    return world.call("POST", f"verifications/{body['id']}:decide",
                      {"expected_revision": body["revision"], "decision": decision, "reason": reason,
                       **overrides}, token, status=status)


def recuse(world, body, token=None, status=200, **overrides):
    return world.call("POST", f"verifications/{body['id']}:recuse",
                      {"expected_revision": body["revision"], **overrides}, token, status=status)


def resolve(world, token, run, task, correction_id):
    return world.call("POST", f"corrections/{correction_id}:resolve",
                      {"expected_revision": 1, "run_id": run["id"],
                       "execution_id": task["execution"]["id"], "summary": "Fixed"}, token)


def error_code(world, method, path, body=None, token=None, status=200):
    response = world.client.request(method, "/v1/" + path, json=body, headers={
        "Authorization": "Bearer " + (token or world.owner), "Idempotency-Key": uid("key")})
    assert response.status_code == status, response.text
    return response.json()["error"]["code"]


def principal_id(world, token):
    return world.app.state.store.db.execute(
        "SELECT id FROM principals WHERE token_hash=?", (hash_token(token),)).fetchone()[0]


def pending_verification(world, title="Implement export", agent=None, token=None, run=None):
    """A completed execution with one pending verification."""
    if agent is None:
        agent = world.agent("Producer")
        token = world.credential(agent)
        run = world.run(agent, token)
    scope = world.scope(f"tasks/verify/{uid('scope')}", paths=["export"])
    task = world.call("POST", "tasks", {"project_id": world.project, "title": title,
                                        "scope_ids": [scope["id"]]})
    world.claim(agent, run, scope, token)
    active = world.call("POST", f"tasks/{task['id']}:start",
                        {"expected_revision": task["revision"], "run_id": run["id"]}, token)
    completed = world.call("POST", f"tasks/{task['id']}:checkpoint", {
        "expected_revision": active["revision"], "run_id": run["id"],
        "execution_id": active["execution"]["id"], "checkpoint_id": uid("checkpoint"),
        "status": "completed", "progress": 100, "summary": "Export implemented"}, token)
    body = world.call("POST", "verifications", payload(completed, run), token)
    return {"agent": agent, "token": token, "run": run, "task": completed, "verification": body}


# ---------------------------------------------------------------------------
# Quorum default and distinct votes
# ---------------------------------------------------------------------------

def test_quorum_default_one_keeps_existing_single_review_behaviour(world):
    install_quorum(world)
    passing_verifier(world)
    agent, token, run, task = setup(world)
    reviewer = world.agent("Reviewer")
    reviewer_token = world.credential(reviewer)

    body = submit(world, token, task, run)
    assert body["required_reviews"] == 1
    assert body["assigned_reviewer_agent_ids"] == []
    assert body["review_votes"] == []
    assert body["quorum_remaining"] == 1

    assigned = assign(world, body, reviewer, token)
    assert assigned["reviewer_agent_id"] == reviewer["id"]
    assert assigned["assigned_reviewer_agent_ids"] == [reviewer["id"]]
    assert assigned["assignment"]["assigned_by_agent_id"] == agent["id"]

    checked = check(world, assigned)
    verified = decide(world, checked, reviewer_token)
    assert verified["status"] == "verified"
    assert verified["required_reviews"] == 1 and verified["quorum_remaining"] == 0
    assert verified["review"]["decision"] == "verified" and "quorum" not in verified["review"]
    assert verified["independently_verified"] is True
    assert len(verified["review_votes"]) == 1
    assert verified["review_votes"][0]["reviewer_agent_id"] == reviewer["id"]


def test_two_verified_votes_required_with_quorum_two(world):
    install_quorum(world, 2)
    passing_verifier(world)
    agent, token, run, task = setup(world)
    reviewer_a, reviewer_b, reviewer_c = (world.agent("Reviewer A"), world.agent("Reviewer B"),
                                          world.agent("Reviewer C"))
    token_a, token_b = world.credential(reviewer_a), world.credential(reviewer_b)

    body = submit(world, token, task, run)
    assert body["required_reviews"] == 2 and body["quorum_remaining"] == 2
    one = assign(world, body, reviewer_a, token)
    assert one["assigned_reviewer_agent_ids"] == [reviewer_a["id"]]
    assert one["reviewer_agent_id"] == reviewer_a["id"]
    two = assign(world, one, reviewer_b, token)
    assert two["assigned_reviewer_agent_ids"] == [reviewer_a["id"], reviewer_b["id"]]
    assert two["reviewer_agent_id"] == reviewer_a["id"]

    # Re-assigning an already assigned reviewer is idempotent and writes nothing.
    again = assign(world, two, reviewer_a, token)
    assert again["revision"] == two["revision"]
    assert again["assigned_reviewer_agent_ids"] == [reviewer_a["id"], reviewer_b["id"]]

    # A third distinct reviewer exceeds the snapshot requirement.
    assert error_code(world, "POST", f"verifications/{body['id']}:assign-reviewer",
                      {"expected_revision": two["revision"], "reviewer_agent_id": reviewer_c["id"]},
                      token, 409) == "reviewer_quorum_full"

    checked = check(world, two)
    voted_a = decide(world, checked, token_a)
    assert voted_a["status"] == "pending" and voted_a["review"] is None
    assert voted_a["quorum_remaining"] == 1
    assert len(voted_a["review_votes"]) == 1
    vote = voted_a["review_votes"][0]
    assert set(vote) == VOTE_FIELDS
    assert vote["reviewer_agent_id"] == reviewer_a["id"] and vote["decision"] == "verified"
    assert vote["decided_by_principal_id"] == principal_id(world, token_a)
    assert vote["trust"] == "independent_review"

    final = decide(world, voted_a, token_b)
    assert final["status"] == "verified" and final["quorum_remaining"] == 0
    assert final["review"]["quorum"] == 2 and final["review"]["votes"] == 2
    assert final["review"]["reviewer_agent_id"] == reviewer_b["id"]
    assert {item["reviewer_agent_id"] for item in final["review_votes"]} == {
        reviewer_a["id"], reviewer_b["id"]}
    assert final["independently_verified"] is True


def test_same_reviewer_vote_never_counts_twice(world):
    install_quorum(world, 2)
    passing_verifier(world)
    agent, token, run, task = setup(world)
    reviewer_a, reviewer_b = world.agent("Reviewer A"), world.agent("Reviewer B")
    token_a, token_b = world.credential(reviewer_a), world.credential(reviewer_b)

    body = submit(world, token, task, run)
    current = assign(world, assign(world, body, reviewer_a, token), reviewer_b, token)
    current = check(world, current)
    first = decide(world, current, token_a, reason="First pass")
    assert first["status"] == "pending" and first["review"] is None
    assert first["quorum_remaining"] == 1 and len(first["review_votes"]) == 1

    second = decide(world, first, token_a, reason="Replacement vote")
    assert second["revision"] == first["revision"] + 1
    assert second["status"] == "pending" and second["review"] is None
    assert second["quorum_remaining"] == 1
    assert len(second["review_votes"]) == 1
    assert second["review_votes"][0]["reason"] == "Replacement vote"

    final = decide(world, second, token_b)
    assert final["status"] == "verified" and final["review"]["votes"] == 2


# ---------------------------------------------------------------------------
# Single-vote terminal decisions and vote clearing
# ---------------------------------------------------------------------------

def test_rejected_and_needs_corrections_are_immediate_single_votes(world):
    install_quorum(world, 2)
    passing_verifier(world)
    agent, token, run, task = setup(world)
    reviewer_a, reviewer_b = world.agent("Reviewer A"), world.agent("Reviewer B")
    token_a, token_b = world.credential(reviewer_a), world.credential(reviewer_b)

    body = submit(world, token, task, run)
    current = assign(world, assign(world, body, reviewer_a, token), reviewer_b, token)
    requested = decide(world, current, token_a, decision="needs_corrections",
                       reason="Incomplete", correction_items=["Cover the empty export"])
    assert requested["status"] == "needs_corrections"
    assert requested["review_votes"][0]["reviewer_agent_id"] == reviewer_a["id"]
    assert requested["quorum_remaining"] == 0
    correction_id = requested["corrections"]["open_ids"][0]

    resolved = resolve(world, token, run, task, correction_id)
    assert resolved["state"] == "resolved"
    after = world.call("GET", f"verifications/{body['id']}", token=token)
    assert after["status"] == "pending" and after["review_votes"] == []
    assert after["assigned_reviewer_agent_ids"] == [reviewer_a["id"], reviewer_b["id"]]
    assert after["quorum_remaining"] == 2

    rejected = decide(world, after, token_b, decision="rejected", reason="Not proven")
    assert rejected["status"] == "rejected" and rejected["quorum_remaining"] == 0
    assert rejected["review_votes"][0]["reviewer_agent_id"] == reviewer_b["id"]
    assert error_code(world, "POST", f"verifications/{body['id']}:decide",
                      {"expected_revision": rejected["revision"], "decision": "verified",
                       "reason": "late"}, token_a, 409) == "verification_decided"


def test_check_recording_clears_existing_votes(world):
    install_quorum(world, 2)
    passing_verifier(world)
    agent, token, run, task = setup(world)
    reviewer_a, reviewer_b = world.agent("Reviewer A"), world.agent("Reviewer B")
    token_a = world.credential(reviewer_a)

    body = submit(world, token, task, run)
    current = assign(world, assign(world, body, reviewer_a, token), reviewer_b, token)
    current = check(world, current, name="suite")
    voted = decide(world, current, token_a)
    assert voted["status"] == "pending" and len(voted["review_votes"]) == 1

    rechecked = check(world, voted, name="lint")
    assert rechecked["status"] == "pending"
    assert rechecked["review_votes"] == []
    assert rechecked["quorum_remaining"] == 2
    assert len(rechecked["checks"]) == 2
    assert rechecked["assigned_reviewer_agent_ids"] == [reviewer_a["id"], reviewer_b["id"]]


# ---------------------------------------------------------------------------
# Reviewer targeting, recusal and assignment rules
# ---------------------------------------------------------------------------

def test_decide_requires_assigned_reviewer_and_handles_admin_target(world):
    install_quorum(world, 2)
    passing_verifier(world)
    agent, token, run, task = setup(world)
    reviewer_a, reviewer_b, outsider = (world.agent("Reviewer A"), world.agent("Reviewer B"),
                                        world.agent("Outsider"))
    token_b, token_outsider = world.credential(reviewer_b), world.credential(outsider)

    body = submit(world, token, task, run)
    # No assignment at all is refused before the ambiguity check.
    assert error_code(world, "POST", f"verifications/{body['id']}:decide",
                      {"expected_revision": body["revision"], "decision": "verified",
                       "reason": "no reviewer"}, world.credential(reviewer_a),
                      409) == "reviewer_assignment_required"

    current = assign(world, assign(world, body, reviewer_a, token), reviewer_b, token)
    current = check(world, current)
    # An unassigned reviewer agent cannot vote for itself.
    assert error_code(world, "POST", f"verifications/{body['id']}:decide",
                      {"expected_revision": current["revision"], "decision": "verified",
                       "reason": "outsider", "reviewer_agent_id": outsider["id"]},
                      token_outsider, 409) == "reviewer_not_assigned"
    # An unassigned agent without an explicit reviewer is ambiguous, never silently mapped.
    assert error_code(world, "POST", f"verifications/{body['id']}:decide",
                      {"expected_revision": current["revision"], "decision": "verified",
                       "reason": "outsider"}, token_outsider, 422) == "reviewer_agent_id_required"
    # An administrator acting for two assigned reviewers must name the reviewer.
    assert error_code(world, "POST", f"verifications/{body['id']}:decide",
                      {"expected_revision": current["revision"], "decision": "verified",
                       "reason": "admin"}, None, 422) == "reviewer_agent_id_required"

    voted = decide(world, current, None, reviewer_agent_id=reviewer_a["id"])
    assert voted["status"] == "pending"
    assert voted["review_votes"][0]["reviewer_agent_id"] == reviewer_a["id"]

    # The non-primary reviewer recuses with its own agent principal and no explicit id.
    recused = recuse(world, voted, token_b)
    assert recused["reviewer_agent_id"] == reviewer_a["id"]
    assert recused["assigned_reviewer_agent_ids"] == [reviewer_a["id"]]
    assert recused["assignment"] is not None
    assert recused["recused_reviewer_agent_ids"] == [reviewer_b["id"]]
    assert [item["reviewer_agent_id"] for item in recused["review_votes"]] == [reviewer_a["id"]]
    assert error_code(world, "POST", f"verifications/{body['id']}:assign-reviewer",
                      {"expected_revision": recused["revision"], "reviewer_agent_id": reviewer_b["id"]},
                      token, 409) == "reviewer_recused"
    assert error_code(world, "POST", f"verifications/{body['id']}:decide",
                      {"expected_revision": recused["revision"], "decision": "verified",
                       "reason": "recused vote", "reviewer_agent_id": reviewer_b["id"]},
                      token_b, 409) == "reviewer_not_assigned"

    replacement = assign(world, recused, outsider, token)
    assert replacement["assigned_reviewer_agent_ids"] == [reviewer_a["id"], outsider["id"]]
    final = decide(world, replacement, token_outsider)
    assert final["status"] == "verified" and final["review"]["votes"] == 2


def test_recuse_terminal_quorum_reports_decided_before_reviewer_ambiguity(world):
    install_quorum(world, 2)
    passing_verifier(world)
    agent, token, run, task = setup(world)
    reviewer_a, reviewer_b = world.agent("Reviewer A"), world.agent("Reviewer B")
    token_a, token_b = world.credential(reviewer_a), world.credential(reviewer_b)

    body = submit(world, token, task, run)
    current = assign(world, assign(world, body, reviewer_a, token), reviewer_b, token)
    current = check(world, current)
    # Non-terminal ambiguity still requires the admin to name the reviewer.
    assert error_code(world, "POST", f"verifications/{current['id']}:recuse",
                      {"expected_revision": current["revision"]}, None,
                      422) == "reviewer_agent_id_required"

    voted = decide(world, current, token_a)
    verified = decide(world, voted, token_b)
    assert verified["status"] == "verified"
    assert verified["assigned_reviewer_agent_ids"] == sorted(
        [reviewer_a["id"], reviewer_b["id"]])
    # Terminal quorum verification: admin recusal without a reviewer id reports
    # verification_decided rather than reviewer ambiguity.
    assert error_code(world, "POST", f"verifications/{verified['id']}:recuse",
                      {"expected_revision": verified["revision"]}, None,
                      409) == "verification_decided"
    assert error_code(world, "POST", f"verifications/{verified['id']}:recuse",
                      {"expected_revision": verified["revision"],
                       "reviewer_agent_id": reviewer_a["id"]}, None,
                      409) == "verification_decided"


def test_recusal_withdraws_only_that_reviewers_vote(world):
    install_quorum(world, 3)
    passing_verifier(world)
    agent, token, run, task = setup(world)
    reviewers = [world.agent(f"Reviewer {name}") for name in ("A", "B", "C")]
    tokens = [world.credential(item) for item in reviewers]

    body = submit(world, token, task, run)
    current = body
    for item in reviewers:
        current = assign(world, current, item, token)
    current = check(world, current)
    current = decide(world, current, tokens[0])
    current = decide(world, current, tokens[1])
    assert current["status"] == "pending" and current["review"] is None
    assert current["quorum_remaining"] == 1 and len(current["review_votes"]) == 2

    # The primary reviewer recuses: the primary moves to the next assigned reviewer.
    recused = recuse(world, current, tokens[0])
    assert recused["status"] == "pending" and recused["quorum_remaining"] == 2
    assert recused["assigned_reviewer_agent_ids"] == [reviewers[1]["id"], reviewers[2]["id"]]
    assert recused["reviewer_agent_id"] == reviewers[1]["id"]
    assert recused["assignment"] is None
    assert recused["recused_reviewer_agent_ids"] == [reviewers[0]["id"]]
    assert [item["reviewer_agent_id"] for item in recused["review_votes"]] == [reviewers[1]["id"]]

    # Two distinct votes remain but quorum 3 is no longer reachable without a reassignment.
    voted = decide(world, recused, tokens[2])
    assert voted["status"] == "pending" and voted["review"] is None
    assert voted["quorum_remaining"] == 1
    assert {item["reviewer_agent_id"] for item in voted["review_votes"]} == {
        reviewers[1]["id"], reviewers[2]["id"]}


# ---------------------------------------------------------------------------
# Review automation with quorum
# ---------------------------------------------------------------------------

def test_review_automation_collects_quorum_and_reports_shortfall(world):
    install_quorum(world, 2)
    passing_verifier(world)
    producer = world.agent("Producer")
    producer_token = world.credential(producer)
    run = world.run(producer, producer_token)
    reviewer_a, reviewer_b = world.agent("Reviewer A"), world.agent("Reviewer B")
    token_a, token_b = world.credential(reviewer_a), world.credential(reviewer_b)
    principal_a, principal_b = principal_id(world, token_a), principal_id(world, token_b)
    seeded = pending_verification(world, title="Quorum task", agent=producer,
                                  token=producer_token, run=run)
    target = seeded["verification"]["id"]
    install_capability(world, review_automation, policy=ReviewPolicy(
        enabled=True, operator_principal_id=admin_principal_id(world),
        checks=("unit",), reviewer_principal_ids=(principal_a, principal_b)))

    ticked = world.call("POST", "review-automation:tick", {"project_id": world.project})
    assert ticked["results"] == [{"id": target, "state": "verified", "votes": 2,
                                  "required": 2, "correction_ids": []}]
    decided = world.call("GET", f"verifications/{target}", token=producer_token)
    assert decided["status"] == "verified"
    assert decided["assigned_reviewer_agent_ids"] == sorted([reviewer_a["id"], reviewer_b["id"]])
    assert decided["review"]["quorum"] == 2 and decided["review"]["votes"] == 2
    assert {vote["reviewer_agent_id"] for vote in decided["review_votes"]} == {
        reviewer_a["id"], reviewer_b["id"]}
    assert len(decided["checks"]) == 1

    second = pending_verification(world, title="Short pool", agent=producer,
                                  token=producer_token, run=run)["verification"]
    preview = world.call("POST", "review-automation:preview", {
        "project_id": world.project, "task_id": second["task_id"]})
    assert preview["items"][0]["verification_id"] == second["id"]
    assert preview["items"][0]["required_reviews"] == 2

    # With only one eligible reviewer the tick reports the shortfall and writes nothing.
    world.app.state.review_automation.policy = ReviewPolicy(
        enabled=True, operator_principal_id=admin_principal_id(world),
        checks=("unit",), reviewer_principal_ids=(principal_a,))
    short = world.call("POST", "review-automation:tick", {"project_id": world.project})
    assert short["results"] == [{"id": second["id"], "state": "waiting_review_quorum",
                                 "eligible": 1, "required": 2}]
    waiting = world.call("GET", f"verifications/{second['id']}", token=producer_token)
    assert waiting["status"] == "pending" and waiting["review"] is None
    assert len(waiting["review_votes"]) <= 1
    assert waiting["assigned_reviewer_agent_ids"] == [] and waiting["checks"] == []


def test_quorum_tick_respects_per_tick_reviewer_cap(world):
    install_quorum(world, 2)
    passing_verifier(world)
    producer = world.agent("Producer")
    producer_token = world.credential(producer)
    run = world.run(producer, producer_token)
    reviewer_a, reviewer_b = world.agent("Reviewer A"), world.agent("Reviewer B")
    principal_a, principal_b = (principal_id(world, world.credential(reviewer_a)),
                                principal_id(world, world.credential(reviewer_b)))
    first = pending_verification(world, title="First", agent=producer,
                                 token=producer_token, run=run)["verification"]
    second = pending_verification(world, title="Second", agent=producer,
                                  token=producer_token, run=run)["verification"]
    install_capability(world, review_automation, policy=ReviewPolicy(
        enabled=True, operator_principal_id=admin_principal_id(world),
        checks=("unit",), reviewer_principal_ids=(principal_a, principal_b),
        max_reviews_per_reviewer_per_tick=1))

    results = world.call("POST", "review-automation:tick",
                         {"project_id": world.project, "limit": 2})["results"]
    assert [item["state"] for item in results].count("verified") == 1
    waiting = [item for item in results if item["state"] == "waiting_review_quorum"]
    assert len(waiting) == 1 and waiting[0]["eligible"] == 0 and waiting[0]["required"] == 2
    verified_id = next(item["id"] for item in results if item["state"] == "verified")
    waiting_id = waiting[0]["id"]
    assert {verified_id, waiting_id} == {first["id"], second["id"]}
    left = world.call("GET", f"verifications/{waiting_id}", token=producer_token)
    assert left["status"] == "pending" and left["review_votes"] == []
    assert left["assigned_reviewer_agent_ids"] == [] and left["checks"] == []


# ---------------------------------------------------------------------------
# Operator configuration
# ---------------------------------------------------------------------------

def test_verification_review_config_is_strict(tmp_path):
    from hivemind.model_wiring import integration_options
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    path = tmp_path / "integrations.json"
    path.write_text(json.dumps({
        "verification": {"workspace_root": str(workspace), "checks": {"unit": ["pytest", "-q"]}},
        "verification_review": {"quorum": 2}}), encoding="utf-8")
    options = integration_options(path)
    assert options["verification"]["policy"] == verification.VerificationPolicy(quorum=2)
    assert options["verification"]["verifier"].checks == {"unit": ("pytest", "-q")}

    path.write_text(json.dumps({"verification_review": {"quorum": 3}}), encoding="utf-8")
    assert integration_options(path)["verification"]["policy"].quorum == 3

    for section in ({"quorum": 0}, {"quorum": 4}, {"quorum": True}, {"quorum": "2"},
                    {"quorum": 2.0}, {"quorum": 2, "unknown": 1}, {"unknown": True}, "2"):
        path.write_text(json.dumps({"verification_review": section}), encoding="utf-8")
        with pytest.raises(ValueError, match="Invalid verification review configuration"):
            integration_options(path)

    for value in (0, 4, True, "2"):
        with pytest.raises(ValueError):
            verification.VerificationPolicy(quorum=value)
    assert verification.VerificationPolicy().quorum == 1
