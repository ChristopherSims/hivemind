"""Timers v2: cron schedules, busy skip condition, loopback webhook, digest."""
import json
import socket
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import pytest
from pydantic import ValidationError

from hivemind import cron, timers
from hivemind.storage import Problem, digest, uid


def _ts(year, month, day, hour=0, minute=0):
    return datetime(year, month, day, hour, minute, tzinfo=timezone.utc).timestamp()


NOW = _ts(2025, 12, 19, 12, 0)  # Friday 2025-12-19 12:00 UTC


def _admin(store):
    return dict(store.db.execute(
        "SELECT * FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone())


def _mark_task(store, task_id, *, status, execution=None, agent_id=None):
    row = store.raw(task_id)
    body = json.loads(row["body"])
    body["status"] = status
    if execution is not None:
        body["execution"] = execution
    if agent_id is not None:
        scheduling = body.get("scheduling") if isinstance(body.get("scheduling"), dict) else {}
        body["scheduling"] = {**scheduling, "state": "dispatched", "assigned_agent_id": agent_id}
    return store.save("task", row["project"], row["owner"], body, expected=row["revision"])


@contextmanager
def _webhook_server(status=200, headers=None):
    records = []
    event = threading.Event()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length)
            records.append({
                "path": self.path,
                "headers": dict(self.headers),
                "body": json.loads(raw.decode("utf-8")),
            })
            event.set()
            self.send_response(status)
            for name, value in (headers or {}).items():
                self.send_header(name, value)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, format, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05},
                              daemon=True)
    thread.start()
    try:
        yield server.server_address[1], records, event
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_cron_parser_validates_and_finds_next_slot():
    assert cron.validate_cron("0 9 * * 1-5") is True
    assert cron.validate_cron("*/15 8-18/2 1,15 * 0,7") is True
    after = _ts(2025, 12, 19, 12, 0)
    assert cron.next_fire("0 9 * * 1-5", "UTC", after) == _ts(2025, 12, 22, 9, 0)
    exact = _ts(2025, 12, 22, 9, 0)
    assert cron.next_fire("0 9 * * 1-5", "UTC", exact) == _ts(2025, 12, 23, 9, 0)
    minute_after = _ts(2025, 12, 22, 9, 1)
    assert cron.next_fire("*/15 * * * *", "UTC", minute_after) == _ts(2025, 12, 22, 9, 15)
    sat_after = _ts(2025, 12, 20, 10, 0)
    sunday = _ts(2025, 12, 21, 9, 0)
    assert cron.next_fire("0 9 * * 7", "UTC", sat_after) == sunday
    assert cron.next_fire("0 9 * * 0", "UTC", sat_after) == sunday
    for bad in ("60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8",
                "* * *", "* * * * * *", "*/0 * * * *", "5-2 * * * *", "abc * * * *",
                "", "0 9 * * MON", "0 9 L * *", "0 9 * * 1#2", "0 9 * * 1W",
                "*" * 129):
        with pytest.raises(ValueError):
            cron.validate_cron(bad)
    with pytest.raises(ValueError):
        cron.validate_cron(None)
    with pytest.raises(ValueError, match="unknown_timezone"):
        cron.next_fire("0 9 * * *", "Not/AZone", after)


def test_cron_non_utc_timezone_when_zone_data_available():
    try:
        ZoneInfo("America/New_York")
    except (ZoneInfoNotFoundError, ValueError):
        pytest.skip("IANA non-UTC zone data unavailable")
    after = _ts(2025, 1, 15, 13, 0)  # 08:00 EST
    assert cron.next_fire("0 9 * * *", "America/New_York", after) == _ts(2025, 1, 15, 14, 0)


