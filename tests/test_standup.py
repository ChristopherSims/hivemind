"""Standup capability tests: schedule math, briefs, images, grouping and auth."""
import base64
import io

from PIL import Image

from hivemind import standup
from hivemind.storage import uid


def _png():
    buffer = io.BytesIO()
    Image.new("RGB", (24, 16), (40, 120, 200)).save(buffer, "PNG")
    return buffer.getvalue()


def _upload_image(world, token=None, alt="Architecture sketch"):
    raw = _png()
    return world.call("POST", "chat-images", {
        "project_id": world.project, "media_type": "image/png",
        "data_base64": base64.b64encode(raw).decode(), "alt_text": alt}, token)


def test_current_period_math_is_pure_and_utc():
    settings = {"interval_minutes": 15, "anchor_at": "2023-11-14T22:00:00Z"}
    anchor = 1699999200.0
    assert standup.current_period(settings, anchor) == {
        "start": "2023-11-14T22:00:00Z", "end": "2023-11-14T22:15:00Z",
        "next_period_at": "2023-11-14T22:15:00Z"}
    mid = standup.current_period(settings, anchor + 899)
    assert mid["start"] == "2023-11-14T22:00:00Z"
    next_period = standup.current_period(settings, anchor + 900)
    assert next_period["start"] == "2023-11-14T22:15:00Z"
    assert next_period["end"] == "2023-11-14T22:30:00Z"
    before_anchor = standup.current_period(settings, anchor - 1)
    assert before_anchor["start"] == "2023-11-14T22:00:00Z"


def test_standup_requires_authentication(world):
    response = world.client.get(f"/v1/projects/{world.project}/standups")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "authentication_required"


def test_standup_defaults_and_settings_update(world, monkeypatch):
    monkeypatch.setattr(standup, "_now", lambda: 1_700_000_000.0)
    payload = world.call("GET", f"projects/{world.project}/standups")
    assert payload["settings"]["enabled"] is True
    assert payload["settings"]["interval_minutes"] == 1440
    assert payload["settings"]["stored"] is False
    assert payload["current_period"]["start"] == "2023-11-14T22:13:20Z" or \
        payload["current_period"]["start"].endswith("Z")

    updated = world.call("PUT", f"projects/{world.project}/standup-settings", {
        "enabled": True, "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:00:00Z"})
    assert updated["settings"]["interval_minutes"] == 15
    assert updated["settings"]["stored"] is True
    assert updated["id"].startswith("standup_settings_")
    assert updated["current_period"]["start"] == "2023-11-14T22:00:00Z"
    assert updated["current_period"]["end"] == "2023-11-14T22:15:00Z"
    assert updated["next_period_at"] == "2023-11-14T22:15:00Z"

    replay = world.call("PUT", f"projects/{world.project}/standup-settings", {
        "enabled": True, "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:00:00Z"}, key="standup-settings-key")
    again = world.call("PUT", f"projects/{world.project}/standup-settings", {
        "enabled": True, "interval_minutes": 15,
        "anchor_at": "2023-11-14T22:00:00Z"}, key="standup-settings-key")
    assert replay == again

    # Omitted fields keep their stored value; explicit false disables.
    changed = world.call("PUT", f"projects/{world.project}/standup-settings", {"enabled": False})
    assert changed["settings"]["enabled"] is False
    assert changed["settings"]["interval_minutes"] == 15
    assert changed["settings"]["anchor_at"] == "2023-11-14T22:00:00Z"

    for bad in ({"interval_minutes": 0}, {"interval_minutes": 10081}, {"enabled": None},
                {"anchor_at": "not-a-time"}, {"anchor_at": "2024-13-45T00:00:00Z"},
                {"anchor_at": "9999-12-31T23:59:59Z"}, {"anchor_at": "1960-01-01T00:00:00Z"}):
        error = world.call("PUT", f"projects/{world.project}/standup-settings", bad, status=422)
        assert error["error"]["code"] == "invalid_request"

    first = world.call("PUT", f"projects/{world.project}/standup-settings",
                       {"interval_minutes": 15})
    stale = first["settings"]["revision"] + 5
    error = world.call("PUT", f"projects/{world.project}/standup-settings",
                       {"enabled": False, "expected_revision": stale}, status=412)
    assert error["error"]["code"] == "revision_conflict"
    changed = world.call("PUT", f"projects/{world.project}/standup-settings",
                         {"enabled": False, "expected_revision": first["settings"]["revision"]})
    assert changed["settings"]["enabled"] is False
    assert changed["settings"]["revision"] == first["settings"]["revision"] + 1


def test_standup_observer_cannot_configure_or_post(world):
    observer = world.credential(role="observer")
    read = world.call("GET", f"projects/{world.project}/standups", token=observer)
    assert read["project_id"] == world.project
    error = world.call("PUT", f"projects/{world.project}/standup-settings",
                       {"interval_minutes": 5}, token=observer, status=403)
    assert error["error"]["code"] == "forbidden"
    error = world.call("POST", f"projects/{world.project}/standups",
                       {"markdown": "Observer attempt"}, token=observer, status=403)
    assert error["error"]["code"] == "forbidden"


