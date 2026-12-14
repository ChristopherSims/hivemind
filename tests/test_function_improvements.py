"""Tests covering all function.md Phase 0-4 improvements."""
from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from hivemind import live_state, mcp as hivemind_mcp
from hivemind.agent_worker import AgentWorker
from hivemind.api import create_app
from hivemind.context_assembly import calibrated_counter, calibrated_token_estimate, utf8_counter
from hivemind.indexes import Indexes, structure_aware_chunks
from hivemind.migrations import SCHEMA_VERSION, apply_migrations
from hivemind.protocols import IndexesProtocol, SignalHubProtocol, TaskBudgetsProtocol
from hivemind.run_stream import diff_run_states
from hivemind.sdk import Client
from hivemind.storage import RetentionPolicy, Store, uid
from hivemind.telemetry import Telemetry, TelemetryPolicy


# ------------------------------------------------------------------ Phase 0
def test_healthz_and_readyz_endpoints(world):
    health = world.client.get("/healthz")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    ready = world.client.get("/readyz")
    assert ready.status_code == 200
    assert ready.json()["status"] == "ready"

    world.app.state.shutdown_pending = True
    try:
        shutting = world.client.get("/readyz")
        assert shutting.status_code == 503
        assert shutting.json()["status"] == "shutting_down"
    finally:
        world.app.state.shutdown_pending = False


def test_allowed_origins_option(tmp_path):
    app = create_app(tmp_path, workers=False,
                     capability_options={"allowed_origins": ["http://localhost:5173"]})
    with TestClient(app) as client:
        ok = client.post("/v1/session", json={"token": "invalid"},
                         headers={"Origin": "http://localhost:5173"})
        # Allowed origin passes origin check and reaches auth (401), not 403 origin_not_allowed
        assert ok.status_code == 401
        blocked = client.post("/v1/session", json={"token": "invalid"},
                              headers={"Origin": "https://evil.example"})
        assert blocked.status_code == 403
        assert blocked.json()["error"]["code"] == "origin_not_allowed"


def test_stream_cursor_cache_hits_and_invalidates(world):
    board = world.board()["id"]
    metrics = world.app.state.metrics
    before_hits = metrics.stream_cursor_cache_hits
    before_misses = metrics.stream_cursor_cache_misses

    c1 = world.call("GET", f"boards/{board}/posts")["snapshot_cursor"]
    c2 = world.call("GET", f"boards/{board}/posts")["snapshot_cursor"]
    assert c1 == c2
    assert metrics.stream_cursor_cache_hits >= before_hits + 1
    assert metrics.stream_cursor_cache_misses >= before_misses + 1

    # Visible write invalidates cache immediately via total_changes
    world.post("New post invalidates cursor")
    c3 = world.call("GET", f"boards/{board}/posts")["snapshot_cursor"]
    assert c3 != c2


def test_live_state_feed_calls_snapshot_once_per_heartbeat():
    calls = {"count": 0}
    cursor = "a" * 64

    class Req:
        headers = {"last-event-id": cursor}
        query_params = {}
        n = 0

        async def is_disconnected(self):
            self.n += 1
            return self.n > 3

    def snap():
        calls["count"] += 1
        return cursor, "lease-1"

    async def run():
        async def noop(_):
            return None
        return [f async for f in live_state.feed(Req(), snap, sleep=noop)]

    frames = asyncio.run(run())
    assert len(frames) == 3
    assert calls["count"] == 3  # 1 call per heartbeat, not 2


def test_telemetry_in_memory_count_and_gen_ai_attributes(tmp_path):
    project = uid("project")
    telemetry = Telemetry(TelemetryPolicy(enabled=True, directory=str(tmp_path), max_spans=2))
    try:
        with telemetry.span(
            "agent.turn",
            project_id=project,
            **{
                "gen_ai.operation.name": "chat",
                "gen_ai.system": "hivemind",
                "gen_ai.request.model": "local-model-v1",
                "gen_ai.usage.input_tokens": 128,
                "gen_ai.usage.output_tokens": 64,
                "prompt": "SECRET_NEVER_LOG",
            },
        ):
            pass
        assert telemetry._queued_count == 1
        row = json.loads(telemetry.db.execute("SELECT body FROM spans").fetchone()[0])
        attr_map = {a["key"]: a["value"] for a in row["attributes"]}
        assert attr_map["gen_ai.operation.name"] == {"stringValue": "chat"}
        assert attr_map["gen_ai.usage.input_tokens"] == {"intValue": "128"}
        assert "SECRET_NEVER_LOG" not in json.dumps(row)
    finally:
        telemetry.close()


