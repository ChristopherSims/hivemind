#!/usr/bin/env python3
"""Container-side bridge that feeds live agent screens into Hivemind.

Runs INSIDE the NVIDIA NOCA agent image (``ghcr.io/nvidia/noca:latest``,
entrypoint overridden to ``python3``). It renders a small desktop-style frame
per configured agent with Pillow and PUTs it to the real Hivemind
``agent_screens`` route, then heartbeats the agent's run so presence stays
online.

This is a visual-test fixture, not a real NOCA task: real frames come from
``noca task view`` against a linked Lite sandbox on a target VM. The frames
here are rendered by the real NOCA container (same image, same Python, same
``noca-agent`` package) so the UI review exercises the true container -> HTTP
-> SQLite -> dashboard path end to end without a model endpoint or VM.

Environment:
  HIVEMIND_URL     base URL as seen from the container (default http://host.docker.internal:8799)
  PROJECT_ID       Hivemind project id
  AGENTS_FILE      path to agents.json inside the container (default /home/agent/agents.json)
  FRAME_INTERVAL   seconds between frame rounds (default 1.0)
"""
from __future__ import annotations

import base64
import datetime
import importlib.metadata
import io
import json
import os
import socket
import sys
import time
import urllib.error
import urllib.request

from PIL import Image, ImageDraw, ImageFont

WIDTH, HEIGHT = 640, 360
BG = (11, 18, 32)
BAR = (17, 26, 46)
WINDOW = (15, 26, 46)
WIN_BAR = (22, 35, 59)
BORDER = (36, 48, 71)
TEXT = (241, 245, 249)
MUTED = (148, 163, 184)
FAINT = (100, 116, 139)

ACTIONS = (
    "click(412, 188)",
    "type 'reference.jpg'",
    "key ctrl+s",
    "screenshot -> task view",
    "scroll 240px",
    "open browser tab",
    "click 'Upload photo'",
    "read terminal stdout",
    "move pointer(318, 204)",
    "click 'Apply'",
    "select 'Edit > Export'",
    "type 'IMG_7318_edited.jpg'",
)

FONT_CANDIDATES = {
    "regular": (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    ),
    "bold": (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ),
}


def font(kind: str, size: int):
    for path in FONT_CANDIDATES[kind]:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                pass
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # older Pillow
        return ImageFont.load_default()


def clip(text: str, face, draw: ImageDraw.ImageDraw, max_width: int) -> str:
    if draw.textlength(text, font=face) <= max_width:
        return text
    while text and draw.textlength(text + "...", font=face) > max_width:
        text = text[:-1]
    return text + "..."


def noca_version() -> str:
    try:
        return importlib.metadata.version("noca-agent")
    except Exception:
        return "unknown"


def render(agent: dict, tick: int, started: float) -> bytes:
    accent = tuple(agent.get("accent") or (56, 189, 248))
    name = str(agent.get("name") or "NOCA")
    target = str(agent.get("target") or "noca")
    title = str(agent.get("title") or "Task")
    progress = int(agent.get("progress") or 0)
    step = tick + int(agent.get("step_offset") or 0)
    action = ACTIONS[step % len(ACTIONS)]
    elapsed = int(time.time() - started + int(agent.get("elapsed_offset") or 0))
    image = Image.new("RGB", (WIDTH, HEIGHT), BG)
    draw = ImageDraw.Draw(image)
    f_name, f_title, f_action = font("bold", 20), font("bold", 19), font("bold", 26)
    f_top, f_body, f_small, f_pct = font("regular", 13), font("regular", 14), font("regular", 11), font("bold", 24)

    # Top bar: agent name + sandbox target + real noca-agent version.
    draw.rectangle((0, 0, WIDTH, 40), fill=BAR)
    draw.rectangle((16, 13, 29, 26), fill=accent)
    draw.text((38, 9), clip(name, f_name, draw, 300), font=f_name, fill=TEXT)
    right = f"noca-agent {noca_version()} · sandbox {target}"
    draw.text((WIDTH - 16 - draw.textlength(right, font=f_top), 15), right, font=f_top, fill=MUTED)

    # Task title row.
    draw.text((16, 52), clip(title, f_title, draw, WIDTH - 32), font=f_title, fill=TEXT)

    # Simulated desktop window: "noca task view <target>" with the live step.
    draw.rounded_rectangle((14, 88, WIDTH - 14, 272), radius=8, fill=WINDOW, outline=BORDER, width=1)
    draw.rounded_rectangle((14, 88, WIDTH - 14, 116), radius=8, fill=WIN_BAR)
    draw.rectangle((14, 104, WIDTH - 14, 116), fill=WIN_BAR)
    draw.text((26, 95), f"noca task view {target}", font=f_top, fill=MUTED)
    chip, chip_f = "LITE", font("bold", 11)
    chip_w = int(draw.textlength(chip, font=chip_f)) + 14
    draw.rounded_rectangle((WIDTH - 28 - chip_w, 93, WIDTH - 28, 111), radius=4, fill=accent)
    draw.text((WIDTH - 28 - chip_w + 7, 96), chip, font=chip_f, fill=(11, 18, 32))

    draw.text((28, 128), f"STEP {step % 1000:02d}", font=font("bold", 13), fill=accent)
    draw.text((28, 146), clip(action, f_action, draw, WIDTH - 70), font=f_action, fill=TEXT)
    draw.text((28, 192), "> noca task events --limit 20 · audit trail streaming", font=f_body, fill=MUTED)
    draw.text((28, 214), f"> checkpoint saved · progress {progress}% · run {str(agent.get('run_id', ''))[:12]}",
              font=f_body, fill=MUTED)

    # Moving pointer inside the window so consecutive frames visibly change.
    px = 120 + (step * 53) % (WIDTH - 260)
    py = 196 + (step * 31) % 60
    draw.polygon(((px, py), (px + 13, py + 9), (px + 7, py + 10), (px + 4, py + 17)), fill=accent)
    draw.ellipse((px - 10, py - 10, px + 14, py + 14), outline=accent, width=1)

    # Progress bar and elapsed clock.
    pct = max(0, min(96, progress))
    bar_x0, bar_x1, bar_y0, bar_y1 = 16, 556, 292, 312
    draw.rounded_rectangle((bar_x0, bar_y0, bar_x1, bar_y1), radius=6, fill=(30, 41, 59))
    fill_w = int((bar_x1 - bar_x0) * pct / 100)
    if fill_w > 4:
        draw.rounded_rectangle((bar_x0, bar_y0, bar_x0 + fill_w, bar_y1), radius=6, fill=accent)
    pct_text = f"{pct}%"
    draw.text((570, 288), pct_text, font=f_pct, fill=TEXT)
    clock = f"t+{elapsed // 60:02d}:{elapsed % 60:02d}"
    draw.text((16, 318), "progress (runtime-reported)", font=f_small, fill=FAINT)
    draw.text((WIDTH - 16 - draw.textlength(clock, font=f_top), 316), clock, font=f_top, fill=MUTED)

    # Footer: frame counter, UTC time, image provenance.
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%d %H:%M:%SZ")
    foot = f"frame {tick:04d} · {stamp} · rendered in ghcr.io/nvidia/noca:latest"
    draw.text((16, 339), foot, font=f_small, fill=FAINT)
    buffer = io.BytesIO()
    image.save(buffer, "PNG", optimize=False)
    return buffer.getvalue()