def test_models_strictness_and_bounds():
    with pytest.raises(ValidationError):
        timers.TimerCreate(title="T", instructions="x", cron="0 9 * * *", interval_minutes=15)
    with pytest.raises(ValidationError):
        timers.TimerCreate(title="T", instructions="x", cron="bad cron")
    with pytest.raises(ValidationError):
        timers.TimerCreate(title="T", instructions="x", cron="0 9 * * *", timezone="Not/AZone")
    with pytest.raises(ValidationError):
        timers.TimerCreate(title="T", instructions="x", timezone="UTC")
    with pytest.raises(ValidationError):
        timers.TimerCreate(title="T", instructions="x", cron="*" * 129)
    with pytest.raises(ValidationError):
        timers.TimerCreate(title="T", instructions="x", cron="0 9 * * *", timezone="U" * 65)
    with pytest.raises(ValidationError):
        timers.TimerCreate(title="T", instructions="x", webhook_url="http://127.0.0.1:1/" + "a" * 2048)
    with pytest.raises(ValidationError):
        timers.TimerConditions(**{"skip_if_agent_busy": "yes"})
    conditions = timers.TimerConditions()
    assert conditions.skip_if_agent_busy is False


def test_create_timer_with_cron_computes_next_fire_and_rejects_mixed_fields(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    ada = world.agent("Ada")
    token = world.credential(ada)
    body = {"title": "Morning", "instructions": "Do the morning check.", "cron": "0 9 * * 1-5",
            "timezone": "UTC", "target_mode": "agents", "agent_ids": [ada["id"]]}
    saved = world.call("POST", f"agents/{ada['id']}/timers", body, token=token)
    assert saved["cron"] == "0 9 * * 1-5" and saved["timezone"] == "UTC"
    assert saved["next_fire_at"] == "2025-12-22T09:00:00Z"
    assert saved["owner"] == {"kind": "agent", "agent_id": ada["id"], "agent_name": "Ada"}
    assert "owner_principal_id" not in saved
    raw = json.loads(world.app.state.store.raw(saved["id"])["body"])
    assert raw["schedule_kind"] == "cron" and raw["cron"] == "0 9 * * 1-5"
    listed = world.call("GET", f"projects/{world.project}/timers")
    view = next(item for item in listed["timers"] if item["id"] == saved["id"])
    assert view["cron"] == "0 9 * * 1-5" and view["timezone"] == "UTC"
    # Explicit default interval with cron is allowed.
    explicit = world.call("POST", f"projects/{world.project}/timers",
                          {**body, "interval_minutes": 60}, key="explicit-60")
    assert explicit["cron"] == "0 9 * * 1-5"
    bad = {**body, "interval_minutes": 15}
    error = world.call("POST", f"projects/{world.project}/timers", bad, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/timers",
                       {**body, "cron": "bad cron"}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/timers",
                       {**body, "timezone": "Not/AZone"}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/timers",
                       {**body, "webhook_url": "http://example.com/hook"}, status=422)
    assert error["error"]["code"] == "invalid_webhook_url"
    interval = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Interval", "instructions": "x", "interval_minutes": 30,
        "anchor_at": "2025-12-19T11:45:00Z"}, key="interval-30")
    assert "cron" not in interval and "timezone" not in interval
    interval_raw = json.loads(world.app.state.store.raw(interval["id"])["body"])
    assert "cron" not in interval_raw and "timezone" not in interval_raw
    assert "schedule_kind" not in interval_raw


