"""The standalone Workfloor page is its own document, served only with the UI enabled."""
from fastapi.testclient import TestClient

from hivemind.api import create_app
from hivemind.cli import initialize

BUILD_MESSAGE = "Build the dashboard: cd dashboard; npm install; npm run build"
WORKFLOOR_BODY = (
    '<!doctype html><html lang="en"><head><title>Hivemind Workfloor</title></head>'
    '<body><div id="root"></div>'
    '<script type="module" src="/assets/workfloor-deadbeef.js"></script></body></html>'
)


def make_dist(tmp_path, *, workfloor=True):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text(
        '<!doctype html><div id="root"></div>'
        '<script type="module" src="/assets/index-deadbeef.js"></script>', encoding="utf-8")
    if workfloor:
        (dist / "workfloor.html").write_text(WORKFLOOR_BODY, encoding="utf-8")
    return dist


def test_route_is_absent_when_ui_is_disabled(tmp_path, monkeypatch):
    dist = make_dist(tmp_path)
    monkeypatch.setenv("HIVEMIND_DASHBOARD_DIST", str(dist))
    store = tmp_path / "store"
    initialize(store)
    app = create_app(store, workers=False, enable_ui=False)

    assert not any(route.path == "/workfloor/{project_id}" for route in app.routes)
    with TestClient(app) as client:
        assert client.get("/workfloor/project-1").status_code == 404


def test_standalone_workfloor_is_served_with_no_store(tmp_path, monkeypatch):
    dist = make_dist(tmp_path)
    monkeypatch.setenv("HIVEMIND_DASHBOARD_DIST", str(dist))
    store = tmp_path / "store"
    initialize(store)
    client = TestClient(create_app(store, workers=False, enable_ui=True))

    response = client.get("/workfloor/project-1")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-store"
    assert "workfloor-deadbeef.js" in response.text


def test_missing_workfloor_build_is_a_503(tmp_path, monkeypatch):
    dist = make_dist(tmp_path, workfloor=False)
    monkeypatch.setenv("HIVEMIND_DASHBOARD_DIST", str(dist))
    store = tmp_path / "store"
    initialize(store)
    client = TestClient(create_app(store, workers=False, enable_ui=True))

    response = client.get("/workfloor/project-1")
    assert response.status_code == 503
    assert response.headers["content-type"].startswith("application/json")
    assert response.json() == {"message": BUILD_MESSAGE}
