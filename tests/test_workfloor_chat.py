"""Workfloor chat capability: merged feed, operator sends and agent quick messages."""
import base64
import io
import json

from PIL import Image

from hivemind import capabilities
from hivemind.storage import uid

WAV = (b"RIFF" + (36).to_bytes(4, "little") + b"WAVEfmt " + (16).to_bytes(4, "little")
       + (1).to_bytes(2, "little") + (1).to_bytes(2, "little") + (8000).to_bytes(4, "little")
       + (16000).to_bytes(4, "little") + (2).to_bytes(2, "little") + (16).to_bytes(2, "little")
       + b"data" + (0).to_bytes(4, "little"))


def _feed_path(world, query=""):
    return f"projects/{world.project}/workfloor-messages{query}"


def _operator_path(world):
    return f"projects/{world.project}/workfloor-messages"


def _other_project_agent(world):
    """Create a second project row and one agent in it via the admin token."""
    other = uid("project")
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?, ?)", (other, "Other"))
    agent = world.call("POST", "agents", {"project_id": other, "display_name": "Foreign"})
    return other, agent


def test_operator_post_creates_item_visible_in_get(world):
    ada = world.agent("Ada")
    item = world.call("POST", _operator_path(world), {"to": ada["id"], "text": "Hello Ada"})
    assert set(item) == {"id", "seq", "kind", "from", "to", "text", "created_at", "demo"}
    assert item["id"].startswith("wfmsg_")
    assert item["kind"] == "operator" and item["from"] == "operator"
    assert item["to"] == ada["id"]
    assert item["text"] == "Hello Ada" and item["demo"] is False
    assert isinstance(item["seq"], int) and item["seq"] >= 1
    assert item["created_at"].endswith("Z")

    data = world.call("GET", _feed_path(world))
    assert data["items"] == [item]
    assert data["cursor"] == item["seq"]


def test_operator_post_is_idempotent_by_key(world):
    ada = world.agent("Ada")
    body = {"to": ada["id"], "text": "Only once"}
    first = world.call("POST", _operator_path(world), body, key="wf-key-1")
    second = world.call("POST", _operator_path(world), body, key="wf-key-1")
    assert second == first
    assert world.call("GET", _feed_path(world))["items"] == [first]
    error = world.call("POST", _operator_path(world),
                       {"to": ada["id"], "text": "Different"}, key="wf-key-1", status=409)
    assert error["error"]["code"] == "idempotency_conflict"


def test_operator_text_is_normalized_and_bounded(world):
    ada = world.agent("Ada")
    item = world.call("POST", _operator_path(world),
                      {"to": ada["id"], "text": "  Line one\r\n\tline\ttwo   end  "})
    assert item["text"] == "Line one line two end"

    text = "a" * 280
    assert world.call("POST", _operator_path(world),
                      {"to": ada["id"], "text": text})["text"] == text

    error = world.call("POST", _operator_path(world),
                       {"to": ada["id"], "text": "a" * 281}, status=422)
    assert error["error"]["code"] == "invalid_request"
    for blank in ("", "   ", "\n\r\n", "\t  \n"):
        error = world.call("POST", _operator_path(world),
                           {"to": ada["id"], "text": blank}, status=422)
        assert error["error"]["code"] == "invalid_request"
    # Only the normalized 1-char and 280-char messages were stored.
    assert len(world.call("GET", _feed_path(world))["items"]) == 2


def test_operator_rejects_unknown_and_foreign_targets(world):
    world.agent("Ada")
    error = world.call("POST", _operator_path(world),
                       {"to": uid("agent"), "text": "Hi"}, status=404)
    assert error["error"]["code"] == "not_found"
    _other, foreign = _other_project_agent(world)
    error = world.call("POST", _operator_path(world),
                       {"to": foreign["id"], "text": "Hi"}, status=404)
    assert error["error"]["code"] == "not_found"
    assert world.call("GET", _feed_path(world))["items"] == []