def request(url: str, token: str, method: str, body: dict | None = None, timeout: float = 4.0):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={"Authorization": "Bearer " + token,
                                          "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        raw = response.read()
    return response.status, (json.loads(raw) if raw else {})


def main(argv: list[str]) -> int:
    if len(argv) >= 3 and argv[1] == "--preview":
        agent = {"name": "NOCA 1", "target": "noca-1", "title": "Book a train trip for two",
                 "progress": 63, "run_id": "run_demo_0001", "accent": (56, 189, 248)}
        with open(argv[2], "wb") as handle:
            handle.write(render(agent, 7, time.time() - 14))
        print(f"preview written to {argv[2]}")
        return 0

    base = os.environ.get("HIVEMIND_URL", "http://host.docker.internal:8799").rstrip("/")
    project = os.environ.get("PROJECT_ID", "")
    agents_file = os.environ.get("AGENTS_FILE", "/home/agent/agents.json")
    interval = max(0.2, float(os.environ.get("FRAME_INTERVAL", "1.0")))
    if not project:
        print("bridge: PROJECT_ID is required", file=sys.stderr)
        return 2
    with open(agents_file, encoding="utf-8") as handle:
        config = json.load(handle)
    agents = config["agents"]
    for index, agent in enumerate(agents):
        agent.setdefault("progress", 20 + index * 8)
        agent.setdefault("step_offset", index * 3)
        agent.setdefault("elapsed_offset", index * 7)
        agent.setdefault("accent", (56, 189, 248))
    print(f"bridge: host={socket.gethostname()} noca-agent={noca_version()} agents={len(agents)} url={base}",
          flush=True)

    started = time.time()
    tick = 0
    last_error: dict[str, float] = {}
    while True:
        uploaded = 0
        for agent in agents:
            token = agent["token"]
            agent["progress"] = min(96, int(agent["progress"]) + (1 if tick % 2 == 0 else 0))
            try:
                frame = render(agent, tick, started)
                status, _ = request(
                    f"{base}/v1/projects/{project}/agents/{agent['agent_id']}/screen", token, "PUT",
                    {"project_id": project, "run_id": agent["run_id"], "media_type": "image/png",
                     "data_base64": base64.b64encode(frame).decode("ascii"),
                     "alt_text": f"NOCA live screen · {agent['name']} · {agent['target']}"})
                heartbeat_status, _ = request(
                    f"{base}/v1/runs/{agent['run_id']}/heartbeat", token, "POST", {})
                if status == 200 and heartbeat_status == 200:
                    uploaded += 1
                else:
                    raise RuntimeError(f"screen={status} heartbeat={heartbeat_status}")
            except (urllib.error.URLError, OSError, RuntimeError, ValueError) as error:
                now = time.time()
                if now - last_error.get(agent["agent_id"], 0.0) > 10.0:
                    last_error[agent["agent_id"]] = now
                    print(f"bridge: upload failed for {agent['name']}: {error}", flush=True)
        if tick % 10 == 0:
            print(f"bridge: tick {tick} uploaded {uploaded}/{len(agents)} screens", flush=True)
        tick += 1
        time.sleep(interval)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
