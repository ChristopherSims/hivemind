"""The example workspace seed: demo-marked roster, Workfloor states, refresher, CLI and guards."""

import json
import sys
import time
from collections import Counter
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from hivemind import cli
from hivemind import workfloor_state as ws
from hivemind.api import create_app
from hivemind.cli import initialize
from hivemind.example_workspace import (
    CHATTER_INTERVAL_SECONDS,
    CHATTER_SCRIPT,
    DECISION_ROWS,
    DEMO_NOTE,
    DIRECT_MESSAGE_THREADS,
    EXAMPLE_KIND_POSTS,
    EXAMPLE_POSTS,
    EXTRA_TASKS,
    HEARTBEAT_INTERVAL_SECONDS,
    MAX_EPHEMERAL_CYCLES,
    MEMORY_ITEMS,
    PROJECT_TITLE,
    ROSTER,
    ROSTER_INTERVAL_SECONDS,
    ROSTER_PERSONAS,
    STALE_HEARTBEAT_AGE_SECONDS,
    TASKBOARD_CARDS,
    WORKFLOOR_MESSAGES,
    ExampleWorkspaceAutomation,
    append_demo_chatter,
    is_fresh_store,
    refresh_demo_heartbeats,
    seed_example,
    step_demo_roster,
)
from hivemind.storage import Store, now, uid

TERMINAL = {"completed", "failed", "cancelled"}
PALETTE = {"blue", "teal", "violet", "coral", "green", "magenta"}
EXPECTED_STATES = {
    "Nexus": "working", "Ada": "working", "Bram": "working", "Cleo": "working",
    "Dax": "attention", "Elin": "attention",
    "Fay": "idle", "Gus": "idle",
    "Hana": "offline", "Ivo": "offline",
    "Jae": "unknown", "Kai": "unknown",
}
EXPECTED_ZONES = {
    "Nexus": "Coordination", "Fay": "Coordination",
    "Ada": "Build", "Bram": "Build", "Cleo": "Build",
    "Dax": "Review", "Elin": "Review", "Gus": "Review",
    "Hana": "Research", "Ivo": "Research", "Jae": "Research", "Kai": "Research",
}
EXPECTED_ZONE_COUNTS = {"Build": 3, "Coordination": 2, "Review": 3, "Research": 4}


def _call(client, config, method, path, body=None, key=None):
    response = client.request(method, "/v1/" + path, json=body, headers={
        "Authorization": "Bearer " + config["token"],
        "Idempotency-Key": key or ("example-" + path.replace("/", "-"))})
    assert response.status_code == 200, response.text
    return response.json().get("data", response.json())


def _studio(client, config):
    return _call(client, config, "GET", f"projects/{config['project_id']}/agent-studio")


def _get(client, config, path):
    response = client.get("/v1/" + path,
                          headers={"Authorization": "Bearer " + config["token"]})
    assert response.status_code == 200, response.text
    return response.json().get("data", response.json())


def _workfloor_state(agent):
    """The dashboard's Workfloor derivation (workfloor-model.ts / agent-studio.ts)."""
    live = bool(agent["run_id"]) and agent["run_status"] not in TERMINAL
    attention = agent["status"] in {"blocked", "waiting_input", "paused", "failed"} or (
        live and agent["presence"] in {"stale", "offline"})
    if attention:
        return "attention"
    if live:
        return "working"
    if agent["presence"] in {"online", "stale"}:
        return "idle"
    if agent["presence"] == "offline":
        return "offline"
    return "unknown"


@pytest.fixture
def seeded(tmp_path):
    config = json.loads(initialize(tmp_path).read_text())
    stamp = time.time()
    seed_example(tmp_path, now=stamp)
    app = create_app(tmp_path, workers=False)
    with TestClient(app) as client:
        yield app, client, config, stamp


