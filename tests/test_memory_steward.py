"""Memory steward: advisory duplicate clusters and dispute-review notifications."""
import json
import time

import pytest

from hivemind import memory_steward as ms
from hivemind.storage import Problem, uid
from tests.capability_harness import install_capability, row_count


def verified_memory(world, title, text, **extra):
    post = world.post(text)
    memory = world.call("POST", "memories", {
        "project_id": world.project, "title": title,
        "content": {"media_type": "text/plain", "text": text},
        "scope_kind": "project", "scope_owner_id": world.project,
        "evidence_refs": [{"kind": "board_post", "id": post["id"], "revision": post["revision"]}],
        **extra})
    return world.call("POST", f"memories/{memory['id']}:review",
                      {"expected_revision": memory["revision"], "decision": "verify",
                       "reason": "Verified for steward test"})


def proposed_memory(world, title, text, **extra):
    post = world.post(text)
    return world.call("POST", "memories", {
        "project_id": world.project, "title": title,
        "content": {"media_type": "text/plain", "text": text},
        "scope_kind": "project", "scope_owner_id": world.project,
        "evidence_refs": [{"kind": "board_post", "id": post["id"], "revision": post["revision"]}],
        **extra})


def admin_principal(world):
    row = world.app.state.store.db.execute(
        "SELECT * FROM principals WHERE role='admin' ORDER BY id LIMIT 1").fetchone()
    assert row is not None
    return dict(row)


def suggestions(world, query="", token=None, status=200):
    return world.call("GET", f"projects/{world.project}/memory-steward:suggestions{query}",
                      token=token, status=status)


def notices(world, agent, token):
    return world.call("GET", f"agents/{agent['id']}/notifications?project_id={world.project}",
                      token=token)


def enabled(world):
    install_capability(world, ms, policy=ms.MemoryStewardPolicy(enabled=True))
    return world


def dispute_setup(world):
    left = verified_memory(world, "Value one", "Value one")
    right = verified_memory(world, "Value two", "Value two")
    agent = world.agent("Reporter")
    token = world.credential(agent)
    proof = world.post("These claims contradict each other", token)
    dispute = world.call("POST", "memory-disputes", {
        "project_id": world.project, "left_memory_id": left["id"], "right_memory_id": right["id"],
        "left_revision": left["revision"], "right_revision": right["revision"],
        "reason": "Contradiction",
        "evidence_refs": [{"kind": "board_post", "id": proof["id"], "revision": proof["revision"]}]},
        token)
    return left, right, agent, token, dispute


# --- policy and registration -------------------------------------------------


def test_policy_and_integration_config_are_strict(tmp_path):
    from hivemind import capabilities
    from hivemind.model_wiring import integration_options
    assert "memory_steward" in capabilities.FEATURE_MODULES
    for kwargs in ({"enabled": "true"}, {"enabled": 1}, {"enabled": None}):
        with pytest.raises(ValueError):
            ms.MemoryStewardPolicy(**kwargs)
    assert ms.MemoryStewardPolicy().enabled is False
    assert ms.MemoryStewardPolicy(enabled=True).enabled is True
    path = tmp_path / "integration.json"
    path.write_text(json.dumps({"memory_steward": {"policy": {"enabled": True}}}))
    assert integration_options(path)["memory_steward"]["policy"] == ms.MemoryStewardPolicy(enabled=True)
    path.write_text(json.dumps({"memory_steward": {}}))
    assert integration_options(path)["memory_steward"]["policy"].enabled is False
    path.write_text(json.dumps({"memory_steward": {"policy": {}}}))
    assert integration_options(path)["memory_steward"]["policy"].enabled is False
    for bad in ({"memory_steward": {"policy": {"enabled": "true"}}},
                {"memory_steward": {"policy": {"enabled": 1}}},
                {"memory_steward": {"policy": {"extra": True}}},
                {"memory_steward": {"policy": {"enabled": True}, "extra": 1}},
                {"memory_steward": {"extra": {}}},
                {"memory_steward": {"policy": []}},
                {"memory_steward": []}):
        path.write_text(json.dumps(bad))
        with pytest.raises(ValueError):
            integration_options(path)


# --- disabled shape and authority ordering ----------------------------------


def test_disabled_returns_empty_clusters_without_reading_memories(world, monkeypatch):
    assert suggestions(world) == {"enabled": False, "clusters": []}

    def fail(*args, **kwargs):
        raise AssertionError("disabled steward must not read memories")

    monkeypatch.setattr(world.app.state.store, "list", fail)
    assert suggestions(world) == {"enabled": False, "clusters": []}


def test_non_member_gets_not_found_even_when_disabled(world):
    store = world.app.state.store
    foreign = uid("project")
    with store.transaction():
        store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (foreign, "Elsewhere"))
    outsider = world.credential(role="agent", project=foreign)
    suggestions(world, token=outsider, status=404)
    enabled(world)
    suggestions(world, token=outsider, status=404)


