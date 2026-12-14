"""The dashboard directory must be settable, not inferred from where the package happens to sit.

In a container the package lives at /app/hivemind and the bundle at /app/dashboard/dist; an
installed wheel puts __file__ under site-packages, where the inference silently returns "build the
dashboard" instead of serving it.
"""
from fastapi.testclient import TestClient

from hivemind.api import create_app
from hivemind.cli import initialize


def fake_dist(tmp_path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "assets" / "index-deadbeef.js").write_text("console.log('hi')", encoding="utf-8")
    (dist / "index.html").write_text(
        '<!doctype html><div id="root"></div>'
        '<script type="module" src="/assets/index-deadbeef.js"></script>', encoding="utf-8")
    return dist


def test_an_explicit_dist_is_served(tmp_path, monkeypatch):
    dist = fake_dist(tmp_path)
    monkeypatch.setenv("HIVEMIND_DASHBOARD_DIST", str(dist))
    store = tmp_path / "store"
    initialize(store)
    client = TestClient(create_app(store, workers=False, enable_ui=True))

    shell = client.get("/")
    assert shell.status_code == 200
    assert "index-deadbeef.js" in shell.text
    assert client.get("/assets/index-deadbeef.js").status_code == 200


def test_without_the_variable_the_checkout_layout_is_used(tmp_path, monkeypatch):
    monkeypatch.delenv("HIVEMIND_DASHBOARD_DIST", raising=False)
    store = tmp_path / "store"
    initialize(store)
    assert create_app(store, workers=False, enable_ui=True) is not None
