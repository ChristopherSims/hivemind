"""Briefing Room capability tests: blocks, revision fencing, attachments and auth."""
import base64
import io
import time

from PIL import Image

from hivemind.briefing_room import page_id_for
from hivemind.storage import uid

WAV = (b"RIFF" + (36).to_bytes(4, "little") + b"WAVEfmt " + (16).to_bytes(4, "little")
       + (1).to_bytes(2, "little") + (1).to_bytes(2, "little") + (8000).to_bytes(4, "little")
       + (16000).to_bytes(4, "little") + (2).to_bytes(2, "little") + (16).to_bytes(2, "little")
       + b"data" + (0).to_bytes(4, "little"))


def _png():
    buffer = io.BytesIO()
    Image.new("RGB", (24, 16), (40, 120, 200)).save(buffer, "PNG")
    return buffer.getvalue()


def _upload_image(world, token=None, alt=""):
    return world.call("POST", "chat-images", {
        "project_id": world.project, "media_type": "image/png",
        "data_base64": base64.b64encode(_png()).decode(), "alt_text": alt}, token)


def _upload_file(world, token=None, data=b"report\n", name="report.txt"):
    return world.call("POST", "chat-files", {
        "project_id": world.project, "media_type": "text/plain",
        "data_base64": base64.b64encode(data).decode(), "filename": name,
        "alt_text": name}, token)


def _upload_media(world, token=None, name="clip.wav"):
    response = world.client.post("/v1/chat-media", params={
        "project_id": world.project, "media_type": "audio/wav", "filename": name},
        content=WAV, headers={"Authorization": "Bearer " + (token or world.owner),
                              "Idempotency-Key": uid("key")})
    assert response.status_code == 200, response.text
    return response.json().get("data", response.json())


def _page_body(**over):
    body = {"title": "Build briefing", "summary": "Terrain ready.",
            "blocks": [{"type": "markdown", "content": "## Done\n- **Terrain** shipped"}]}
    body.update(over)
    return body


def _agent_with_page(world, name="Ada", **over):
    agent = world.agent(name)
    token = world.credential(agent)
    created = world.call("PUT", f"agents/{agent['id']}/briefing", _page_body(**over), token)
    return agent, token, created


def test_capability_is_registered_and_routes_require_authentication(world):
    from hivemind import capabilities
    assert "briefing_room" in capabilities.FEATURE_MODULES
    assert "briefing_room" in capabilities.INSTALLED_FEATURE_MODULES
    paths = {getattr(route, "path", None) for route in world.app.router.routes}
    assert "/v1/projects/{project_id}/briefing-room" in paths
    assert "/v1/agents/{agent_id}/briefing" in paths
    assert world.client.get(f"/v1/projects/{world.project}/briefing-room").status_code == 401
    assert world.client.get("/v1/agents/agent_x/briefing").status_code == 401


def test_index_lists_project_agents_with_no_pages_initially(world):
    ada = world.agent("Ada")
    world.agent("Bram")
    room = world.call("GET", f"projects/{world.project}/briefing-room")
    assert [item["display_name"] for item in room["agents"]] == ["Ada", "Bram"]
    assert room["agents"][0]["id"] == ada["id"]
    assert room["pages"] == []
    assert room["truncated"] is False
    assert room["limits"] == {"agents": 200, "pages": 200, "blocks": 40}
    assert isinstance(room["generated_at"], float)


def test_detail_for_unpublished_agent_is_an_empty_200(world):
    agent = world.agent("Ada")
    detail = world.call("GET", f"agents/{agent['id']}/briefing")
    assert detail["published"] is False
    assert detail["page"] is None
    assert detail["agent"]["id"] == agent["id"]
    world.call("GET", "agents/agent_missing/briefing", status=404)


def test_agent_publishes_and_reads_its_page(world):
    agent, token, created = _agent_with_page(world, "Ada")
    assert created["id"] == f"briefing_page_{agent['id']}"
    assert created["title"] == "Build briefing"
    assert created["summary"] == "Terrain ready."
    assert created["revision"] == 1
    assert created["blocks"][0]["type"] == "markdown"
    assert created["attachments"] == {}
    assert created["author"] == {"kind": "agent", "agent_id": agent["id"]}
    assert created["agent"] == {"id": agent["id"], "display_name": "Ada", "zone": None}
    detail = world.call("GET", f"agents/{agent['id']}/briefing")
    assert detail["published"] is True
    assert detail["page"]["id"] == created["id"]
    assert detail["page"]["blocks"] == created["blocks"]
    room = world.call("GET", f"projects/{world.project}/briefing-room")
    summary = room["pages"][0]
    assert summary["page_id"] == created["id"]
    assert summary["agent_id"] == agent["id"]
    assert summary["title"] == "Build briefing"
    assert summary["block_count"] == 1
    assert summary["revision"] == 1
    assert summary["author"] == {"kind": "agent", "agent_id": agent["id"]}


