"""Reading the artifacts a run produced, with the checksum exact evidence pins.

A contract submission names one artifact per declared output and pins
``artifact_id`` + ``revision`` + ``sha256`` of that artifact's CANONICAL content. The
dashboard cannot compute that digest without reimplementing ``canonical`` in another
language, so the read endpoint hands it over. These tests hold that route to three
promises: the digest is the one the verifier will compute, a run never becomes a way to
read artifacts its caller cannot see, and the page is bounded and says so.
"""

import hashlib
import json

import pytest

from hivemind import artifact_contracts as ac


def produced(world, token, run, text, title="Deliverable", media="text/plain"):
    return world.call("POST", "artifacts", {
        "project_id": world.project, "title": title,
        "content": {"media_type": media, "text": text}, "run_id": run["id"]}, token)


def canonical_digest(content):
    return hashlib.sha256(
        json.dumps(content, sort_keys=True, separators=(",", ":"),
                   ensure_ascii=False).encode("utf-8")).hexdigest()


def test_lists_a_runs_produced_artifacts_with_the_pinned_checksum(world):
    agent = world.agent()
    token = world.credential(agent)
    run = world.run(agent, token)
    first = produced(world, token, run, "report one")
    second = produced(world, token, run, "report two", title="Second")

    items = world.call("GET", f"runs/{run['id']}/artifacts", token=token)
    by_id = {item["id"]: item for item in items}
    assert set(by_id) == {first["id"], second["id"]}
    for artifact in (first, second):
        item = by_id[artifact["id"]]
        assert item["revision"] == artifact["revision"]
        assert item["title"] == artifact["title"]
        assert item["media_type"] == "text/plain"
        # The digest is over the canonical content OBJECT, not the text: this is the
        # exact value a submission pins and the verifier recomputes.
        assert item["sha256"] == ac.content_checksum(artifact)
        assert item["sha256"] == canonical_digest(artifact["content"])


def test_the_digest_survives_a_key_reordered_content_object(world):
    """Canonical encoding is sorted and whitespace-free, so key order cannot change it."""
    agent = world.agent()
    token = world.credential(agent)
    run = world.run(agent, token)
    artifact = produced(world, token, run, "stable")
    item = world.call("GET", f"runs/{run['id']}/artifacts", token=token)[0]
    reordered = dict(reversed(list(artifact["content"].items())))
    assert ac.content_checksum({"content": reordered}) == item["sha256"]


def test_another_runs_artifacts_are_not_in_this_page(world):
    agent = world.agent()
    token = world.credential(agent)
    mine = world.run(agent, token)
    theirs = world.run(agent, token)
    kept = produced(world, token, mine, "mine")
    produced(world, token, theirs, "theirs")

    items = world.call("GET", f"runs/{mine['id']}/artifacts", token=token)
    assert [item["id"] for item in items] == [kept["id"]]


def test_a_run_the_caller_cannot_see_is_not_found(world):
    agent = world.agent()
    token = world.credential(agent)
    run = world.run(agent, token)
    produced(world, token, run, "private")
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT OR IGNORE INTO projects(id, title) VALUES(?,?)",
                         ("project_other", "Other"))
    outsider = world.credential(role="viewer", project="project_other")
    world.call("GET", f"runs/{run['id']}/artifacts", token=outsider, status=404)
    world.call("GET", "runs/run_does_not_exist/artifacts", token=token, status=404)


def test_an_artifact_the_caller_cannot_read_is_omitted_not_leaked(world):
    """The run is visible; one artifact is not. The page drops it rather than naming it."""
    agent = world.agent()
    token = world.credential(agent)
    run = world.run(agent, token)
    visible = produced(world, token, run, "shared")
    hidden = produced(world, token, run, "restricted")
    store = world.app.state.store
    with store.transaction():
        # Private to some other agent: the relation stays, the read is refused.
        store.db.execute("UPDATE resources SET private_agent=? WHERE id=?",
                         ("agent_someone_else", hidden["id"]))

    items = world.call("GET", f"runs/{run['id']}/artifacts", token=token)
    ids = [item["id"] for item in items]
    assert visible["id"] in ids
    assert hidden["id"] not in ids


def test_the_page_is_bounded_by_the_limit_it_was_given(world):
    agent = world.agent()
    token = world.credential(agent)
    run = world.run(agent, token)
    for index in range(3):
        produced(world, token, run, f"item {index}", title=f"Item {index}")
    assert len(world.call("GET", f"runs/{run['id']}/artifacts", token=token)) == 3
    assert len(world.call("GET", f"runs/{run['id']}/artifacts?limit=2", token=token)) == 2
    # Above the module's own cap the server refuses rather than quietly clamping.
    world.call("GET", f"runs/{run['id']}/artifacts?limit=201", token=token, status=422)


def test_the_route_does_not_require_the_contract_capability(world):
    """This is an artifacts read, not a contract write: it works on a plain world."""
    agent = world.agent()
    token = world.credential(agent)
    run = world.run(agent, token)
    artifact = produced(world, token, run, "available")
    items = world.call("GET", f"runs/{run['id']}/artifacts", token=token)
    assert items[0]["id"] == artifact["id"]
