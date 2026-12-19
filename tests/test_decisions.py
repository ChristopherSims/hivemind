import json
import os
import time

import pytest
from fastapi.testclient import TestClient

from conftest import World
from hivemind import decision_api
from hivemind.api import create_app
from hivemind.blocked_tasks import BlockedTasksPolicy
from hivemind.capability_routing import RoutingPolicy
from hivemind.cli import initialize
from hivemind.decision_engine import (LAYA_MODEL, STRATEGIES, DecisionPolicy, Engine, Limit, Profile,
                                      load_laya, normalize_laya, predict)
from hivemind.goal_orchestration import GoalRunner, GoalSchedule, GoalTick
from hivemind.storage import canonical, digest, uid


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
    app = create_app(tmp_path, workers=False, capability_options={
        "decision_api": {"engine": engine},
        "capability_routing": {"policy": RoutingPolicy(enabled=True)},
        "blocked_tasks": {"policy": BlockedTasksPolicy(explain_enabled=True)}})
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
            return (b'{"model":"laya-rl-agent","answers":{"selection":{"type":"choice","choice":"a",'
                    b'"probabilities":{"a":0.93,"abstain":0.07},"confidence":0.5,"answer_confidence":0.93,'
                    b'"x_jev_confidence":0.82}},"routing":{"model":"english"}}')

        def close(self):
            pass

    monkeypatch.setattr(decision_engine.http.client, "HTTPConnection", Connection)
    profile = Profile(port=8000, revision="fixture")
    assert Engine(DecisionPolicy()).decide(profile, "sample", "choose", {"a": "test"})["reason"] == "disabled"
    assert not captured
    engine = Engine(DecisionPolicy(enabled=True, allow_model_calls=True))
    result = engine.decide(profile, "sample", "choose", {"a": "test"})
    assert result["choice"] == "a" and result["confidence"] == 0.82
    assert result["scores"] == {"a": 0.93, "abstain": 0.07}
    assert result["margin"] == pytest.approx(0.86)
    assert captured[0]["questions"]["selection"]["criteria"]["a"] == "test"
    assert captured[0]["questions"]["selection"]["criteria"]["abstain"] == "Insufficient evidence"


def test_laya_answer_normalization_and_confidence_fallback():
    mapped = normalize_laya({"choice": "a", "probabilities": {"a": 0.75, "abstain": 0.25},
                             "x_jev_confidence": 0.8123, "answer_confidence": 0.75,
                             "confidence": 0.4})
    assert mapped == {"choice": "a", "confidence": 0.8123,
                      "scores": {"a": 0.75, "abstain": 0.25}}
    # Probabilities are renormalized to sum to one before the engine sees them.
    scaled = normalize_laya({"choice": "a", "probabilities": {"a": 3.0, "abstain": 1.0},
                             "x_jev_confidence": 0.6})
    assert scaled["scores"] == {"a": 0.75, "abstain": 0.25}
    # Without x_jev_confidence, the Jev formula (when laya is installed) or answer_confidence is used.
    fallback = normalize_laya({"choice": "a", "probabilities": {"a": 0.75, "abstain": 0.25},
                               "answer_confidence": 0.75, "confidence": 0.4})
    assert 0 <= fallback["confidence"] <= 1 and fallback["confidence"] != 0.4
    assert normalize_laya({"choice": "a", "confidence": 0.6}) == {"choice": "a", "confidence": 0.6}
    with pytest.raises(ValueError):
        normalize_laya({"choice": "a", "probabilities": {"a": -1}})
    with pytest.raises(ValueError):
        normalize_laya({"choice": "a", "probabilities": {"a": 0, "abstain": 0}})
    with pytest.raises(ValueError):
        normalize_laya({"choice": 7})


def test_laya_separate_confidence_and_scores_produce_margin():
    engine = Engine(DecisionPolicy(enabled=True, allow_model_calls=True),
                    lambda *args: {"choice": "a", "confidence": 0.8,
                                   "scores": {"a": 0.6, "b": 0.3, "abstain": 0.1}})
    result = engine.decide(None, "", "", {"a": "a", "b": "b"})
    assert result["status"] == "recommended" and result["confidence"] == 0.8
    assert result["margin"] == pytest.approx(0.3)
    assert result["scores"] == {"a": 0.6, "b": 0.3, "abstain": 0.1}