# ------------------------------------------------------------------ Phase 1
def test_migrations_user_version_and_idempotency(tmp_path):
    store = Store(tmp_path)
    try:
        uv = store.db.execute("PRAGMA user_version").fetchone()[0]
        assert uv == SCHEMA_VERSION
        assert apply_migrations(store.db) == SCHEMA_VERSION
    finally:
        store.close()


def test_store_read_tx_is_read_only_and_write_tx_commits(tmp_path):
    store = Store(tmp_path)
    try:
        pid = uid("project")
        with store.write_tx() as db:
            db.execute("INSERT INTO projects(id, title) VALUES(?, ?)", (pid, "Test"))
        with store.read_tx() as ro:
            row = ro.execute("SELECT title FROM projects WHERE id=?", (pid,)).fetchone()
            assert row["title"] == "Test"
            with pytest.raises(sqlite3.OperationalError):
                ro.execute("INSERT INTO projects(id, title) VALUES(?, ?)", (uid("project"), "Fail"))
    finally:
        store.close()


def test_store_compact_and_endpoint_authority(world):
    store = world.app.state.store
    # Seed excess audit and command rows
    with store.write_tx() as db:
        for i in range(15):
            db.execute("INSERT INTO audit VALUES(?,?,?,?,?)",
                       (uid("aud"), "owner", "test", f"res_{i}", "2026-01-01T00:00:00Z"))
            db.execute("INSERT INTO commands VALUES(?,?,?,?,?)",
                       ("owner", "test_op", f"key_{i}", "h", "{}"))
    result = store.compact(RetentionPolicy(max_commands=5, max_audit_rows=5,
                                           max_events_per_project=100, keep_versions_per_resource=2))
    assert result["commands"] >= 10
    assert result["audit"] >= 10
    assert result["wal_checkpoint"] is True

    # Non-admin denied on HTTP endpoint
    agent = world.agent("CompactAgent")
    token = world.credential(agent)
    resp = world.client.post(f"/v1/projects/{world.project}/storage:compact",
                             headers={"Authorization": "Bearer " + token})
    assert resp.status_code == 403

    # Admin succeeds
    ok = world.call("POST", f"projects/{world.project}/storage:compact", {})
    assert "wal_checkpoint" in ok


# ------------------------------------------------------------------ Phase 2
def test_timeline_since_seq_delta_filtering(world):
    board = world.board()["id"]
    p1 = world.post("First post")
    seq_after_first = p1["ingestion_seq"]
    p2 = world.post("Second post")
    delta = world.call("GET", f"boards/{board}/posts?since_seq={seq_after_first}")
    ids = [item["id"] for item in delta["items"]]
    assert p2["id"] in ids
    assert p1["id"] not in ids


def test_run_stream_diff_and_revocation():
    prev = {
        "run_id": "run_1", "project_id": "proj_1", "revision": 1,
        "status": "active", "task_id": "task_1", "summary": "",
        "tools": {}, "artifacts": {}, "seq": 10,
    }
    snap = diff_run_states(None, prev)
    assert len(snap) == 1 and snap[0]["event"] == "run.snapshot"

    curr = {
        **prev, "revision": 2, "status": "completed", "seq": 11,
        "tools": {"tc_1": {"tool_call_id": "tc_1", "name": "read_file", "status": "completed"}},
        "artifacts": {"art_1": {"id": "art_1", "revision": 1, "kind": "diff", "title": "patch"}},
    }
    deltas = diff_run_states(prev, curr)
    event_names = [e["event"] for e in deltas]
    assert "run.status" in event_names
    assert "tool.completed" in event_names
    assert "artifact.created" in event_names


def test_sdk_client_retries_with_stable_idempotency_key_and_traceparent(tmp_path):
    seen_keys = []
    seen_traceparents = []

    def handler(request: httpx.Request):
        seen_keys.append(request.headers.get("Idempotency-Key"))
        seen_traceparents.append(request.headers.get("traceparent"))
        if len(seen_keys) == 1:
            return httpx.Response(503, json={"error": {"code": "unavailable"}})
        return httpx.Response(200, json={"data": {"ok": True}})

    telemetry = Telemetry(TelemetryPolicy(enabled=True, directory=str(tmp_path)))
    client = Client("http://127.0.0.1:8765", "tok",
                    transport=httpx.MockTransport(handler),
                    telemetry=telemetry, max_retries=2, retry_base_delay=0.001)
    try:
        with telemetry.span("agent.turn"):
            data = client.request("POST", "tasks", {"title": "retry test"})
        assert data == {"ok": True}
        assert len(seen_keys) == 2
        assert seen_keys[0] == seen_keys[1]  # Same Idempotency-Key reused across retry
        assert seen_traceparents[0] is not None and seen_traceparents[0].startswith("00-")
    finally:
        client.close()
        telemetry.close()