def test_agent_and_observer_are_forbidden_even_when_disabled(world):
    plain = world.agent("Plain")
    token = world.credential(plain)
    suggestions(world, token=token, status=403)
    enabled(world)
    suggestions(world, token=token, status=403)
    observer = world.credential(world.agent("Observer"), role="observer")
    suggestions(world, token=observer, status=403)
    human = world.credential(role="human")
    result = suggestions(world, token=human)
    assert result["enabled"] is True and result["clusters"] == []


# --- clustering --------------------------------------------------------------


def test_suggestions_group_verified_duplicate_wording(world):
    enabled(world)
    first = verified_memory(world, "Header uses navigation links",
                            "The header uses navigation links for every page.")
    second = verified_memory(world, "Header uses navigation links today",
                             "The header uses navigation links for every current page.")
    verified_memory(world, "Database runs in WAL mode", "SQLite WAL mode is enabled.")
    default = suggestions(world)
    assert default["enabled"] is True and default["threshold"] == 0.5
    assert len(default["clusters"]) == 1
    result = suggestions(world, "?threshold=0.3")
    assert result["enabled"] is True and result["threshold"] == 0.3
    assert len(result["clusters"]) == 1
    cluster = result["clusters"][0]
    assert set(cluster["memory_ids"]) == {first["id"], second["id"]}
    assert cluster["memory_ids"] == sorted(cluster["memory_ids"])
    titles = {first["id"]: "Header uses navigation links",
              second["id"]: "Header uses navigation links today"}
    assert cluster["titles"] == [titles[identity] for identity in cluster["memory_ids"]]
    assert cluster["shared_tokens"]
    assert cluster["shared_tokens"] == sorted(cluster["shared_tokens"])
    assert suggestions(world, "?threshold=0.9")["clusters"] == []


def test_unverified_rejected_expired_and_deleted_memories_are_excluded(world, monkeypatch):
    enabled(world)
    title, text = "Header uses navigation links", "The header uses navigation links for every page."
    verified_memory(world, title, text)
    proposed_memory(world, title, text)
    rejected = proposed_memory(world, title, text)
    world.call("POST", f"memories/{rejected['id']}:review",
               {"expected_revision": rejected["revision"], "decision": "reject",
                "reason": "Not a durable fact"})
    deleted = verified_memory(world, title, text)
    world.call("DELETE", f"memories/{deleted['id']}", {"expected_revision": deleted["revision"]})
    expiry = "2099-01-01T00:00:00Z"
    verified_memory(world, title, text, expires_at=expiry)
    moment = 4102444801.0
    assert moment > time.time()
    monkeypatch.setattr(time, "time", lambda: moment)
    assert suggestions(world)["clusters"] == []


def test_short_token_sets_and_singletons_are_not_clustered(world):
    enabled(world)
    verified_memory(world, "Key rotation policy", "Key rotation policy")
    verified_memory(world, "Key rotation policy", "Key rotation policy")
    verified_memory(world, "Only one memory with enough distinct words",
                    "Only one memory with enough distinct words")
    assert suggestions(world)["clusters"] == []


def test_clusters_are_deterministic_sorted_and_shared_tokens_bounded(world):
    enabled(world)
    words = " ".join(f"token{index:02d}" for index in range(40))
    first = verified_memory(world, "Repeated vocabulary " + words, "Shared phrasing " + words)
    second = verified_memory(world, "Repeated vocabulary " + words,
                             "Shared phrasing " + words + " extra")
    third = verified_memory(world, "Another duplicate title alpha",
                            "Another duplicate title alpha beta gamma")
    fourth = verified_memory(world, "Another duplicate title alpha",
                             "Another duplicate title alpha beta gamma delta")
    result = suggestions(world, "?threshold=0.5&limit=50")
    assert len(result["clusters"]) == 2
    clusters = result["clusters"]
    assert clusters == sorted(clusters, key=lambda item: item["memory_ids"][0])
    heavy = next(item for item in clusters if first["id"] in item["memory_ids"])
    assert set(heavy["memory_ids"]) == {first["id"], second["id"]}
    assert len(heavy["shared_tokens"]) == 32
    assert heavy["shared_tokens"] == sorted(heavy["shared_tokens"])
    light = next(item for item in clusters if third["id"] in item["memory_ids"])
    assert set(light["memory_ids"]) == {third["id"], fourth["id"]}
    limited = suggestions(world, "?threshold=0.5&limit=1")
    assert len(limited["clusters"]) == 1
    assert limited["clusters"][0]["memory_ids"] == clusters[0]["memory_ids"]


def test_threshold_and_limit_bounds_are_strict(world):
    enabled(world)
    for bad in ("0", "0.05", "1.5", "2", "nan", "inf", "-inf"):
        suggestions(world, f"?threshold={bad}", status=422)
    for bad in ("0", "-1", "51"):
        suggestions(world, f"?limit={bad}", status=422)
    assert suggestions(world, "?threshold=0.1&limit=1")["enabled"] is True
    assert suggestions(world, "?threshold=1&limit=50")["enabled"] is True


