import json
import os
import time

import pytest
from fastapi.testclient import TestClient

from conftest import World
from hivemind.api import create_app
from hivemind.capability_routing import RoutingPolicy
from hivemind.cli import initialize
from hivemind.decision_engine import STRATEGIES, DecisionPolicy, Engine, Limit, Profile, predict


def tamev():
    return Profile(model="Tamkimd/tamev-micro-minilm", directory=os.environ["HIVEMIND_TEST_TAMEV"],
                   revision="c1b95679390911748aad57f634bed70e5f87a084")


@pytest.fixture
def pilot(tmp_path):
    config = json.loads(initialize(tmp_path).read_text())
    profiles = {"laya-local": Profile(port=8000, revision="fixture"), "second": Profile(port=8001, revision="2")}
    if os.getenv("HIVEMIND_TEST_TAMEV"):
        profiles["tamev"] = tamev()
    policy = DecisionPolicy(enabled=True, allow_model_calls=True, timeout_ms=10000,
                            profiles=profiles, strategies={s: Limit(enabled=True, max_mode="automatic")
                                                          for s in STRATEGIES})
    engine = Engine(policy, lambda *args: {"choice": "routine", "confidence": .9})
    app = create_app(tmp_path, workers=False, capability_options={"decision_api": {"engine": engine},
                     "capability_routing": {"policy": RoutingPolicy(enabled=True)}})
    with TestClient(app) as client:
        yield World(app, client, config), engine


def test_decision_settings_and_history(pilot):
    w, engine = pilot
    base = f"projects/{w.project}/"
    settings = base + "decision-settings"
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Build"})
    body = {"strategy": "complexity", "source": {"kind": "task", "id": task["id"], "revision": 1}}
    url = base + "decisions:evaluate"
    w.call("POST", url, body, status=403)
    config = {"profile": "laya-local", "mode": "automatic", "strategies": {"complexity": ""},
              "expected_revision": 0}
    assert w.call("PUT", settings, config)["mode"] == "shadow"
    w.call("PUT", settings, config, status=412)
    w.call("GET", settings, token=w.credential(w.agent()), status=403)
    first = w.call("POST", url, body, key="once")
    assert first["recommendation"] == "routine"
    assert w.call("POST", url, body, key="once") == first
    assert w.call("GET", base + "decisions:events")["events"] == []
    assert len(w.call("GET", base + "decisions:events?after=0")["events"]) == 1
    assert w.call("GET", base + "decisions:metrics")["count"] == 1
    assert w.call("GET", base + "decisions/" + first["id"]) == first
    assert w.call("PUT", settings, dict(config, expected_revision=1, profile="second"))["mode"] == "shadow"
    w.call("PUT", settings, dict(config, expected_revision=2, profile="unknown"), status=409)
    w.call("POST", url, dict(body, source=dict(body["source"], revision=2)), status=412)
    engine.provider = lambda *args: {"choice": "bad"}
    assert w.call("POST", url, body)["status"] == "fallback"


@pytest.mark.parametrize("answer", [{"choice": "unknown"}, {"choice": "a", "confidence": float("nan")},
                                    {"choice": "a", "confidence": True}, {}])
def test_invalid_provider(answer):
    engine = Engine(DecisionPolicy(enabled=True, allow_model_calls=True), lambda *args: answer)
    assert engine.decide(None, "", "", {"a": "a"})["status"] == "fallback"


def test_deadline():
    engine = Engine(DecisionPolicy(enabled=True, allow_model_calls=True, timeout_ms=50), lambda *args: time.sleep(.2))
    assert engine.decide(None, "", "", {"a": "a"})["reason"] == "timeout"