def test_embedded_laya_profile_validation():
    revision = "ed6524f5ce8961e6b8dbd25004fa9b8ac8e80ec5"
    policy = DecisionPolicy(default_profile="laya-embedded", profiles={
        "laya-embedded": Profile(model=LAYA_MODEL, directory="checkout", revision=revision)})
    assert policy.profiles["laya-embedded"].directory == "checkout"
    for profile in (Profile(model=LAYA_MODEL, directory="checkout", revision=revision, port=8000),
                    Profile(model=LAYA_MODEL, directory="checkout", revision="short"),
                    Profile(model="other/model", directory="checkout", revision=revision)):
        with pytest.raises(ValueError):
            DecisionPolicy(default_profile="laya-embedded", profiles={"laya-embedded": profile})


@pytest.mark.skipif(not os.getenv("HIVEMIND_TEST_LAYA"), reason="Optional local Laya checkout")
def test_embedded_laya(tmp_path):
    directory = os.environ["HIVEMIND_TEST_LAYA"]
    import subprocess

    revision = subprocess.run(["git", "-C", directory, "rev-parse", "HEAD"],
                              capture_output=True, text=True, check=True).stdout.strip()
    profile = Profile(model=LAYA_MODEL, directory=directory, revision=revision)
    policy = DecisionPolicy(enabled=True, allow_model_calls=True, timeout_ms=10000,
                            default_profile="laya-embedded", profiles={"laya-embedded": profile})
    load_laya(directory)
    engine = Engine(policy)
    result = engine.decide(profile, "A red apple", "What color is the apple?", {"red": "red", "blue": "blue"})
    assert result["status"] == "recommended", result
    assert result["choice"] == "red"
    assert set(result["scores"]) == {"red", "blue", "abstain"}
    assert result["margin"] == pytest.approx(result["scores"]["red"] - max(
        value for key, value in result["scores"].items() if key != "red"))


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


class FakeClock:
    """Deterministic decision_api clock; monotonic stays real for latency math."""

    def __init__(self, value=None):
        self.value = time.time() if value is None else value

    def time(self):
        return self.value

    def monotonic(self):
        return time.monotonic()


def admin_principal(w):
    store = w.app.state.store
    return dict(store.db.execute("SELECT * FROM principals WHERE role='admin'").fetchone())


def routing_agents(w, names=("Alpha", "Beta")):
    agents = []
    for name in names:
        agent = w.agent(name)
        token = w.credential(agent)
        run = w.run(agent, token)
        store = w.app.state.store
        with store.transaction():
            store.save("run", w.project, agent["id"], dict(run, purpose="task_worker"), expected=1)
        w.call("POST", f"agents/{agent['id']}/routing-declaration",
               {"runtime": "factory", "tools": ["read"]}, token=token)
        agents.append((agent, token, run))
    return agents


def reconfigure(w, strategies, mode="automatic", background=False):
    path = f"projects/{w.project}/decision-settings"
    settings = {"profile": "laya-local", "strategies": dict.fromkeys(strategies, ""),
                "mode": mode, "background": background}
    current = w.call("GET", path)["revision"]
    first = w.call("PUT", path, dict(settings, expected_revision=current))
    saved = w.call("PUT", path, dict(settings, expected_revision=first["revision"]))
    assert saved["mode"] == mode
    return saved


def scheduled_goal(w, engine):
    enable(w, ["agent_routing"], "automatic")
    routing_agents(w)
    calls = []

    def choose(*args):
        calls.append(1)
        return {"choice": "worker1", "confidence": .99}

    engine.provider = choose
    goal = w.call("POST", "goals", {"project_id": w.project, "title": "Scheduled",
                                    "statement": "Run checks", "steps": [{"title": "Check", "key": "check"}]})
    return goal, calls


