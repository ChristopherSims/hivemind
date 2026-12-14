"""Chat images: verified bytes, per-parent authorization, three transports.

The contracts under test are the ones the feature promises:

* declared media types are never trusted — the bytes are sniffed and a mismatch,
  an unsupported format, or a decode failure is refused;
* an image is readable exactly when its parent is, and an unattached upload is
  readable only by its uploader (admins excepted);
* an image can be claimed once, only by its author, only by a parent that
  references it, and never re-homed onto a wider audience;
* the bytes are served as a binary response with an unspoofable content type,
  never inside the JSON envelope;
* deleting the image removes the bytes.
"""
import base64
import io
from urllib.parse import quote

import pytest
from PIL import Image
from pydantic import ValidationError

from hivemind.storage import Problem, uid


def png(width=24, height=16, color=(20, 140, 90)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, "PNG")
    return buffer.getvalue()


def jpeg(width=20, height=20) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), (1, 2, 3)).save(buffer, "JPEG")
    return buffer.getvalue()


def upload(world, raw, token=None, media="image/png", alt="", status=200):
    return world.call("POST", "chat-images", {
        "project_id": world.project, "media_type": media,
        "data_base64": base64.b64encode(raw).decode(), "alt_text": alt}, token, status=status)


def fetch(world, image_id, token=None, status=200):
    response = world.client.get(f"/v1/chat-images/{image_id}", headers={
        "Authorization": "Bearer " + (token or world.owner)})
    assert response.status_code == status, response.text
    return response


def fetch_file(world, file_id, token=None, status=200):
    response = world.client.get(f"/v1/chat-files/{file_id}", headers={
        "Authorization": "Bearer " + (token or world.owner)})
    assert response.status_code == status, response.text
    return response


def direct_message(world, sender, recipient, token, segments):
    return world.call("POST", "messages", {
        "message_id": uid("msg"), "project_id": world.project, "from": sender["id"],
        "to": recipient["id"], "type": "inform", "thread_id": uid("thread"),
        "content": {"media_type": "application/vnd.hivemind.chat+json", "segments": segments}}, token)


def test_upload_sniffs_type_and_reports_dimensions(world):
    raw = png(24, 16)
    image = upload(world, raw, alt="Navigation screenshot")
    assert image["media_type"] == "image/png"
    assert (image["width"], image["height"]) == (24, 16)
    assert image["size_bytes"] == len(raw)
    assert "data_base64" not in image and "content" not in image
    # The bytes are served separately, never inside the JSON envelope.
    response = fetch(world, image["id"])
    assert response.content == raw
    assert response.headers["content-type"].startswith("image/png")
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["cache-control"] == "private, no-store"
    assert "sandbox" in response.headers["content-security-policy"]


def test_declared_type_mismatch_and_non_images_are_refused(world):
    raw = png()
    mismatch = upload(world, raw, media="image/jpeg", status=422)
    assert mismatch["error"]["code"] == "image_media_type_mismatch"
    # HTML with an image-ish name never becomes an image.
    assert upload(world, b"<script>alert(1)</script>", status=422)["error"]["code"] == \
        "image_unsupported_type"
    assert upload(world, b"", status=422)["error"]["code"] == "invalid_request"
    assert upload(world, jpeg(), media="image/png", status=422)["error"]["code"] == \
        "image_media_type_mismatch"


def test_jpeg_is_accepted_under_its_real_type(world):
    image = upload(world, jpeg(), media="image/jpeg")
    assert image["media_type"] == "image/jpeg"
    assert fetch(world, image["id"]).headers["content-type"].startswith("image/jpeg")


def test_oversized_and_malformed_bodies_are_refused(world):
    huge = b"\x89PNG\r\n\x1a\n" + b"0" * (512 * 1024 + 8)
    assert upload(world, huge, status=422)["error"]["code"] == "image_too_large"
    invalid = world.call("POST", "chat-images", {
        "project_id": world.project, "media_type": "image/png",
        "data_base64": "not-base64!!"}, status=422)
    assert invalid["error"]["code"] == "image_encoding_invalid"


