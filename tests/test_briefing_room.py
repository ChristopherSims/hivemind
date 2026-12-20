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