def _add_real_agent(store, config):
    admin_id = store.db.execute(
        "SELECT id FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone()[0]
    return store.save("agent", config["project_id"], admin_id, {
        "id": uid("agent"), "project_id": config["project_id"],
        "display_name": "Real Worker", "description": "A real agent", "created_at": now(),
    })


def _table_counts(store):
    return {table: store.db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
            for table in ("resources", "versions", "commands")}


def test_seed_populates_marked_roster_and_is_idempotent(tmp_path):
    config = json.loads(initialize(tmp_path).read_text())
    store = Store(tmp_path)
    try:
        assert is_fresh_store(store) is True
        first = seed_example(store)
        assert first["seeded"] is True and first["already"] is False
        assert first["project_id"] == config["project_id"]
        assert first["agents"] == 12
        assert first["workfloor_messages"] == len(WORKFLOOR_MESSAGES)
        direct_count = sum(len(thread) for thread in DIRECT_MESSAGE_THREADS)
        assert first["messages"] == direct_count
        assert first["taskboard_tasks"] == len(TASKBOARD_CARDS)
        assert first["tasks"] == 2 + len(EXTRA_TASKS)
        assert first["posts"] == len(EXAMPLE_POSTS) + len(EXAMPLE_KIND_POSTS)
        assert first["memories"] == len(MEMORY_ITEMS)
        assert first["decisions"] == len(DECISION_ROWS)
        assert first["zones"] == EXPECTED_ZONE_COUNTS
        assert is_fresh_store(store) is False
        project = store.db.execute(
            "SELECT title FROM projects WHERE id=?", (config["project_id"],)).fetchone()
        assert project["title"] == PROJECT_TITLE == "Example workspace"

        agents = [json.loads(row["body"]) for row in store.db.execute(
            "SELECT body FROM resources WHERE kind='agent' AND deleted=0").fetchall()]
        assert len(agents) == 12
        assert {agent["display_name"] for agent in agents} == {entry["name"] for entry in ROSTER}
        by_name = {agent["display_name"]: agent for agent in agents}
        assert by_name["Nexus"]["base_color_token"] == "nexus"
        others = {agent["base_color_token"] for agent in agents
                  if agent["display_name"] != "Nexus"}
        assert others == PALETTE
        for agent in agents:
            assert agent["demo"] is True
            assert agent["demo_note"] == DEMO_NOTE
            assert "seeded demo data, not attested activity" in agent["description"]
            assert agent["zone"] == EXPECTED_ZONES[agent["display_name"]]
        marker_body = json.loads(store.db.execute(
            "SELECT body FROM resources WHERE kind='example_seed' AND deleted=0").fetchone()["body"])
        assert marker_body["zones"] == EXPECTED_ZONE_COUNTS
        assert marker_body["workfloor_messages"] == len(WORKFLOOR_MESSAGES)
        assert marker_body["messages"] == direct_count
        assert marker_body["memories"] == len(MEMORY_ITEMS)
        assert marker_body["decisions"] == len(DECISION_ROWS)

        kinds = {}
        for row in store.db.execute(
                "SELECT kind, body FROM resources WHERE deleted=0 AND kind != 'board'"):
            body = json.loads(row["body"])
            assert body.get("demo") is True, (row["kind"], body.get("id"))
            if row["kind"] == "workfloor_message":
                assert body.get("note") == DEMO_NOTE, (row["kind"], body.get("id"))
            else:
                assert body.get("demo_note") == DEMO_NOTE, (row["kind"], body.get("id"))
            kinds[row["kind"]] = kinds.get(row["kind"], 0) + 1
        assert kinds == {
            "agent": 12, "run": 10, "task": 2 + len(EXTRA_TASKS),
            "taskboard_task": len(TASKBOARD_CARDS),
            "board_post": len(EXAMPLE_POSTS) + len(EXAMPLE_KIND_POSTS),
            "nexus_lease": 1, "example_seed": 1,
            "workfloor_message": len(WORKFLOOR_MESSAGES),
            "message": direct_count, "memory": len(MEMORY_ITEMS),
            "decision_evaluation": len(DECISION_ROWS),
        }
        posts = [json.loads(row["body"]) for row in store.db.execute(
            "SELECT body FROM resources WHERE kind='board_post' AND deleted=0").fetchall()]
        assert all(post["content"]["text"].startswith("Example:") for post in posts)
        assert {"decision", "finding", "warning", "question"} <= {post["kind"] for post in posts}

        def snapshot():
            seq = store.db.execute(
                "SELECT seq FROM projects WHERE id=?", (config["project_id"],)).fetchone()[0]
            return _table_counts(store), seq

        before = snapshot()
        second = seed_example(store)
        assert second == {"seeded": False, "already": True,
                          "project_id": config["project_id"]}
        assert snapshot() == before
    finally:
        store.close()


def test_seed_requires_an_initialized_data_dir(tmp_path):
    with pytest.raises(ValueError, match="init"):
        seed_example(tmp_path / "missing")


def test_seed_refuses_non_fresh_store_without_force_and_force_seeds(tmp_path):
    config = json.loads(initialize(tmp_path).read_text())
    store = Store(tmp_path)
    try:
        real = _add_real_agent(store, config)
        assert is_fresh_store(store) is False

        def snapshot():
            return (_table_counts(store),
                    store.db.execute("SELECT title FROM projects WHERE id=?",
                                     (config["project_id"],)).fetchone()[0],
                    store.db.execute("SELECT seq FROM projects WHERE id=?",
                                     (config["project_id"],)).fetchone()[0])

        before = snapshot()
        with pytest.raises(ValueError, match="force"):
            seed_example(store)
        assert snapshot() == before
        assert store.db.execute(
            "SELECT COUNT(*) FROM resources WHERE kind='agent' AND deleted=0").fetchone()[0] == 1

        summary = seed_example(store, force=True)
        assert summary["seeded"] is True and summary["agents"] == 12
        assert store.db.execute("SELECT title FROM projects WHERE id=?",
                                (config["project_id"],)).fetchone()[0] == PROJECT_TITLE
        agent_ids = {json.loads(row["body"])["id"] for row in store.db.execute(
            "SELECT body FROM resources WHERE kind='agent' AND deleted=0")}
        assert real["id"] in agent_ids and len(agent_ids) == 13
    finally:
        store.close()


def test_workfloor_states_from_studio_snapshot_are_exactly_the_planned_five(seeded):
    app, client, config, _stamp = seeded
    snapshot = _studio(client, config)
    agents = snapshot["agents"]
    assert len(agents) == 12
    states = {agent["display_name"]: _workfloor_state(agent) for agent in agents}
    assert states == EXPECTED_STATES
    assert Counter(states.values()) == {"working": 4, "attention": 2, "idle": 2,
                                        "offline": 2, "unknown": 2}
    zones = {agent["display_name"]: agent["zone"] for agent in agents}
    assert zones == EXPECTED_ZONES
    assert all(isinstance(zone, str) and zone.strip() for zone in zones.values())
    assert Counter(zones.values()) == EXPECTED_ZONE_COUNTS
    assert set(zones.values()) == {"Build", "Coordination", "Review", "Research"}
    nexus = next(agent for agent in agents if agent["display_name"] == "Nexus")
    assert nexus["effective_role"] == "nexus"
    assert nexus["zone"] == "Coordination"
    assert nexus["base_color_token"] == "nexus"
    assert all(agent["effective_role"] == "worker"
               for agent in agents if agent["id"] != nexus["id"])
    assert {agent["base_color_token"] for agent in agents if agent["id"] != nexus["id"]} == PALETTE

    by_name = {agent["display_name"]: agent for agent in agents}
    assert by_name["Ada"]["current_task"]["title"] == "Token rotation endpoint"
    assert by_name["Ada"]["current_task"]["progress"] == 40
    assert by_name["Bram"]["current_task"]["title"] == "Workfloor tab layout"
    assert by_name["Bram"]["current_task"]["progress"] == 70
    assert by_name["Cleo"]["summary"] == "Watching CI"

    automation = app.state.example_workspace
    assert isinstance(automation, ExampleWorkspaceAutomation)
    assert automation.enabled is True
    assert automation.interval_seconds == HEARTBEAT_INTERVAL_SECONDS == 10


def test_presence_windows_are_deterministic_against_the_seed_clock(seeded):
    app, client, config, stamp = seeded
    snapshot = _studio(client, config)
    store = app.state.store
    runs = {}
    for row in store.db.execute("SELECT body FROM resources WHERE kind='run' AND deleted=0"):
        body = json.loads(row["body"])
        runs[body["agent_id"]] = body
    entries = {agent["display_name"]: agent for agent in snapshot["agents"]}

    for name in ("Nexus", "Ada", "Bram", "Cleo"):
        entry = entries[name]
        assert entry["presence"] == "online", name
        body = runs[entry["id"]]
        gap = stamp - body["last_seen_at"]
        assert gap == 0, (name, gap)
        assert 0 <= gap < 15, (name, gap)
        assert ws.presence_at(body["last_seen_at"], stamp) == "online"

    elin = entries["Elin"]
    assert elin["presence"] == "stale"
    elin_body = runs[elin["id"]]
    gap = stamp - elin_body["last_seen_at"]
    assert gap == STALE_HEARTBEAT_AGE_SECONDS == 17
    assert 15 <= gap < 30, gap
    assert ws.presence_at(elin_body["last_seen_at"], stamp) == "stale"

    assert entries["Dax"]["status"] == "failed"

    for name in ("Jae", "Kai"):
        entry = entries[name]
        assert entry["presence"] == "unknown", name
        assert "last_seen_at" not in runs[entry["id"]]
        assert ws.presence_at(runs[entry["id"]].get("last_seen_at"), stamp) == "unknown"

    for name in ("Hana", "Ivo"):
        entry = entries[name]
        assert entry["presence"] == "offline", name
        assert entry["run_id"] is None
        assert entry["id"] not in runs

    for name in ("Fay", "Gus"):
        entry = entries[name]
        assert entry["status"] == "completed", name
        assert entry["presence"] == "online", name
        body = runs[entry["id"]]
        gap = stamp - body["last_seen_at"]
        assert gap == 0, (name, gap)
        assert 0 <= gap < 15, (name, gap)
        assert ws.presence_at(body["last_seen_at"], stamp) == "online"


def test_unknown_agents_do_not_break_studio_snapshot_ledger_or_dashboard_snapshot(seeded):
    app, client, config, _stamp = seeded
    studio = _studio(client, config)
    unknown_ids = {agent["id"] for agent in studio["agents"]
                   if agent["display_name"] in ("Jae", "Kai")}
    assert len(unknown_ids) == 2
    assert all(agent["presence"] == "unknown"
               for agent in studio["agents"] if agent["id"] in unknown_ids)

    dashboard = _get(client, config, f"projects/{config['project_id']}/dashboard-snapshot")
    dashboard_runs = {run["agent_id"]: run for run in dashboard["runs"]}
    for agent_id in unknown_ids:
        assert dashboard_runs[agent_id]["presence"] == "unknown"

    ledger = _get(client, config, f"ledger?project_id={config['project_id']}")
    ledger_runs = {run["agent_id"]: run for run in ledger["runs"]}
    for agent_id in unknown_ids:
        assert ledger_runs[agent_id]["presence"] == "unknown"
    assert {"runs", "freshness"} <= set(ledger)


def test_refresher_only_touches_demo_rows_and_keeps_windows(seeded):
    app, client, config, stamp = seeded
    real_agent = _call(client, config, "POST", "agents", {
        "project_id": config["project_id"], "display_name": "Real Worker"})
    _call(client, config, "POST", "runs", {
        "project_id": config["project_id"], "agent_id": real_agent["id"]})
    store = app.state.store

    def run_bodies():
        out = {}
        for row in store.db.execute("SELECT body FROM resources WHERE kind='run' AND deleted=0"):
            body = json.loads(row["body"])
            out[body["agent_id"]] = body
        return out

    def lease_rows():
        return [json.loads(row["body"]) for row in store.db.execute(
            "SELECT body FROM resources WHERE kind='nexus_lease' AND deleted=0").fetchall()]

    entries = {agent["display_name"]: agent["id"]
               for agent in _studio(client, config)["agents"]}
    before = run_bodies()
    assert before[real_agent["id"]].get("demo") is not True
    real_before = before[real_agent["id"]]["last_seen_at"]

    lease_before = lease_rows()[0]
    fake = stamp + 120
    report = refresh_demo_heartbeats(store, now=fake)
    assert report["errors"] == {}
    # The seeded lease still has more than 30 minutes left: untouched.
    assert report["leases"] == 0
    after = run_bodies()

    for name in ("Nexus", "Ada", "Bram", "Cleo", "Fay", "Gus", "Dax"):
        assert after[entries[name]]["last_seen_at"] == fake, name
    assert after[entries["Elin"]]["last_seen_at"] == fake - 17
    gap = fake - after[entries["Elin"]]["last_seen_at"]
    assert 15 <= gap < 30
    for name in ("Jae", "Kai"):
        assert "last_seen_at" not in after[entries[name]], name
    assert after[real_agent["id"]]["last_seen_at"] == real_before

    lease_after = lease_rows()[0]
    assert lease_after["revision"] == lease_before["revision"]
    assert lease_after["expires_at"] == lease_before["expires_at"]
    assert lease_after["expires_at"] - fake >= 1800

    # The service form is accepted too, and only the eight demo runs with a numeric
    # heartbeat move; a fresh lease is still left alone.
    second = refresh_demo_heartbeats(app.state.service, now=fake + 5)
    assert second["errors"] == {}
    assert second["runs"] == 8
    assert second["leases"] == 0

    # Once less than 30 minutes remain, the lease is extended to an hour.
    near_expiry = lease_after["expires_at"] - 1799
    third = refresh_demo_heartbeats(store, now=near_expiry)
    assert third["errors"] == {} and third["leases"] == 1
    extended = lease_rows()[0]
    assert extended["revision"] == lease_after["revision"] + 1
    assert extended["expires_at"] == near_expiry + 3600
    assert extended["demo"] is True


def test_refresh_tick_is_lightweight_for_versions_and_jobs(seeded):
    app, client, config, stamp = seeded
    store = app.state.store
    entries = {agent["display_name"]: agent["id"]
               for agent in _studio(client, config)["agents"]}
    nexus_run_before = None
    for row in store.db.execute("SELECT id, body FROM resources WHERE kind='run' AND deleted=0"):
        if json.loads(row["body"])["agent_id"] == entries["Nexus"]:
            nexus_run_before = store.raw(row["id"], "run")
            break
    assert nexus_run_before is not None

    def counts():
        return {table: store.db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                for table in ("versions", "jobs")}

    jobs_before = counts()
    fake = stamp + 5
    report = refresh_demo_heartbeats(store, now=fake)
    assert report["errors"] == {} and report["runs"] == 8 and report["leases"] == 0

    # No durable history/index churn for the heartbeat save...
    assert counts() == jobs_before
    # ...but the body, revision and project seq still advance.
    nexus_run_after = store.raw(nexus_run_before["id"], "run")
    assert nexus_run_after["revision"] == nexus_run_before["revision"] + 1
    assert json.loads(nexus_run_after["body"])["last_seen_at"] == fake
    assert store.db.execute("SELECT seq FROM projects WHERE id=?",
                            (config["project_id"],)).fetchone()[0] > 0

    snapshot = _studio(client, config)
    entries_after = {agent["display_name"]: agent for agent in snapshot["agents"]}
    for name in ("Nexus", "Ada", "Bram", "Cleo"):
        assert entries_after[name]["presence"] == "online", name


def test_seeded_workfloor_messages_are_demo_chat_between_roster_agents(seeded):
    app, client, config, stamp = seeded
    store = app.state.store
    rows = store.db.execute(
        "SELECT body FROM resources WHERE kind='workfloor_message' AND deleted=0").fetchall()
    assert len(rows) == len(WORKFLOOR_MESSAGES)
    agent_ids = {json.loads(row["body"])["id"] for row in store.db.execute(
        "SELECT body FROM resources WHERE kind='agent' AND deleted=0")}
    bodies = [json.loads(row["body"]) for row in rows]
    assert {body["id"].split("_")[0] for body in bodies} == {"wfmsg"}
    kinds = {"agent_message", "agent_chat"}
    seen = set()
    created_stamps = []
    for body in bodies:
        assert body["demo"] is True and body["note"] == DEMO_NOTE
        assert body["from"] in agent_ids
        assert body["to"] is None or body["to"] in agent_ids
        assert body["from"] != body["to"]
        assert body["text"].startswith("Example:")
        assert "\n" not in body["text"] and "\r" not in body["text"]
        assert 1 <= len(body["text"]) <= 280
        seen.add("agent_chat" if body["to"] is None else "agent_message")
        created = datetime.fromisoformat(body["created_at"].replace("Z", "+00:00")).timestamp()
        created_stamps.append(created)
        assert 0 < stamp - created <= 40 * 60
    assert seen == kinds
    assert max(created_stamps) - min(created_stamps) >= 30 * 60

    feed = _get(client, config, f"projects/{config['project_id']}/workfloor-messages?limit=100")
    direct_count = sum(len(thread) for thread in DIRECT_MESSAGE_THREADS)
    assert len(feed["items"]) == len(WORKFLOOR_MESSAGES) + direct_count
    assert {item["demo"] for item in feed["items"]} == {True}
    assert {item["kind"] for item in feed["items"]} == kinds
    assert all(item["from"] in agent_ids for item in feed["items"])
    assert feed["cursor"] == max(item["seq"] for item in feed["items"])


def test_seeded_conversations_tasks_memories_and_decisions_are_visible(seeded):
    app, client, config, stamp = seeded
    store = app.state.store
    project_id = config["project_id"]
    direct_count = sum(len(thread) for thread in DIRECT_MESSAGE_THREADS)

    messages = [json.loads(row["body"]) for row in store.db.execute(
        "SELECT body FROM resources WHERE kind='message' AND deleted=0").fetchall()]
    assert len(messages) == direct_count
    assert all(message["demo"] is True for message in messages)
    assert all(message["demo_note"] == DEMO_NOTE for message in messages)
    assert all(message["content"]["text"].startswith("Example:") for message in messages)
    assert all(message["from"] != message["to"] for message in messages)
    message_ids = {message["id"] for message in messages}
    replies = [message for message in messages if message.get("in_reply_to")]
    assert len(replies) == direct_count - len(DIRECT_MESSAGE_THREADS)
    assert all(message["in_reply_to"] in message_ids for message in replies)
    conversation = _get(client, config, f"projects/{project_id}/conversations?limit=100")
    assert len(conversation["items"]) == direct_count

    board = _get(client, config, f"projects/{project_id}/taskboard")
    assert len(board["tasks"]) == len(TASKBOARD_CARDS)
    assert all(board["counts"][column] > 0
               for column in ("backlog", "todo", "in_progress", "review", "done"))
    assert any("issue" in task["labels"] for task in board["tasks"])
    cards = [json.loads(row["body"]) for row in store.db.execute(
        "SELECT body FROM resources WHERE kind='taskboard_task' AND deleted=0").fetchall()]
    assert all(card["demo"] is True and card["demo_note"] == DEMO_NOTE for card in cards)
    assert all(card["title"].startswith("Example:") for card in cards)

    tasks = [json.loads(row["body"]) for row in store.db.execute(
        "SELECT body FROM resources WHERE kind='task' AND deleted=0").fetchall()]
    assert len(tasks) == 2 + len(EXTRA_TASKS)
    assert {"queued", "running", "completed", "failed", "blocked"} <= {
        task["status"] for task in tasks}
    assert all(task["demo"] is True and task["demo_note"] == DEMO_NOTE for task in tasks)

    posts = [json.loads(row["body"]) for row in store.db.execute(
        "SELECT body FROM resources WHERE kind='board_post' AND deleted=0").fetchall()]
    assert {"decision", "finding", "warning", "question", "answer"} <= {
        post["kind"] for post in posts}

    queue = _get(client, config, f"memories/review-queue?project_id={project_id}")
    assert len(queue["memories"]) == len(MEMORY_ITEMS)
    assert {memory["status"] for memory in queue["memories"]} == {
        "verified", "proposed", "rejected"}
    assert all(memory["demo"] is True and memory["demo_note"] == DEMO_NOTE
               for memory in queue["memories"])
    assert all(memory["content"]["text"].startswith("Example:") for memory in queue["memories"])
    assert all(memory["evidence_refs"] for memory in queue["memories"])

    decisions = _get(client, config, f"projects/{project_id}/decisions")
    assert len(decisions) == len(DECISION_ROWS)
    assert {decision["strategy"] for decision in decisions} == {
        row["strategy"] for row in DECISION_ROWS}
    assert all(decision["demo"] is True for decision in decisions)
    assert any(decision["status"] == "fallback" for decision in decisions)
    assert any(decision["status"] == "abstained" for decision in decisions)


def test_chatter_tick_appends_scripted_demo_messages_only_on_seeded_projects(seeded):
    app, client, config, stamp = seeded
    store = app.state.store
    automation = app.state.example_workspace
    roster_names = {entry["key"]: entry["name"] for entry in ROSTER}

    def messages():
        return [json.loads(row["body"]) for row in store.db.execute(
            "SELECT body FROM resources WHERE kind='workfloor_message' AND deleted=0 "
            "ORDER BY seq ASC")]

    def names():
        rows = store.db.execute("SELECT body FROM resources WHERE kind='agent' AND deleted=0")
        return {json.loads(row["body"])["id"]: json.loads(row["body"])["display_name"]
                for row in rows}

    def counts():
        return {table: store.db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
                for table in ("versions", "jobs")}

    assert len(messages()) == len(WORKFLOOR_MESSAGES)
    before_counts = counts()
    report = automation.scheduled_tick()
    assert report["errors"] == {}
    assert report["chatter_appended"] == 1 and report["chatter_total"] == 1
    assert CHATTER_INTERVAL_SECONDS == 12
    appended = messages()
    assert len(appended) == len(WORKFLOOR_MESSAGES) + 1
    newest = appended[-1]
    sender, recipient, text = CHATTER_SCRIPT[0]
    agent_names = names()
    assert newest["text"] == text
    assert agent_names[newest["from"]] == roster_names[sender]
    if recipient is None:
        assert newest["to"] is None
    else:
        assert agent_names[newest["to"]] == roster_names[recipient]
    assert newest["demo"] is True and newest["note"] == DEMO_NOTE
    assert newest["created_at"].endswith("Z") and len(newest["id"].split("_")[0]) == 5
    assert counts() == before_counts  # chatter is a lightweight save
    assert automation.scheduled_tick() is None  # both gates still closed

    # A chatter-only due tick (heartbeat gate still closed) appends the next line.
    automation._next_chatter = 0.0
    chatter_only = automation.scheduled_tick()
    assert chatter_only["errors"] == {}
    assert chatter_only["chatter_appended"] == 1 and chatter_only["chatter_total"] == 2
    assert chatter_only["runs"] == 0
    second = messages()[-1]
    sender, recipient, text = CHATTER_SCRIPT[1]
    assert second["text"] == text and second["demo"] is True and second["note"] == DEMO_NOTE
    assert second["to"] is None
    assert len(messages()) == len(WORKFLOOR_MESSAGES) + 2

    # A second project with the same roster names but no example_seed marker is ignored.
    other = uid("project")
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?, ?)", (other, "Other"))
        admin_id = store.db.execute(
            "SELECT id FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone()[0]
        for name in ("Nexus", "Ada"):
            store.save("agent", other, admin_id, {
                "id": uid("agent"), "project_id": other, "display_name": name,
                "description": "other project agent", "created_at": now()})
    report = append_demo_chatter(store, script_index=2)
    assert report["appended"] == 1 and report["projects"] == 1 and report["errors"] == {}
    assert len(messages()) == len(WORKFLOOR_MESSAGES) + 3
    assert store.db.execute(
        "SELECT COUNT(*) FROM resources WHERE kind='workfloor_message' AND project=?",
        (other,)).fetchone()[0] == 0


def test_chatter_requires_seed_marker_and_cycles_bounded_script(tmp_path):
    initialize(tmp_path)
    store = Store(tmp_path)
    try:
        empty = append_demo_chatter(store)
        assert empty["appended"] == 0 and empty["projects"] == 0 and empty["errors"] == {}
        assert len(CHATTER_SCRIPT) >= 4
        assert {entry[1] is None for entry in CHATTER_SCRIPT} == {True, False}

        stamp = time.time()
        seed_example(store, now=stamp)
        versions_before = store.db.execute("SELECT COUNT(*) FROM versions").fetchone()[0]
        jobs_before = store.db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0]
        count = len(CHATTER_SCRIPT)
        for index in range(count + 1):
            report = append_demo_chatter(store, script_index=index, now=stamp + index)
            assert report["appended"] == 1 and report["projects"] == 1
            assert report["errors"] == {}
            newest = json.loads(store.db.execute(
                "SELECT body FROM resources WHERE kind='workfloor_message' AND deleted=0 "
                "ORDER BY seq DESC LIMIT 1").fetchone()["body"])
            sender, recipient, text = CHATTER_SCRIPT[index % count]
            assert newest["text"] == text
            assert (newest["to"] is None) == (recipient is None)
            assert newest["demo"] is True and newest["note"] == DEMO_NOTE
            assert newest["created_at"].endswith("Z")
        assert store.db.execute(
            "SELECT COUNT(*) FROM versions").fetchone()[0] == versions_before
        assert store.db.execute(
            "SELECT COUNT(*) FROM jobs").fetchone()[0] == jobs_before
        total = store.db.execute(
            "SELECT COUNT(*) FROM resources WHERE kind='workfloor_message' AND deleted=0"
        ).fetchone()[0]
        assert total == len(WORKFLOOR_MESSAGES) + count + 1
    finally:
        store.close()


