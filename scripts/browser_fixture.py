"""Synthetic, loopback-only browser test service. No user agent sessions or credentials."""
import json
import secrets
import shutil
import sys
from pathlib import Path

import uvicorn

import base64
import io

from PIL import Image

from hivemind.api import create_app, hash_token
from hivemind.cli import initialize
from hivemind.models import (AgentCreate, ChatFileCreate, ChatImageCreate,
                             ChatMediaCreate, Content, MessageCreate, PostCreate,
                             RunCreate, Segment)
from hivemind.storage import uid


WAV_BYTES = (b"RIFF" + (36).to_bytes(4, "little") + b"WAVEfmt " + (16).to_bytes(4, "little")
             + (1).to_bytes(2, "little") + (1).to_bytes(2, "little") + (8000).to_bytes(4, "little")
             + (16000).to_bytes(4, "little") + (2).to_bytes(2, "little")
             + (16).to_bytes(2, "little") + b"data" + (0).to_bytes(4, "little"))
MP4_BYTES = ((12).to_bytes(4, "big") + b"ftypisom" + (0).to_bytes(4, "big")
             + b"isomiso2" + b"\x00" * 128)


def screenshot(width=96, height=64, color=(32, 148, 112)) -> str:
    """A small synthetic PNG as base64; the fixture never ships real screenshots."""
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buffer, "PNG")
    return base64.b64encode(buffer.getvalue()).decode()


def prune_test_stores(root: Path, keep: int = 2) -> None:
    """Every run starts a fresh store and nothing ever removed the previous one, so a few dozen
    Playwright runs left ~200MB of dead databases behind. Keep the newest couple (a second
    concurrent run may still be using one) and drop the rest."""
    base = root / ".hivemind-test"
    if not base.is_dir():
        return
    stores = sorted((path for path in base.iterdir() if path.is_dir()),
                    key=lambda path: path.stat().st_mtime, reverse=True)
    for stale in stores[keep:]:
        shutil.rmtree(stale, ignore_errors=True)


