"""`--role nexus` is the orchestrator credential: an agent whose authority is the Nexus lease.

The database keeps role="agent" plus the coordinator bit, because a fourth role string would have to
be audited against every authorization check in storage/service/api. What `nexus` adds is a name for
the thing the product already calls an orchestrator (`agent_studio` reports `effective_role: "nexus"`
for the lease holder) and a single command to mint it.
"""
import json
import sys

from hivemind import cli
from hivemind.api import hash_token


def mint(world, tmp_path, monkeypatch, *args):
    out = tmp_path / "credential.json"
    monkeypatch.setattr(sys, "argv", ["hivemind", "--data-dir", str(tmp_path),
                                      "issue-token", *args, "--out", str(out)])
    cli.main()
    return json.loads(out.read_text())


def principal_for(world, token):
    row = world.app.state.store.db.execute(
        "SELECT role, agent, coordinator, capture_authority FROM principals WHERE token_hash=?",
        (hash_token(token),)).fetchone()
    assert row is not None, "credential does not resolve to a principal"
    return dict(row)


def test_nexus_is_an_agent_that_holds_the_coordinator_grant(world, tmp_path, monkeypatch):
    agent = world.agent("Orchestrator")
    credential = mint(world, tmp_path, monkeypatch, "--role", "nexus",
                      "--project", world.project, "--agent", agent["id"])
    principal = principal_for(world, credential["token"])
    assert principal["role"] == "agent"
    assert principal["coordinator"] == 1
    assert principal["agent"] == agent["id"]
    assert credential["agent_id"] == agent["id"]


def test_nexus_without_an_agent_is_refused(world, tmp_path, monkeypatch, capsys):
    out = tmp_path / "credential.json"
    monkeypatch.setattr(sys, "argv", ["hivemind", "--data-dir", str(tmp_path), "issue-token",
                                      "--role", "nexus", "--project", world.project,
                                      "--out", str(out)])
    assert cli.main() == 1
    assert not out.exists(), "a refused issuance must not leave a credential behind"
    assert "requires --agent" in capsys.readouterr().err


def test_a_plain_agent_credential_does_not_become_nexus(world, tmp_path, monkeypatch):
    agent = world.agent("Worker")
    credential = mint(world, tmp_path, monkeypatch, "--role", "agent",
                      "--project", world.project, "--agent", agent["id"])
    principal = principal_for(world, credential["token"])
    assert principal["role"] == "agent"
    assert principal["coordinator"] == 0


def test_the_nexus_credential_can_take_the_lease_and_a_plain_agent_cannot(world, tmp_path, monkeypatch):
    agent = world.agent("Orchestrator")
    nexus = mint(world, tmp_path, monkeypatch, "--role", "nexus",
                 "--project", world.project, "--agent", agent["id"])["token"]
    run = world.call("POST", "runs", {"project_id": world.project, "agent_id": agent["id"]}, nexus)
    # Restricted from birth: without a grant naming targets and actions, the credential may not even
    # take the lease. This is the difference between "an orchestrator" and "an unscoped one".
    world.call("POST", f"projects/{world.project}/nexus:acquire",
               {"agent_id": agent["id"], "run_id": run["id"]}, nexus, status=403)
    grant = world.call("POST", "nexus-grants", {
        "project_id": world.project, "nexus_agent_id": agent["id"],
        "target_agent_ids": [agent["id"]], "actions": ["pause"]})
    lease = world.call("POST", f"projects/{world.project}/nexus:acquire",
                       {"agent_id": agent["id"], "run_id": run["id"]}, nexus)
    assert lease["agent_id"] == agent["id"]
    assert lease["coordinator_epoch"] >= 1
    assert grant["state"] == "active"

    # Same agent, credential without the grant: the lease is the difference, not the agent.
    worker_agent = world.agent("Worker")
    plain = world.credential(worker_agent)
    worker_run = world.call("POST", "runs",
                            {"project_id": world.project, "agent_id": worker_agent["id"]}, plain)
    refusal = world.call("POST", f"projects/{world.project}/nexus:acquire",
                         {"agent_id": worker_agent["id"], "run_id": worker_run["id"]}, plain,
                         status=403)
    assert refusal["error"]["code"] == "coordinator_grant_required"


def test_a_second_orchestrator_cannot_hold_the_lease(world, tmp_path, monkeypatch):
    agent = world.agent("Orchestrator")
    nexus = mint(world, tmp_path, monkeypatch, "--role", "nexus",
                 "--project", world.project, "--agent", agent["id"])["token"]
    world.call("POST", "nexus-grants", {
        "project_id": world.project, "nexus_agent_id": agent["id"],
        "target_agent_ids": [agent["id"]], "actions": ["pause"]})
    run = world.call("POST", "runs", {"project_id": world.project, "agent_id": agent["id"]}, nexus)
    world.call("POST", f"projects/{world.project}/nexus:acquire",
               {"agent_id": agent["id"], "run_id": run["id"]}, nexus)
    again = world.call("POST", f"projects/{world.project}/nexus:acquire",
                       {"agent_id": agent["id"], "run_id": run["id"]}, nexus, status=409)
    assert again["error"]["code"] == "coordinator_already_active"


def test_a_nexus_credential_may_not_also_capture_evidence(world, tmp_path, monkeypatch):
    """Orchestration plus capture lets a credential write the findings it acts on."""
    agent = world.agent("Orchestrator")
    out = tmp_path / "credential.json"
    monkeypatch.setattr(sys, "argv", ["hivemind", "--data-dir", str(tmp_path), "issue-token",
                                      "--role", "nexus", "--project", world.project,
                                      "--agent", agent["id"], "--capture-authority",
                                      "--out", str(out)])
    assert cli.main() == 1
    assert not out.exists()


def test_observer_credentials_stay_read_only(world, tmp_path, monkeypatch):
    credential = mint(world, tmp_path, monkeypatch, "--role", "observer", "--project", world.project)
    principal = principal_for(world, credential["token"])
    assert principal["role"] == "observer"
    assert principal["coordinator"] == 0