def test_cli_seed_example_is_idempotent(tmp_path, monkeypatch, capsys):
    initialize(tmp_path)
    argv = ["hivemind", "--data-dir", str(tmp_path), "seed-example"]
    monkeypatch.setattr(sys, "argv", argv)
    assert cli.main() == 0
    first = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert first["seeded"] is True and first["agents"] == 12

    store = Store(tmp_path)
    try:
        before = _table_counts(store)
        seq = store.db.execute("SELECT seq FROM projects").fetchone()[0]
        title = store.db.execute("SELECT title FROM projects").fetchone()[0]
    finally:
        store.close()
    assert title == "Example workspace"

    monkeypatch.setattr(sys, "argv", argv)
    assert cli.main() == 0
    second = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert second["seeded"] is False and second["already"] is True

    store = Store(tmp_path)
    try:
        after = _table_counts(store)
        assert after == before
        assert store.db.execute("SELECT seq FROM projects").fetchone()[0] == seq
    finally:
        store.close()


def test_cli_seed_example_refuses_non_fresh_store_without_force(tmp_path, monkeypatch, capsys):
    config = json.loads(initialize(tmp_path).read_text())
    store = Store(tmp_path)
    try:
        _add_real_agent(store, config)
    finally:
        store.close()
    argv = ["hivemind", "--data-dir", str(tmp_path), "seed-example"]
    monkeypatch.setattr(sys, "argv", argv)
    assert cli.main() == 1
    err = capsys.readouterr().err
    assert "force" in err

    monkeypatch.setattr(sys, "argv", argv + ["--force"])
    assert cli.main() == 0
    summary = json.loads(capsys.readouterr().out.strip().splitlines()[-1])
    assert summary["seeded"] is True and summary["agents"] == 12


