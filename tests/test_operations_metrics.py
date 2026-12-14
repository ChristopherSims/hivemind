"""The operations metrics section: node-scoped, authenticated, admin-only.

``GET /metrics`` is an unauthenticated Prometheus endpoint with no project scope.
A project dashboard must not read it raw, so ``operations-summary`` exposes the same
registry through an authenticated section. These tests pin the three properties a
UI depends on: the scope label, the role gate, and the honest unknown for an
unreadable queue.
"""
import json

from fastapi.testclient import TestClient

from hivemind.api import create_app
from hivemind.cli import initialize


def test_metrics_section_is_node_scoped_and_never_a_project_count(world):
    world.client.get("/healthz")
    summary = world.call("GET", f"projects/{world.project}/operations-summary")
    section = summary["metrics"]
    assert section["available"] is True
    assert section["scope"] == "node_all_projects"
    assert "not this project" in section["scope_note"]
    # The endpoint this mirrors is node-wide; the numbers must be labelled thus.
    assert section["http_requests_total"] >= 1
    assert set(section["pending_index_jobs"]) == {"embedding", "graph"}


def test_derived_rates_are_absent_when_no_request_was_measured(tmp_path):
    """A ratio with a zero denominator is unknown, never 0 and never 1."""
    from hivemind.metrics import MetricsRegistry

    config = json.loads(initialize(tmp_path).read_text())
    app = create_app(tmp_path, workers=False)
    with TestClient(app) as client:
        registry = MetricsRegistry()
        app.state.metrics = registry
        snapshot = registry.snapshot(app.state.store, getattr(app.state, "indexes", None),
                                     getattr(app.state, "telemetry", None))
        assert snapshot["http_requests_total"] == 0
        # The section computes the ratio; with no requests it is None, not a number.
        from hivemind.operations_dashboard import _metrics_section
        section = _metrics_section(app, admin=True)
        assert section["error_ratio"] is None
        assert section["mean_request_seconds"] is None
        del client, config


def test_metrics_section_is_administrator_only(world):
    agent = world.agent("Reader")
    token = world.credential(agent)
    summary = world.call("GET", f"projects/{world.project}/operations-summary", token=token)
    assert summary["metrics"]["available"] is False
    assert summary["metrics"]["reason"] == "administrator_required"
    # No counters leak through the unavailable shape.
    assert "http_requests_total" not in summary["metrics"]