def test_standup_disabled_cadence_refuses_new_briefs(world):
    ada = world.agent("Ada", actions=[])
    token = world.credential(ada)
    world.call("PUT", f"projects/{world.project}/standup-settings", {"enabled": False})
    error = world.call("POST", f"projects/{world.project}/standups",
                       {"markdown": "Paused"}, status=409)
    assert error["error"]["code"] == "standup_disabled"
    error = world.call("POST", f"agents/{ada['id']}/standups",
                       {"markdown": "Paused"}, token=token, status=409)
    assert error["error"]["code"] == "standup_disabled"
    assert world.call("GET", f"projects/{world.project}/standups")["periods"] == []
    world.call("PUT", f"projects/{world.project}/standup-settings", {"enabled": True})
    posted = world.call("POST", f"agents/{ada['id']}/standups",
                        {"markdown": "Back on"}, token=token)
    assert posted["agent_id"] == ada["id"]


def test_standup_scan_truncation_is_reported_even_when_a_filter_matches_none(world, monkeypatch):
    monkeypatch.setattr(standup, "SCAN_LIMIT", 2)
    ada = world.agent("Ada", actions=[])
    bram = world.agent("Bram", actions=[])
    ada_token = world.credential(ada)
    bram_token = world.credential(bram)
    world.call("POST", f"agents/{ada['id']}/standups", {"markdown": "Oldest"}, token=ada_token)
    world.call("POST", f"agents/{bram['id']}/standups", {"markdown": "Middle"}, token=bram_token)
    world.call("POST", f"agents/{bram['id']}/standups", {"markdown": "Newest"}, token=bram_token)
    filtered = world.call("GET", f"projects/{world.project}/standups?agent_id={ada['id']}")
    assert filtered["periods"] == []
    assert filtered["truncated"] is True


def test_standup_markdown_alt_is_sanitized():
    text = standup._render_markdown_file({
        "markdown": "Brief",
        "attachments": [{"image_id": "chat_image_abc12345", "alt": "a](\n![evil](http://x)"}],
    })
    assert text.count("![") == 1
    assert "](http://x" not in text
    assert "evil" in text and "![evil](" not in text


def test_operator_and_agent_briefs_group_by_period_and_filter(world, monkeypatch):
    ada = world.agent("Ada", actions=[])
    bram = world.agent("Bram", actions=[])
    ada_token = world.credential(ada)
    bram_token = world.credential(bram)
    base = 1_700_000_000.0
    monkeypatch.setattr(standup, "_now", lambda: base)
    world.call("PUT", f"projects/{world.project}/standup-settings", {
        "interval_minutes": 15, "anchor_at": "2023-11-14T22:00:00Z"})

    operator_update = world.call("POST", f"projects/{world.project}/standups", {
        "markdown": "# Daily\n\n- Shipped taskboard backend\n- Next: dashboard"})
    assert operator_update["agent_id"] is None
    assert operator_update["agent_name"] == "Operator"
    assert operator_update["period_start"] == "2023-11-14T22:00:00Z"
    assert operator_update["period_end"] == "2023-11-14T22:15:00Z"
    assert operator_update["word_count"] == 9
    assert operator_update["markdown"].startswith("# Daily")
    assert operator_update["markdown_url"].endswith("/markdown")

    agent_update = world.call("POST", f"agents/{ada['id']}/standups", {
        "markdown": "Working on the kanban board. No blockers."}, token=ada_token)
    assert agent_update["agent_id"] == ada["id"]
    assert agent_update["agent_name"] == "Ada"
    assert agent_update["author"]["kind"] == "agent"

    error = world.call("POST", f"agents/{ada['id']}/standups",
                       {"markdown": "Impersonating"}, token=bram_token, status=403)
    assert error["error"]["code"] == "forbidden"
    error = world.call("PUT", f"projects/{world.project}/standup-settings",
                       {"interval_minutes": 5}, token=ada_token, status=403)
    assert error["error"]["code"] == "forbidden"

    # Move the clock to the next bucket and post a Bram brief.
    monkeypatch.setattr(standup, "_now", lambda: base + 900)
    next_update = world.call("POST", f"agents/{bram['id']}/standups",
                             {"markdown": "Next bucket brief"}, token=bram_token)
    assert next_update["period_start"] == "2023-11-14T22:15:00Z"

    payload = world.call("GET", f"projects/{world.project}/standups")
    assert [period["period_start"] for period in payload["periods"]] == [
        "2023-11-14T22:15:00Z", "2023-11-14T22:00:00Z"]
    assert [item["agent_name"] for item in payload["periods"][0]["updates"]] == ["Bram"]
    assert {item["agent_name"] for item in payload["periods"][1]["updates"]} == {"Ada", "Operator"}
    assert payload["current_period"]["start"] == "2023-11-14T22:15:00Z"
    assert payload["settings"]["interval_minutes"] == 15
    assert {agent["id"] for agent in payload["agents"]} == {ada["id"], bram["id"]}

    filtered = world.call("GET", f"projects/{world.project}/standups?agent_id={ada['id']}")
    assert len(filtered["periods"]) == 1
    assert filtered["periods"][0]["period_start"] == "2023-11-14T22:00:00Z"
    assert [item["agent_id"] for item in filtered["periods"][0]["updates"]] == [ada["id"]]
    by_period = world.call(
        "GET", f"projects/{world.project}/standups?period_start=2023-11-14T22:15:00Z")
    assert [period["period_start"] for period in by_period["periods"]] == [
        "2023-11-14T22:15:00Z"]
    limited = world.call("GET", f"projects/{world.project}/standups?limit=1")
    assert limited["truncated"] is True
    assert sum(len(period["updates"]) for period in limited["periods"]) == 1

    # Agents can read the shared standup feed.
    read = world.call("GET", f"projects/{world.project}/standups", token=ada_token)
    assert read["project_id"] == world.project