def test_webhook_url_rejection_on_create_and_update(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    bad_urls = [
        "http://example.com/hook",
        "http://10.0.0.1:8080/hook",
        "https://127.0.0.1:8080/hook",
        "http://user:pass@127.0.0.1:8080/hook",
        "http://user@127.0.0.1:8080/hook",
        "http://127.0.0.1:8080/hook?x=1",
        "http://127.0.0.1:8080/hook#frag",
        "http://127.0.0.1/hook",
        "http://127.0.0.1:0/hook",
        "http://127.0.0.1:70000/hook",
        "http://127.0.0.1:abc/hook",
        "ftp://127.0.0.1:8080/hook",
        "",
    ]
    for index, url in enumerate(bad_urls):
        error = world.call("POST", f"projects/{world.project}/timers", {
            "title": f"Bad {index}", "instructions": "x", "webhook_url": url}, status=422)
        assert error["error"]["code"] == "invalid_webhook_url"
    timer = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Good", "instructions": "x", "webhook_url": "http://localhost:8080/hook"})
    assert timer["webhook_url"] == "http://localhost:8080/hook"
    for url in bad_urls:
        error = world.call("PATCH", f"timers/{timer['id']}", {
            "expected_revision": 1, "webhook_url": url}, status=422)
        assert error["error"]["code"] == "invalid_webhook_url"
    for good in ("http://127.0.0.1:1/hook", "http://localhost:80/",
                 "http://[::1]:65535/hook"):
        assert timers.check_webhook_url(good) == good
    for bad in bad_urls:
        with pytest.raises(Problem) as exc:
            timers.check_webhook_url(bad)
        assert exc.value.code == "invalid_webhook_url" and exc.value.status == 422


def test_update_timer_cron_conditions_and_clearing_cron_returns_to_interval(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    ada = world.agent("Ada")
    created = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Pulse", "instructions": "Report.", "interval_minutes": 30,
        "anchor_at": "2025-12-19T11:45:00Z", "target_mode": "agents",
        "agent_ids": [ada["id"]]})
    assert created["next_fire_at"] == "2025-12-19T12:15:00Z"
    rejected = world.call("PATCH", f"timers/{created['id']}", {
        "expected_revision": 1, "cron": "0 9 * * 1-5"}, status=422)
    assert rejected["error"]["code"] == "invalid_request"
    scheduled = world.call("PATCH", f"timers/{created['id']}", {
        "expected_revision": 1, "interval_minutes": 60, "cron": "0 9 * * 1-5"})
    assert scheduled["cron"] == "0 9 * * 1-5" and scheduled["timezone"] == "UTC"
    assert scheduled["next_fire_at"] == "2025-12-22T09:00:00Z"
    assert scheduled["revision"] == 2
    raw = json.loads(world.app.state.store.raw(created["id"])["body"])
    assert raw["schedule_kind"] == "cron"
    for body, code in (
            ({"cron": "bad"}, "invalid_request"),
            ({"timezone": "Not/AZone"}, "invalid_request"),
            ({"cron": None}, "invalid_request"),
            ({"interval_minutes": 15}, "invalid_request"),
            ({"webhook_url": "http://example.com/hook"}, "invalid_webhook_url"),
            ({"webhook_url": "https://127.0.0.1:9/hook"}, "invalid_webhook_url")):
        error = world.call("PATCH", f"timers/{created['id']}",
                           {"expected_revision": 2, **body}, status=422)
        assert error["error"]["code"] == code
    updated = world.call("PATCH", f"timers/{created['id']}", {
        "expected_revision": 2, "conditions": {"skip_if_agent_busy": True},
        "webhook_url": "http://localhost:9090/hook"})
    assert updated["conditions"] == {"skip_if_agent_busy": True}
    assert updated["webhook_url"] == "http://localhost:9090/hook"
    assert updated["revision"] == 3
    merged = world.call("PATCH", f"timers/{created['id']}", {
        "expected_revision": 3, "conditions": {"skip_if_agent_busy": False}})
    assert merged["conditions"] == {"skip_if_agent_busy": False}
    cleared = world.call("PATCH", f"timers/{created['id']}", {
        "expected_revision": 4, "cron": ""})
    assert "cron" not in cleared and "timezone" not in cleared
    assert cleared["next_fire_at"] == "2025-12-19T12:45:00Z"
    raw = json.loads(world.app.state.store.raw(created["id"])["body"])
    assert "cron" not in raw and "timezone" not in raw
    assert "schedule_kind" not in raw


def test_update_cron_timezone_change_recomputes_when_zone_data_available(world, monkeypatch):
    try:
        ZoneInfo("America/New_York")
    except (ZoneInfoNotFoundError, ValueError):
        pytest.skip("IANA non-UTC zone data unavailable")
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    created = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Midnight", "instructions": "x", "cron": "0 0 * * *", "timezone": "UTC"})
    assert created["next_fire_at"] == "2025-12-20T00:00:00Z"
    changed = world.call("PATCH", f"timers/{created['id']}", {
        "expected_revision": 1, "timezone": "America/New_York"})
    assert changed["timezone"] == "America/New_York"
    assert changed["next_fire_at"] == "2025-12-20T05:00:00Z"


