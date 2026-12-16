"""Tests for GET /v1/usage, the authenticated usage guide derived from AGENTS.md."""
import json

from fastapi.testclient import TestClient

from hivemind import tool_context
from hivemind.api import create_app
from hivemind.capabilities import FEATURE_MODULES
from hivemind.storage import digest
from hivemind.usage_guide import USAGE


FORBIDDEN_DASHES = ("\u2014", "\u2013")


def _walk_strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for key, item in value.items():
            yield from _walk_strings(key)
            yield from _walk_strings(item)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from _walk_strings(item)


def test_usage_requires_authentication(world):
    response = world.client.get("/v1/usage")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "authentication_required"
    bogus = world.client.get("/v1/usage", headers={"Authorization": "Bearer not-a-real-token"})
    assert bogus.status_code == 401


def test_discovery_advertises_usage_guide(world):
    discovery = world.client.get("/.well-known/hivemind").json()
    usage = discovery["usage_guide"]
    assert usage["url"] == "/v1/usage"
    assert usage["authentication_required"] is True
    assert "AGENTS.md" in usage["description"]
    assert "grants no permissions" in usage["description"]
    assert world.app.state.usage_guide is True


def test_discovery_omits_usage_guide_when_capability_is_not_installed(monkeypatch, tmp_path):
    from hivemind import capabilities
    monkeypatch.setattr(capabilities, "INSTALLED_FEATURE_MODULES",
                        tuple(name for name in FEATURE_MODULES if name != "usage_guide"))
    app = create_app(tmp_path, workers=False)
    try:
        response = TestClient(app).get("/.well-known/hivemind")
        assert response.status_code == 200
        assert "usage_guide" not in response.json()
    finally:
        app.state.indexes.close()
        app.state.store.close()


def test_owner_reads_usage_guide_envelope(world):
    response = world.client.get("/v1/usage", headers={"Authorization": "Bearer " + world.owner})
    assert response.status_code == 200
    body = response.json()
    assert body["protocol"] == "hivemind"
    assert body["request_id"].startswith("req_")
    data = body["data"]
    assert data["schema_version"] == 1
    assert data["name"] == "Hivemind"
    assert data["summary"] and "AGENTS.md" in data["summary"]
    assert data["what_it_is"]
    assert data["source"]["file"] == "AGENTS.md"
    assert "no permissions" in data["source"]["note"]
    assert len(data["content_digest"]) == 64


def test_usage_content_covers_expected_sections(world):
    usage = world.call("GET", "usage")
    assert usage["content_digest"] == USAGE["content_digest"]
    assert usage["content_digest"] == digest(
        {key: value for key, value in usage.items() if key != "content_digest"})
    assert usage["source"]["path"] == "AGENTS.md"
    principles = {item["id"] for item in usage["principles"]}
    assert {"untrusted_output", "idempotent_commands", "opt_in_automation",
            "reference_shape"} <= principles
    workflow_ids = [item["id"] for item in usage["workflow"]]
    assert workflow_ids == ["read_first", "minimal_change", "implement", "test",
                            "docs_and_specs", "verify", "commit_local", "report"]
    assert [item["step"] for item in usage["workflow"]] == list(range(1, 9))
    commands = usage["environment"]["commands"]
    assert "unset VIRTUAL_ENV && unset PYTHONPATH" == commands["python_env_guard"]
    assert "scripts/serve_ui.py --no-open" in commands["run_dashboard_ui"]
    assert "scripts.export_schemas" in commands["regenerate_specs"]
    assert "npm run build" in commands["frontend_build"]
    assert "docker build -t hivemind:dev ." == commands["docker_build"]
    assert "owner.json" in usage["environment"]["commands"]["serve_ui_behavior"]
    api = usage["api"]
    assert api["base_path"] == "/v1"
    discovery = {item["path"] for item in api["discovery_endpoints"]}
    assert {"/.well-known/hivemind", "/v1/tool-context", "/openapi.json",
            "/v1/usage"} <= discovery
    usage_discovery = next(item for item in api["discovery_endpoints"]
                           if item["path"] == "/v1/usage")
    assert usage_discovery["auth"] == "authenticated"
    assert "no permissions" in usage_discovery["purpose"]
    assert api["authentication"]["schemes"] == ["bearer", "same_origin_session"]
    assert "owner.json" in api["authentication"]["notes"]
    assert {"memory", "tasks", "messages", "board", "runs_and_controls", "agents",
            "workfloor", "chat_attachments"} <= set(api["resource_areas"])
    rule_ids = {item["id"] for item in usage["rules"]}
    assert {"no_em_or_en_dashes", "never_push", "honesty", "secrets_and_ignored_paths",
            "storage_and_transactions", "routes_and_capabilities", "attachments",
            "workfloor", "example_workspace", "frontend"} <= rule_ids
    tasks = {item["task"] for item in usage["common_tasks"]}
    assert {"Add or modify an API route", "Add a DB migration", "Workfloor chat or attachments",
            "New Workfloor animation", "Workfloor state, history or delete",
            "Example workspace demo", "README media and GIFs"} <= tasks
    docs = {item["path"] for item in usage["docs"]}
    assert {"AGENTS.md", "docs/dashboard-live-studio.md", "docs/containers.md",
            "docs/endpoints.md", "docs/chat-images.md", "docs/runtime-lifecycle.md",
            "docs/dashboard-administration.md", "docs/MCP.md", "docs/agent-task-execution.md",
            "docs/memory-lifecycle.md"} <= docs


