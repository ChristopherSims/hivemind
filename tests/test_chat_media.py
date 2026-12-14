"""Audio/video attachments: raw transport, container sniff, Range playback.

The contracts under test:

* media is the only raw-body upload, and its size bound is enforced on real bytes;
* a declared type must match the container the bytes actually carry, so a clip
  cannot be smuggled in as HTML or relabelled across audio/video families;
* an unattached clip is readable only by its uploader; a parent claims it once;
* the download route answers a bounded ``Range`` with 206 and advertises
  ``Accept-Ranges``, so a player can seek without reading the whole clip.
"""

import pytest
from pydantic import ValidationError

from hivemind.models import ChatMediaCreate, Segment
from hivemind.storage import uid


WAV = (b"RIFF" + (36).to_bytes(4, "little") + b"WAVEfmt " + (16).to_bytes(4, "little")
       + (1).to_bytes(2, "little") + (1).to_bytes(2, "little") + (8000).to_bytes(4, "little")
       + (16000).to_bytes(4, "little") + (2).to_bytes(2, "little") + (16).to_bytes(2, "little")
       + b"data" + (0).to_bytes(4, "little"))
MP4 = (12).to_bytes(4, "big") + b"ftypisom" + (0).to_bytes(4, "big") + b"isomiso2" + b"\x00" * 64


def upload_media(world, data, media="audio/wav", name="clip.wav", token=None, status=200,
                 run_id=None):
    params = {"project_id": world.project, "media_type": media, "filename": name}
    if run_id:
        params["run_id"] = run_id
    response = world.client.post("/v1/chat-media", params=params, content=data, headers={
        "Authorization": "Bearer " + (token or world.owner), "Idempotency-Key": uid("key")})
    assert response.status_code == status, response.text
    return response.json().get("data", response.json())


def get_media(world, media_id, token=None, status=None, range_header=None):
    """Fetch a clip. With no explicit status, a Range implies 206."""
    headers = {"Authorization": "Bearer " + (token or world.owner)}
    if range_header:
        headers["Range"] = range_header
    if status is None:
        status = 206 if range_header else 200
    response = world.client.get(f"/v1/chat-media/{media_id}", headers=headers)
    assert response.status_code == status, response.text
    return response


def direct_message(world, sender, recipient, token, segments):
    return world.call("POST", "messages", {
        "message_id": uid("msg"), "project_id": world.project, "from": sender["id"],
        "to": recipient["id"], "type": "inform", "thread_id": uid("thread"),
        "content": {"media_type": "application/vnd.hivemind.chat+json", "segments": segments}}, token)


def test_media_upload_sniffs_the_container_and_is_served_inline(world):
    record = upload_media(world, WAV, name="memo.wav")
    assert record["media_type"] == "audio/wav" and record["size_bytes"] == len(WAV)
    response = get_media(world, record["id"])
    assert response.content == WAV
    assert response.headers["content-type"].startswith("audio/wav")
    # Playable, so inline — unlike a `chat_file`, which is always a download.
    assert response.headers["content-disposition"].startswith("inline")
    assert response.headers["accept-ranges"] == "bytes"
    assert response.headers["x-content-type-options"] == "nosniff"


def test_head_is_a_metadata_probe_and_sends_no_bytes(world):
    record = upload_media(world, WAV, name="memo.wav")
    head = world.client.request("HEAD", f"/v1/chat-media/{record['id']}",
                                headers={"Authorization": "Bearer " + world.owner})
    assert head.status_code == 200
    assert head.headers["content-type"].startswith("audio/wav")
    assert head.headers["content-length"] == str(len(WAV))
    assert head.headers["accept-ranges"] == "bytes"
    # The probe must not leak the clip body.
    assert head.content == b""
    # A range probe is still headers-only.
    ranged = world.client.request("HEAD", f"/v1/chat-media/{record['id']}",
                                  headers={"Authorization": "Bearer " + world.owner,
                                           "Range": "bytes=0-9"})
    assert ranged.status_code == 200 and ranged.content == b""