def test_busy_agent_is_skipped_when_condition_set(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    run = world.run(ada)
    store = world.app.state.store
    first_task = world.call("POST", "tasks", {"project_id": world.project,
                                              "title": "Busy work", "description": "x"})
    _mark_task(store, first_task["id"], status="dispatched",
               execution={"id": "exec_1", "run_id": run["id"]}, agent_id=ada["id"])
    assert timers._busy_agents(store, _admin(store), world.project) == {ada["id"]}
    timer = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Pulse", "instructions": "Report.", "target_mode": "all",
        "conditions": {"skip_if_agent_busy": True}})
    fired = world.call("POST", f"timers/{timer['id']}:fire", {})
    assert fired["fire"]["status"] == "fired"
    assert len(fired["tasks"]) == 1
    assert fired["tasks"][0]["scheduling"]["assigned_agent_id"] == bram["id"]
    assert fired["fire"]["skipped_agents"] == [{"agent_id": ada["id"], "reason": "busy"}]
    assert [target["agent_id"] for target in fired["fire"]["targets"]] == [bram["id"]]
    # Execution association may also come from execution.agent_id.
    second_task = world.call("POST", "tasks", {"project_id": world.project,
                                               "title": "Busy too", "description": "x"})
    _mark_task(store, second_task["id"], status="running",
               execution={"id": "exec_2", "run_id": run["id"], "agent_id": bram["id"]})
    assert timers._busy_agents(store, _admin(store), world.project) == {ada["id"], bram["id"]}
    skipped = world.call("POST", f"timers/{timer['id']}:fire", {})
    assert skipped["fire"]["status"] == "skipped"
    assert skipped["fire"]["reason"] == "no_agents"
    assert skipped["fire"]["task_ids"] == [] and skipped["fire"]["targets"] == []
    assert skipped["tasks"] == []
    assert {entry["agent_id"] for entry in skipped["fire"]["skipped_agents"]} == {
        ada["id"], bram["id"]}
    # A timer without the condition still fires to busy agents.
    plain = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Plain", "instructions": "Report.", "target_mode": "all"},
        key="plain-timer")
    normal = world.call("POST", f"timers/{plain['id']}:fire", {})
    assert normal["fire"]["status"] == "fired" and len(normal["tasks"]) == 2


def test_busy_agent_helper_ignores_terminal_and_ended_executions(world):
    ada = world.agent("Ada")
    run = world.run(ada)
    store = world.app.state.store
    admin = _admin(store)
    done = world.call("POST", "tasks", {"project_id": world.project, "title": "Done",
                                        "description": "x"})
    _mark_task(store, done["id"], status="completed",
               execution={"id": "exec_done", "run_id": run["id"]}, agent_id=ada["id"])
    assert timers._busy_agents(store, admin, world.project) == set()
    ended = world.call("POST", "tasks", {"project_id": world.project, "title": "Ended",
                                         "description": "x"})
    _mark_task(store, ended["id"], status="running",
               execution={"id": "exec_ended", "run_id": run["id"], "ended_at": NOW},
               agent_id=ada["id"])
    assert timers._busy_agents(store, admin, world.project) == set()
    active = world.call("POST", "tasks", {"project_id": world.project, "title": "Active",
                                          "description": "x"})
    _mark_task(store, active["id"], status="running",
               execution={"id": "exec_active", "run_id": run["id"]}, agent_id=ada["id"])
    assert timers._busy_agents(store, admin, world.project) == {ada["id"]}


