"""Capability install auto-wires reflection -> playbook drafts; explicit hooks still win."""
import json

from fastapi.testclient import TestClient

from hivemind import capabilities, playbooks, reflection
from hivemind.api import create_app
from hivemind.cli import initialize
from hivemind.storage import uid
from tests.capability_harness import row_count
from tests.conftest import World

_DEFAULT_PLAYBOOKS = object()


def build(tmp_path, *, playbooks_policy=_DEFAULT_PLAYBOOKS, policy_fields=None,
          **extra_reflection):
    owner = initialize(tmp_path)
    config = json.loads(owner.read_text())
    reflection_options = {
        "policy": reflection.ReflectionPolicy(
            enabled=True, operator_principal_id=config["principal_id"],
            project_ids=(config["project_id"],), **(policy_fields or {})),
        **extra_reflection,
    }
    options = {"reflection": reflection_options}
    if playbooks_policy is _DEFAULT_PLAYBOOKS:
        options["playbooks"] = {"policy": playbooks.PlaybookPolicy(enabled=True)}
    elif playbooks_policy is not None:
        options["playbooks"] = {"policy": playbooks_policy}
    app = create_app(tmp_path, workers=False, capability_options=options)
    client = TestClient(app)
    return World(app, client, config), client


def seed_verified(world):
    worker = world.agent("Builder")
    task = world.call("POST", "tasks", {"project_id": world.project, "title": "Fix login",
                                        "description": "Repair the login flow."})
    store = world.app.state.store
    with store.transaction():
        store.save("verification", world.project, "principal_owner", {
            "id": uid("verification"), "project_id": world.project, "task_id": task["id"],
            "agent_id": worker["id"], "status": "verified", "summary": "Work reported done.",
            "checks": [{"name": "unit", "ok": True}], "test_evidence": [],
            "review": {"reason": "Trusted checks passed"}})
    return worker


def test_capability_install_auto_wires_reflection_to_playbooks(tmp_path):
    world, client = build(tmp_path)
    with client:
        seed_verified(world)
        status = world.call("GET", f"projects/{world.project}/reflections")
        assert status["playbook_proposals"] is True
        result = world.call("POST", f"projects/{world.project}/reflections:tick", {})
        assert result["created"][0]["playbook_id"]
        assert row_count(world, "playbook", world.project) == 1


def test_default_disabled_playbooks_policy_does_not_wire_or_report_proposals(tmp_path):
    world, client = build(tmp_path, playbooks_policy=None)
    with client:
        seed_verified(world)
        status = world.call("GET", f"projects/{world.project}/reflections")
        assert status["enabled"] is True
        assert status["playbook_proposals"] is False
        result = world.call("POST", f"projects/{world.project}/reflections:tick", {})
        assert result["created"][0]["memory_id"]
        assert result["created"][0]["playbook_id"] is None
        assert row_count(world, "playbook", world.project) == 0


def test_explicit_disabled_playbooks_policy_does_not_wire(tmp_path):
    world, client = build(
        tmp_path, playbooks_policy=playbooks.PlaybookPolicy(enabled=False))
    with client:
        seed_verified(world)
        status = world.call("GET", f"projects/{world.project}/reflections")
        assert status["playbook_proposals"] is False
        result = world.call("POST", f"projects/{world.project}/reflections:tick", {})
        assert result["created"][0]["memory_id"]
        assert result["created"][0]["playbook_id"] is None
        assert row_count(world, "playbook", world.project) == 0


def test_reflection_playbook_toggle_false_reports_no_proposals_and_creates_no_draft(tmp_path):
    world, client = build(tmp_path, playbooks_policy=playbooks.PlaybookPolicy(enabled=True),
                          policy_fields={"playbooks": False})
    with client:
        seed_verified(world)
        status = world.call("GET", f"projects/{world.project}/reflections")
        assert status["enabled"] is True
        assert status["playbook_proposals"] is False
        result = world.call("POST", f"projects/{world.project}/reflections:tick", {})
        assert result["created"][0]["memory_id"]
        assert result["created"][0]["playbook_id"] is None
        assert row_count(world, "playbook", world.project) == 0


def test_explicit_python_hook_wins(tmp_path):
    calls = []

    def custom(principal, project_id, task, verification):
        calls.append(verification["id"])
        return "playbook_custom_sentinel"

    world, client = build(tmp_path, playbook_propose=custom)
    with client:
        seed_verified(world)
        result = world.call("POST", f"projects/{world.project}/reflections:tick", {})
        assert result["created"][0]["playbook_id"] == "playbook_custom_sentinel"
        assert calls


def test_no_hook_when_playbooks_module_not_installed(tmp_path, monkeypatch):
    monkeypatch.setattr(capabilities, "INSTALLED_FEATURE_MODULES",
                        tuple(name for name in capabilities.FEATURE_MODULES if name != "playbooks"))
    world, client = build(tmp_path)
    with client:
        seed_verified(world)
        status = world.call("GET", f"projects/{world.project}/reflections")
        assert status["playbook_proposals"] is False
        result = world.call("POST", f"projects/{world.project}/reflections:tick", {})
        assert result["created"][0]["playbook_id"] is None