def test_agent_principal_is_refused_on_operator_route_and_feed(world):
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    token = world.credential(ada)
    error = world.call("POST", _operator_path(world),
                       {"to": bram["id"], "text": "Hi"}, token=token, status=403)
    assert error["error"]["code"] == "forbidden"
    error = world.call("GET", _feed_path(world), token=token, status=403)
    assert error["error"]["code"] == "forbidden"
    assert world.call("GET", _feed_path(world))["items"] == []


def test_agent_quick_message_as_self_other_and_admin(world):
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    ada_token = world.credential(ada)
    bram_token = world.credential(bram)
    route = f"agents/{ada['id']}/workfloor-messages"

    item = world.call("POST", route, {"text": "  Quick\r\nupdate "}, token=ada_token)
    assert item["kind"] == "agent_chat" and item["from"] == ada["id"] and item["to"] is None
    assert item["text"] == "Quick update" and item["demo"] is False
    assert item["id"].startswith("wfmsg_")

    error = world.call("POST", route, {"text": "Impersonating"}, token=bram_token, status=403)
    assert error["error"]["code"] == "forbidden"

    admin_item = world.call("POST", route, {"text": "Admin note"}, token=world.owner)
    assert admin_item["from"] == ada["id"] and admin_item["kind"] == "agent_chat"

    error = world.call("POST", f"agents/{uid('agent')}/workfloor-messages",
                       {"text": "x"}, token=world.owner, status=404)
    assert error["error"]["code"] == "not_found"

    texts = {entry["text"] for entry in world.call("GET", _feed_path(world))["items"]}
    assert texts == {"Quick update", "Admin note"}


def test_agent_to_agent_message_and_self_target_rejected(world):
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    ada_token = world.credential(ada)
    route = f"agents/{ada['id']}/workfloor-messages"

    item = world.call("POST", route, {"to": bram["id"], "text": "Courier hello"},
                      token=ada_token)
    assert item["kind"] == "agent_message"
    assert item["from"] == ada["id"] and item["to"] == bram["id"]

    error = world.call("POST", route, {"to": ada["id"], "text": "Self"},
                       token=ada_token, status=422)
    assert error["error"]["code"] == "workfloor_self_message"

    error = world.call("POST", route, {"to": uid("agent"), "text": "Ghost"},
                       token=ada_token, status=404)
    assert error["error"]["code"] == "not_found"

    _other, foreign = _other_project_agent(world)
    error = world.call("POST", route, {"to": foreign["id"], "text": "Foreign"},
                       token=ada_token, status=404)
    assert error["error"]["code"] == "not_found"
    error = world.call("POST", route, {"to": foreign["id"], "text": "Foreign"},
                       token=world.owner, status=404)
    assert error["error"]["code"] == "not_found"

    error = world.call("POST", route, {"text": "a" * 281}, token=ada_token, status=422)
    assert error["error"]["code"] == "invalid_request"