def test_undecodable_image_is_refused_without_leaking_parser_detail(world):
    truncated = png()[:40]
    error = upload(world, truncated, status=422)["error"]
    assert error["code"] == "image_invalid"
    assert "PIL" not in error["message"] and "Image" not in error["message"]


def test_board_post_claims_the_image_once(world):
    image = upload(world, png())
    post = world.post(segments=[{"kind": "text", "text": "see"},
                                {"kind": "image", "image_id": image["id"]}])
    assert any(segment.get("image_id") == image["id"] for segment in post["content"]["segments"])
    # Reusing an already-claimed image on another post is refused.
    second = world.call("POST", f"boards/{world.board()['id']}/posts", {
        "client_post_id": uid("client"), "kind": "finding",
        "content": {"media_type": "application/vnd.hivemind.chat+json",
                    "segments": [{"kind": "image", "image_id": image["id"]}]}}, status=422)
    assert second["error"]["code"] == "image_unavailable"


def test_someone_elses_upload_cannot_be_claimed(world):
    owner, thief = world.agent("Uploader"), world.agent("Thief")
    owner_token, thief_token = world.credential(owner), world.credential(thief)
    image = upload(world, png(), owner_token)
    # Another principal's upload is invisible, so the answer is the same as for
    # an id that never existed: no existence disclosure.
    attempt = world.call("POST", f"boards/{world.board()['id']}/posts", {
        "client_post_id": uid("client"), "kind": "finding",
        "content": {"media_type": "application/vnd.hivemind.chat+json",
                    "segments": [{"kind": "image", "image_id": image["id"]}]}}, thief_token, status=404)
    assert attempt["error"]["code"] == "not_found"


def test_direct_message_carries_images_and_audience_governs_reads(world):
    sender, recipient, outsider = (world.agent("Sender"), world.agent("Recipient"),
                                   world.agent("Outsider"))
    sender_token, recipient_token = world.credential(sender), world.credential(recipient)
    outsider_token = world.credential(outsider, project=world.project)
    image = upload(world, png(), sender_token)
    # Before the message exists the upload is private to its uploader.
    fetch(world, image["id"], recipient_token, status=404)
    message = direct_message(world, sender, recipient, sender_token, [
        {"kind": "text", "text": "screenshot"}, {"kind": "image", "image_id": image["id"]}])
    assert message["content"]["segments"][1]["image_id"] == image["id"]
    # The addressee reads the bytes with its own credential.
    assert fetch(world, image["id"], recipient_token).content == png()
    # A third party does not: indistinguishable from a missing image.
    assert fetch(world, image["id"], outsider_token, status=404).json()["error"]["code"] == "not_found"
    assert fetch(world, image["id"], world.owner).status_code == 200


def test_mentions_stay_unsupported_on_direct_messages(world):
    sender, recipient = world.agent("Sender"), world.agent("Recipient")
    token = world.credential(sender)
    rejected = world.call("POST", "messages", {
        "message_id": uid("msg"), "project_id": world.project, "from": sender["id"],
        "to": recipient["id"], "type": "inform", "thread_id": uid("thread"),
        "content": {"media_type": "application/vnd.hivemind.chat+json",
                    "segments": [{"kind": "agent_mention", "agent_id": recipient["id"]}]}},
        token, status=422)
    assert rejected["error"]["code"] == "invalid_request"


def test_image_segments_reject_ambiguous_shapes(world):
    from hivemind import models as m
    for segment in ({"kind": "image"}, {"kind": "image", "image_id": "i", "text": "t"},
                    {"kind": "text", "text": "x", "image_id": "i"},
                    {"kind": "agent_mention", "agent_id": "a", "image_id": "i"}):
        with pytest.raises(ValueError):
            m.Segment.model_validate(segment)
    assert m.Segment.model_validate({"kind": "image", "image_id": "img"}).image_id == "img"


def test_deleting_an_image_removes_bytes(world):
    image = upload(world, png())
    world.call("DELETE", f"chat-images/{image['id']}", {"expected_revision": image["revision"]})
    assert world.app.state.store.db.execute(
        "SELECT COUNT(*) FROM image_data WHERE id=?", (image["id"],)).fetchone()[0] == 0
    fetch(world, image["id"], status=404)