def runner_for(w):
    owner = admin_principal(w)
    return GoalRunner(w.app.state.service, w.app.state.goal_orchestration, GoalSchedule(
        enabled=True, operator_principal_id=owner["id"], project_ids=[w.project],
        interval_seconds=1))


def test_scheduled_goal_preselection_reuses_bucket_and_bounds_provider(pilot, monkeypatch):
    w, engine = pilot
    goal, calls = scheduled_goal(w, engine)
    monkeypatch.setattr(w.app.state.goal_orchestration, "tick", lambda *args, **kwargs: None)
    clock = FakeClock()
    monkeypatch.setattr(decision_api, "time", clock)
    runner = runner_for(w)
    runner.scheduled_tick()
    assert len(calls) == 1
    runner.last = None
    runner.scheduled_tick()
    assert len(calls) == 1
    assert len(w.call("GET", f"projects/{w.project}/decisions")) == 1
    # A new 30 second bucket allows one new evaluation for the unchanged goal.
    clock.value += 30
    runner.last = None
    runner.scheduled_tick()
    assert len(calls) == 2
    assert len(w.call("GET", f"projects/{w.project}/decisions")) == 2


def test_prepare_goal_gates_hold_stale_epoch_and_wrong_coordinator(pilot):
    w, engine = pilot
    goal, calls = scheduled_goal(w, engine)
    view = w.call("GET", f"goals/{goal['id']}")
    epoch = view["goal"]["epoch"]
    decisions = w.app.state.service.decisions
    owner = admin_principal(w)
    decisions.prepare_goal(owner, goal["id"], GoalTick(expected_epoch=epoch + 3), "gate-stale-epoch")
    assert calls == []
    decisions.prepare_goal(owner, goal["id"], GoalTick(coordinator_epoch=99), "gate-wrong-coordinator")
    assert calls == []
    store = w.app.state.store
    with store.transaction():
        row = store.raw(goal["id"], "goal")
        body = json.loads(row["body"])
        body["hold"] = {"reason": "test_hold"}
        store.save("goal", w.project, row["owner"], body, expected=row["revision"])
    decisions.prepare_goal(owner, goal["id"], GoalTick(), "gate-held")
    assert calls == []
    runner = runner_for(w)
    runner.scheduled_tick()
    assert calls == []


def test_preselection_failures_never_fail_the_tick(pilot, monkeypatch):
    w, engine = pilot
    goal, calls = scheduled_goal(w, engine)
    decisions = w.app.state.service.decisions

    def explode(*args, **kwargs):
        raise RuntimeError("preselection exploded")

    monkeypatch.setattr(decisions, "prepare_goal", explode)
    runner = runner_for(w)
    runner.scheduled_tick()
    view = w.call("GET", f"goals/{goal['id']}")
    task = view["tasks"][0]
    assert task.get("execution") or task["status"] == "in_progress"
    assert calls == []
    result = w.call("POST", f"goals/{goal['id']}:tick", {}, key="tick-after-failure")
    assert result["goal"]["id"] == goal["id"]


def test_scheduled_preselection_bounds_wait_and_respects_dispatch(pilot, monkeypatch):
    w, engine = pilot
    goal, calls = scheduled_goal(w, engine)
    ticked = []
    monkeypatch.setattr(w.app.state.goal_orchestration, "tick", lambda *args, **kwargs: ticked.append(1))
    clock = FakeClock()
    monkeypatch.setattr(decision_api, "time", clock)
    runner = runner_for(w)
    runner.config.dispatch = False
    runner.scheduled_tick()
    assert calls == [] and len(ticked) == 1
    runner.config.dispatch = True
    runner.last = None
    decisions = w.app.state.service.decisions
    engine.policy.timeout_ms = 100
    monkeypatch.setattr(decisions, "prepare_goal", lambda *args, **kwargs: time.sleep(1.5))
    started = time.monotonic()
    runner.scheduled_tick()
    assert time.monotonic() - started < 1.2
    assert len(ticked) == 2
    assert calls == []