@pytest.mark.skipif(not os.getenv("HIVEMIND_TEST_TAMEV"), reason="Optional local TAMEV weights")
def test_tamev(pilot):
    w, engine = pilot
    engine.provider = predict
    base = f"projects/{w.project}/"
    w.call("PUT", base + "decision-settings", {"profile": "tamev", "expected_revision": 0,
           "mode": "shadow", "strategies": {"agent_routing": ""}})
    for description in ("Android developer", "SQL database administrator"):
        agent = w.call("POST", "agents", {"project_id": w.project, "display_name": description,
                                          "description": description})
        token = w.credential(agent)
        run = w.run(agent, token)
        store = w.app.state.store
        with store.transaction():
            store.save("run", w.project, agent["id"], dict(run, purpose="task_worker"), expected=1)
        w.call("POST", f"agents/{agent['id']}/routing-declaration",
               {"runtime": "factory", "tools": ["read"]}, token=token)
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Debug an Android application crash"})
    result = w.call("POST", base + "decisions:evaluate", {"strategy": "agent_routing",
                    "source": {"kind": "task", "id": task["id"], "revision": 1}})
    assert result["status"] == "recommended", result
    assert result["recommendation"]["agent_id"] != agent["id"], result


def enable(w, strategies, mode="advisory", background=False):
    path = f"projects/{w.project}/decision-settings"
    settings = {"profile": "laya-local", "strategies": dict.fromkeys(strategies, ""),
                "mode": mode, "background": background}
    for revision in (0, 1):
        saved = w.call("PUT", path, dict(settings, expected_revision=revision))
    assert saved["mode"] == mode


def test_background_once_and_source_erasure(pilot):
    w, engine = pilot
    enable(w, ["complexity"], background=True)
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Example private title"})
    runner = w.app.state.decision_runner
    runner.scheduled_tick()
    runner.scheduled_tick()
    base = f"projects/{w.project}/decisions"
    rows = w.call("GET", base)
    assert len(rows) == 1 and task["title"] not in json.dumps(rows)
    store = w.app.state.store
    with store.transaction():
        p = dict(store.db.execute("SELECT * FROM principals WHERE role='admin'").fetchone())
        store.delete(task["id"], p, task["revision"])
    assert not w.call("GET", base)
    assert not w.call("GET", base + ":events?after=0")["events"]
    w.call("GET", base + "/" + rows[0]["id"], status=404)


def test_private_recipient_does_not_send_or_persist(pilot):
    w, engine = pilot
    agent = w.agent()
    enable(w, ["chat"])
    engine.provider = lambda *args: {"choice": "recipient0"}
    base = f"projects/{w.project}/decisions"
    message = {"text": "synthetic-private-draft"}
    assert w.call("POST", base + ":recipient", message)["agent_id"] == agent["id"]
    assert not w.call("GET", base)
    assert not w.app.state.store.db.execute("SELECT 1 FROM resources WHERE body LIKE '%synthetic-private-draft%'").fetchone()
    w.call("POST", base + ":recipient", message, token=w.credential(agent), status=403)


def test_goal_reranking_and_replay(pilot):
    w, engine = pilot
    enable(w, ["agent_routing"], "automatic")
    for name in ("Alpha", "Beta"):
        agent = w.agent(name)
        token = w.credential(agent)
        run = w.run(agent, token)
        store = w.app.state.store
        with store.transaction():
            store.save("run", w.project, agent["id"], dict(run, purpose="task_worker"), expected=1)
        w.call("POST", f"agents/{agent['id']}/routing-declaration",
               {"runtime": "factory", "tools": ["read"]}, token=token)
    calls = []

    def choose(*args):
        calls.append(1)
        return {"choice": "worker1", "confidence": .99}

    engine.provider = choose
    goal = w.call("POST", "goals", {"project_id": w.project, "title": "Check",
                                   "statement": "Run checks", "steps": [{"title": "Check", "key": "check"}]})
    url = f"goals/{goal['id']}:tick"
    result = w.call("POST", url, {}, key="tick")
    rows = w.call("GET", f"projects/{w.project}/decisions")
    assert len(rows) == 1, result
    assert rows[0]["baseline"] != rows[0]["recommendation"]
    assert result["dispatched"][0]["run_id"] == rows[0]["recommendation"]["run_id"]
    assert rows[0]["actual"]["run_id"] == result["dispatched"][0]["run_id"]
    w.call("POST", url, {}, key="tick")
    assert len(calls) == 1