def test_image_metadata_is_bounded_and_never_contains_bytes(world):
    image = upload(world, png(300, 200), alt="Wide screenshot")
    assert image["alt_text"] == "Wide screenshot"
    stored = world.app.state.store.db.execute(
        "SELECT body FROM resources WHERE id=?", (image["id"],)).fetchone()[0]
    body = stored if isinstance(stored, str) else stored.decode()
    assert "data_base64" not in body
    # Bytes live in the side table, never in the searchable canonical body.
    assert "\"bytes\"" not in body and "iVBOR" not in body
    # Chat listing stays small: the row carries metadata only.
    assert len(stored) < 1024


def test_upload_requires_project_access(world):
    other = world.credential(role="agent", project=world.project)
    world.call("POST", "chat-images", {"project_id": "project_other", "media_type": "image/png",
                                       "data_base64": base64.b64encode(png()).decode()},
               other, status=404)


def test_claiming_an_image_the_parent_does_not_reference_is_refused(world):
    """Belt-and-braces: the service refuses even if a caller bypasses the route."""
    image = upload(world, png())
    post = world.post(text="no image here")
    principal = dict(world.app.state.store.db.execute("SELECT * FROM principals LIMIT 1").fetchone())
    with pytest.raises(Problem) as failure:
        world.app.state.service.claim_images(principal, world.project, {
            "segments": [{"kind": "image", "image_id": image["id"]}]}, "board_post", post["id"])
    assert failure.value.code == "image_not_referenced"


def test_inter_agent_transport_round_trip_over_the_sdk(world):
    """The exact inter-agent path: A uploads, sends over HTTP, B fetches bytes.

    Uses the SDK against the real app so the claim/read pair is proven end to end
    rather than through internal helpers. B's read is byte-identical to A's
    upload, and a third agent gets an error, not empty bytes.
    """
    from hivemind.sdk import Client

    sender, recipient, outsider = world.agent("Sender"), world.agent("Recipient"), world.agent("Outsider")
    sender_token = world.credential(sender)
    recipient_token = world.credential(recipient)
    outsider_token = world.credential(outsider)

    class Loopback:
        """The SDK's HTTP client, pointed at the in-process TestClient."""

        def __init__(self, token):
            self.token, self.base_url = token, "http://testserver"

        def get(self, path):
            return self.request("GET", path)

        def request(self, method, path, json=None, headers=None):
            merged = {"Authorization": "Bearer " + self.token, **(headers or {})}
            # ``lstrip`` strips characters, not a prefix: strip the exact "./".
            relative = path[2:] if path.startswith("./") else path.lstrip("/")
            return world.client.request(method, "/v1/" + relative, json=json, headers=merged)

        def close(self):
            return None

    sender_client = Client("http://testserver", sender_token)
    sender_client.http = Loopback(sender_token)
    raw = png(18, 12)
    image = sender_client.upload_chat_image(world.project, raw, "image/png", "Round trip")
    message = sender_client.send_message_with_images(
        world.project, uid("msg"), sender["id"], recipient["id"], uid("thread"),
        "here is the screenshot", [image["id"]], alt_by_id={image["id"]: "Round trip"})
    assert message["content"]["segments"][1] == {
        "kind": "image", "image_id": image["id"], "alt": "Round trip"}

    recipient_client = Client("http://testserver", recipient_token)
    recipient_client.http = Loopback(recipient_token)
    data, media_type = recipient_client.chat_image_bytes(image["id"])
    assert data == raw
    assert media_type.startswith("image/png")

    outsider_client = Client("http://testserver", outsider_token)
    outsider_client.http = Loopback(outsider_token)
    from hivemind.sdk import ChatImageUnavailable
    with pytest.raises(ChatImageUnavailable) as refusal:
        outsider_client.chat_image_bytes(image["id"])
    assert refusal.value.status == 404


# ---------------------------------------------------------------------------
# Run-attached screenshots (live studio surface)
# ---------------------------------------------------------------------------