def test_blank_summary_is_stored_as_null_and_title_is_trimmed(world):
    agent = world.agent("Ada")
    token = world.credential(agent)
    page = world.call("PUT", f"agents/{agent['id']}/briefing",
                      _page_body(title="  Trimmed  ", summary="   "), token)
    assert page["title"] == "Trimmed"
    assert page["summary"] is None


def test_update_replaces_the_whole_page_and_keeps_created_at(world):
    agent, token, created = _agent_with_page(world, "Ada")
    updated = world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "Build briefing v2", "blocks": [], "expected_revision": 1}, token)
    assert updated["revision"] == 2
    assert updated["blocks"] == []
    assert updated["summary"] is None
    assert updated["created_at"] == created["created_at"]
    assert updated["updated_at"] >= created["updated_at"]


def test_existing_page_requires_expected_revision(world):
    agent, token, created = _agent_with_page(world, "Ada")
    path = f"agents/{agent['id']}/briefing"
    error = world.call("PUT", path, _page_body(title="No revision"), token, status=422)
    assert error["error"]["code"] == "expected_revision_required"
    error = world.call("PUT", path, _page_body(title="Stale", expected_revision=99),
                       token, status=412)
    assert error["error"]["code"] == "revision_conflict"
    detail = world.call("GET", path)
    assert detail["page"]["title"] == "Build briefing"


def test_create_with_expected_revision_conflicts(world):
    agent = world.agent("Ada")
    token = world.credential(agent)
    error = world.call("PUT", f"agents/{agent['id']}/briefing",
                       _page_body(expected_revision=1), token, status=412)
    assert error["error"]["code"] == "revision_conflict"


def test_invalid_blocks_are_rejected(world):
    agent = world.agent("Ada")
    token = world.credential(agent)
    path = f"agents/{agent['id']}/briefing"
    bad_pages = [
        {"title": "x", "blocks": [{"type": "html", "content": "<b>x</b>"}]},
        {"title": "x", "blocks": [{"type": "progress", "label": "p", "value": 101}]},
        {"title": "x", "blocks": [{"type": "progress", "label": "p", "value": -1}]},
        {"title": "x", "blocks": [{"type": "progress", "label": "p"}]},
        {"title": "x", "blocks": [{"type": "links", "items": [{"label": "bad", "url": "javascript:alert(1)"}]}]},
        {"title": "x", "blocks": [{"type": "links", "items": [{"label": "bad", "url": "ftp://example.com"}]}]},
        {"title": "x", "blocks": [{"type": "links", "items": [{"label": "bad", "url": "https://example.com/a b"}]}]},
        {"title": "x", "blocks": [{"type": "links", "items": [{"label": "bad", "url": "https://example.com/a\x7fb"}]}]},
        {"title": "x", "blocks": [{"type": "links", "items": [{"label": "bad", "url": "https://example.com/a\u009fb"}]}]},
        {"title": "x", "blocks": [{"type": "markdown", "content": ""}]},
        {"title": "   ", "blocks": []},
        {"title": "x", "blocks": [{"type": "markdown", "content": "x"}] * 41},
        {"title": "x", "blocks": [{"type": "markdown", "content": "x" * 8001}]},
        {"title": "x", "blocks": [{"type": "checklist", "items": []}]},
        {"title": "x", "blocks": [{"type": "code", "language": "py thon", "content": "x"}]},
        {"title": "x", "blocks": [{"type": "image", "image_id": "chat_image_abcd1234", "extra": 1}]},
        {"title": "x", "blocks": [{"type": "progress", "label": "p", "value": "50"}]},
    ]
    for body in bad_pages:
        error = world.call("PUT", path, body, token, status=422)
        assert error["error"]["code"] == "invalid_request", body