def test_domain_rejects_non_finite_boolean_threshold_and_bad_limit(world):
    enabled(world)
    domain = world.app.state.memory_steward
    principal = admin_principal(world)
    for bad in (True, 0, 0.05, 1.01, float("nan"), float("inf"), float("-inf"), "0.5"):
        with pytest.raises(Problem) as caught:
            domain.suggestions(principal, world.project, bad, 20)
        assert caught.value.status == 422
    for bad in (True, 0, 51, 1.0, "20"):
        with pytest.raises(Problem) as caught:
            domain.suggestions(principal, world.project, 0.5, bad)
        assert caught.value.status == 422


# --- dispute-review notifications -------------------------------------------


def test_dispute_review_notifies_reporting_agent_privately(world):
    left, right, agent, token, dispute = dispute_setup(world)
    assert row_count(world, "notification") == 0
    review = {"expected_revision": dispute["revision"],
              "left_expected_revision": left["revision"],
              "right_expected_revision": right["revision"],
              "decision": "dismiss", "reason": "No contradiction"}
    reviewed = world.call("POST", f"memory-disputes/{dispute['id']}:review", review)
    assert reviewed["status"] == "resolved" and reviewed["resolution"] == "dismiss"
    items = notices(world, agent, token)
    assert len(items) == 1
    notice = items[0]
    assert notice["type"] == "memory_dispute_review"
    assert notice["decision"] == "dismiss"
    assert notice["subject_id"] == dispute["id"]
    assert notice["subject_kind"] == "memory_dispute"
    assert notice["subject_revision"] == reviewed["revision"]
    assert notice["recipient_agent_id"] == agent["id"]
    assert notice["state"] == "available"
    assert row_count(world, "notification") == 1
    other = world.agent("Other")
    other_token = world.credential(other)
    assert notices(world, other, other_token) == []
    world.call("GET", f"agents/{agent['id']}/notifications?project_id={world.project}",
               token=other_token, status=403)
    world.call("POST", f"notifications/{notice['id']}:ack", {}, token=other_token, status=404)
    acked = world.call("POST", f"notifications/{notice['id']}:ack", {}, token)
    assert acked["state"] == "acked"
    assert notices(world, agent, token) == []


def test_dispute_filed_by_human_principal_without_agent_creates_no_notification(world):
    left = verified_memory(world, "Value one", "Value one")
    right = verified_memory(world, "Value two", "Value two")
    assert row_count(world, "notification") == 0
    proof = world.post("These claims contradict each other")
    dispute = world.call("POST", "memory-disputes", {
        "project_id": world.project, "left_memory_id": left["id"], "right_memory_id": right["id"],
        "left_revision": left["revision"], "right_revision": right["revision"],
        "reason": "Contradiction",
        "evidence_refs": [{"kind": "board_post", "id": proof["id"], "revision": proof["revision"]}]})
    world.call("POST", f"memory-disputes/{dispute['id']}:review", {
        "expected_revision": dispute["revision"],
        "left_expected_revision": left["revision"],
        "right_expected_revision": right["revision"],
        "decision": "dismiss", "reason": "No contradiction"})
    assert world.call("GET", f"memory-disputes/{dispute['id']}")["status"] == "resolved"
    assert row_count(world, "notification") == 0


def test_dispute_review_notification_shares_the_review_transaction(world, monkeypatch):
    left, right, agent, token, dispute = dispute_setup(world)
    service = world.app.state.service
    original = service.create

    def failing_create(principal, kind, data, private=None):
        if kind == "notification":
            raise RuntimeError("notification write failed")
        return original(principal, kind, data, private)

    monkeypatch.setattr(service, "create", failing_create)
    review = {"expected_revision": dispute["revision"],
              "left_expected_revision": left["revision"],
              "right_expected_revision": right["revision"],
              "decision": "dismiss", "reason": "No contradiction"}
    with pytest.raises(RuntimeError):
        world.call("POST", f"memory-disputes/{dispute['id']}:review", review)
    monkeypatch.undo()
    current = world.call("GET", f"memory-disputes/{dispute['id']}")
    assert current["status"] == "reported"
    assert current["revision"] == dispute["revision"]
    assert world.call("GET", f"memories/{left['id']}")["revision"] == left["revision"]
    assert world.call("GET", f"memories/{right['id']}")["revision"] == right["revision"]
    assert row_count(world, "notification") == 0


def test_memory_review_notifications_still_work(world):
    agent = world.agent("Author")
    token = world.credential(agent)
    post = world.post("Export uses UTC timestamps", token)
    memory = world.call("POST", "memories", {
        "project_id": world.project, "title": "Export uses UTC timestamps",
        "content": {"media_type": "text/plain", "text": "Export uses UTC timestamps"},
        "scope_kind": "project", "scope_owner_id": world.project,
        "evidence_refs": [{"kind": "board_post", "id": post["id"], "revision": post["revision"]}]},
        token)
    world.call("POST", f"memories/{memory['id']}:verify", {"expected_revision": memory["revision"]})
    items = notices(world, agent, token)
    assert len(items) == 1
    assert items[0]["type"] == "memory_review" and items[0]["decision"] == "verify"
    assert items[0]["current_memory_status"] == "verified"
    world.call("POST", f"notifications/{items[0]['id']}:ack", {}, token)
    assert notices(world, agent, token) == []