def test_cli_seed_example_requires_initialized_dir(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["hivemind", "--data-dir", str(tmp_path), "seed-example"])
    assert cli.main() == 1
    assert "Initialize" in capsys.readouterr().err


def _serve_ui_module():
    import importlib.util
    from pathlib import Path

    script = Path(__file__).resolve().parent.parent / "scripts" / "serve_ui.py"
    spec = importlib.util.spec_from_file_location("serve_ui_example_under_test", script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_serve_ui_seeds_example_unless_disabled(tmp_path, monkeypatch):
    module = _serve_ui_module()
    initialize(tmp_path)

    def resource_count(kind=None):
        store = Store(tmp_path)
        try:
            if kind:
                return store.db.execute(
                    "SELECT COUNT(*) FROM resources WHERE kind=? AND deleted=0",
                    (kind,)).fetchone()[0]
            return store.db.execute("SELECT COUNT(*) FROM resources").fetchone()[0]
        finally:
            store.close()

    assert resource_count() == 1  # only the board init created
    monkeypatch.setenv("HIVEMIND_EXAMPLE", "0")
    module.seed_example_workspace(tmp_path)
    assert resource_count() == 1
    monkeypatch.setenv("HIVEMIND_EXAMPLE", "1")
    module.seed_example_workspace(tmp_path)
    assert resource_count("agent") == 12
    module.seed_example_workspace(tmp_path)  # a second start adds nothing
    assert resource_count("agent") == 12


def test_serve_ui_leaves_a_non_fresh_dev_store_unchanged(tmp_path, monkeypatch):
    module = _serve_ui_module()
    config = json.loads(initialize(tmp_path).read_text())
    store = Store(tmp_path)
    try:
        _add_real_agent(store, config)
    finally:
        store.close()
    monkeypatch.setenv("HIVEMIND_EXAMPLE", "1")
    module.seed_example_workspace(tmp_path)
    store = Store(tmp_path)
    try:
        assert store.db.execute(
            "SELECT COUNT(*) FROM resources WHERE kind='agent' AND deleted=0").fetchone()[0] == 1
        assert store.db.execute("SELECT title FROM projects WHERE id=?",
                                (config["project_id"],)).fetchone()[0] == "Local project"
    finally:
        store.close()


def test_container_entrypoint_and_compose_wire_the_example_toggle():
    from pathlib import Path

    root = Path(__file__).resolve().parent.parent
    entrypoint = (root / "docker" / "entrypoint.sh").read_text(encoding="utf-8")
    assert "seed-example" in entrypoint
    assert "${HIVEMIND_EXAMPLE:-1}" in entrypoint
    compose = (root / "docker-compose.yml").read_text(encoding="utf-8")
    assert "HIVEMIND_EXAMPLE: ${HIVEMIND_EXAMPLE:-1}" in compose


def _fake_clock(monkeypatch, start):
    """Patch only example_workspace's time reference; other modules keep real time."""
    import hivemind.example_workspace as example_workspace

    real_time = time.time

    class Clock:
        def __init__(self, value):
            self.value = value

        def monotonic(self):
            return self.value

        def time(self):
            return real_time()

    clock = Clock(start)
    monkeypatch.setattr(example_workspace, "time", clock)
    return clock


def test_roster_loop_adds_then_deletes_ephemeral_demo_agent(seeded, monkeypatch):
    app, client, config, _stamp = seeded
    store = app.state.store
    automation = app.state.example_workspace
    initial_names = {entry["name"] for entry in ROSTER}
    assert ROSTER_INTERVAL_SECONDS == 8
    assert automation.roster_interval_seconds == ROSTER_INTERVAL_SECONDS
    assert automation.interval_seconds == HEARTBEAT_INTERVAL_SECONDS == 10
    assert {agent["display_name"] for agent in _studio(client, config)["agents"]} == initial_names

    clock = _fake_clock(monkeypatch, automation._next_roster - 1)
    early = automation.scheduled_tick()
    assert early["roster_action"] == "none" and early["errors"] == {}
    assert len(_studio(client, config)["agents"]) == 12
    assert store.db.execute(
        "SELECT COUNT(*) FROM resources WHERE kind='agent' AND deleted=0 "
        "AND json_extract(body,'$.demo_ephemeral')=1").fetchone()[0] == 0

    clock.value = automation._next_roster
    added = automation.scheduled_tick()
    assert added["errors"] == {}
    assert added["roster_action"] == "added"
    assert added["roster_agent_name"] == ROSTER_PERSONAS[0]["name"] == "Nova"
    agent_id = added["roster_agent_id"]
    assert agent_id
    for key in ("chatter_appended", "chatter_total", "runs", "leases"):
        assert key in added

    persona = ROSTER_PERSONAS[0]
    studio = _studio(client, config)
    assert len(studio["agents"]) == 13
    ephemeral = next(agent for agent in studio["agents"] if agent["id"] == agent_id)
    assert ephemeral["display_name"] == persona["name"]
    assert ephemeral["zone"] == persona["zone"]
    assert ephemeral["effective_role"] == "worker"
    assert ephemeral["base_color_token"] == persona["color"]
    assert ephemeral["description"].startswith(persona["role"] + " -- example demo visitor")
    assert "seeded demo data, not attested activity" in ephemeral["description"]
    assert ephemeral["presence"] == "online"
    assert ephemeral["status"] == "completed" and ephemeral["run_status"] == "completed"
    assert _workfloor_state(ephemeral) == "idle"
    body = json.loads(store.raw(agent_id, "agent")["body"])
    assert body["demo"] is True and body["demo_note"] == DEMO_NOTE
    assert body["demo_ephemeral"] is True
    demo_runs = [json.loads(row["body"]) for row in store.db.execute(
        "SELECT body FROM resources WHERE kind='run' AND deleted=0 AND "
        "json_extract(body,'$.agent_id')=?", (agent_id,)).fetchall()]
    assert len(demo_runs) == 1 and demo_runs[0]["status"] in TERMINAL
    assert demo_runs[0]["demo"] is True and demo_runs[0]["demo_note"] == DEMO_NOTE

    # Give the demo agent a derived credential/session so the real delete path
    # has authority to revoke, then delete it on the next roster interval.
    principal_id = uid("principal")
    session_hash = uid("session")
    with store.transaction():
        store.db.execute("INSERT INTO principals VALUES(?,?,?,?,?,?,?)",
                         (principal_id, uid("token"), "agent", config["project_id"],
                          agent_id, 0, 1))
        store.db.execute("INSERT INTO sessions VALUES(?,?,?,?)",
                         (session_hash, principal_id, None, time.time() + 3600))

    clock.value += ROSTER_INTERVAL_SECONDS
    deleted = automation.scheduled_tick()
    assert deleted["errors"] == {}
    assert deleted["roster_action"] == "deleted"
    assert deleted["roster_agent_id"] == agent_id
    assert deleted["roster_agent_name"] == "Nova"
    studio = _studio(client, config)
    assert {agent["display_name"] for agent in studio["agents"]} == initial_names
    assert agent_id not in {agent["id"] for agent in studio["agents"]}
    assert store.db.execute("SELECT deleted FROM resources WHERE id=?",
                            (agent_id,)).fetchone()[0] == 1
    assert store.db.execute("SELECT COUNT(*) FROM principals WHERE agent=?",
                            (agent_id,)).fetchone()[0] == 0
    assert store.db.execute("SELECT COUNT(*) FROM principals WHERE id=?",
                            (principal_id,)).fetchone()[0] == 0
    assert store.db.execute("SELECT COUNT(*) FROM sessions WHERE hash=?",
                            (session_hash,)).fetchone()[0] == 0
    assert store.db.execute(
        "SELECT COUNT(*) FROM resources WHERE kind='agent_deletion' AND deleted=0"
    ).fetchone()[0] == 0
    assert store.db.execute(
        "SELECT COUNT(*) FROM resources WHERE kind='agent_deletion'").fetchone()[0] == 0

    # The next tick adds a new persona in a different room, never the stale one.
    clock.value += ROSTER_INTERVAL_SECONDS
    next_added = automation.scheduled_tick()
    assert next_added["errors"] == {}
    assert next_added["roster_action"] == "added"
    assert next_added["roster_agent_id"] != agent_id
    assert next_added["roster_agent_name"] == ROSTER_PERSONAS[1]["name"] == "Tess"
    next_entry = next(agent for agent in _studio(client, config)["agents"]
                      if agent["id"] == next_added["roster_agent_id"])
    assert next_entry["zone"] == "Coordination"
    assert next_entry["description"].startswith("Demo Courier -- example demo visitor")
    assert next_entry["effective_role"] == "worker"


def test_roster_loop_resume_deletes_live_row_and_cleans_orphan(seeded, monkeypatch):
    app, client, config, _stamp = seeded
    store = app.state.store
    initial_names = {entry["name"] for entry in ROSTER}

    first = step_demo_roster(app.state.service)
    assert first["action"] == "added" and first["agent_name"] == "Nova"
    live_id = first["agent_id"]
    assert len(_studio(client, config)["agents"]) == 13

    restarted = ExampleWorkspaceAutomation(app, app.state.service)
    clock = _fake_clock(monkeypatch, restarted._next_roster)
    resumed = restarted.scheduled_tick()
    assert resumed["errors"] == {}
    assert resumed["roster_action"] == "deleted"
    assert resumed["roster_agent_id"] == live_id
    assert resumed["roster_agent_name"] == "Nova"
    assert {agent["display_name"] for agent in _studio(client, config)["agents"]} == initial_names
    assert store.db.execute(
        "SELECT COUNT(*) FROM resources WHERE kind='agent' AND deleted=0 "
        "AND json_extract(body,'$.demo_ephemeral')=1").fetchone()[0] == 0
    assert store.db.execute(
        "SELECT COUNT(*) FROM resources WHERE kind='agent' AND deleted=0"
    ).fetchone()[0] == 12

    admin_id = store.db.execute(
        "SELECT id FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone()[0]
    orphan_id = uid("run")
    with store.transaction():
        store.save("run", config["project_id"], admin_id, {
            "id": orphan_id, "project_id": config["project_id"],
            "agent_id": "agent_missing_orphan", "status": "completed",
            "created_at": now(), "demo": True, "demo_note": DEMO_NOTE,
            "demo_ephemeral": True, "demo_persona_index": 0,
        }, history=False, index=False)
    clock.value += ROSTER_INTERVAL_SECONDS
    next_tick = restarted.scheduled_tick()
    assert next_tick["errors"] == {}
    assert next_tick["roster_action"] == "added"
    assert store.db.execute("SELECT COUNT(*) FROM resources WHERE id=?",
                            (orphan_id,)).fetchone()[0] == 0


def test_roster_loop_bounds_artifacts_and_leaves_seeded_and_other_projects_alone(seeded):
    app, client, config, _stamp = seeded
    store = app.state.store
    service = app.state.service
    project_id = config["project_id"]
    admin = dict(store.db.execute(
        "SELECT * FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone())

    other_id = uid("project")
    decoy_id = uid("agent")
    with store.transaction():
        store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (other_id, "Other"))
        store.save("agent", other_id, admin["id"], {
            "id": decoy_id, "project_id": other_id, "display_name": "Other Demo",
            "description": "not an example project", "created_at": now(),
            "demo": True, "demo_note": DEMO_NOTE, "demo_ephemeral": True,
        }, history=False, index=False)
    other_before = store.db.execute(
        "SELECT COUNT(*) FROM resources WHERE project=?", (other_id,)).fetchone()[0]
    seeded_rows = store.db.execute(
        "SELECT id, revision, body FROM resources WHERE kind='agent' AND project=? "
        "AND deleted=0", (project_id,)).fetchall()
    seeded_ids = {row["id"] for row in seeded_rows}
    seeded_snapshot = {(row["id"], row["revision"], row["body"]) for row in seeded_rows}
    assert len(seeded_ids) == 12

    for _ in range(6):
        added = step_demo_roster(service)
        assert added["action"] == "added" and added["errors"] == {}
        ws.record_states(service, admin, project_id)
        assert len(_studio(client, config)["agents"]) == 13
        deleted = step_demo_roster(service)
        assert deleted["action"] == "deleted" and deleted["errors"] == {}

    def counts():
        return {
            "runs": store.db.execute(
                "SELECT COUNT(*) FROM resources WHERE kind='run' AND project=? "
                "AND json_extract(body,'$.demo_ephemeral')=1", (project_id,)).fetchone()[0],
            "tombstones": store.db.execute(
                "SELECT COUNT(*) FROM resources WHERE kind='agent' AND project=? "
                "AND deleted=1", (project_id,)).fetchone()[0],
            "resources": store.db.execute(
                "SELECT COUNT(*) FROM resources WHERE project=?", (project_id,)).fetchone()[0],
            "history": store.db.execute(
                "SELECT COUNT(*) FROM agent_state_history WHERE project=?",
                (project_id,)).fetchone()[0],
            "audit": store.db.execute("SELECT COUNT(*) FROM audit").fetchone()[0],
        }

    first = counts()
    assert first["runs"] <= MAX_EPHEMERAL_CYCLES == 2
    assert first["tombstones"] <= MAX_EPHEMERAL_CYCLES
    assert first["audit"] <= MAX_EPHEMERAL_CYCLES
    assert {agent["display_name"] for agent in _studio(client, config)["agents"]} == {
        entry["name"] for entry in ROSTER}

    for _ in range(4):
        assert step_demo_roster(service)["action"] == "added"
        ws.record_states(service, admin, project_id)
        assert step_demo_roster(service)["action"] == "deleted"
    assert counts() == first

    live_rows = store.db.execute(
        "SELECT id, revision, body FROM resources WHERE kind='agent' AND project=? "
        "AND deleted=0", (project_id,)).fetchall()
    assert {row["id"] for row in live_rows} == seeded_ids
    assert {(row["id"], row["revision"], row["body"]) for row in live_rows} == seeded_snapshot
    assert store.db.execute(
        "SELECT COUNT(*) FROM resources WHERE project=?", (other_id,)).fetchone()[0] == other_before
    decoy = store.db.execute("SELECT deleted FROM resources WHERE id=?",
                             (decoy_id,)).fetchone()
    assert decoy["deleted"] == 0


def test_roster_loop_records_errors_per_project_without_raising(seeded, monkeypatch):
    app, client, config, _stamp = seeded
    service = app.state.service
    first = step_demo_roster(service)
    assert first["action"] == "added"

    import hivemind.workfloor_state as workfloor_state

    def boom(*_args, **_kwargs):
        raise RuntimeError("delete unavailable")

    with monkeypatch.context() as patch:
        patch.setattr(workfloor_state, "request_agent_delete", boom)
        report = step_demo_roster(service)
    assert report["action"] == "none"
    assert "delete unavailable" in report["errors"][config["project_id"]]
    assert len(_studio(client, config)["agents"]) == 13

    recovered = step_demo_roster(service)
    assert recovered["errors"] == {}
    assert recovered["action"] == "deleted"
    assert len(_studio(client, config)["agents"]) == 12