def test_http_and_https_links_are_accepted(world):
    agent = world.agent("Ada")
    token = world.credential(agent)
    page = world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "Links", "blocks": [{"type": "links", "title": "Refs", "items": [
            {"label": "Example", "url": "https://example.com/a?b=1"},
            {"label": "Plain", "url": "http://example.com"}]}]}, token)
    assert page["blocks"][0]["items"][0]["url"] == "https://example.com/a?b=1"
    assert page["blocks"][0]["items"][1]["url"] == "http://example.com"


def test_image_media_and_file_blocks_are_claimed_and_resolved(world):
    agent = world.agent("Ada")
    token = world.credential(agent)
    image = _upload_image(world, token, alt="Terrain render")
    media = _upload_media(world, token)
    file_record = _upload_file(world, token)
    page = world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "Evidence",
        "blocks": [
            {"type": "image", "image_id": image["id"], "alt": "Terrain", "caption": "Preview"},
            {"type": "image", "image_id": image["id"], "alt": "Same image twice"},
            {"type": "media", "media_id": media["id"], "caption": "Walkthrough"},
            {"type": "file", "file_id": file_record["id"], "label": "Test report"},
        ]}, token)
    attachments = page["attachments"]
    assert set(attachments) == {image["id"], media["id"], file_record["id"]}
    assert attachments[image["id"]]["media_type"] == "image/png"
    assert attachments[image["id"]]["width"] == 24
    assert attachments[image["id"]]["height"] == 16
    assert attachments[image["id"]]["kind"] == "image"
    assert attachments[image["id"]]["size_bytes"] > 0
    assert attachments[media["id"]]["media_type"] == "audio/wav"
    assert attachments[media["id"]]["filename"] == "clip.wav"
    assert attachments[file_record["id"]]["media_type"] == "text/plain"
    assert attachments[file_record["id"]]["filename"] == "report.txt"
    # The claim really bound each upload: the owner can no longer erase it as unattached.
    refused = world.call("DELETE", f"chat-images/{image['id']}",
                         {"expected_revision": image["revision"]}, token, status=409)
    assert refused["error"]["code"] == "image_attached"
    # A project human reader can fetch the claimed bytes through the existing route.
    human = world.credential(role="human")
    fetched = world.client.get(f"/v1/chat-images/{image['id']}",
                               headers={"Authorization": "Bearer " + human})
    assert fetched.status_code == 200
    assert fetched.headers["content-type"].startswith("image/png")
    # Unauthenticated and unattached reads stay closed.
    assert world.client.get(f"/v1/chat-images/{image['id']}").status_code == 401


def test_edit_keeps_existing_attachments_and_claims_new_ones(world):
    agent = world.agent("Ada")
    token = world.credential(agent)
    first = _upload_image(world, token, alt="First")
    second = _upload_image(world, token, alt="Second")
    created = world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "One image", "blocks": [{"type": "image", "image_id": first["id"]}]}, token)
    updated = world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "Two images", "expected_revision": created["revision"],
        "blocks": [{"type": "image", "image_id": first["id"], "alt": "Kept"},
                   {"type": "image", "image_id": second["id"], "alt": "New"}]}, token)
    assert updated["revision"] == 2
    assert set(updated["attachments"]) == {first["id"], second["id"]}
    # Dropping the block does not detach the upload; re-adding it still works.
    dropped = world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "No images", "expected_revision": 2, "blocks": []}, token)
    assert dropped["attachments"] == {}
    readded = world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "Back", "expected_revision": 3,
        "blocks": [{"type": "image", "image_id": first["id"]}]}, token)
    assert set(readded["attachments"]) == {first["id"]}


def test_foreign_or_mismatched_attachments_are_rejected(world):
    ada = world.agent("Ada")
    ada_token = world.credential(ada)
    bram = world.agent("Bram")
    bram_token = world.credential(bram)
    bram_image = _upload_image(world, bram_token)
    ada_image = _upload_image(world, ada_token)
    ada_file = _upload_file(world, ada_token)
    path = f"agents/{ada['id']}/briefing"
    cases = [
        ({"type": "image", "image_id": bram_image["id"]}, "image_unavailable"),
        ({"type": "image", "image_id": "chat_image_doesnotexist1"}, "image_unavailable"),
        ({"type": "image", "image_id": ada_file["id"]}, "image_unavailable"),
        ({"type": "file", "file_id": ada_image["id"]}, "file_unavailable"),
        ({"type": "media", "media_id": ada_image["id"]}, "media_unavailable"),
    ]
    for block, code in cases:
        error = world.call("PUT", path, {"title": "Bad", "blocks": [block]},
                           ada_token, status=422)
        assert error["error"]["code"] == code, block
    # An upload already claimed by another parent cannot be re-homed onto a page.
    world.call("PUT", f"agents/{bram['id']}/briefing", {
        "title": "Bram page", "blocks": [{"type": "image", "image_id": bram_image["id"]}]},
        bram_token)
    error = world.call("PUT", path, {
        "title": "Steal", "blocks": [{"type": "image", "image_id": bram_image["id"]}]},
        ada_token, status=422)
    assert error["error"]["code"] == "image_unavailable"
    assert world.call("GET", f"agents/{ada['id']}/briefing")["page"] is None