def test_advisory_strategies_and_invalid_pairs(pilot):
    w, engine = pilot
    enable(w, STRATEGIES)
    base = f"projects/{w.project}/decisions:evaluate"
    tasks = [w.call("POST", "tasks", {"project_id": w.project, "title": title}) for title in ("A", "B")]
    refs = [{"kind": "task", "id": t["id"], "revision": 1} for t in tasks]
    engine.provider = lambda profile, state, question, options, timeout: {"choice": next(iter(options))}
    for name in ("complexity", "priority", "handoff", "decomposition", "review", "duplicate", "context"):
        body = {"source": refs[0], "strategy": name}
        if name in ("duplicate", "context"):
            w.call("POST", base, body, status=422)
            body["other"] = refs[1]
        assert w.call("POST", base, body)["recommendation"] == STRATEGIES[name][2].split()[0]
    w.call("POST", base, {"strategy": "retention", "source": refs[0]}, status=422)
    w.call("POST", base, {"strategy": "blocker", "source": refs[0]}, status=409)



def test_memory_review_is_advisory(pilot):
    w, engine = pilot
    enable(w, ["memory_classification", "retention", "conflict"], "automatic")
    refs = []
    for text in ("Use tabs", "Use spaces"):
        post = w.post(text)
        memory = w.call("POST", "memories", {
            "project_id": w.project, "title": "Style", "content": {"media_type": "text/plain", "text": text},
            "scope_kind": "project", "scope_owner_id": w.project,
            "evidence_refs": [{"kind": "board_post", "id": post["id"], "revision": post["revision"]}]})
        refs.append({"kind": "memory", "id": memory["id"], "revision": memory["revision"]})
    base = f"projects/{w.project}/decisions:evaluate"
    prompts = []

    def classify(profile, state, question, choices, timeout):
        prompts.append(state)
        return {"choice": next(iter(choices))}

    engine.provider = classify
    for strategy in ("memory_classification", "retention", "conflict"):
        body = {"strategy": strategy, "source": refs[0]}
        if strategy == "conflict":
            body["other"] = refs[1]
        result = w.call("POST", base, body)
        assert result["mode"] == "advisory"
        assert result["status"] == "recommended"
    assert "Use tabs" in prompts[-1] and "Use spaces" in prompts[-1]
    assert w.app.state.store.raw(refs[0]["id"])["revision"] == refs[0]["revision"]


def test_laya_protocol_and_offline_defaults(monkeypatch):
    from hivemind import decision_engine

    captured = []

    class Connection:
        def __init__(self, host, port, timeout):
            assert host == "127.0.0.1" and port == 8000

        def request(self, method, path, payload, headers):
            assert method == "POST" and path == "/v1/systemone"
            captured.append(json.loads(payload))

        def getresponse(self):
            self.status = 200
            return self

        def read(self, limit):
            return b'{"answers":{"selection":{"choice":"a","confidence":0.95}}}'

        def close(self):
            pass

    monkeypatch.setattr(decision_engine.http.client, "HTTPConnection", Connection)
    profile = Profile(port=8000, revision="fixture")
    assert Engine(DecisionPolicy()).decide(profile, "sample", "choose", {"a": "test"})["reason"] == "disabled"
    assert not captured
    engine = Engine(DecisionPolicy(enabled=True, allow_model_calls=True))
    assert engine.decide(profile, "sample", "choose", {"a": "test"})["choice"] == "a"
    assert captured[0]["questions"]["selection"]["criteria"]["a"] == "test"