def test_run_scoped_upload_is_attached_and_audience_follows_the_run(world):
    agent = world.agent("Studio worker")
    token = world.credential(agent)
    run = world.run(agent, token)
    reader = world.agent("Run reader")
    reader_token = world.credential(reader)
    image = world.call("POST", "chat-images", {
        "project_id": world.project, "media_type": "image/png",
        "data_base64": base64.b64encode(png(40, 30)).decode(), "alt_text": "Navigation layout",
        "run_id": run["id"]}, token)
    assert image["attached_to"] == {"kind": "run", "id": run["id"]}
    # A run screenshot is never claimable and never re-homed by a chat parent.
    refused = world.call("POST", f"boards/{world.board()['id']}/posts", {
        "client_post_id": uid("client"), "kind": "finding",
        "content": {"media_type": "application/vnd.hivemind.chat+json",
                    "segments": [{"kind": "image", "image_id": image["id"]}]}},
        reader_token, status=422)
    assert refused["error"]["code"] == "image_unavailable"
    assert fetch(world, image["id"], token).content == png(40, 30)


def test_screenshots_appear_in_the_studio_only_for_readers_of_the_run(world):
    agent = world.agent("Studio worker")
    token = world.credential(agent)
    run = world.run(agent, token)
    world.call("POST", "chat-images", {
        "project_id": world.project, "media_type": "image/png",
        "data_base64": base64.b64encode(png(40, 30)).decode(), "alt_text": "Navigation layout",
        "run_id": run["id"]}, token)
    other = world.agent("Peeker")
    peeker = world.credential(other)
    world.call("POST", "chat-images", {
        "project_id": world.project, "media_type": "image/png",
        "data_base64": base64.b64encode(png(12, 12)).decode(), "alt_text": "Private", "run_id": run["id"]},
        peeker, status=403)
    studio = world.call("GET", f"projects/{world.project}/agent-studio", token=token)
    shots = [shot for shot in studio["recent_screenshots"] if shot["run_id"] == run["id"]]
    assert [shot["alt_text"] for shot in shots] == ["Navigation layout"]
    assert shots[0]["agent_id"] == agent["id"]
    assert studio["honesty"]["screenshots_are_agent_provided"] is True
    assert studio["limits"]["screenshots"] == 40
    # Same-project peers may read the run, so they see the screenshot too: the
    # rule is the run's audience, not the uploader's identity.
    peer = world.call("GET", f"projects/{world.project}/agent-studio", token=peeker)
    assert [shot["image_id"] for shot in peer["recent_screenshots"]] == [shots[0]["image_id"]]
    # A run that is not readable hides its image as well.
    with world.app.state.store.transaction():
        world.app.state.store.db.execute(
            "UPDATE resources SET private_agent=? WHERE id=?", (agent["id"], run["id"]))
    hidden = world.call("GET", f"projects/{world.project}/agent-studio", token=peeker)
    assert hidden["recent_screenshots"] == []
    assert all(not item.get("screenshots") for item in hidden["agents"])


def test_run_scoped_upload_refuses_a_run_it_may_not_attach_to(world):
    agent = world.agent("Owner")
    token = world.credential(agent)
    run = world.run(agent, token)
    other = world.agent("Intruder")
    intruder = world.credential(other)
    world.call("POST", "chat-images", {
        "project_id": world.project, "media_type": "image/png",
        "data_base64": base64.b64encode(png()).decode(), "alt_text": "x", "run_id": run["id"]},
        intruder, status=403)
    assert world.call("GET", f"projects/{world.project}/agent-studio", token=intruder)["recent_screenshots"] == []


# ---------------------------------------------------------------------------
# Non-image attachments (files)
# ---------------------------------------------------------------------------

def text_file(data=b"build finished: ok\n", name="build.log"):
    return data, name


def upload_file(world, data=None, name="build.log", token=None, media="text/plain", status=200,
                run_id=None):
    data = data if data is not None else b"build finished: ok\n"
    body = {"project_id": world.project, "media_type": media,
            "data_base64": base64.b64encode(data).decode(), "filename": name,
            "alt_text": name}
    if run_id:
        body["run_id"] = run_id
    return world.call("POST", "chat-files", body, token, status=status)