def test_an_upload_claimed_by_a_standup_cannot_be_reused_on_a_page(world):
    ada = world.agent("Ada")
    token = world.credential(ada)
    image = _upload_image(world, token)
    world.call("POST", f"agents/{ada['id']}/standups", {
        "markdown": "Brief", "attachments": [{"kind": "image", "image_id": image["id"]}]},
        token)
    error = world.call("PUT", f"agents/{ada['id']}/briefing", {
        "title": "Reuse", "blocks": [{"type": "image", "image_id": image["id"]}]},
        token, status=422)
    assert error["error"]["code"] == "image_unavailable"


def test_observer_human_and_other_agent_cannot_write(world):
    ada = world.agent("Ada")
    ada_token = world.credential(ada)
    bram = world.agent("Bram")
    bram_token = world.credential(bram)
    observer = world.credential(role="observer")
    human = world.credential(role="human")
    path = f"agents/{ada['id']}/briefing"
    for token in (observer, human, bram_token):
        error = world.call("PUT", path, _page_body(), token, status=403)
        assert error["error"]["code"] == "forbidden"
    # All three roles may still read the room and the (unpublished) page.
    assert world.call("GET", f"projects/{world.project}/briefing-room", token=observer)["agents"]
    assert world.call("GET", path, token=observer)["published"] is False
    # The agent itself and the admin (via represent) may write.
    world.call("PUT", path, _page_body(), ada_token)
    updated = world.call("PUT", path, _page_body(title="Admin edit", expected_revision=1))
    assert updated["revision"] == 2
    assert updated["author"]["kind"] == "operator"


def test_admin_edit_keeps_the_agents_attachments(world):
    agent = world.agent("Ada")
    token = world.credential(agent)
    image = _upload_image(world, token)
    created = world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "Ada page", "blocks": [{"type": "image", "image_id": image["id"]}]}, token)
    updated = world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "Reviewed page", "expected_revision": created["revision"],
        "blocks": [{"type": "image", "image_id": image["id"], "caption": "Reviewed"}]})
    assert updated["author"]["kind"] == "operator"
    assert set(updated["attachments"]) == {image["id"]}


def test_put_is_idempotent_by_key_and_conflicts_on_different_payload(world):
    agent = world.agent("Ada")
    token = world.credential(agent)
    path = f"agents/{agent['id']}/briefing"
    key = uid("key")
    first = world.call("PUT", path, _page_body(), token, key=key)
    replay = world.call("PUT", path, _page_body(), token, key=key)
    assert replay == first
    error = world.call("PUT", path, _page_body(title="Different payload"), token, key=key,
                       status=409)
    assert error["error"]["code"] == "idempotency_conflict"
    # A retry with the same key after the page moved on still replays the original receipt.
    world.call("PUT", path, _page_body(title="Next", expected_revision=1), token)
    still = world.call("PUT", path, _page_body(), token, key=key)
    assert still == first


def test_index_omits_pages_for_deleted_agents_and_sorts_agents_case_insensitively(world):
    zed, zed_token, _ = _agent_with_page(world, "zed")
    Ada = world.agent("Ada")
    world.credential(Ada)
    _agent_with_page(world, "bram")
    room = world.call("GET", f"projects/{world.project}/briefing-room")
    assert [agent["display_name"] for agent in room["agents"]] == ["Ada", "bram", "zed"]
    assert [page["agent_id"] for page in room["pages"]] == [
        agent["id"] for agent in room["agents"] if agent["display_name"] != "Ada"]
    # Delete the idle agent; its page is orphaned and must drop out of the index.
    revision = world.call("GET", f"agents/{zed['id']}")["revision"]
    world.call("DELETE", f"agents/{zed['id']}", {"expected_revision": revision})
    room = world.call("GET", f"projects/{world.project}/briefing-room")
    assert [agent["display_name"] for agent in room["agents"]] == ["Ada", "bram"]
    assert zed["id"] not in [page["agent_id"] for page in room["pages"]]