def test_memory_snapshot_includes_scope_and_time_fields(pilot):
    w, engine = pilot
    enable(w, ["conflict", "duplicate"], "advisory")
    refs = []
    for text in ("Use tabs", "Use spaces"):
        post = w.post(text)
        memory = w.call("POST", "memories", {
            "project_id": w.project, "title": "Style",
            "content": {"media_type": "text/plain", "text": text},
            "scope_kind": "project", "scope_owner_id": w.project,
            "validity": {"valid_from": "2020-01-01T00:00:00Z", "valid_until": "2999-01-01T00:00:00Z"},
            "evidence_refs": [{"kind": "board_post", "id": post["id"], "revision": post["revision"]}]})
        refs.append({"kind": "memory", "id": memory["id"], "revision": memory["revision"]})
    base = f"projects/{w.project}/decisions:evaluate"
    captured = []

    def capture(profile, state, question, choices, timeout):
        captured.append(json.loads(state))
        return {"choice": next(iter(choices))}

    engine.provider = capture
    for strategy in ("conflict", "duplicate"):
        body = {"strategy": strategy, "source": refs[0], "other": refs[1]}
        assert w.call("POST", base, body)["status"] == "recommended"
        documents = captured[-1]
        assert len(documents) == 2
        for document in documents:
            assert document["scope_kind"] == "project"
            assert document["scope_owner_id"] == w.project
            assert document["created_at"] and document["updated_at"]
            assert document["valid_from"] == "2020-01-01T00:00:00Z"
            assert document["valid_until"] == "2999-01-01T00:00:00Z"
            for key in ("scope_kind", "scope_owner_id", "created_at", "updated_at",
                        "valid_from", "valid_until"):
                assert len(document[key]) <= 64


def test_priority_snapshot_includes_priority_dependencies_and_blockers(pilot):
    w, engine = pilot
    enable(w, ["priority"], "advisory")
    plan = w.call("POST", "task-plans", {"project_id": w.project, "title": "Ordered", "tasks": [
        {"key": "first", "title": "First"},
        {"key": "second", "title": "Second", "depends_on": ["first"], "priority": 7}]})
    target = {task["plan_key"]: task for task in plan["tasks"]}["second"]
    captured = []

    def capture(profile, state, question, choices, timeout):
        captured.append(json.loads(state))
        return {"choice": next(iter(choices))}

    engine.provider = capture
    result = w.call("POST", f"projects/{w.project}/decisions:evaluate", {
        "strategy": "priority", "source": {"kind": "task", "id": target["id"], "revision": target["revision"]}})
    assert result["status"] == "recommended"
    document = captured[0][0]
    assert document["priority"] == 7
    assert document["dependency_count"] == 1
    assert "dependency_incomplete" in document["blocker_codes"]
    assert document["blocker_count"] >= 1


def test_blocker_strategy_classifies_recorded_blocker(pilot):
    w, engine = pilot
    enable(w, ["blocker"], "advisory")
    plan = w.call("POST", "task-plans", {"project_id": w.project, "title": "Blocked plan", "tasks": [
        {"key": "upstream", "title": "Upstream"},
        {"key": "downstream", "title": "Downstream", "depends_on": ["upstream"]}]})
    target = {task["plan_key"]: task for task in plan["tasks"]}["downstream"]
    captured = []

    def classify(profile, state, question, choices, timeout):
        captured.append(json.loads(state)[0])
        # Choose a label that is not the first option, driven by the captured blocker facts.
        return {"choice": "clarification" if "dependency_incomplete" in captured[-1].get("blockers", [])
                else next(iter(choices))}

    engine.provider = classify
    result = w.call("POST", f"projects/{w.project}/decisions:evaluate", {
        "strategy": "blocker", "source": {"kind": "task", "id": target["id"], "revision": target["revision"]}})
    assert result["status"] == "recommended"
    assert result["recommendation"] == "clarification"
    assert captured[0]["blockers"] == ["dependency_incomplete"]


