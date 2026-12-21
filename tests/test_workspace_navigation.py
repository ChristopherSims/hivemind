import pytest


def test_workspace_feature_routes_are_explicit_ui_routes(tmp_path):
    from hivemind.api import create_app
    from hivemind.cli import initialize

    initialize(tmp_path)
    app = create_app(tmp_path, workers=False, enable_ui=True)
    routes = {route.path for route in app.routes if "GET" in getattr(route, "methods", ())}
    for view in ("goals", "tasks", "coordination", "context", "operations", "privacy", "workfloor",
                 "taskboard", "whiteboard", "standup", "briefing", "timers", "automation", "reviews",
                 "screens"):
        assert f"/projects/{{project_id}}/{view}" in routes
    assert "/projects/{project_id}/agents/{agent_id}" in routes
    # UI-disabled apps do not mint those SPA routes (404, JSON errors) instead.
    disabled = create_app(tmp_path / "disabled", workers=False, enable_ui=False)
    disabled_routes = {route.path for route in disabled.routes
                       if "GET" in getattr(route, "methods", ())}
    assert not any(r == "/projects/{project_id}/tasks" for r in disabled_routes)


def test_every_project_view_in_the_dashboard_has_a_route_to_the_shell(tmp_path):
    """The view list lives in TypeScript; the routes live here. Repository was added to one and
    not the other, so clicking the tab navigated to /agents/repository, the app read "repository"
    as an agent id, and the 404 replaced the whole panel."""
    import re
    from pathlib import Path

    from hivemind.api import create_app
    from hivemind.cli import initialize

    source = (Path(__file__).resolve().parent.parent / "dashboard" / "src" / "view-state.ts")
    if not source.exists():
        pytest.skip("dashboard sources are not in this checkout")
    block = re.search(r"PROJECT_VIEWS\s*=\s*\[(.*?)\]", source.read_text(encoding="utf-8"), re.S)
    assert block, "PROJECT_VIEWS not found in view-state.ts"
    views = re.findall(r'"([a-z_]+)"', block.group(1))
    assert "repository" in views

    initialize(tmp_path)
    app = create_app(tmp_path, workers=False, enable_ui=True)
    routes = {route.path for route in app.routes if "GET" in getattr(route, "methods", ())}
    missing = [view for view in views if f"/projects/{{project_id}}/{view}" not in routes]
    assert not missing, f"project views with no route to the shell: {missing}"


def test_unknown_routes_remain_json_errors_not_spa_successes(world):
    for path in ("/v1/no-such-endpoint", f"/projects/{world.project}/no-such-view"):
        response = world.client.get(path)
        assert response.status_code == 404
        assert response.headers["content-type"].startswith("application/json")


def test_default_workspace_modules_are_discoverable_and_require_authentication(world):
    capabilities = world.client.get("/.well-known/hivemind").json()["capabilities"]
    for capability in ("dashboard.goals", "dashboard.handoffs", "dashboard.tasks", "dashboard.coordination",
                       "dashboard.context_explorer", "dashboard.operations",
                       "dashboard.privacy_audit", "dashboard.taskboard", "dashboard.whiteboard",
                       "dashboard.standup", "dashboard.briefing_room", "dashboard.timers"):
        assert capability in capabilities
    for endpoint in ("goal-board", "task-workspace", "conflict-console",
                     "context-explore:status", "operations-summary",
                     "privacy-audit/permissions", "taskboard", "whiteboard", "standups", "briefing-room",
                     "timers"):
        response = world.client.get(f"/v1/projects/{world.project}/{endpoint}")
        assert response.status_code == 401