def test_index_boundary_keeps_alphabetical_first_200_and_reports_overflow(world):
    store = world.app.state.store
    admin_id = store.db.execute(
        "SELECT id FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone()[0]
    ids = {}
    with store.transaction():
        for index in range(200):
            name = f"A{index:03d}"
            agent = store.save("agent", world.project, admin_id, {
                "id": uid("agent"), "project_id": world.project,
                "display_name": name, "description": "Bulk agent", "created_at": time.time(),
            }, history=False, index=False)
            ids[name] = agent["id"]
        zlast = store.save("agent", world.project, admin_id, {
            "id": uid("agent"), "project_id": world.project,
            "display_name": "Zlast", "description": "Bulk agent", "created_at": time.time(),
        }, history=False, index=False)
        ids["Zlast"] = zlast["id"]
        for name, agent_id in ids.items():
            store.save("briefing_page", world.project, admin_id, {
                "id": page_id_for(agent_id), "project_id": world.project,
                "agent_id": agent_id, "title": f"Briefing {name}", "summary": None,
                "blocks": [], "author": {"kind": "agent", "agent_id": agent_id},
                "created_at": time.time(), "updated_at": time.time(),
            }, history=False, index=False)
    room = world.call("GET", f"projects/{world.project}/briefing-room")
    expected_names = [f"A{index:03d}" for index in range(200)]
    assert [agent["display_name"] for agent in room["agents"]] == expected_names
    assert room["agents"][0]["id"] == ids["A000"]
    assert ids["Zlast"] not in [agent["id"] for agent in room["agents"]]
    assert len(room["pages"]) == 200
    assert [page["agent_id"] for page in room["pages"]] == [
        agent["id"] for agent in room["agents"]]
    assert room["pages"][0]["title"] == "Briefing A000"
    assert room["truncated"] is True
    # With Zlast gone there are 200 live agents but its page row is still a live
    # orphan, so the page bound alone keeps truncated true.
    revision = world.call("GET", f"agents/{ids['Zlast']}")["revision"]
    world.call("DELETE", f"agents/{ids['Zlast']}", {"expected_revision": revision})
    room = world.call("GET", f"projects/{world.project}/briefing-room")
    assert [agent["display_name"] for agent in room["agents"]] == expected_names
    assert len(room["pages"]) == 200
    assert ids["Zlast"] not in [page["agent_id"] for page in room["pages"]]
    assert room["truncated"] is True


def test_page_survives_agent_zone_and_name_updates(world):
    agent, token, created = _agent_with_page(world, "Ada")
    world.call("PATCH", f"agents/{agent['id']}",
               {"display_name": "Ada Lovelace", "zone": "Build", "expected_revision": 1},
               world.owner)
    detail = world.call("GET", f"agents/{agent['id']}/briefing", token=token)
    assert detail["agent"] == {"id": agent["id"], "display_name": "Ada Lovelace", "zone": "Build"}
    assert detail["page"]["id"] == created["id"]
    assert detail["page"]["revision"] == 1


def test_detail_lists_revisions_newest_first_and_serves_old_snapshot(world):
    agent = world.agent("Ada")
    token = world.credential(agent)
    image = _upload_image(world, token)
    first = world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "Revision one", "summary": "First summary",
        "blocks": [{"type": "markdown", "content": "one"},
                   {"type": "image", "image_id": image["id"], "alt": "Terrain"}],
    }, token)
    second = world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "Revision two", "summary": "Second summary", "expected_revision": 1,
        "blocks": [{"type": "markdown", "content": "two"}],
    }, token)
    detail = world.call("GET", f"agents/{agent['id']}/briefing")
    assert detail["published"] is True
    assert detail["page"]["revision"] == 2
    assert detail["responses"] == []
    assert detail["update_request"] is None
    assert [item["revision"] for item in detail["revisions"]] == [2, 1]
    assert detail["revisions"][0]["current"] is True
    assert detail["revisions"][0]["title"] == "Revision two"
    assert detail["revisions"][0]["summary"] == "Second summary"
    assert detail["revisions"][0]["block_count"] == 1
    assert detail["revisions"][0]["updated_at"] == second["updated_at"]
    assert detail["revisions"][0]["author"] == {"kind": "agent", "agent_id": agent["id"]}
    assert detail["revisions"][1]["current"] is False
    assert detail["revisions"][1]["title"] == "Revision one"
    assert detail["revisions"][1]["summary"] == "First summary"
    assert detail["revisions"][1]["block_count"] == 2
    assert detail["revisions"][1]["updated_at"] == first["updated_at"]
    old = world.call("GET", f"agents/{agent['id']}/briefing?revision=1")
    assert old["published"] is True
    assert old["page"]["revision"] == 1
    assert old["page"]["title"] == "Revision one"
    assert old["page"]["blocks"][0]["content"] == "one"
    assert set(old["page"]["attachments"]) == {image["id"]}
    assert old["revisions"] == detail["revisions"]


