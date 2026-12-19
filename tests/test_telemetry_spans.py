import json

from hivemind.storage import uid
from hivemind.telemetry import Telemetry, TelemetryPolicy, TracedRuntime, span_for


def configured(tmp_path):
    return TelemetryPolicy(enabled=True, directory=str(tmp_path))


def test_span_for_is_noop_without_telemetry_and_records_with_it(tmp_path):
    class State:
        telemetry = None

    class App:
        state = State()

    with span_for(App(), "worker.tick"):
        pass

    telemetry = Telemetry(configured(tmp_path))
    try:
        App.state.telemetry = telemetry
        with span_for(App(), "worker.tick", project_id=uid("project")):
            pass
        rows = [json.loads(row[0]) for row in telemetry.db.execute("SELECT body FROM spans")]
        assert [row["name"] for row in rows] == ["worker.tick"]
    finally:
        telemetry.close()


def test_traced_runtime_records_model_and_reported_usage_as_gen_ai(tmp_path):
    telemetry = Telemetry(configured(tmp_path))

    class Runtime:
        def execute(self, task, context, checkpoint):
            return {"status": "completed", "model_id": "local-test",
                    "usage": {"source": "reported", "input_tokens": 5, "output_tokens": 2}}

    try:
        TracedRuntime(Runtime(), telemetry).execute(
            {"id": uid("task")},
            {"project_id": uid("project"), "agent_id": uid("agent"), "run_id": uid("run"),
             "execution_id": "execution_" + "0" * 8 + "-0000-7000-8000-" + "0" * 12},
            None)
        rows = [json.loads(row[0]) for row in telemetry.db.execute("SELECT body FROM spans")]
        usage = next(row for row in rows if row["name"] == "agent.usage")
        attrs = {item["key"]: item["value"] for item in usage["attributes"]}
        assert attrs["gen_ai.request.model"]["stringValue"] == "local-test"
        assert attrs["gen_ai.usage.input_tokens"]["intValue"] == "5"
        assert attrs["gen_ai.usage.output_tokens"]["intValue"] == "2"
        assert attrs["hivemind.usage_source"]["stringValue"] == "reported"
    finally:
        telemetry.close()


def test_context_assemble_emits_static_span(world, tmp_path):
    telemetry = Telemetry(configured(tmp_path))
    world.app.state.telemetry = telemetry
    try:
        agent = world.agent("Span")
        world.call("POST", "context:assemble", {
            "project_id": world.project, "agent_selector": {"agent_ids": [agent["id"]]}})
        rows = [json.loads(row[0]) for row in telemetry.db.execute("SELECT body FROM spans")]
        assert any(row["name"] == "context.assemble" for row in rows)
    finally:
        telemetry.close()


def test_retrieval_search_page_emits_static_span(world, tmp_path):
    telemetry = Telemetry(configured(tmp_path))
    world.app.state.telemetry = telemetry
    try:
        world.call("POST", "retrieval:search-page", {
            "project_id": world.project, "query": "header"})
        rows = [json.loads(row[0]) for row in telemetry.db.execute("SELECT body FROM spans")]
        assert any(row["name"] == "retrieval.search_page" for row in rows)
    finally:
        telemetry.close()


def test_memory_pipeline_process_emits_static_span(world, tmp_path):
    telemetry = Telemetry(configured(tmp_path))
    world.app.state.telemetry = telemetry
    try:
        response = world.client.post(
            "/v1/memory-pipeline:process", json={"project_id": world.project},
            headers={"Authorization": "Bearer " + world.owner,
                     "Idempotency-Key": uid("key")})
        assert response.status_code >= 400  # pipeline is disabled by default
        rows = [json.loads(row[0]) for row in telemetry.db.execute("SELECT body FROM spans")]
        assert any(row["name"] == "memory_pipeline.process" for row in rows)
    finally:
        telemetry.close()


def test_tasks_dispatch_emits_static_span(world, tmp_path):
    telemetry = Telemetry(configured(tmp_path))
    world.app.state.telemetry = telemetry
    try:
        agent = world.agent("Dispatcher")
        token = world.credential(agent)
        run = world.run(agent, token)
        response = world.client.post(
            f"/v1/projects/{world.project}/tasks:dispatch",
            json={"agent_id": agent["id"], "run_id": run["id"]},
            headers={"Authorization": "Bearer " + token, "Idempotency-Key": uid("key")})
        assert response.status_code in (200, 409)
        rows = [json.loads(row[0]) for row in telemetry.db.execute("SELECT body FROM spans")]
        assert any(row["name"] == "tasks.dispatch" for row in rows)
    finally:
        telemetry.close()


def test_worker_tick_emits_static_span(tmp_path):
    from test_agent_worker import FakeClient, worker

    telemetry = Telemetry(configured(tmp_path))
    try:
        handle = worker(FakeClient(), telemetry=telemetry)
        handle.tick()
        rows = [json.loads(row[0]) for row in telemetry.db.execute("SELECT body FROM spans")]
        assert any(row["name"] == "worker.tick" for row in rows)
    finally:
        telemetry.close()