def test_feed_merges_real_message_rows_as_agent_message(world):
    ada = world.agent("Ada")
    bram = world.agent("Bram")
    ada_token = world.credential(ada)
    message_id = uid("message")
    world.call("POST", "messages", {
        "message_id": message_id, "project_id": world.project,
        "from": ada["id"], "to": bram["id"], "type": "inform",
        "thread_id": uid("thread"),
        "content": {"media_type": "text/plain", "text": "Durable hello"},
    }, token=ada_token)
    rich_id = uid("message")
    world.call("POST", "messages", {
        "message_id": rich_id, "project_id": world.project,
        "from": ada["id"], "to": bram["id"], "type": "inform",
        "thread_id": uid("thread2"),
        "content": {"media_type": "application/vnd.hivemind.chat+json",
                    "segments": [{"kind": "text", "text": "Rich hello"}]},
    }, token=ada_token)
    operator_item = world.call("POST", _operator_path(world),
                               {"to": bram["id"], "text": "Operator hello"})

    store = world.app.state.store
    admin_id = store.db.execute(
        "SELECT id FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone()[0]
    # A raw message row whose sender is not a live agent in this project is skipped.
    ghost_id = uid("message")
    store.save("message", world.project, admin_id, {
        "id": ghost_id, "project_id": world.project, "from": "ghost", "to": bram["id"],
        "content": {"media_type": "text/plain", "text": "Ghost hello"}})

    data = world.call("GET", _feed_path(world))
    seqs = [item["seq"] for item in data["items"]]
    assert seqs == sorted(seqs)
    merged = [item for item in data["items"]
              if item["kind"] == "agent_message" and item["from"] == ada["id"]]
    assert [item["id"] for item in merged] == [message_id, rich_id]
    assert [item["text"] for item in merged] == ["Durable hello", "Rich hello"]
    for item in merged:
        assert item["to"] == bram["id"] and item["demo"] is False
        assert item["created_at"].endswith("Z")
    assert all(item["id"] != ghost_id for item in data["items"])
    assert any(item["id"] == operator_item["id"] and item["kind"] == "operator"
               for item in data["items"])


def test_after_cursor_pagination_and_limit_bounding(world):
    ada = world.agent("Ada")
    items = [world.call("POST", _operator_path(world),
                        {"to": ada["id"], "text": f"msg {index}"}) for index in range(5)]
    seqs = [item["seq"] for item in items]

    first = world.call("GET", _feed_path(world, "?limit=2"))
    assert [item["text"] for item in first["items"]] == ["msg 3", "msg 4"]
    assert [item["seq"] for item in first["items"]] == seqs[3:]
    assert first["cursor"] == seqs[-1]

    empty = world.call("GET", _feed_path(world, f"?limit=2&after={first['cursor']}"))
    assert empty["items"] == [] and empty["cursor"] == first["cursor"]

    page = world.call("GET", _feed_path(world, f"?limit=2&after={seqs[1]}"))
    assert [item["text"] for item in page["items"]] == ["msg 2", "msg 3"]
    assert [item["seq"] for item in page["items"]] == seqs[2:4]
    assert page["cursor"] == seqs[3]

    walk = world.call("GET", _feed_path(world, "?limit=10&after=0"))
    assert [item["seq"] for item in walk["items"]] == seqs
    assert walk["cursor"] == seqs[-1]

    for query in ("?limit=0", "?limit=201", "?limit=9999", "?after=-1"):
        error = world.call("GET", _feed_path(world, query), status=422)
        assert error["error"]["code"] == "invalid_request"


def test_deleted_rows_are_skipped_in_feed(world):
    ada = world.agent("Ada")
    keep = world.call("POST", _operator_path(world), {"to": ada["id"], "text": "Keep"})
    drop = world.call("POST", _operator_path(world), {"to": ada["id"], "text": "Delete"})
    store = world.app.state.store
    with store.lock:
        admin = dict(store.db.execute(
            "SELECT * FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone())
        row = store.raw(drop["id"], "workfloor_message")
    store.delete(drop["id"], admin, row["revision"])
    data = world.call("GET", _feed_path(world))
    assert [item["id"] for item in data["items"]] == [keep["id"]]
    assert data["cursor"] == keep["seq"]


def test_workfloor_chat_is_registered_in_feature_modules(world):
    assert "workfloor_chat" in capabilities.FEATURE_MODULES
    assert "workfloor_chat" in capabilities.INSTALLED_FEATURE_MODULES
    paths = {getattr(route, "path", None) for route in world.app.router.routes}
    assert "/v1/projects/{project_id}/workfloor-messages" in paths
    assert "/v1/agents/{agent_id}/workfloor-messages" in paths


def _png():
    buffer = io.BytesIO()
    Image.new("RGB", (12, 8), (30, 120, 200)).save(buffer, "PNG")
    return buffer.getvalue()


def _upload_image(world, token=None, raw=None, alt=""):
    raw = raw if raw is not None else _png()
    return world.call("POST", "chat-images", {
        "project_id": world.project, "media_type": "image/png",
        "data_base64": base64.b64encode(raw).decode(), "alt_text": alt}, token)


def _upload_file(world, token=None, data=b"hello attachment\n", name="note.txt", project=None):
    return world.call("POST", "chat-files", {
        "project_id": project or world.project, "media_type": "text/plain",
        "data_base64": base64.b64encode(data).decode(), "filename": name,
        "alt_text": name}, token)


def _upload_media(world, token=None, data=WAV, name="clip.wav"):
    response = world.client.post("/v1/chat-media", params={
        "project_id": world.project, "media_type": "audio/wav", "filename": name},
        content=data, headers={"Authorization": "Bearer " + (token or world.owner),
                               "Idempotency-Key": uid("key")})
    assert response.status_code == 200, response.text
    return response.json().get("data", response.json())


def _fetch(world, path, token=None, status=200):
    response = world.client.get("/v1/" + path, headers={
        "Authorization": "Bearer " + (token or world.owner)})
    assert response.status_code == status, response.text
    return response


def test_operator_floor_message_without_target(world):
    world.agent("Ada")
    omitted = world.call("POST", _operator_path(world), {"text": "Hello whole floor"})
    assert set(omitted) == {"id", "seq", "kind", "from", "to", "text", "created_at", "demo"}
    assert omitted["kind"] == "operator" and omitted["from"] == "operator"
    assert omitted["to"] is None and omitted["text"] == "Hello whole floor"
    assert "mentions" not in omitted and "attachments" not in omitted

    explicit = world.call("POST", _operator_path(world),
                          {"to": None, "text": "Explicit null", "mentions": []})
    assert explicit["kind"] == "operator" and explicit["to"] is None
    assert "mentions" not in explicit and "attachments" not in explicit
    feed = world.call("GET", _feed_path(world))
    assert feed["items"] == [omitted, explicit]


def test_operator_requires_text_or_attachments(world):
    ada = world.agent("Ada")
    for body in ({"to": ada["id"]}, {"text": "   "}, {}, {"mentions": [ada["id"]]},
                 {"attachments": []}, {"to": ada["id"], "text": ""}):
        error = world.call("POST", _operator_path(world), body, status=422)
        assert error["error"]["code"] == "invalid_request"
    assert world.call("GET", _feed_path(world))["items"] == []


def test_mentions_are_deduped_validated_and_in_feed(world):
    ada, bram, cleo = world.agent("Ada"), world.agent("Bram"), world.agent("Cleo")
    item = world.call("POST", _operator_path(world), {
        "text": "Mentioned", "mentions": [bram["id"], ada["id"], bram["id"]]})
    assert item["mentions"] == [bram["id"], ada["id"]]
    assert set(item) == {"id", "seq", "kind", "from", "to", "text", "created_at",
                         "demo", "mentions"}
    assert "attachments" not in item and item["to"] is None
    assert world.call("GET", _feed_path(world))["items"] == [item]

    # The target and mentions may overlap.
    direct = world.call("POST", _operator_path(world), {
        "to": ada["id"], "text": "Hi", "mentions": [ada["id"], cleo["id"]]})
    assert direct["to"] == ada["id"]
    assert direct["mentions"] == [ada["id"], cleo["id"]]

    error = world.call("POST", _operator_path(world), {
        "text": "Ghost", "mentions": [uid("agent")]}, status=404)
    assert error["error"]["code"] == "not_found"
    _other, foreign = _other_project_agent(world)
    error = world.call("POST", _operator_path(world), {
        "text": "Foreign", "mentions": [foreign["id"]]}, status=404)
    assert error["error"]["code"] == "not_found"

    store = world.app.state.store
    with store.lock:
        admin = dict(store.db.execute(
            "SELECT * FROM principals WHERE role='admin' ORDER BY rowid LIMIT 1").fetchone())
        row = store.raw(cleo["id"], "agent")
    store.delete(cleo["id"], admin, row["revision"])
    error = world.call("POST", _operator_path(world), {
        "text": "Deleted", "mentions": [cleo["id"]]}, status=404)
    assert error["error"]["code"] == "not_found"

    error = world.call("POST", _operator_path(world), {
        "text": "Too many", "mentions": [f"agent_{index}" for index in range(11)]}, status=422)
    assert error["error"]["code"] == "invalid_request"
    assert len(world.call("GET", _feed_path(world))["items"]) == 2


def test_attachment_only_message_and_feed_shape(world):
    image = _upload_image(world)
    item = world.call("POST", _operator_path(world), {
        "attachments": [{"kind": "image", "image_id": image["id"]}]})
    assert item["text"] == "" and item["kind"] == "operator" and item["to"] is None
    assert item["attachments"] == [{"kind": "image", "image_id": image["id"]}]
    assert "mentions" not in item
    assert world.call("GET", _feed_path(world))["items"] == [item]

    file_record = _upload_file(world)
    blank = world.call("POST", _operator_path(world), {
        "text": "   \r\n ", "attachments": [{"kind": "file", "file_id": file_record["id"]}]})
    assert blank["text"] == ""
    assert blank["attachments"] == [{"kind": "file", "file_id": file_record["id"]}]


def test_attachments_claim_and_bytes_follow_the_parent(world):
    raw_png = _png()
    image = _upload_image(world, raw=raw_png, alt="Map")
    file_record = _upload_file(world)
    media = _upload_media(world)
    human = world.credential(role="human")
    other, _foreign = _other_project_agent(world)
    other_human = world.credential(role="human", project=other)

    # Unattached uploads are private to their uploader.
    for path in (f"chat-images/{image['id']}", f"chat-files/{file_record['id']}",
                 f"chat-media/{media['id']}"):
        _fetch(world, path, human, status=404)

    attachments = [
        {"kind": "image", "image_id": image["id"], "alt": "Map"},
        {"kind": "file", "file_id": file_record["id"]},
        {"kind": "media", "media_id": media["id"], "alt": "Clip"},
    ]
    item = world.call("POST", _operator_path(world), {
        "text": "  Attached docs ", "attachments": attachments})
    assert item["text"] == "Attached docs"
    assert item["attachments"] == attachments
    assert "mentions" not in item
    assert world.call("GET", _feed_path(world))["items"] == [item]

    store = world.app.state.store
    for record, kind in ((image, "chat_image"), (file_record, "chat_file"),
                         (media, "chat_media")):
        row = store.raw(record["id"], kind)
        assert json.loads(row["body"])["attached_to"] == {
            "kind": "workfloor_message", "id": item["id"]}

    # Another human session in the project can read every attachment.
    assert _fetch(world, f"chat-images/{image['id']}", human).content == raw_png
    assert _fetch(world, f"chat-files/{file_record['id']}", human).content == b"hello attachment\n"
    assert _fetch(world, f"chat-media/{media['id']}", human).content == WAV
    # A reader in another project cannot.
    for path in (f"chat-images/{image['id']}", f"chat-files/{file_record['id']}",
                 f"chat-media/{media['id']}"):
        _fetch(world, path, other_human, status=404)


def test_attachment_validation_and_claim_rejections(world):
    image = _upload_image(world)
    file_record = _upload_file(world)
    for attachments in (
        [{"kind": "file", "file_id": file_record["id"], "image_id": image["id"]}],
        [{"kind": "text", "text": "nope"}],
        [{"kind": "agent_mention", "agent_id": uid("agent")}],
        [{"kind": "image", "image_id": image["id"], "extra": True}],
        [{"kind": "image"}],
        [{"kind": "image", "image_id": image["id"], "alt": "a" * 513}],
        [{"kind": "file", "file_id": file_record["id"]}] * 11,
    ):
        error = world.call("POST", _operator_path(world),
                           {"attachments": attachments}, status=422)
        assert error["error"]["code"] == "invalid_request"

    # Wrong kind: an image id presented as a file.
    error = world.call("POST", _operator_path(world), {
        "attachments": [{"kind": "file", "file_id": image["id"]}]}, status=422)
    assert error["error"]["code"] == "file_unavailable"

    # Someone else's upload in the same project.
    uploader = world.credential(role="human")
    foreign_upload = _upload_image(world, token=uploader)
    error = world.call("POST", _operator_path(world), {
        "attachments": [{"kind": "image", "image_id": foreign_upload["id"]}]}, status=422)
    assert error["error"]["code"] == "image_unavailable"

    # An upload in another project.
    other, _foreign = _other_project_agent(world)
    other_image = world.call("POST", "chat-images", {
        "project_id": other, "media_type": "image/png",
        "data_base64": base64.b64encode(_png()).decode(), "alt_text": ""})
    error = world.call("POST", _operator_path(world), {
        "attachments": [{"kind": "image", "image_id": other_image["id"]}]}, status=422)
    assert error["error"]["code"] == "image_unavailable"

    # Unknown or deleted id.
    error = world.call("POST", _operator_path(world), {
        "attachments": [{"kind": "media", "media_id": uid("chat_media")}]}, status=422)
    assert error["error"]["code"] == "media_unavailable"

    first = world.call("POST", _operator_path(world), {
        "attachments": [{"kind": "image", "image_id": image["id"]}]})
    assert first["attachments"] == [{"kind": "image", "image_id": image["id"]}]
    # A second claim of the same upload is refused.
    error = world.call("POST", _operator_path(world), {
        "attachments": [{"kind": "image", "image_id": image["id"]}]}, status=422)
    assert error["error"]["code"] == "image_unavailable"
    assert len(world.call("GET", _feed_path(world))["items"]) == 1


def test_operator_payload_with_mentions_and_attachments_is_idempotent(world):
    ada = world.agent("Ada")
    image = _upload_image(world)
    body = {"text": "Attached", "mentions": [ada["id"]],
            "attachments": [{"kind": "image", "image_id": image["id"], "alt": "Pic"}]}
    first = world.call("POST", _operator_path(world), body, key="wf-attach-1")
    second = world.call("POST", _operator_path(world), body, key="wf-attach-1")
    assert second == first
    assert world.call("GET", _feed_path(world))["items"] == [first]
    assert first["mentions"] == [ada["id"]]
    assert first["attachments"] == body["attachments"]

    other_image = _upload_image(world)
    error = world.call("POST", _operator_path(world), {
        "text": "Different", "mentions": [ada["id"]],
        "attachments": [{"kind": "image", "image_id": other_image["id"]}]},
        key="wf-attach-1", status=409)
    assert error["error"]["code"] == "idempotency_conflict"
    store = world.app.state.store
    row = store.raw(other_image["id"], "chat_image")
    assert json.loads(row["body"])["attached_to"] is None


def test_agent_quick_route_stays_text_only(world):
    ada = world.agent("Ada")
    token = world.credential(ada)
    route = f"agents/{ada['id']}/workfloor-messages"
    item = world.call("POST", route, {"text": "Still text"}, token=token)
    assert set(item) == {"id", "seq", "kind", "from", "to", "text", "created_at", "demo"}
    assert item["kind"] == "agent_chat" and item["to"] is None
    error = world.call("POST", route, {"text": "x", "attachments": []}, token=token, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", route, {"text": "   "}, token=token, status=422)
    assert error["error"]["code"] == "invalid_request"


def test_feed_extracts_message_attachment_segments(world):
    ada, bram = world.agent("Ada"), world.agent("Bram")
    token = world.credential(ada)
    image = _upload_image(world, token=token)
    message_id = uid("message")
    world.call("POST", "messages", {
        "message_id": message_id, "project_id": world.project,
        "from": ada["id"], "to": bram["id"], "type": "inform",
        "thread_id": uid("thread"),
        "content": {"media_type": "application/vnd.hivemind.chat+json",
                    "segments": [{"kind": "text", "text": "See attached"},
                                 {"kind": "image", "image_id": image["id"]}]}}, token)
    items = world.call("GET", _feed_path(world))["items"]
    message = next(item for item in items if item["id"] == message_id)
    assert message["attachments"] == [{"kind": "image", "image_id": image["id"]}]
    assert "mentions" not in message