def test_detail_rejects_unknown_and_unpublished_revisions(world):
    agent = world.agent("Ada")
    unpublished = world.call("GET", f"agents/{agent['id']}/briefing")
    assert unpublished["published"] is False
    assert unpublished["page"] is None
    assert unpublished["revisions"] == []
    assert unpublished["responses"] == []
    assert unpublished["update_request"] is None
    error = world.call("GET", f"agents/{agent['id']}/briefing?revision=1", status=404)
    assert error["error"]["code"] == "not_found"
    bram, _token, _created = _agent_with_page(world, "Bram")
    error = world.call("GET", f"agents/{bram['id']}/briefing?revision=2", status=404)
    assert error["error"]["code"] == "not_found"
    world.call("GET", "agents/agent_missing/briefing?revision=1", status=404)


def test_operator_responses_are_per_revision_oldest_first(world):
    agent, _token, _created = _agent_with_page(world, "Ada")
    token = world.credential(agent)
    world.call("PUT", f"agents/{agent['id']}/briefing", {
        "title": "Revision two", "expected_revision": 1, "blocks": []}, token)
    human = world.credential(role="human")
    path = f"agents/{agent['id']}/briefing/responses"
    first = world.call("POST", path, {"revision": 1, "text": "  First look  "}, human)
    assert first["revision"] == 1
    assert first["text"] == "First look"
    assert first["project_id"] == world.project
    assert first["agent_id"] == agent["id"]
    assert first["page_id"] == f"briefing_page_{agent['id']}"
    assert first["author"] == {"kind": "operator", "role": "human"}
    assert isinstance(first["created_at"], str) and first["created_at"].endswith("Z")
    second = world.call("POST", path, {"revision": 1, "text": "Second look"}, human)
    on_two = world.call("POST", path, {"revision": 2, "text": "Latest revision"},
                        world.owner)
    assert on_two["author"] == {"kind": "operator", "role": "admin"}
    current = world.call("GET", f"agents/{agent['id']}/briefing")
    assert [item["id"] for item in current["responses"]] == [on_two["id"]]
    assert current["responses"][0]["text"] == "Latest revision"
    old = world.call("GET", f"agents/{agent['id']}/briefing?revision=1")
    assert [item["id"] for item in old["responses"]] == [first["id"], second["id"]]
    assert [item["text"] for item in old["responses"]] == ["First look", "Second look"]
    for item in old["responses"]:
        assert item["revision"] == 1


def test_response_auth_validation_and_missing_targets(world):
    agent, _token, _created = _agent_with_page(world, "Ada")
    path = f"agents/{agent['id']}/briefing/responses"
    observer = world.credential(role="observer")
    agent_token = world.credential(agent)
    for token in (observer, agent_token):
        error = world.call("POST", path, {"revision": 1, "text": "Nope"}, token, status=403)
        assert error["error"]["code"] == "forbidden"
    error = world.call("POST", path, {"revision": 1, "text": "   "}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", path, {"revision": 1, "text": "x" * 2001}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", path, {"revision": 9, "text": "Missing revision"}, status=404)
    assert error["error"]["code"] == "not_found"
    error = world.call("POST", "agents/agent_missing/briefing/responses",
                       {"revision": 1, "text": "No agent"}, status=404)
    assert error["error"]["code"] == "not_found"
    unpublished = world.agent("Bram")
    error = world.call("POST", f"agents/{unpublished['id']}/briefing/responses",
                       {"revision": 1, "text": "No page"}, status=404)
    assert error["error"]["code"] == "not_found"
    assert world.call("GET", f"agents/{agent['id']}/briefing")["responses"] == []