def test_loopback_webhook_receives_minimal_fire_payload(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    ada = world.agent("Ada")
    with _webhook_server() as (port, records, event):
        url = f"http://127.0.0.1:{port}/hook"
        timer = world.call("POST", f"projects/{world.project}/timers", {
            "title": "Hook", "instructions": "Report.", "target_mode": "agents",
            "agent_ids": [ada["id"]], "webhook_url": url})
        assert timer["webhook_url"] == url
        fired = world.call("POST", f"timers/{timer['id']}:fire", {}, key="hook-fire")
        assert event.wait(2.0)
        assert len(records) == 1
        record = records[0]
        assert record["path"] == "/hook"
        assert record["headers"].get("Content-Type") == "application/json"
        assert set(record["body"]) == {"timer_id", "fire_id", "status", "task_count", "fired_at"}
        assert record["body"] == {
            "timer_id": timer["id"], "fire_id": fired["id"], "status": "fired",
            "task_count": 1, "fired_at": fired["fire"]["fired_at"]}
        assert fired["webhook"] == {"url": url, "payload": record["body"], "fire_id": fired["id"]}
        assert fired["fire"]["webhook_result"] == {"status": "sent", "http_status": 200}
        listing = world.call("GET", f"projects/{world.project}/timers")
        stored_fire = next(item for item in listing["fires"] if item["id"] == fired["id"])
        assert stored_fire["webhook_result"] == {"status": "sent", "http_status": 200}
        replay = world.call("POST", f"timers/{timer['id']}:fire", {}, key="hook-fire")
        assert replay["id"] == fired["id"]
        assert len(records) == 1


def test_webhook_failure_is_recorded_and_never_fails_fire(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    ada = world.agent("Ada")
    with _webhook_server(status=500) as (port, records, event):
        timer = world.call("POST", f"projects/{world.project}/timers", {
            "title": "Hook 500", "instructions": "Report.", "target_mode": "agents",
            "agent_ids": [ada["id"]], "webhook_url": f"http://127.0.0.1:{port}/hook"})
        fired = world.call("POST", f"timers/{timer['id']}:fire", {})
        assert event.wait(2.0)
        assert len(records) == 1
        assert fired["fire"]["status"] == "fired" and len(fired["tasks"]) == 1
        assert fired["fire"]["webhook_result"] == {"status": "failed", "http_status": 500}
        listing = world.call("GET", f"projects/{world.project}/timers")
        stored_fire = next(item for item in listing["fires"] if item["id"] == fired["id"])
        assert stored_fire["webhook_result"] == {"status": "failed", "http_status": 500}
    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    probe.bind(("127.0.0.1", 0))
    dead_port = probe.getsockname()[1]
    probe.close()
    timer2 = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Hook dead", "instructions": "Report.", "target_mode": "agents",
        "agent_ids": [ada["id"]], "webhook_url": f"http://127.0.0.1:{dead_port}/hook"},
        key="dead-hook-timer")
    fired2 = world.call("POST", f"timers/{timer2['id']}:fire", {})
    assert fired2["fire"]["status"] == "fired" and len(fired2["tasks"]) == 1
    assert fired2["fire"]["webhook_result"]["status"] == "failed"
    assert fired2["fire"]["webhook_result"]["http_status"] is None
    assert len(world.call("GET", f"tasks?project_id={world.project}")) == 2