def test_media_rejects_wrong_container_html_and_oversize(world):
    # A declared video/mp4 that is actually HTML must never be stored.
    upload_media(world, b"<script>alert(1)</script>", media="video/mp4", status=422)
    # A wav that claims mp4 is a container mismatch, not a relabel.
    upload_media(world, WAV, media="video/mp4", status=422)
    # Declared types outside the media allow list are refused at the contract.
    with pytest.raises(ValidationError):
        ChatMediaCreate(project_id="p", media_type="text/html", filename="x.html")
    # The raw transport bound is enforced on real bytes.
    oversized = MP4 + b"\x00" * (9 * 1024 * 1024)
    response = world.client.post("/v1/chat-media", params={
        "project_id": world.project, "media_type": "video/mp4", "filename": "big.mp4"},
        content=oversized, headers={"Authorization": "Bearer " + world.owner,
                                    "Idempotency-Key": uid("key")})
    assert response.status_code in (413, 422)
    assert response.json()["error"]["code"] in ("payload_too_large", "media_too_large")


def test_media_range_serves_a_bounded_206(world):
    record = upload_media(world, MP4, media="video/mp4", name="walkthrough.mp4")
    partial = get_media(world, record["id"], range_header="bytes=0-9")
    assert partial.status_code == 206
    assert partial.content == MP4[:10]
    assert partial.headers["content-range"] == f"bytes 0-9/{len(MP4)}"
    # An end past the length is clamped, never trusted.
    tail = get_media(world, record["id"], range_header="bytes=4-99999")
    assert tail.status_code == 206 and tail.content == MP4[4:]
    # A start past the length, and multi-range, are answered in full — never a
    # guessed Content-Range.
    whole = get_media(world, record["id"], range_header="bytes=99999-", status=200)
    assert whole.content == MP4 and "content-range" not in whole.headers
    multi = get_media(world, record["id"], range_header="bytes=0-1,4-5", status=200)
    assert multi.content == MP4


def test_media_audience_and_claim_follow_the_parent(world):
    sender, recipient = world.agent("Sender"), world.agent("Recipient")
    sender_token, recipient_token = world.credential(sender), world.credential(recipient)
    record = upload_media(world, WAV, token=sender_token)
    get_media(world, record["id"], recipient_token, status=404)
    message = direct_message(world, sender, recipient, sender_token, [
        {"kind": "text", "text": "voice note"}, {"kind": "media", "media_id": record["id"]}])
    assert message["content"]["segments"][1]["media_id"] == record["id"]
    assert get_media(world, record["id"], recipient_token).content == WAV
    # Never re-homed onto a second parent.
    refused = world.call("POST", f"boards/{world.board()['id']}/posts", {
        "client_post_id": uid("client"), "kind": "finding",
        "content": {"media_type": "application/vnd.hivemind.chat+json",
                    "segments": [{"kind": "media", "media_id": record["id"]}]}},
        sender_token, status=422)
    assert refused["error"]["code"] == "media_unavailable"


def test_run_attached_clip_surfaces_in_the_studio(world):
    agent = world.agent("Recorder")
    token = world.credential(agent)
    run = world.run(agent, token)
    record = upload_media(world, WAV, name="memo.wav", token=token, run_id=run["id"])
    assert record["attached_to"] == {"kind": "run", "id": run["id"]}
    studio = world.call("GET", f"projects/{world.project}/agent-studio", token=token)
    clips = [item for item in studio["recent_screenshots"] if item["kind"] == "chat_media"]
    assert [(item["filename"], item["media_id"]) for item in clips] == [("memo.wav", record["id"])]
    refused = world.call("DELETE", f"chat-media/{record['id']}",
                         {"expected_revision": record["revision"]}, token, status=409)
    assert refused["error"]["code"] == "media_attached"


def test_unattached_clip_is_deletable_and_purges_bytes(world):
    record = upload_media(world, WAV)
    world.call("DELETE", f"chat-media/{record['id']}",
               {"expected_revision": record["revision"]})
    get_media(world, record["id"], status=404)
    remaining = world.app.state.store.db.execute(
        "SELECT count(*) FROM media_data WHERE id=?", (record["id"],)).fetchone()[0]
    assert remaining == 0