def test_decision_settings_effective_and_invalid_strategy(pilot):
    w, engine = pilot
    path = f"projects/{w.project}/decision-settings"
    rejected = w.call("PUT", path, {"profile": "laya-local", "mode": "off",
                                    "strategies": {"bogus_strategy": ""}, "expected_revision": 0}, status=422)
    assert rejected["error"]["code"] == "invalid_strategy"
    assert w.call("GET", path)["revision"] == 0
    assert w.call("GET", path)["effective"] == {"mode": "off", "strategies": {}}
    saved = reconfigure(w, ["agent_routing", "complexity", "memory_classification"], "automatic")
    assert saved["effective"]["mode"] == "automatic"
    assert saved["effective"]["strategies"]["agent_routing"] == {
        "mode": "automatic", "max_mode": "automatic", "min_confidence": 0.85,
        "min_margin": 0.0, "available": True}
    # Non-routing strategies are capped at advisory by resolve() and by the reported ceiling.
    assert saved["effective"]["strategies"]["complexity"]["mode"] == "advisory"
    assert saved["effective"]["strategies"]["complexity"]["max_mode"] == "advisory"
    memory = saved["effective"]["strategies"]["memory_classification"]
    assert memory["available"] is True and memory["mode"] == "advisory"
    assert memory["max_mode"] == "advisory"
    assert w.call("GET", path)["effective"] == saved["effective"]


def test_effective_mode_clamps_reported_max_mode_and_reports_off_unavailable(pilot):
    w, engine = pilot
    path = f"projects/{w.project}/decision-settings"
    saved = reconfigure(w, ["complexity", "agent_routing"], "automatic")
    assert saved["effective"]["strategies"]["complexity"]["max_mode"] == "advisory"
    assert saved["effective"]["strategies"]["agent_routing"]["max_mode"] == "automatic"
    # A changed trusted policy digest clamps the reported ceiling to shadow until settings are re-saved.
    engine.policy.strategies["agent_routing"] = Limit(enabled=True, max_mode="automatic",
                                                      min_confidence=0.5)
    stale = w.call("GET", path)
    assert stale["effective"]["strategies"]["agent_routing"]["max_mode"] == "shadow"
    assert stale["effective"]["mode"] == "shadow"
    # Off mode reports every selected strategy unavailable with no effective mode.
    off = w.call("PUT", path, {"profile": "laya-local", "mode": "off",
                              "strategies": saved["strategies"], "expected_revision": stale["revision"]})
    assert off["effective"]["mode"] == "off"
    assert off["effective"]["strategies"]["complexity"] == {
        "mode": None, "max_mode": "advisory", "min_confidence": 0.85,
        "min_margin": 0.0, "available": False}


def test_effective_mode_reports_policy_ceiling_and_ignores_unavailable_strategies(pilot):
    w, engine = pilot
    path = f"projects/{w.project}/decision-settings"
    enable(w, ["agent_routing", "complexity"], "automatic")
    engine.policy.strategies["complexity"] = Limit(enabled=True, max_mode="shadow",
                                                  min_confidence=0.7, min_margin=0.2)
    saved = reconfigure(w, ["agent_routing", "complexity"], "automatic")
    assert saved["effective"]["strategies"]["complexity"] == {
        "mode": "shadow", "max_mode": "shadow", "min_confidence": 0.7,
        "min_margin": 0.2, "available": True}
    assert saved["effective"]["strategies"]["agent_routing"]["mode"] == "automatic"
    assert saved["effective"]["mode"] == "automatic"
    # A selected strategy the policy no longer enables is reported unavailable and ignored.
    engine.policy.strategies["complexity"] = Limit(enabled=False)
    store = w.app.state.store
    row = store.raw(w.call("GET", path)["id"], "decision_settings")
    with store.transaction():
        body = json.loads(row["body"])
        body["policy_digest"] = digest(engine.policy.model_dump())
        store.save("decision_settings", w.project, row["owner"], body, expected=row["revision"], index=False)
    current = w.call("GET", path)
    assert current["effective"]["strategies"]["complexity"] == {
        "mode": None, "max_mode": "shadow", "min_confidence": 0.85,
        "min_margin": 0.0, "available": False}
    assert current["effective"]["strategies"]["agent_routing"]["mode"] == "automatic"
    assert current["effective"]["mode"] == "automatic"
    engine.policy.strategies["agent_routing"] = Limit(enabled=False)
    row = store.raw(current["id"], "decision_settings")
    with store.transaction():
        body = json.loads(row["body"])
        body["policy_digest"] = digest(engine.policy.model_dump())
        store.save("decision_settings", w.project, row["owner"], body, expected=row["revision"], index=False)
    assert w.call("GET", path)["effective"]["mode"] == "off"