def test_webhook_redirect_is_not_followed(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    ada = world.agent("Ada")
    with _webhook_server(status=302, headers={"Location": "/redirected"}) as (port, records, event):
        timer = world.call("POST", f"projects/{world.project}/timers", {
            "title": "Hook redirect", "instructions": "Report.", "target_mode": "agents",
            "agent_ids": [ada["id"]], "webhook_url": f"http://127.0.0.1:{port}/hook"})
        fired = world.call("POST", f"timers/{timer['id']}:fire", {})
        assert event.wait(2.0)
        assert len(records) == 1 and records[0]["path"] == "/hook"
        assert fired["fire"]["webhook_result"] == {"status": "failed", "http_status": 302}


def test_cron_timer_tick_advances_and_sends_webhook(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    ada = world.agent("Ada")
    with _webhook_server() as (port, records, event):
        timer = world.call("POST", f"projects/{world.project}/timers", {
            "title": "Weekday", "instructions": "Report.", "cron": "0 9 * * 1-5",
            "timezone": "UTC", "target_mode": "agents", "agent_ids": [ada["id"]],
            "webhook_url": f"http://127.0.0.1:{port}/hook"})
        assert timer["next_fire_at"] == "2025-12-22T09:00:00Z"
        due = timers._iso_epoch(timer["next_fire_at"])
        report = world.app.state.timers.tick(now_epoch=due)
        assert len(report["fired"]) == 1 and report["fired"][0]["task_count"] == 1
        assert event.wait(2.0)
        assert len(records) == 1
        assert records[0]["body"]["timer_id"] == timer["id"]
        assert records[0]["body"]["status"] == "fired"
        listing = world.call("GET", f"projects/{world.project}/timers")
        listed = next(item for item in listing["timers"] if item["id"] == timer["id"])
        assert listed["next_fire_at"] == "2025-12-23T09:00:00Z"
        fire = next(item for item in listing["fires"] if item["id"] == report["fired"][0]["fire_id"])
        assert fire["trigger"] == "schedule"
        assert fire["webhook_result"] == {"status": "sent", "http_status": 200}


def test_timer_without_cron_keeps_interval_behaviour(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    ada = world.agent("Ada")
    timer = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Interval", "instructions": "Report.", "interval_minutes": 30,
        "anchor_at": "2025-12-19T11:45:00Z", "target_mode": "agents",
        "agent_ids": [ada["id"]]})
    assert timer["next_fire_at"] == "2025-12-19T12:15:00Z"
    assert "cron" not in timer and "timezone" not in timer
    assert "conditions" not in timer and "webhook_url" not in timer
    due = timers._iso_epoch(timer["next_fire_at"])
    report = world.app.state.timers.tick(now_epoch=due)
    assert len(report["fired"]) == 1
    listed = world.call("GET", f"projects/{world.project}/timers")["timers"][0]
    assert listed["next_fire_at"] == "2025-12-19T12:45:00Z"


def test_digest_lists_recent_fires_and_task_statuses(world, monkeypatch):
    clock = {"now": NOW}
    monkeypatch.setattr(timers, "_now", lambda: clock["now"])
    ada = world.agent("Ada")
    timer = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Digest", "instructions": "Report.", "target_mode": "agents",
        "agent_ids": [ada["id"]]})
    first = world.call("POST", f"timers/{timer['id']}:fire", {})
    digest = world.call("GET", f"projects/{world.project}/timers/{timer['id']}/digest?limit=5")
    assert digest["timer_id"] == timer["id"]
    assert digest["truncated"] is False
    assert len(digest["fires"]) == 1
    entry = digest["fires"][0]
    assert entry["fire_id"] == first["id"]
    assert entry["fired_at"] == first["fire"]["fired_at"]
    assert entry["trigger"] == "manual" and entry["status"] == "fired"
    assert entry["tasks"] == [{"task_id": first["tasks"][0]["id"], "status": "queued"}]
    listing_before = world.call("GET", f"projects/{world.project}/timers")
    clock["now"] = NOW + 60
    second = world.call("POST", f"timers/{timer['id']}:fire", {}, key="digest-fire-two")
    listing_after = world.call("GET", f"projects/{world.project}/timers")
    assert listing_after["timers"][0]["revision"] == listing_before["timers"][0]["revision"] + 1
    assert len(listing_after["fires"]) == 2
    limited = world.call("GET", f"projects/{world.project}/timers/{timer['id']}/digest?limit=1")
    assert [item["fire_id"] for item in limited["fires"]] == [second["id"]]
    assert limited["truncated"] is True
    both = world.call("GET", f"projects/{world.project}/timers/{timer['id']}/digest?limit=5")
    assert [item["fire_id"] for item in both["fires"]] == [second["id"], first["id"]]
    for bad_limit in (0, 51):
        world.call("GET", f"projects/{world.project}/timers/{timer['id']}/digest?limit={bad_limit}",
                   status=422)
    world.call("GET", f"projects/{world.project}/timers/{timer['id']}/digest?limit=50")
    # Digest is read-only.
    listing_final = world.call("GET", f"projects/{world.project}/timers")
    assert listing_final["timers"] == listing_after["timers"]
    assert listing_final["fires"] == listing_after["fires"]
    store = world.app.state.store
    first_task_id = first["tasks"][0]["id"]
    _mark_task(store, first_task_id, status="paused",
               execution={"id": "exec_paused", "status": "paused", "run_id": None})
    second_row = store.raw(second["tasks"][0]["id"])
    admin = _admin(store)
    store.delete(second["tasks"][0]["id"], admin, second_row["revision"])
    after = world.call("GET", f"projects/{world.project}/timers/{timer['id']}/digest?limit=5")
    by_fire = {item["fire_id"]: item for item in after["fires"]}
    assert by_fire[first["id"]]["tasks"] == [
        {"task_id": first_task_id, "status": "paused", "execution_status": "paused"}]
    assert by_fire[second["id"]]["tasks"] == [
        {"task_id": second["tasks"][0]["id"], "status": "missing"}]


