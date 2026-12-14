"""The requeue contract the delivery inspector depends on.

The inspector offers requeue only for a dead-letter message and only to an
administrator or a party to it. These tests pin the server side of that rule so the
affordance cannot drift from what the server actually permits.
"""
from hivemind.storage import uid


def _message(world, sender, recipient, token):
    return world.call("POST", "messages", {
        "message_id": uid("msg"), "project_id": world.project, "from": sender["id"],
        "to": recipient["id"], "type": "inform", "thread_id": uid("thread"),
        "content": {"media_type": "text/plain", "text": "queued"}}, token)


def _dead_letter(world, message_id):
    """Mark a message dead-lettered in place, as the delivery loop would."""
    with world.app.state.store.transaction():
        row = world.app.state.store.raw(message_id)
        import json
        body = json.loads(row["body"])
        body["state"] = "dead_letter"
        world.app.state.store.save("message", row["project"], row["owner"], body,
                                   expected=row["revision"])
    return world.call("GET", f"messages/{message_id}")


def test_requeue_is_refused_for_a_non_dead_letter_message(world):
    sender = world.agent("Sender")
    recipient = world.agent("Recipient")
    token = world.credential(sender)
    message = _message(world, sender, recipient, token)
    refused = world.call("POST", f"messages/{message['message_id']}:requeue",
                         {"expected_revision": message["revision"]}, token, status=409)
    assert refused["error"]["code"] == "message_not_dead_letter"


def test_requeue_is_fenced_and_limited_to_a_party(world):
    sender = world.agent("Sender")
    recipient = world.agent("Recipient")
    token = world.credential(sender)
    outsider = world.credential(world.agent("Outsider"), project=world.project)
    message = _message(world, sender, recipient, token)
    dead = _dead_letter(world, message["message_id"])
    assert dead["delivery_status"] == "dead_letter"

    # An unrelated party cannot even see the message: the canonical visibility rule
    # answers 404, never 403, so its existence is not disclosed by the refusal.
    refused = world.call("POST", f"messages/{message['message_id']}:requeue",
                         {"expected_revision": dead["revision"]}, outsider, status=404)
    assert refused["error"]["code"] == "not_found"

    # A stale fence is refused rather than applied.
    stale = world.call("POST", f"messages/{message['message_id']}:requeue",
                       {"expected_revision": dead["revision"] - 1}, token, status=412)
    assert stale["error"]["code"] == "revision_conflict"

    # The sender may requeue the exact revision, and it returns to the queue.
    result = world.call("POST", f"messages/{message['message_id']}:requeue",
                        {"expected_revision": dead["revision"]}, token)
    assert result["delivery_status"] in ("available", "retry_wait")
    assert result["attempt_count"] == 0


def test_conversations_page_reports_an_older_cursor_not_a_silent_truncation(world):
    """The delivery inspector pages by `next_before`; the server must supply it.

    A page that fills its limit and still has an older readable message answers with
    a numeric `next_before`; the final page answers `null`. Without that distinction
    a client cannot tell a complete window from a truncated one.
    """
    from hivemind.storage import uid as _uid
    sender = world.agent("Sender")
    recipient = world.agent("Recipient")
    sender_token = world.credential(sender)
    # `/conversations` demands an observer grant; an agent principal is refused even
    # for its own conversation, so the page cursor is exercised as an observer.
    token = world.credential(world.agent("Observer"), role="observer")
    for index in range(3):
        world.call("POST", "messages", {
            "message_id": _uid("msg"), "project_id": world.project, "from": sender["id"],
            "to": recipient["id"], "type": "inform", "thread_id": _uid("thread"),
            "content": {"media_type": "text/plain", "text": f"queued {index}"}}, sender_token)

    first = world.call("GET", f"projects/{world.project}/conversations?limit=2", token=token)
    assert len(first["items"]) == 2
    assert isinstance(first["next_before"], int)
    older = world.call(
        "GET", f"projects/{world.project}/conversations?limit=2&before={first['next_before']}",
        token=token)
    assert older["items"]
    # No older row remains, so the cursor is explicitly absent rather than stale.
    assert older["next_before"] is None
    # Nothing is duplicated across the page boundary.
    assert not ({item["id"] for item in first["items"]}
                & {item["id"] for item in older["items"]})