def test_automatic_mode_abstains_below_confidence_and_margin(pilot):
    w, engine = pilot
    url = f"projects/{w.project}/decisions:evaluate"
    enable(w, ["agent_routing"], "automatic")
    routing_agents(w)
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Abstain"})
    body = {"strategy": "agent_routing", "source": {"kind": "task", "id": task["id"], "revision": 1}}
    engine.provider = lambda *args: {"choice": "worker0", "confidence": .5}
    first = w.call("POST", url, body)
    assert first["mode"] == "automatic"
    assert first["status"] == "abstained" and first["reason"] == "low_confidence"
    assert first["recommendation"] is None
    engine.policy.strategies["agent_routing"] = Limit(enabled=True, max_mode="automatic", min_margin=0.9)
    reconfigure(w, ["agent_routing"], "automatic")
    engine.provider = lambda *args: {
        "choice": "worker0", "confidence": .9, "scores": {
            "worker0": .9, "worker1": .1, "abstain": .0}}
    second = w.call("POST", url, body)
    assert second["status"] == "abstained" and second["reason"] == "insufficient_margin"
    assert second["recommendation"] is None


def test_order_prefers_fresh_automatic_recommendation_over_newer_advisory(pilot):
    w, engine = pilot
    enable(w, ["agent_routing"], "automatic")
    routing_agents(w)
    engine.provider = lambda *args: {"choice": "worker1", "confidence": .99}
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Routed"})
    source = {"kind": "task", "id": task["id"], "revision": 1}
    first = w.call("POST", f"projects/{w.project}/decisions:evaluate",
                   {"strategy": "agent_routing", "source": source})
    assert first["status"] == "recommended"
    decisions = w.app.state.service.decisions
    router = w.app.state.service.capability_routing
    owner = admin_principal(w)
    ranked = router.choose(owner, task)["eligible"]
    recommended = first["recommendation"]["run_id"]
    assert ranked[0]["run_id"] != recommended
    assert decisions.order(owner, task, ranked)[0]["run_id"] == recommended
    store = w.app.state.store
    with store.transaction():
        store.save("decision_evaluation", w.project, owner["id"], {
            "id": uid("decision_evaluation"), "project_id": w.project, "strategy": "agent_routing",
            "source": source, "mode": "advisory", "status": "recommended",
            "snapshot": "not-the-current-snapshot", "timestamp": time.time(),
            "recommendation": {"agent_id": ranked[0]["agent_id"], "run_id": ranked[0]["run_id"]},
        }, index=False)
    assert decisions.order(owner, task, ranked)[0]["run_id"] == recommended


def test_order_ignores_stale_and_changed_snapshot_rows(pilot, monkeypatch):
    w, engine = pilot
    enable(w, ["agent_routing"], "automatic")
    routing_agents(w)
    engine.provider = lambda *args: {"choice": "worker1", "confidence": .99}
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Routed"})
    first = w.call("POST", f"projects/{w.project}/decisions:evaluate", {
        "strategy": "agent_routing", "source": {"kind": "task", "id": task["id"], "revision": 1}})
    decisions = w.app.state.service.decisions
    router = w.app.state.service.capability_routing
    owner = admin_principal(w)
    ranked = router.choose(owner, task)["eligible"]
    recommended = first["recommendation"]["run_id"]
    clock = FakeClock()
    monkeypatch.setattr(decision_api, "time", clock)
    assert decisions.order(owner, task, ranked)[0]["run_id"] == recommended
    clock.value += 31
    assert decisions.order(owner, task, ranked) == ranked
    clock.value -= 31
    assert decisions.order(owner, task, ranked)[0]["run_id"] == recommended
    store = w.app.state.store
    with store.transaction():
        row = store.raw(task["id"], "task")
        changed = json.loads(row["body"])
        changed["title"] = "Changed title"
        store.save("task", w.project, row["owner"], changed, expected=row["revision"])
    assert decisions.order(owner, task, ranked) == ranked


