"""The budget surface's *absence* is part of its contract.

The dashboard budget panel tells four states apart: measured, no budget for this
task, budgets disabled, and a failed read. It can only do that if the wire
distinguishes them:

- **measured** — ``200`` with a budget snapshot;
- **no budget** — ``404`` whose protocol ``error.code`` is ``budget_not_configured``;
- **disabled** — the capability publishes no routes at all, so FastAPI answers a
  bare ``404 {"detail": "Not Found"}`` with no protocol envelope.

If either 404 shape changes, the panel silently starts reporting "this task has no
budget" for a server where the feature is off. These tests pin both.
"""
import json

from fastapi.testclient import TestClient

from hivemind import task_budgets as tb
from hivemind.api import create_app
from hivemind.cli import initialize


def test_disabled_budgets_publish_no_route_and_a_bare_404(world):
    response = world.client.get(f"/v1/projects/{world.project}/budgets/task_missing")
    assert response.status_code == 404
    body = response.json()
    # FastAPI's default 404: no protocol envelope, no error code. That absence is
    # exactly what lets the client distinguish "off" from "not configured".
    assert "error" not in body
    assert body.get("detail") == "Not Found"


def test_enabled_budgets_answer_a_task_without_one_with_a_code(tmp_path):
    """A real installed ledger distinguishes 'no budget for this task' by code."""
    config = json.loads(initialize(tmp_path).read_text())
    app = create_app(tmp_path, workers=False, capability_options={"task_budgets": {
        "policy": tb.BudgetPolicy(enabled=True, directory=str(tmp_path / "budgets"),
                                  strict_cost=False),
        "counters": {"exact": tb.ExactLocalCounter(len)}}})
    with TestClient(app) as client:
        token = config["token"]
        project = config["project_id"]
        # A task that exists but was never budgeted: this is the "no budget"
        # case the panel renders, and it must be the ledger's answer, not a
        # generic not-found from task visibility.
        created = client.post("/v1/tasks", headers={
            "Authorization": "Bearer " + token, "Idempotency-Key": "budget-surface-task"},
            json={"project_id": project, "title": "Unbudgeted task"}).json()["data"]
        response = client.get(f"/v1/projects/{project}/budgets/{created['id']}",
                              headers={"Authorization": "Bearer " + token})
        # The route exists now, so the answer is a structured 404 naming the reason,
        # not the bare FastAPI shape the disabled policy produces.
        assert response.status_code == 404
        body = response.json()
        assert body["error"]["code"] == "budget_not_configured"
        # And the panel's "none" reading is therefore reachable only here.
        assert body.get("detail") is None