def test_mcp_pooled_client_and_idempotent_annotation(tmp_path, monkeypatch):
    cfg = tmp_path / "mcp.json"
    cfg.write_text(json.dumps({"base_url": "http://127.0.0.1:8765", "token": "tok-1"}))
    monkeypatch.setenv("HIVEMIND_CONFIG", str(cfg))
    hivemind_mcp.reset_client()
    try:
        c1 = hivemind_mcp._pooled_client()
        c2 = hivemind_mcp._pooled_client()
        assert c1 is c2
        assert hivemind_mcp.IDEMPOTENT_WRITE.idempotent_hint is True
    finally:
        hivemind_mcp.reset_client()


def test_agent_worker_wake_source_wakes_immediately():
    wake = threading.Event()

    class StubClient:
        pass

    worker = AgentWorker(StubClient(), uid("project"), uid("agent"), uid("run"), enabled=False, poll_interval=10.0)
    ticks = {"n": 0}
    orig_tick = worker.tick

    def counted_tick():
        ticks["n"] += 1
        if ticks["n"] >= 2:
            worker.stop("done")
        return orig_tick()

    worker.tick = counted_tick

    def trigger():
        time.sleep(0.05)
        wake.set()

    t = threading.Thread(target=trigger, daemon=True)
    t.start()
    started = time.monotonic()
    result = worker.run(poll_interval=10.0, wake_source=wake)
    elapsed = time.monotonic() - started
    assert result["ticks"] == 2
    assert elapsed < 2.0  # Woke immediately on push instead of waiting 10s


# ------------------------------------------------------------------ Phase 3
def test_structure_aware_chunks_and_embedding_cache(tmp_path):
    doc = "# Section 1\n\n" + ("Alpha paragraph. " * 120) + "\n\n## Section 2\n\n" + ("Beta paragraph. " * 120)
    chunks = structure_aware_chunks(doc, max_chars=800, overlap_chars=100)
    assert len(chunks) >= 3
    assert all(len(c) <= 800 for c in chunks)

    encode_calls = {"n": 0}

    class FakeEncoder:
        def documents(self, title, text):
            encode_calls["n"] += 1
            vec = [0.0] * 768
            vec[0] = 1.0
            from hivemind.indexes import vector_blob
            return [(text[:50], vector_blob(vec))]

        def query(self, text):
            vec = [0.0] * 768
            vec[0] = 1.0
            from hivemind.indexes import vector_blob
            return vector_blob(vec)

    store = Store(tmp_path)
    idx = Indexes(store, encoder=FakeEncoder())
    try:
        r1 = idx._encode_documents("Doc", "identical content")
        r2 = idx._encode_documents("Doc", "identical content")
        assert r1 == r2
        assert encode_calls["n"] == 1
        m = idx.metrics()
        assert m["embed_cache_hits"] == 1 and m["embed_cache_misses"] == 1
    finally:
        idx.close()
        store.close()


def test_calibrated_token_estimate_vs_utf8():
    sample = "The quick brown fox jumps over the lazy dog. " * 20
    est = calibrated_token_estimate(sample)
    utf8 = utf8_counter(sample)
    assert 0 < est < utf8 / 2
    counter = calibrated_counter()
    assert counter.fallback is True and counter.exact_for_target is False
    assert counter(sample) == est


def test_prometheus_metrics_endpoint(world):
    world.client.get("/healthz")
    resp = world.client.get("/metrics")
    assert resp.status_code == 200
    assert "text/plain" in resp.headers["content-type"]
    body = resp.text
    assert "hivemind_http_requests_total" in body
    assert "hivemind_index_pending_jobs" in body
    assert "hivemind_stream_cursor_cache_hits_total" in body


# ------------------------------------------------------------------ Phase 4
def test_runtime_checkable_service_protocols(world):
    assert isinstance(world.app.state.indexes, IndexesProtocol)
    assert isinstance(world.app.state.task_budgets, TaskBudgetsProtocol)
    for attr in ("activity_stream_hub", "message_push_hub"):
        hub = getattr(world.app.state, attr, None)
        if hub is not None:
            assert isinstance(hub, SignalHubProtocol)