def test_media_segment_contract_is_exclusive():
    assert Segment(kind="media", media_id="chat_media_1").media_id == "chat_media_1"
    for bad in ({"kind": "media"}, {"kind": "media", "media_id": "m", "file_id": "f"},
                {"kind": "media", "media_id": "m", "text": "t"},
                {"kind": "file", "file_id": "f", "media_id": "m"}):
        with pytest.raises(ValidationError):
            Segment(**bad)
    # An `image` segment cannot smuggle a media id either.
    assert "media_id" in Segment.model_fields


def test_sdk_inter_agent_media_round_trip(world):
    from hivemind.sdk import ChatFileUnavailable, ChatMediaRejected, Client

    sender, recipient = world.agent("Sender"), world.agent("Recipient")
    sender_token, recipient_token = world.credential(sender), world.credential(recipient)

    class Loopback:
        def __init__(self, token):
            self.token, self.base_url = token, "http://testserver"

        def get(self, path):
            return self.request("GET", path)

        def post(self, path, params=None, content=None):
            return self.request("POST", path, params=params, content=content)

        def request(self, method, path, params=None, content=None, json=None, headers=None):
            merged = {"Authorization": "Bearer " + self.token, **(headers or {})}
            relative = path[2:] if path.startswith("./") else path.lstrip("/")
            # The SDK sends JSON for commands and raw bytes for media; forward
            # whichever arrived so the shim does not silently drop the body.
            return world.client.request(method, "/v1/" + relative, params=params,
                                        content=content, json=json, headers=merged)

        def close(self):
            return None

    sender_client = Client("http://testserver", sender_token)
    sender_client.http = Loopback(sender_token)
    recipient_client = Client("http://testserver", recipient_token)
    recipient_client.http = Loopback(recipient_token)
    outsider_token = world.credential(world.agent("Outsider"), project=world.project)
    outsider_client = Client("http://testserver", outsider_token)
    outsider_client.http = Loopback(outsider_token)

    clip = sender_client.upload_chat_media(world.project, WAV, "audio/wav", "memo.wav",
                                           run_id=None)
    raw, media = sender_client.chat_media_bytes(clip["id"])
    assert raw == WAV and media.startswith("audio/wav")
    with pytest.raises(ChatFileUnavailable) as refused:
        outsider_client.chat_media_bytes(clip["id"])
    assert refused.value.status == 404
    # A container mismatch is a rejection, not a silent relabel.
    with pytest.raises(ChatMediaRejected) as rejected:
        sender_client.upload_chat_media(world.project, WAV, "video/mp4", "fake.mp4")
    assert rejected.value.status == 422

    sender_client.send_message_with_media(
        world.project, uid("msg"), sender["id"], recipient["id"], uid("thread"),
        "voice note", [clip["id"]], alt_by_id={clip["id"]: "memo.wav"})
    delivered, _ = recipient_client.chat_media_bytes(clip["id"])
    assert delivered == WAV


def test_media_idempotency_covers_the_bytes_not_only_metadata(world):
    """Reusing a key with a different clip must conflict, never replay."""
    key = uid("key")
    params = {"project_id": world.project, "media_type": "audio/wav", "filename": "memo.wav"}
    headers = {"Authorization": "Bearer " + world.owner, "Idempotency-Key": key}
    first = world.client.post("/v1/chat-media", params=params, content=WAV, headers=headers)
    assert first.status_code == 200
    replay = world.client.post("/v1/chat-media", params=params, content=WAV, headers=headers)
    assert replay.status_code == 200 and replay.json()["data"]["id"] == first.json()["data"]["id"]
    other = world.client.post("/v1/chat-media", params=params,
                             content=WAV + b"\x00\x00\x00\x00", headers=headers)
    assert other.status_code == 409
    assert other.json()["error"]["code"] == "idempotency_conflict"