def test_cross_project_principals_cannot_read_decisions(pilot):
    w, engine = pilot
    enable(w, ["complexity"], "advisory")
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Private"})
    result = w.call("POST", f"projects/{w.project}/decisions:evaluate", {
        "strategy": "complexity", "source": {"kind": "task", "id": task["id"], "revision": 1}})
    store = w.app.state.store
    other = uid("project")
    with store.transaction():
        store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (other, "Other"))
    for token in (w.credential(role="observer", project=other), w.credential(role="agent", project=other)):
        w.call("GET", f"projects/{w.project}/decisions", token=token, status=404)
        w.call("GET", f"projects/{w.project}/decisions/{result['id']}", token=token, status=404)
        w.call("GET", f"projects/{w.project}/decisions:events?after=0", token=token, status=404)
        w.call("GET", f"projects/{other}/decisions", token=token, status=403)
        w.call("GET", f"projects/{other}/decisions/{result['id']}", token=token, status=403)
    other_admin = w.credential(role="admin", project=other)
    assert w.call("GET", f"projects/{other}/decisions", token=other_admin) == []
    assert w.call("GET", f"projects/{other}/decisions:events?after=0", token=other_admin)["events"] == []
    w.call("GET", f"projects/{other}/decisions/{result['id']}", token=other_admin, status=404)


def test_pending_and_expired_evaluation_reservations_conflict(pilot):
    w, engine = pilot
    enable(w, ["complexity"], "advisory")
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Reserve"})
    source = {"kind": "task", "id": task["id"], "revision": 1}
    body = {"strategy": "complexity", "source": source}
    url = f"projects/{w.project}/decisions:evaluate"
    owner = admin_principal(w)
    store = w.app.state.store
    for key, reserved_at, code in (("pending-key", time.time(), "decision_pending"),
                                   ("expired-key", time.time() - 30, "decision_expired")):
        with store.transaction():
            store.db.execute("INSERT INTO commands VALUES(?,?,?,?,?)", (
                owner["id"], "decision-reserve:" + w.project, key, digest(body),
                canonical({"ticket": "evaluation_missing_" + key, "reserved_at": reserved_at})))
        failed = w.call("POST", url, body, key=key, status=409)
        assert failed["error"]["code"] == code


def test_revoked_destination_hides_evaluation(pilot):
    w, engine = pilot
    enable(w, ["agent_routing"], "automatic")
    routing_agents(w)
    engine.provider = lambda *args: {"choice": "worker1", "confidence": .99}
    task = w.call("POST", "tasks", {"project_id": w.project, "title": "Routed"})
    base = f"projects/{w.project}/decisions"
    result = w.call("POST", base + ":evaluate", {
        "strategy": "agent_routing", "source": {"kind": "task", "id": task["id"], "revision": 1}})
    assert result["recommendation"]["run_id"]
    assert w.call("GET", base) == [result]
    store = w.app.state.store
    run_id = result["recommendation"]["run_id"]
    with store.transaction():
        row = store.raw(run_id, "run")
        store.delete(run_id, admin_principal(w), row["revision"])
    assert w.call("GET", base) == []
    w.call("GET", base + "/" + result["id"], status=404)
    assert w.call("GET", base + ":events?after=0")["events"] == []


def test_engine_busy_and_provider_failure_fall_back():
    policy = DecisionPolicy(enabled=True, allow_model_calls=True)
    engine = Engine(policy, lambda *args: {"choice": "a"})
    assert engine.slots.acquire(False) and engine.slots.acquire(False)
    try:
        assert engine.decide(None, "data", "choose", {"a": "task"}) == {
            "status": "fallback", "reason": "busy"}
    finally:
        engine.slots.release()
        engine.slots.release()

    def failing(*args):
        raise RuntimeError("provider unavailable")

    broken = Engine(policy, failing)
    assert broken.decide(None, "data", "choose", {"a": "task"}) == {
        "status": "fallback", "reason": "invalid_or_unavailable"}


