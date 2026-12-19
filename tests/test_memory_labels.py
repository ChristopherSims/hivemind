import json

import pytest


def memory(world, title="Labelled memory", text="Original labelled text", token=None, **fields):
    post = world.post(text, token)
    return world.call("POST", "memories", {
        "project_id": world.project, "title": title,
        "content": {"media_type": "text/plain", "text": text},
        "scope_kind": "project", "scope_owner_id": world.project,
        "evidence_refs": [{"kind": "board_post", "id": post["id"], "revision": post["revision"]}], **fields}, token)


def version(world, current, text="Replacement labelled text", token=None, **fields):
    post = world.post(text, token)
    return world.call("POST", f"memories/{current['id']}/versions", {
        "expected_revision": current["revision"], "title": current["title"],
        "content": {"media_type": "text/plain", "text": text},
        "evidence_refs": [{"kind": "board_post", "id": post["id"], "revision": post["revision"]}], **fields}, token)


def test_create_memory_persists_normalized_labels_and_default_empty(world):
    labelled = memory(world, labels=["  architecture ", "decision", "architecture", "  decision  "])
    assert labelled["labels"] == ["architecture", "decision"]
    loaded = world.call("GET", f"memories/{labelled['id']}")
    assert loaded["labels"] == ["architecture", "decision"]
    store = world.app.state.store
    assert json.loads(store.raw(labelled["id"])["body"])["labels"] == ["architecture", "decision"]

    plain = memory(world, title="Unlabelled memory")
    assert plain["labels"] == []
    assert world.call("GET", f"memories/{plain['id']}")["labels"] == []


def test_duplicate_labels_dedupe_before_the_eight_label_cap(world):
    raw = ["a", "a", "b", "c", "d", "e", "f", "g", "h"]
    created = memory(world, labels=raw)
    assert created["labels"] == ["a", "b", "c", "d", "e", "f", "g", "h"]
    proposal = version(world, created, labels=["x", "x", "y", "z", "q", "r", "s", "t", "u"])
    assert proposal["labels"] == ["x", "y", "z", "q", "r", "s", "t", "u"]


@pytest.mark.parametrize("labels", [
    [""], ["   "], ["ok", " "], ["x" * 33], ["ok", "y" * 33],
    ["l0", "l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8"],
    "architecture", {"label": "architecture"}, [1], [None], None,
])
def test_invalid_labels_are_rejected_on_create_and_proposal(world, labels):
    post = world.post("Label validation source")
    valid = {
        "project_id": world.project, "title": "Invalid labels",
        "content": {"media_type": "text/plain", "text": "Label validation"},
        "scope_kind": "project", "scope_owner_id": world.project,
        "evidence_refs": [{"kind": "board_post", "id": post["id"], "revision": post["revision"]}],
    }
    world.call("POST", "memories", {**valid, "labels": labels}, status=422)
    current = memory(world, title="Proposal target", text="Proposal target")
    world.call("POST", f"memories/{current['id']}/versions", {
        "expected_revision": current["revision"], "title": current["title"],
        "content": {"media_type": "text/plain", "text": "Replacement"},
        "evidence_refs": valid["evidence_refs"], "labels": labels}, status=422)


def test_version_proposal_carries_labels_and_human_approval_propagates_them(world):
    agent = world.agent()
    token = world.credential(agent)
    current = memory(world, token=token, labels=["  initial ", "initial"])
    assert current["labels"] == ["initial"]
    assert current["status"] == "proposed"

    proposal = version(world, current, token=token, labels=[" reviewed ", "reviewed", "topic"])
    assert proposal["labels"] == ["reviewed", "topic"]
    before = world.call("GET", f"memories/{current['id']}", token=token)
    assert before["labels"] == ["initial"]
    assert before["revision"] == current["revision"]
    assert before["status"] == "proposed"

    review = {"expected_revision": proposal["revision"], "decision": "approve", "reason": "Human checked labels"}
    world.call("POST", f"memory-proposals/{proposal['id']}:review", review, token, status=403)
    assert world.call("GET", f"memories/{current['id']}", token=token)["labels"] == ["initial"]

    human = world.credential(role="human")
    approved = world.call("POST", f"memory-proposals/{proposal['id']}:review", review, human)
    assert approved["status"] == "approved"
    updated = world.call("GET", f"memories/{current['id']}")
    assert updated["labels"] == ["reviewed", "topic"]
    assert updated["revision"] == before["revision"] + 1
    assert updated["status"] == "verified"
    assert updated["memory_version_id"] == proposal["memory_version_id"]
    history = world.call("GET", f"memories/{current['id']}/versions")
    assert len(history) == 2
    assert history[0]["labels"] == ["reviewed", "topic"]
    assert history[1]["labels"] == ["initial"]


def test_version_proposal_without_labels_defaults_empty_and_reject_leaves_labels(world):
    current = memory(world, labels=["keep"])
    proposal = version(world, current)
    assert proposal["labels"] == []

    rejected = world.call("POST", f"memory-proposals/{proposal['id']}:review",
                          {"expected_revision": proposal["revision"], "decision": "reject", "reason": "Not accepted"})
    assert rejected["status"] == "rejected"
    unchanged = world.call("GET", f"memories/{current['id']}")
    assert unchanged["labels"] == ["keep"]
    assert unchanged["revision"] == current["revision"]
    assert unchanged["status"] == "proposed"


def test_legacy_memory_without_labels_reads_reviews_proposes_and_applies(world):
    store = world.app.state.store
    current = memory(world, title="Legacy memory", text="Legacy body", labels=["old"])
    row = store.raw(current["id"])
    legacy = json.loads(row["body"])
    del legacy["labels"]
    saved = store.save("memory", row["project"], row["owner"], legacy, private=row["private_agent"],
                       expected=current["revision"])
    assert "labels" not in json.loads(store.raw(current["id"])["body"])

    loaded = world.call("GET", f"memories/{current['id']}")
    assert loaded.get("labels", []) == []
    assert loaded["revision"] == saved["revision"]
    reviewed = world.call("POST", f"memories/{current['id']}:verify", {"expected_revision": loaded["revision"]})
    assert reviewed["status"] == "verified"
    assert reviewed.get("labels", []) == []

    proposal = version(world, reviewed, labels=["retagged", " retagged "])
    assert proposal["labels"] == ["retagged"]
    world.call("POST", f"memory-proposals/{proposal['id']}:review",
               {"expected_revision": proposal["revision"], "decision": "approve", "reason": "Reviewed legacy version"})
    updated = world.call("GET", f"memories/{current['id']}")
    assert updated["labels"] == ["retagged"]
    assert updated["status"] == "verified"


def test_legacy_proposal_without_labels_normalizes_candidate_default(world):
    store = world.app.state.store
    current = memory(world, labels=["existing"])
    proposal = version(world, current, labels=["dropped"])
    row = store.raw(proposal["id"])
    legacy = json.loads(row["body"])
    del legacy["labels"]
    stub = store.save("memory_proposal", row["project"], row["owner"], legacy, private=row["private_agent"],
                      expected=proposal["revision"])
    assert "labels" not in json.loads(store.raw(proposal["id"])["body"])

    approved = world.call("POST", f"memory-proposals/{proposal['id']}:review",
                          {"expected_revision": stub["revision"], "decision": "approve",
                           "reason": "Legacy proposal reviewed"})
    assert approved["status"] == "approved"
    updated = world.call("GET", f"memories/{current['id']}")
    assert updated["labels"] == []
    assert updated["revision"] == current["revision"] + 1
    assert updated["status"] == "verified"
