"""Briefing Room capability tests: blocks, revision fencing, attachments and auth."""
import base64
import io

from PIL import Image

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