def test_event_feed_pages_bursts_without_skipping(pilot):
    w, engine = pilot
    enable(w, ["complexity"], "advisory")
    base = f"projects/{w.project}/decisions:events"
    seeded = w.call("GET", base)
    assert seeded["events"] == [] and seeded["cursor"] == 0
    tasks = [w.call("POST", "tasks", {"project_id": w.project, "title": title})
             for title in ("One", "Two", "Three")]
    for task in tasks:
        w.call("POST", f"projects/{w.project}/decisions:evaluate", {
            "strategy": "complexity", "source": {"kind": "task", "id": task["id"], "revision": 1}})
    first = w.call("GET", base + "?after=0&limit=2")
    assert len(first["events"]) == 2
    second = w.call("GET", base + "?after=" + str(first["cursor"]) + "&limit=2")
    assert len(second["events"]) == 1
    assert second["cursor"] > first["cursor"]
    third = w.call("GET", base + "?after=" + str(second["cursor"]) + "&limit=2")
    assert third == {"cursor": second["cursor"], "events": []}
    seeded_after = w.call("GET", base)
    assert seeded_after["events"] == [] and seeded_after["cursor"] == second["cursor"]


def test_runtime_hint_requires_matching_profile_runtime_tools_and_project(pilot):
    from types import SimpleNamespace
    w, engine = pilot
    engine.policy.reasoning_profiles = {"routine": "reasoner"}
    enable(w, ["complexity"], "advisory")
    engine.provider = lambda *args: {"choice": "routine", "confidence": .9}
    profile = SimpleNamespace(project_id=w.project, allow_model_calls=True, runtime="factory",
                              model="demo-model", permissions=SimpleNamespace(allowed_tools={"read"}))
    provisioner = SimpleNamespace(policy=SimpleNamespace(enabled=True), profiles={"reasoner": profile})
    w.app.state.worker_provisioner = provisioner
    url = f"projects/{w.project}/decisions:evaluate"

    def evaluate(task):
        return w.call("POST", url, {"strategy": "complexity", "source": {
            "kind": "task", "id": task["id"], "revision": task["revision"]}})

    matching = w.call("POST", "tasks", {"project_id": w.project, "title": "Matching", "routing": {
        "required_runtime": "factory", "required_tools": ["read"]}})
    assert evaluate(matching)["reasoning"] == {
        "profile": "reasoner", "runtime": "factory", "model": "demo-model"}
    wrong_runtime = w.call("POST", "tasks", {"project_id": w.project, "title": "Wrong runtime", "routing": {
        "required_runtime": "codex"}})
    assert "reasoning" not in evaluate(wrong_runtime)
    wrong_tools = w.call("POST", "tasks", {"project_id": w.project, "title": "Wrong tools", "routing": {
        "required_tools": ["shell"]}})
    assert "reasoning" not in evaluate(wrong_tools)
    plain = w.call("POST", "tasks", {"project_id": w.project, "title": "Plain task"})
    profile.project_id = "other_project"
    assert "reasoning" not in evaluate(plain)
    profile.project_id = w.project
    provisioner.policy.enabled = False
    assert "reasoning" not in evaluate(plain)


@pytest.mark.parametrize("section", [
    {"decision_engine": "not-an-object"},
    {"decision_engine": {"profiles": {"laya-local": {"port": 80, "revision": "fixture"}}}},
    {"decision_engine": {"profiles": {"laya-local": {"revision": "fixture"}}}},
    {"decision_engine": {"profiles": {"laya-local": {"port": 8000, "revision": "fixture",
                                                     "strategies": ["unknown_strategy"]}}}},
])
def test_decision_engine_configuration_rejects_invalid_sections(tmp_path, section):
    from hivemind.model_wiring import integration_options
    filename = tmp_path / "invalid.json"
    filename.write_text(json.dumps(section))
    with pytest.raises(ValueError) as failure:
        integration_options(filename)
    assert failure.value.args == ("Invalid decision engine configuration",)