def test_turning_off_in_flight_discards_result(pilot):
    w, engine = pilot
    enable(w, ["complexity"])
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Check"})
    base = f"projects/{w.project}/"

    def change_settings(*args):
        w.call("PUT", base + "decision-settings", {"profile": "laya-local", "mode": "off",
                                                    "expected_revision": 2})
        return {"choice": "routine"}

    engine.provider = change_settings
    result = w.call("POST", base + "decisions:evaluate", {"strategy": "complexity",
                    "source": {"kind": "task", "id": task["id"], "revision": 1}})
    assert result["status"] == "stale" and result["recommendation"] is None


def test_sample_config_is_bounded():
    from pathlib import Path

    from hivemind.model_wiring import integration_options

    config = Path(__file__).resolve().parents[1] / "examples" / "decisions.json"
    policy = integration_options(config)["decision_api"]["policy"]
    assert policy.default_profile == "laya-local"
    assert policy.strategies["agent_routing"].max_mode == "shadow"
    assert set(policy.strategies) == set(STRATEGIES)
    with pytest.raises(ValueError):
        DecisionPolicy(profiles={"laya-local": Profile(directory="unknown", revision="invalid")})



def test_settings_off_and_candidate_visibility(world):
    status = world.call("GET", "decision-engine/status")
    assert not status["enabled"] and status["default_profile"] == "laya-local"
    base = f"projects/{world.project}/"
    assert world.call("GET", base + "decision-settings")["mode"] == "off"
    world.call("POST", base + "decision-settings:test", {"profile": "laya-local"}, status=403)
    world.call("GET", base + "decisions", token=world.credential(role="observer"), status=403)


def test_invalid_distribution_does_not_rank():
    engine = Engine(DecisionPolicy(enabled=True, allow_model_calls=True),
                    lambda *args: {"choice": "a", "scores": {"a": .1, "abstain": .9}})
    assert engine.decide(None, "data", "choose", {"a": "task"})["status"] == "fallback"


def test_metrics_and_events_do_not_replay(pilot):
    w, engine = pilot
    enable(w, ["complexity"])
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Example"})
    base = f"projects/{w.project}/decisions"
    body = {"strategy": "complexity", "source": {"kind": "task", "id": task["id"], "revision": 1}}
    first = w.call("POST", base + ":evaluate", body)
    second = w.call("POST", base + ":evaluate", body)
    assert w.call("GET", base + "?limit=1")[0]["id"] == second["id"]
    assert w.call("GET", base + "?before=" + str(second["ingestion_seq"])) == [first]
    feed = w.call("GET", base + ":events?after=" + str(first["ingestion_seq"]))
    assert [entry["decision_id"] for entry in feed["events"]] == [second["id"]]
    assert not w.call("GET", base + ":events?after=" + str(feed["cursor"]))["events"]
    assert w.call("GET", base + ":metrics")["observed_assignments"] == 0



def test_restore_without_provider_preserves_history_and_allows_off(pilot, tmp_path):
    import sqlite3
    from contextlib import closing

    w, engine = pilot
    enable(w, ["complexity"])
    base = f"projects/{w.project}/"
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Backup example"})
    body = {"strategy": "complexity", "source": {"kind": "task", "id": task["id"], "revision": 1}}
    result = w.call("POST", base + "decisions:evaluate", body)
    dest = tmp_path / "restored"
    dest.mkdir()
    with closing(sqlite3.connect(dest / "canonical.sqlite")) as backup:
        w.app.state.store.db.backup(backup)
    restored = create_app(dest, workers=False)
    with TestClient(restored) as client:
        other = World(restored, client, {"project_id": w.project, "token": w.owner})
        assert not other.call("GET", "decision-engine/status")["enabled"]
        assert other.call("GET", base + "decisions")[0]["id"] == result["id"]
        prefs = other.call("GET", base + "decision-settings")
        assert prefs["profile"] == "laya-local"
        other.call("POST", base + "decisions:evaluate", body, status=403)
        off = other.call("PUT", base + "decision-settings", {"profile": prefs["profile"],
                         "mode": "off", "expected_revision": prefs["revision"]})
        assert off["mode"] == "off"