def test_file_upload_is_download_only_and_never_inline(world):
    body, name = text_file()
    record = upload_file(world, body, name)
    assert record["filename"] == name and record["size_bytes"] == len(body)
    response = fetch_file(world, record["id"], status=200)
    assert response.content == body
    assert response.headers["content-disposition"] == f'attachment; filename="{name}"'
    assert response.headers["x-content-type-options"] == "nosniff"
    # A renderable type is refused at the contract, so no file can be smuggled
    # in as something a browser would execute.
    world.call("POST", "chat-files", {
        "project_id": world.project, "media_type": "text/html",
        "data_base64": base64.b64encode(b"<script>").decode(), "filename": "x.html"}, status=422)


def test_file_is_claimable_once_and_governed_by_its_parent(world):
    sender, recipient = world.agent("Sender"), world.agent("Recipient")
    sender_token, recipient_token = world.credential(sender), world.credential(recipient)
    record = upload_file(world, token=sender_token)
    # Before the message exists the upload is private to its uploader.
    fetch_file(world, record["id"], recipient_token, status=404)
    message = direct_message(world, sender, recipient, sender_token, [
        {"kind": "text", "text": "build log"}, {"kind": "file", "file_id": record["id"]}])
    assert message["content"]["segments"][1]["file_id"] == record["id"]
    # The addressee reads it with its own credential, as a download.
    fetched = fetch_file(world, record["id"], recipient_token)
    assert fetched.content == b"build finished: ok\n"
    assert fetched.headers["content-disposition"].startswith("attachment;")
    # It can never be re-homed onto a second parent.
    refused = world.call("POST", f"boards/{world.board()['id']}/posts", {
        "client_post_id": uid("client"), "kind": "finding",
        "content": {"media_type": "application/vnd.hivemind.chat+json",
                    "segments": [{"kind": "file", "file_id": record["id"]}]}},
        sender_token, status=422)
    assert refused["error"]["code"] == "file_unavailable"


def test_run_attached_file_surfaces_in_the_studio(world):
    agent = world.agent("Studio worker")
    token = world.credential(agent)
    run = world.run(agent, token)
    record = upload_file(world, b"coverage: 91%\n", "coverage.txt", token=token, run_id=run["id"])
    assert record["attached_to"] == {"kind": "run", "id": run["id"]}
    studio = world.call("GET", f"projects/{world.project}/agent-studio", token=token)
    files = [item for item in studio["recent_screenshots"] if item["kind"] == "chat_file"]
    assert [(item["filename"], item["size_bytes"]) for item in files] == [("coverage.txt", 14)]
    assert files[0]["file_id"] == record["id"] and files[0]["image_id"] is None
    # Deleting an attached file is refused — the run owns the audience now.
    refused = world.call("DELETE", f"chat-files/{record['id']}",
                         {"expected_revision": record["revision"]}, token, status=409)
    assert refused["error"]["code"] == "file_attached"


def test_unattached_file_is_deletable_and_purges_bytes(world):
    record = upload_file(world)
    world.call("DELETE", f"chat-files/{record['id']}",
               {"expected_revision": record["revision"]})
    fetch_file(world, record["id"], status=404)
    remaining = world.app.state.store.db.execute(
        "SELECT count(*) FROM file_data WHERE id=?", (record["id"],)).fetchone()[0]
    assert remaining == 0