def test_digest_authorization_and_cross_project_isolation(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    ada = world.agent("Ada")
    ada_token = world.credential(ada)
    timer = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Digest auth", "instructions": "x", "target_mode": "agents",
        "agent_ids": [ada["id"]]})
    world.call("POST", f"timers/{timer['id']}:fire", {})
    response = world.client.get(f"/v1/projects/{world.project}/timers/{timer['id']}/digest")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "authentication_required"
    observer = world.credential(role="observer")
    observed = world.call("GET", f"projects/{world.project}/timers/{timer['id']}/digest",
                          token=observer)
    assert observed["timer_id"] == timer["id"]
    own = world.call("GET", f"projects/{world.project}/timers/{timer['id']}/digest",
                     token=ada_token)
    assert own["timer_id"] == timer["id"]
    other = uid("project")
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?, ?)", (other, "Other"))
    foreign = world.call("POST", "agents", {"project_id": other, "display_name": "Foreign"})
    foreign_token = world.credential(foreign, project=other)
    world.call("GET", f"projects/{world.project}/timers/{timer['id']}/digest",
               token=foreign_token, status=404)
    world.call("GET", f"projects/{other}/timers/{timer['id']}/digest", status=404)
    other_timer = world.call("POST", f"projects/{other}/timers", {
        "title": "Other", "instructions": "x"}, key="other-timer")
    world.call("GET", f"projects/{world.project}/timers/{other_timer['id']}/digest", status=404)
    world.call("GET", f"projects/{world.project}/timers/timer_missing/digest", status=404)


def test_digest_caps_tasks_per_fire_and_marks_truncated(world, monkeypatch):
    monkeypatch.setattr(timers, "_now", lambda: NOW)
    ada = world.agent("Ada")
    timer = world.call("POST", f"projects/{world.project}/timers", {
        "title": "Cap", "instructions": "x", "target_mode": "agents",
        "agent_ids": [ada["id"]]})
    store = world.app.state.store
    admin = _admin(store)
    task_ids = []
    for index in range(51):
        task = world.call("POST", "tasks", {"project_id": world.project,
                                            "title": f"Task {index}", "description": "x"},
                          key=f"cap-task-{index}")
        task_ids.append(task["id"])
    store.save("timer_fire", world.project, admin["id"], {
        "id": uid("timer_fire"), "timer_id": timer["id"], "project_id": world.project,
        "trigger": "manual", "scheduled_for": None,
        "fired_at": timers._epoch_iso(NOW), "status": "fired", "reason": None,
        "task_ids": task_ids, "targets": [], "skipped_agents": [],
        "instructions_sha256": digest("x")})
    capped = world.call("GET", f"projects/{world.project}/timers/{timer['id']}/digest?limit=5")
    assert len(capped["fires"]) == 1
    assert len(capped["fires"][0]["tasks"]) == 50
    assert capped["truncated"] is True
