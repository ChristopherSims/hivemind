"""Latest-wins per-agent screen frames: sniffing, visibility and boundedness."""
import base64
import hashlib
import io

from PIL import Image


def png(width=24, height=16, color=(20, 140, 90)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, "PNG")
    return buffer.getvalue()


def put(world, agent, run, token, raw=None, status=200, media="image/png", project=None):
    return world.call("PUT", f"projects/{project or world.project}/agents/{agent['id']}/screen", {
        "project_id": project or world.project, "run_id": run["id"], "media_type": media,
        "data_base64": base64.b64encode(raw if raw is not None else png()).decode(),
        "alt_text": "live screen"}, token, status=status)


def fetch(world, agent, token=None, status=200):
    response = world.client.get(
        f"/v1/projects/{world.project}/agents/{agent['id']}/screen",
        headers={"Authorization": "Bearer " + (token or world.owner)})
    assert response.status_code == status, response.text
    return response


def test_screen_put_get_and_latest_wins(world):
    agent = world.agent("NOCA 1")
    token = world.credential(agent)
    run = world.run(agent, token)

    missing = fetch(world, agent, status=404)
    assert missing.json()["error"]["code"] == "screen_unavailable"

    first = put(world, agent, run, token, raw=png(24, 16))
    assert (first["width"], first["height"], first["media_type"]) == (24, 16, "image/png")
    response = fetch(world, agent)
    assert response.headers["content-type"] == "image/png"
    assert response.headers["x-content-type-options"] == "nosniff"
    assert "no-store" in response.headers["cache-control"]
    assert response.headers["etag"] == '"' + hashlib.sha256(png(24, 16)).hexdigest() + '"'
    assert response.content == png(24, 16)

    index = world.call("GET", f"projects/{world.project}/screens")
    assert [item["agent_id"] for item in index["screens"]] == [agent["id"]]
    assert index["screens"][0]["width"] == 24

    put(world, agent, run, token, raw=png(32, 20))
    assert fetch(world, agent).content == png(32, 20)
    assert world.app.state.store.db.execute(
        "SELECT COUNT(*) FROM agent_screens WHERE agent=?", (agent["id"],)).fetchone()[0] == 1


def test_screen_put_requires_representation_and_own_run(world):
    agent, other = world.agent("NOCA 1"), world.agent("Other")
    token, other_token = world.credential(agent), world.credential(other)
    own_run, other_run = world.run(agent, token), world.run(other, other_token)

    put(world, agent, own_run, token, status=200)
    put(world, agent, other_run, token, status=403)
    put(world, agent, own_run, other_token, status=403)
    put(world, other, own_run, other_token, status=403)

    anonymous = world.client.get(f"/v1/projects/{world.project}/agents/{agent['id']}/screen")
    assert anonymous.status_code == 401
    cross = world.client.get(f"/v1/projects/other-project/agents/{agent['id']}/screen",
                             headers={"Authorization": "Bearer " + token})
    assert cross.status_code == 404


def test_screen_refuses_non_images_and_mismatched_types(world):
    agent = world.agent("NOCA 1")
    token = world.credential(agent)
    run = world.run(agent, token)
    bad = put(world, agent, run, token, raw=b"not an image at all", status=422)
    assert bad["error"]["code"] == "image_unsupported_type"
    mismatch = put(world, agent, run, token, raw=png(), media="image/jpeg", status=422)
    assert mismatch["error"]["code"] == "image_media_type_mismatch"


def test_screen_index_hides_private_agents(world):
    agent, reader = world.agent("Private"), world.agent("Reader")
    token = world.credential(agent)
    run = world.run(agent, token)
    put(world, agent, run, token)
    store = world.app.state.store
    with store.transaction():
        store.db.execute("UPDATE resources SET private_agent=? WHERE id=?", (agent["id"], agent["id"]))
    reader_token = world.credential(reader)
    index = world.call("GET", f"projects/{world.project}/screens", token=reader_token)
    assert index["screens"] == []


def test_screen_rejects_frames_over_the_byte_cap(world):
    agent = world.agent("NOCA 1")
    token = world.credential(agent)
    run = world.run(agent, token)
    oversized = b"\x89PNG\r\n\x1a\n" + b"\x00" * 4_000_000
    body = put(world, agent, run, token, raw=oversized, status=422)
    assert body["error"]["code"] == "image_too_large"


def test_screen_accepts_large_valid_frames(world):
    import random
    rng = random.Random(7)
    noise = bytes(rng.getrandbits(8) for _ in range(700 * 700 * 3))
    big = io.BytesIO()
    Image.frombytes("RGB", (700, 700), noise).save(big, "PNG")
    raw = big.getvalue()
    assert len(raw) > 1_048_576
    agent = world.agent("NOCA 1")
    token = world.credential(agent)
    run = world.run(agent, token)
    body = put(world, agent, run, token, raw=raw)
    assert (body["width"], body["height"]) == (700, 700)
    response = fetch(world, agent)
    assert response.status_code == 200 and response.content == raw