def test_response_create_is_idempotent_by_key(world):
    agent, _token, _created = _agent_with_page(world, "Ada")
    path = f"agents/{agent['id']}/briefing/responses"
    human = world.credential(role="human")
    key = uid("key")
    first = world.call("POST", path, {"revision": 1, "text": "Review"}, human, key=key)
    replay = world.call("POST", path, {"revision": 1, "text": "Review"}, human, key=key)
    assert replay == first
    error = world.call("POST", path, {"revision": 1, "text": "Changed"}, human,
                       key=key, status=409)
    assert error["error"]["code"] == "idempotency_conflict"
    detail = world.call("GET", f"agents/{agent['id']}/briefing")
    assert [item["id"] for item in detail["responses"]] == [first["id"]]


def test_update_requests_work_for_published_and_unpublished_agents(world):
    agent, _token, created = _agent_with_page(world, "Ada")
    human = world.credential(role="human")
    path = f"agents/{agent['id']}/briefing/update-request"
    first = world.call("POST", path, {"note": "  Refresh the render  "}, human)
    assert first["note"] == "Refresh the render"
    assert first["revision"] == created["revision"]
    assert first["agent_id"] == agent["id"]
    assert first["project_id"] == world.project
    assert first["author"] == {"kind": "operator", "role": "human"}
    assert isinstance(first["created_at"], str) and first["created_at"].endswith("Z")
    detail = world.call("GET", f"agents/{agent['id']}/briefing")
    assert detail["update_request"]["id"] == first["id"]
    assert detail["update_request"]["revision"] == 1
    second = world.call("POST", path, {"note": "Second ask"}, world.owner)
    assert second["author"] == {"kind": "operator", "role": "admin"}
    detail = world.call("GET", f"agents/{agent['id']}/briefing")
    assert detail["update_request"]["id"] == second["id"]
    assert detail["update_request"]["note"] == "Second ask"
    bram = world.agent("Bram")
    empty = world.call("POST", f"agents/{bram['id']}/briefing/update-request", {})
    assert empty["note"] == ""
    assert empty["revision"] is None
    unpublished = world.call("GET", f"agents/{bram['id']}/briefing")
    assert unpublished["published"] is False
    assert unpublished["update_request"]["id"] == empty["id"]
    assert unpublished["update_request"]["revision"] is None


def test_update_request_auth_validation_and_idempotency(world):
    agent = world.agent("Ada")
    path = f"agents/{agent['id']}/briefing/update-request"
    observer = world.credential(role="observer")
    agent_token = world.credential(agent)
    for token in (observer, agent_token):
        error = world.call("POST", path, {"note": "Nope"}, token, status=403)
        assert error["error"]["code"] == "forbidden"
    error = world.call("POST", path, {"note": "x" * 301}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", "agents/agent_missing/briefing/update-request",
                       {"note": "No agent"}, status=404)
    assert error["error"]["code"] == "not_found"
    key = uid("key")
    first = world.call("POST", path, {"note": "Trim me  "}, world.owner, key=key)
    replay = world.call("POST", path, {"note": "Trim me  "}, world.owner, key=key)
    assert replay == first
    error = world.call("POST", path, {"note": "Different"}, world.owner, key=key, status=409)
    assert error["error"]["code"] == "idempotency_conflict"


def test_update_request_delivers_private_notification_to_target_agent(world):
    ada = world.agent("Ada")
    ada_token = world.credential(ada)
    bram = world.agent("Bram")
    bram_token = world.credential(bram)
    human = world.credential(role="human")
    request = world.call("POST", f"agents/{ada['id']}/briefing/update-request",
                         {"note": "Please add latest renders"}, human)
    notices = world.call("GET",
                         f"agents/{ada['id']}/notifications?project_id={world.project}",
                         token=ada_token)
    assert len(notices) == 1
    notice = notices[0]
    assert notice["type"] == "briefing_update_request"
    assert notice["subject_kind"] == "briefing_update_request"
    assert notice["subject_id"] == request["id"]
    assert notice["recipient_agent_id"] == ada["id"]
    assert notice["note"] == "Please add latest renders"
    assert notice["state"] == "available"
    assert notice["expires_at"] > time.time() + 6 * 86400
    other = world.call("GET",
                       f"agents/{bram['id']}/notifications?project_id={world.project}",
                       token=bram_token)
    assert other == []