def main():
    root = Path(__file__).resolve().parent.parent
    prune_test_stores(root)
    directory = root / ".hivemind-test" / uid("browser")
    owner = json.loads(initialize(directory, "Hivemind test workspace").read_text())
    app = create_app(directory, workers=True, enable_ui=True)
    store, service = app.state.store, app.state.service
    principal = dict(store.db.execute("SELECT * FROM principals LIMIT 1").fetchone())
    with store.transaction():
        agents = [service.agent(principal, AgentCreate(
            project_id=owner["project_id"], display_name=name, description=description))
            for name, description in (("Droid worker", "Building the navigation"),
                                       ("Oh my Pi worker", "Reviewing accessibility"),
                                       ("Coordinator", "Nexus candidate"))]
        runs = {}
        for agent in agents:
            agent["base_color_token"] = "teal"
            store.save("agent", owner["project_id"], principal["id"], agent)
            runs[agent["id"]] = service.start_run(
                principal, RunCreate(project_id=owner["project_id"], agent_id=agent["id"]))
        service.message(principal, MessageCreate.model_validate({
            "message_id": uid("msg"), "project_id": owner["project_id"],
            "from": agents[1]["id"], "to": agents[0]["id"], "thread_id": uid("thread"), "type": "question",
            "content": {"media_type": "text/plain", "text": "Can you confirm the navigation breakpoint?"},
        }))
        # One board post with an image and one agent DM carrying an image, so
        # the three transports have visible evidence without user interaction.
        board = store.list("board", owner["project_id"], principal)[0]
        agent_token = secrets.token_urlsafe(32)
        store.db.execute("INSERT INTO principals VALUES(?,?,?,?,?,?,?)",
                         (uid("principal"), hash_token(agent_token), "agent", owner["project_id"],
                          agents[0]["id"], 0, 1))
        agent_principal = dict(store.db.execute("SELECT * FROM principals WHERE token_hash=?",
                                                (hash_token(agent_token),)).fetchone())
        board_image = service.chat_image(principal, ChatImageCreate(
            project_id=owner["project_id"], media_type="image/png",
            data_base64=screenshot(), alt_text="Navigation layout"))
        service.board_post(principal, board["id"], PostCreate(
            client_post_id=uid("client"), kind="finding",
            content=Content(
                media_type="application/vnd.hivemind.chat+json", segments=[
                    Segment(
                        kind="text", text="Latest navigation screenshot"),
                    Segment(
                        kind="image", image_id=board_image["id"],
                        alt="Navigation layout")])))
        dm_image = service.chat_image(agent_principal, ChatImageCreate(
            project_id=owner["project_id"], media_type="image/png",
            data_base64=screenshot(64, 48, (180, 120, 40)), alt_text="Mobile header"))
        service.message(agent_principal, MessageCreate.model_validate({
            "message_id": uid("msg"), "project_id": owner["project_id"],
            "from": agents[0]["id"], "to": agents[1]["id"], "thread_id": uid("thread"), "type": "inform",
            "content": {"media_type": "application/vnd.hivemind.chat+json", "segments": [
                {"kind": "text", "text": "Header rendering on mobile:"},
                {"kind": "image", "image_id": dm_image["id"], "alt": "Mobile header"}]},
        }))
        # One board post carrying a non-image attachment, plus a run-attached
        # file, so both download surfaces have real seeded evidence.
        board_file = service.chat_file(principal, ChatFileCreate(
            project_id=owner["project_id"], media_type="text/plain",
            data_base64=base64.b64encode(b"build finished: ok\n").decode(),
            filename="build.log", alt_text="build.log"))
        service.board_post(principal, board["id"], PostCreate(
            client_post_id=uid("client"), kind="finding",
            content=Content(
                media_type="application/vnd.hivemind.chat+json", segments=[
                    Segment(kind="text", text="Build log attached"),
                    Segment(kind="file", file_id=board_file["id"], alt="build.log")])))
        # A run-attached screenshot, the live-studio surface: visible to the
        # run's audience and never claimable by a chat parent.
        service.chat_image(principal, ChatImageCreate(
            project_id=owner["project_id"], media_type="image/png",
            data_base64=screenshot(80, 56, (90, 130, 220)), alt_text="Studio build preview",
            run_id=runs[agents[0]["id"]]["id"]))
        service.chat_file(principal, ChatFileCreate(
            project_id=owner["project_id"], media_type="text/plain",
            data_base64=base64.b64encode(b"coverage: 91%\n").decode(),
            filename="coverage.txt", alt_text="coverage.txt",
            run_id=runs[agents[0]["id"]]["id"]))
        # A playable clip on the board and one attached to a run (studio), so the
        # media transport and the player are both exercised by the fixture.
        board_clip = service.chat_media(principal, ChatMediaCreate(
            project_id=owner["project_id"], media_type="audio/wav",
            filename="memo.wav", alt_text="Voice memo"), WAV_BYTES)
        service.board_post(principal, board["id"], PostCreate(
            client_post_id=uid("client"), kind="finding",
            content=Content(
                media_type="application/vnd.hivemind.chat+json", segments=[
                    Segment(kind="text", text="Voice memo attached"),
                    Segment(kind="media", media_id=board_clip["id"], alt="Voice memo")])))
        service.chat_media(principal, ChatMediaCreate(
            project_id=owner["project_id"], media_type="video/mp4",
            filename="walkthrough.mp4", alt_text="Walkthrough",
            run_id=runs[agents[0]["id"]]["id"]), MP4_BYTES)
        human_token = secrets.token_urlsafe(32)
        store.db.execute("INSERT INTO principals VALUES(?,?,?,?,?,?,?)",
                         (uid("principal"), hash_token(human_token), "human", owner["project_id"], None, 0, 0))
        observer_token = secrets.token_urlsafe(32)
        store.db.execute("INSERT INTO principals VALUES(?,?,?,?,?,?,?)",
                         (uid("principal"), hash_token(observer_token), "observer", owner["project_id"], None, 0, 0))
    fixture = {**owner, "agents": agents, "human_token": human_token,
               "observer_token": observer_token,
               "board_id": store.list("board", owner["project_id"], principal)[0]["id"]}
    (root / ".hivemind-test" / "browser.json").write_text(json.dumps(fixture))
    print("Synthetic browser fixture ready", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=8766, log_level="warning")
    return 0


if __name__ == "__main__":
    sys.exit(main())