def test_sdk_inter_agent_file_round_trip(world):
    from hivemind.sdk import Client, ChatFileUnavailable

    sender, recipient = world.agent("Sender"), world.agent("Recipient")
    sender_token, recipient_token = world.credential(sender), world.credential(recipient)
    outsider = world.credential(world.agent("Outsider"), project=world.project)

    class Loopback:
        """The SDK's HTTP client, pointed at the in-process TestClient."""

        def __init__(self, token):
            self.token, self.base_url = token, "http://testserver"

        def get(self, path):
            return self.request("GET", path)

        def request(self, method, path, json=None, headers=None):
            merged = {"Authorization": "Bearer " + self.token, **(headers or {})}
            # ``lstrip`` strips characters, not a prefix: strip the exact "./".
            relative = path[2:] if path.startswith("./") else path.lstrip("/")
            return world.client.request(method, "/v1/" + relative, json=json, headers=merged)

        def close(self):
            return None

    sender_client = Client("http://testserver", sender_token)
    sender_client.http = Loopback(sender_token)
    recipient_client = Client("http://testserver", recipient_token)
    recipient_client.http = Loopback(recipient_token)
    outsider_client = Client("http://testserver", outsider)
    outsider_client.http = Loopback(outsider)

    record = sender_client.upload_chat_file(
        world.project, b"log line\n", "text/plain", "run.log")
    # Unattached, so only the uploader may read it yet.
    own_bytes, media = sender_client.chat_file_bytes(record["id"])
    # The framework appends a charset to text media; the type prefix is what the
    # client contract promises.
    assert media.startswith("text/plain") and own_bytes == b"log line\n"
    with pytest.raises(ChatFileUnavailable) as refused:
        outsider_client.chat_file_bytes(record["id"])
    assert refused.value.status == 404
    sender_client.send_message_with_files(
        world.project, uid("msg"), sender["id"], recipient["id"], uid("thread"),
        "log attached", [record["id"]], alt_by_id={record["id"]: "run.log"})
    # After the message exists the addressee reads the same bytes.
    delivered, _ = recipient_client.chat_file_bytes(record["id"])
    assert delivered == b"log line\n"


def test_non_ascii_filename_is_served_and_survives_the_header(world):
    """Header values are latin-1 on the wire; a UTF-8 name must still download."""
    record = upload_file(world, b"report\n", "报告.pdf", media="application/pdf")
    assert record["filename"] == "报告.pdf"
    response = fetch_file(world, record["id"], status=200)
    disposition = response.headers["content-disposition"]
    assert disposition.startswith("attachment; filename=")
    # The ASCII fallback is header-safe, and the real name rides filename*.
    ascii_part = disposition.split("; filename*=")[0]
    assert ascii_part.isascii() and "报告" not in ascii_part
    assert "filename*=UTF-8''" in disposition
    assert quote("报告.pdf", safe="") in disposition
    assert response.content == b"report\n"


def test_filename_with_quotes_or_newlines_is_refused():
    from hivemind.models import ChatFileCreate

    for bad in ('a"b.txt', "a\rb.txt", "a\nb.txt", "../x.txt", "C:/x.txt", ""):
        with pytest.raises(ValidationError):
            ChatFileCreate(project_id="p", media_type="text/plain",
                           data_base64="aaaaaaaa", filename=bad)


def test_sdk_helpers_forward_the_callers_idempotency_key(world):
    """A supplied key must make a retry replay, not post a duplicate message."""
    from hivemind.sdk import Client

    sender, recipient = world.agent("Sender"), world.agent("Recipient")
    sender_token = world.credential(sender)
    record = upload_file(world, token=sender_token)
    key = uid("key")
    message_id = uid("msg")
    thread = uid("thread")

    class Loopback:
        def __init__(self):
            self.base_url = "http://testserver"

        def get(self, path, **kwargs):
            return self.request("GET", path, **kwargs)

        def request(self, method, path, params=None, content=None, json=None, headers=None):
            headers = {"Authorization": "Bearer " + sender_token, **(headers or {})}
            relative = path[2:] if path.startswith("./") else path.lstrip("/")
            return world.client.request(method, "/v1/" + relative, params=params,
                                        content=content, json=json, headers=headers)

        def close(self):
            pass

    client = Client("http://testserver", sender_token)
    client.http = Loopback()
    first = client.send_message_with_files(
        world.project, message_id, sender["id"], recipient["id"], thread,
        "log", [record["id"]], key=key)
    replay = client.send_message_with_files(
        world.project, message_id, sender["id"], recipient["id"], thread,
        "log", [record["id"]], key=key)
    assert first["message_id"] == replay["message_id"] == message_id
    count = world.app.state.store.db.execute(
        "SELECT count(*) FROM resources WHERE kind='message' AND id=?", (message_id,)).fetchone()[0]
    assert count == 1