def test_any_authenticated_principal_can_read_without_project(world):
    agent = world.agent("Reader")
    agent_token = world.credential(agent=agent)
    observer_token = world.credential(role="observer")
    human_token = world.credential(role="human")
    for token in (agent_token, observer_token, human_token):
        usage = world.call("GET", "usage", token=token)
        assert usage["schema_version"] == 1
        assert usage["content_digest"] == USAGE["content_digest"]
        assert "project_id" not in usage


def test_usage_is_read_only_and_serializable(world):
    store = world.app.state.store
    projects_before = store.db.execute("SELECT COUNT(*) FROM projects").fetchone()[0]
    resources_before = store.db.execute("SELECT COUNT(*) FROM resources").fetchone()[0]
    commands_before = store.db.execute("SELECT COUNT(*) FROM commands").fetchone()[0]
    first = world.call("GET", "usage")
    second = world.call("GET", "usage")
    assert first == second
    assert store.db.execute("SELECT COUNT(*) FROM projects").fetchone()[0] == projects_before
    assert store.db.execute("SELECT COUNT(*) FROM resources").fetchone()[0] == resources_before
    assert store.db.execute("SELECT COUNT(*) FROM commands").fetchone()[0] == commands_before
    # Static payload must be plain JSON with no em or en dashes and no owner token leak.
    serialized = json.dumps(first, ensure_ascii=False)
    assert world.owner not in serialized
    for text in _walk_strings(first):
        assert not any(dash in text for dash in FORBIDDEN_DASHES), text


def test_route_described_by_tool_context_from_handler_docstring(world):
    manifest = tool_context.manifest(world.app)
    operations = {item["id"]: item for item in manifest["operations"]}
    descriptor = operations["GET /v1/usage"]
    assert descriptor["description"]
    assert "AGENTS.md" in descriptor["description"]
    assert "confers no permissions" in descriptor["description"]
    assert descriptor["description"] != descriptor["context"]
    assert descriptor["side_effects"] == "No domain mutation intended."
    assert descriptor["inputs"]["path_parameters"] == []
    assert descriptor["inputs"]["query_parameters"] == []
    assert descriptor["inputs"]["body_schema"] is None
    # The live tool-context route can select this operation without rewriting anything.
    selected = world.call("GET", "tool-context?operation_id=GET%20%2Fv1%2Fusage", status=200)
    assert [item["id"] for item in selected["operations"]] == ["GET /v1/usage"]


def test_usage_guide_doc_references_endpoint():
    from pathlib import Path
    root = Path(__file__).resolve().parent.parent
    assert (root / "AGENTS.md").exists()
    doc = root / "docs" / "usage-guide.md"
    assert doc.exists()
    text = doc.read_text(encoding="utf-8")
    assert "/v1/usage" in text
    assert "AGENTS.md" in text