def test_standup_brief_validation_idempotency_and_image_markdown_download(world, monkeypatch):
    monkeypatch.setattr(standup, "_now", lambda: 1_700_000_000.0)
    ada = world.agent("Ada", actions=[])
    ada_token = world.credential(ada)

    error = world.call("POST", f"projects/{world.project}/standups",
                       {"markdown": "   "}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/standups",
                       {"markdown": "x" * 8001}, status=422)
    assert error["error"]["code"] == "invalid_request"
    error = world.call("POST", f"projects/{world.project}/standups", {
        "markdown": "Bad attachment",
        "attachments": [{"kind": "file", "file_id": uid("chat_file")}]}, status=422)
    assert error["error"]["code"] == "invalid_request"

    image = _upload_image(world, token=ada_token, alt="Kanban screenshot")
    body = {
        "markdown": "## Progress\n\n- **Done**: board routes\n- _Next_: dashboard",
        "attachments": [{"kind": "image", "image_id": image["id"], "alt": "Kanban screenshot"}],
    }
    first = world.call("POST", f"agents/{ada['id']}/standups", body,
                       token=ada_token, key="standup-key-1")
    replay = world.call("POST", f"agents/{ada['id']}/standups", body,
                        token=ada_token, key="standup-key-1")
    assert replay == first
    error = world.call("POST", f"agents/{ada['id']}/standups",
                       {"markdown": "Different"}, token=ada_token, key="standup-key-1",
                       status=409)
    assert error["error"]["code"] == "idempotency_conflict"

    assert first["attachments"] == [{
        "kind": "image", "image_id": image["id"], "alt": "Kanban screenshot"}]
    # The image is claimed onto the standup update, so the project audience can read it.
    fetched = world.client.get(f"/v1/chat-images/{image['id']}",
                               headers={"Authorization": "Bearer " + world.owner})
    assert fetched.status_code == 200
    assert fetched.content == _png()

    download = world.client.get(
        f"/v1/standup-updates/{first['id']}/markdown",
        headers={"Authorization": "Bearer " + world.owner})
    assert download.status_code == 200
    assert download.headers["content-type"].startswith("text/markdown")
    assert "attachment" in download.headers["content-disposition"]
    assert "## Progress" in download.text
    assert f"![Kanban screenshot](/v1/chat-images/{image['id']})" in download.text
    assert world.client.get(f"/v1/standup-updates/{first['id']}/markdown").status_code == 401

    # Reusing the same image on a second brief is refused (already attached).
    error = world.call("POST", f"agents/{ada['id']}/standups", {
        "markdown": "Second", "attachments": [
            {"kind": "image", "image_id": image["id"]}]}, token=ada_token, status=422)
    assert error["error"]["code"] == "image_unavailable"
    # Another agent's unattached image is not the caller's to claim.
    bram = world.agent("Bram", actions=[])
    bram_token = world.credential(bram)
    bram_image = _upload_image(world, token=bram_token)
    error = world.call("POST", f"agents/{ada['id']}/standups", {
        "markdown": "Borrowed", "attachments": [
            {"kind": "image", "image_id": bram_image["id"]}]}, token=ada_token, status=422)
    assert error["error"]["code"] == "image_unavailable"

    # Foreign project principal cannot read the feed or markdown file.
    other = uid("project")
    store = world.app.state.store
    with store.transaction():
        store.db.execute("INSERT INTO projects(id, title) VALUES(?, ?)", (other, "Other"))
    outsider = world.call("POST", "agents", {"project_id": other, "display_name": "Outsider"})
    outsider_token = world.credential(outsider, project=other)
    assert world.call("GET", f"projects/{world.project}/standups",
                      token=outsider_token, status=404)["error"]["code"] == "not_found"
    assert world.client.get(
        f"/v1/standup-updates/{first['id']}/markdown",
        headers={"Authorization": "Bearer " + outsider_token}).status_code == 404
