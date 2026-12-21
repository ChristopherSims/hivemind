#!/usr/bin/env python3
"""Container-side bridge that feeds live agent screens into Hivemind.

Runs INSIDE the NVIDIA NOCA agent image (``ghcr.io/nvidia/noca:latest``,
entrypoint overridden to ``python3``). For each configured agent it renders a
desktop/app frame with the image's Pillow and PUTs it to the real Hivemind
``agent_screens`` route, then heartbeats the agent's run so presence stays
online.

This is a visual-test fixture, not a real NOCA task: real frames come from
``noca task view`` against a linked Lite sandbox on a target VM. Each agent
can pick one of four desktop scenes (browser work-tracker, layout designer,
terminal, docs editor) whose content advances every tick, so a still frame
looks like a working screen and consecutive frames visibly move.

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
import math
import os
import socket
import sys
import time
import urllib.error
import urllib.request

from PIL import Image, ImageDraw, ImageFont

WIDTH, HEIGHT = 640, 360
INK = (241, 245, 249)
MUTED = (148, 163, 184)
FAINT = (100, 116, 139)
LINE = (36, 48, 71)

SCENES = ("terminal", "design", "browser", "latex")

FONT_CANDIDATES = {
    "regular": ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
                "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf"),
    "bold": ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
             "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"),
    "mono": ("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
             "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf"),
}


def font(kind: str, size: int):
    for path in FONT_CANDIDATES.get(kind, ()) + FONT_CANDIDATES["regular"]:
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


def slug(text: str, limit: int = 24) -> str:
    value = "".join(ch if ch.isalnum() else "-" for ch in str(text).lower())
    while "--" in value:
        value = value.replace("--", "-")
    return value.strip("-")[:limit].strip("-") or "task"


def noca_version() -> str:
    try:
        return importlib.metadata.version("noca-agent")
    except Exception:
        return "unknown"


def typed(text: str, tick: int, start: int = 0, speed: int = 2, hold: int = 6) -> str:
    """Typewriter text: reveals characters, pauses, then restarts."""
    if not text:
        return ""
    cycle = len(text) + hold
    count = (max(0, tick - start) * speed) % cycle
    return text[:min(len(text), count)]


def pointer(draw: ImageDraw.ImageDraw, x: int, y: int, accent, click: bool = False) -> None:
    if click:
        draw.ellipse((x - 11, y - 11, x + 13, y + 13), outline=accent, width=2)
        draw.ellipse((x - 3, y - 3, x + 5, y + 5), fill=accent)
    draw.polygon(((x, y), (x + 12, y + 8), (x + 6, y + 9), (x + 4, y + 16)), fill=INK,
                 outline=(15, 23, 42))


def draw_chrome(draw: ImageDraw.ImageDraw, agent: dict, accent, app_name: str, tick: int) -> None:
    f_top, f_tiny, f_title = font("regular", 12), font("regular", 10), font("bold", 12)
    draw.rectangle((0, 0, WIDTH, 28), fill=(8, 12, 22))
    draw.rectangle((10, 8, 22, 20), fill=accent)
    name = agent.get("name") or "Agent"
    draw.text((30, 7), f"{name}  ·  sandbox {agent.get('target', 'noca')}  ·  {app_name}",
              font=f_top, fill=INK)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%H:%M:%SZ")
    draw.text((WIDTH - 12 - draw.textlength(stamp, font=f_top), 7), stamp, font=f_top, fill=MUTED)
    # App window.
    draw.rounded_rectangle((8, 34, WIDTH - 8, HEIGHT - 8), radius=10, fill=(15, 23, 41),
                           outline=LINE, width=1)
    draw.rounded_rectangle((8, 34, WIDTH - 8, 62), radius=10, fill=(24, 34, 56))
    draw.rectangle((8, 50, WIDTH - 8, 62), fill=(24, 34, 56))
    for offset, color in ((16, (251, 113, 133)), (30, (251, 191, 36)), (44, (52, 211, 153))):
        draw.ellipse((offset, 43, offset + 9, 52), fill=color)
    title = str(agent.get("title", "Task"))
    draw.text((64, 41), clip(title, f_title, draw, 360), font=f_title, fill=(203, 213, 225))
    left = f"frame {tick:04d} · noca-agent {noca_version()} · runtime-provided, not evidence"
    draw.text((18, HEIGHT - 22), left, font=f_tiny, fill=FAINT)


def scene_browser(draw: ImageDraw.ImageDraw, agent: dict, accent, tick: int) -> None:
    """Web work-tracker: the agent edits the item for its current task."""
    x0, y0, x1, y1 = 18, 70, WIDTH - 18, HEIGHT - 30
    f_url, f_h, f_label, f_input, f_btn = (font("regular", 11), font("bold", 17), font("regular", 10),
                                          font("regular", 13), font("bold", 12))
    task = str(agent.get("title", "Task"))
    task_slug = slug(task)
    # URL bar.
    draw.rounded_rectangle((x0, y0, x1, y0 + 22), radius=11, fill=(30, 41, 59))
    draw.text((x0 + 12, y0 + 5), "lock  " + f"https://desk.example/work/{task_slug}", font=f_url, fill=MUTED)
    # Page header.
    draw.text((x0 + 6, y0 + 36), clip(task, f_h, draw, x1 - x0 - 12), font=f_h, fill=INK)
    draw.line((x0, y0 + 62, x1, y0 + 62), fill=LINE)
    # Two fields typing in: the owner and the working branch.
    fields = (("Owner", agent.get("name") or "Agent", 3), ("Branch", f"feature/{task_slug[:16]}", 11))
    input_boxes = []
    for index, (label, value, start) in enumerate(fields):
        top = y0 + 76 + index * 50
        draw.text((x0 + 8, top), label.upper(), font=f_label, fill=FAINT)
        box = (x0 + 8, top + 14, x1 - 8, top + 40)
        draw.rounded_rectangle(box, radius=6, fill=(24, 34, 56), outline=(56, 74, 105), width=1)
        text = typed(value, tick, start=start, speed=2, hold=14)
        draw.text((box[0] + 10, box[1] + 7), clip(text, f_input, draw, box[2] - box[0] - 20),
                  font=f_input, fill=INK)
        if (tick // 2) % 2 == 0 and index == (tick // 8) % 2 and len(text) < len(value):
            caret_x = box[0] + 10 + int(draw.textlength(text, font=f_input))
            draw.line((caret_x + 1, box[1] + 6, caret_x + 1, box[3] - 6), fill=accent, width=2)
        input_boxes.append((box, label, len(text) < len(value)))
    # Save button + checklist rows appearing as work completes.
    button_y = y0 + 186
    pressed = tick % 5 == 0
    button = (x0 + 8, button_y, x0 + 176, button_y + 34)
    draw.rounded_rectangle(button, radius=8, fill=accent if not pressed else (255, 255, 255))
    draw.text((button[0] + 22, button[1] + 9), "Save changes", font=f_btn, fill=(12, 20, 36))
    checks = (("Unit tests", "passed"), ("Docs", "updated"), ("Review", "requested"))
    rows = 1 + (tick // 4) % len(checks)
    for row in range(rows):
        top = button_y + 46 + row * 26
        if top + 20 > y1:
            break
        active = row == (tick // 4) % rows
        title, state = checks[row]
        draw.rounded_rectangle((x0 + 8, top, x1 - 8, top + 20), radius=4,
                               fill=(36, 52, 82) if active else (21, 31, 52),
                               outline=accent if active else LINE)
        draw.text((x0 + 16, top + 4), f"{title}  ·  {state}", font=f_label,
                  fill=INK if active else MUTED)
    stops = [(input_boxes[0][0][0] + 90, input_boxes[0][0][1] + 14),
             (input_boxes[1][0][0] + 120, input_boxes[1][0][1] + 14),
             ((button[0] + button[2]) // 2, (button[1] + button[3]) // 2),
             (x0 + 90, button_y + 56)]
    px, py = stops[(tick // 3) % len(stops)]
    pointer(draw, px - 4, py - 4, accent, click=tick % 3 == 0)


def scene_design(draw: ImageDraw.ImageDraw, agent: dict, accent, tick: int) -> None:
    """Layout designer: the agent drags cards on a station-grid artboard."""
    x0, y0, x1, y1 = 18, 70, WIDTH - 18, HEIGHT - 30
    canvas_w = int((x1 - x0) * 0.64)
    cx0, cy0, cx1, cy1 = x0 + 4, y0 + 4, x0 + 4 + canvas_w, y1 - 4
    f_label, f_h, f_btn = font("regular", 11), font("bold", 13), font("bold", 11)
    # Artboard: light surface with a header, a rail and four cards.
    draw.rounded_rectangle((cx0, cy0, cx1, cy1), radius=8, fill=(226, 232, 240))
    pad = 14 + (tick % 4) * 3
    ax0, ay0, ax1, ay1 = cx0 + pad, cy0 + pad, cx1 - pad, cy1 - pad
    draw.rounded_rectangle((ax0, ay0, ax1, ay1), radius=4, fill=(248, 250, 252),
                           outline=(148, 163, 184))
    draw.rectangle((ax0, ay0, ax1, ay0 + 14), fill=(203, 213, 225))
    rail = ax0 + 26
    draw.rectangle((ax0 + 1, ay0 + 14, rail, ay1 - 1), fill=(226, 232, 240))
    gap = 6 + (tick % 3) * 2
    cards = []
    grid_x = rail + gap
    card_w = max(40, (ax1 - grid_x - gap - 4) // 2)
    card_h = max(28, (ay1 - ay0 - 22 - gap - 4) // 2)
    for row in range(2):
        for col in range(2):
            left = grid_x + col * (card_w + gap)
            top = ay0 + 20 + row * (card_h + gap)
            box = (left, top, min(ax1 - 3, left + card_w), min(ay1 - 3, top + card_h))
            cards.append(box)
            draw.rounded_rectangle(box, radius=4, fill=(255, 255, 255), outline=(148, 163, 184))
            draw.line((box[0] + 6, box[1] + 9, box[2] - 6, box[1] + 9), fill=(100, 116, 139), width=2)
            draw.line((box[0] + 6, box[1] + 17, box[2] - 12, box[1] + 17), fill=(203, 213, 225), width=2)
    # Selection box cycling over the cards with corner handles.
    selected = cards[(tick // 3) % len(cards)]
    sel = (selected[0] - 3, selected[1] - 3, selected[2] + 3, selected[3] + 3)
    draw.rectangle(sel, outline=accent, width=2)
    for corner in ((sel[0], sel[1]), (sel[2], sel[1]), (sel[0], sel[3]), (sel[2], sel[3])):
        draw.rectangle((corner[0] - 3, corner[1] - 3, corner[0] + 3, corner[1] + 3), fill=accent)
    # Right inspector panel.
    px0 = cx1 + 12
    draw.rounded_rectangle((px0, y0, x1, y1), radius=8, fill=(21, 31, 52), outline=LINE)
    draw.text((px0 + 12, y0 + 10), "Layout", font=f_h, fill=INK)
    phase = (tick % 12) / 12.0
    for index, name in enumerate(("Padding", "Gap", "Radius")):
        top = y0 + 44 + index * 42
        draw.text((px0 + 12, top), name, font=f_label, fill=MUTED)
        value = 0.5 + 0.42 * math.sin(phase * math.tau + index * 1.3)
        draw.rounded_rectangle((px0 + 12, top + 16, x1 - 12, top + 22), radius=3, fill=(44, 60, 92))
        knob = px0 + 12 + int((x1 - 24 - px0) * value)
        draw.ellipse((knob - 6, top + 13, knob + 6, top + 25), fill=accent)
    export = (px0 + 12, y1 - 62, x1 - 12, y1 - 30)
    draw.rounded_rectangle(export, radius=6, fill=accent)
    draw.text((export[0] + 16, export[1] + 8), "Export" if tick % 4 else "Exporting...",
              font=f_btn, fill=(12, 20, 36))
    draw.text((px0 + 12, y1 - 92), typed(f"{slug(str(agent.get('title') or 'task'))}.fig", tick, speed=1, hold=18),
              font=f_label, fill=MUTED)
    pointer(draw, sel[2] - 2, sel[3] - 2, accent, click=tick % 4 == 0)


def scene_terminal(draw: ImageDraw.ImageDraw, agent: dict, accent, tick: int) -> None:
    """Terminal: the agent runs the verification script for its task."""
    x0, y0, x1, y1 = 18, 70, WIDTH - 18, HEIGHT - 30
    draw.rounded_rectangle((x0, y0, x1, y1), radius=8, fill=(4, 9, 18), outline=LINE)
    f_mono = font("mono", 12)
    title = str(agent.get("title", "Task"))
    lines = [
        (f"$ ./scripts/verify.sh --task {slug(title, 28)}", (226, 232, 240)),
        ("[step 01] collect changed files", MUTED),
        ("[step 02] check formatting", MUTED),
        ("[step 03] type check", MUTED),
        ("[step 04] unit tests (14 passed)", MUTED),
        ("[step 05] integration tests (6 passed)", MUTED),
        ("[step 06] refresh screenshots", MUTED),
        ("[step 07] update task checkpoint", MUTED),
        ("[step 08] write session notes", (226, 232, 240)),
        ("[step 09] diff reviewed, no regressions", MUTED),
        ("[step 10] attach evidence to the task", MUTED),
        ("[assess] requirements checked: 3/3", (52, 211, 153)),
        ("PASS  task completed · 27 model requests", (52, 211, 153)),
    ]
    visible = min(len(lines), 4 + tick)
    first = max(0, visible - 10)
    cursor_x, cursor_y = x0 + 12, y0 + 12
    for row, (text, color) in enumerate(lines[first:visible]):
        y = y0 + 12 + row * 20
        if row == visible - first - 1 and visible < len(lines):
            text = text[:max(1, (tick * 3) % (len(text) + 6))]
        shown = clip(text, f_mono, draw, x1 - x0 - 24)
        draw.text((x0 + 12, y), shown, font=f_mono, fill=color)
        if row == visible - first - 1:
            cursor_x = x0 + 12 + int(draw.textlength(shown, font=f_mono)) + 2
            cursor_y = y
    # Block caret follows the last line of output instead of covering its first glyphs.
    if cursor_y + 16 < y1 - 6:
        draw.rectangle((cursor_x, cursor_y + 2, cursor_x + 7, cursor_y + 15), fill=accent)
    pointer(draw, x1 - 70, y1 - 46, accent, click=tick % 6 == 0)


def scene_docs(draw: ImageDraw.ImageDraw, agent: dict, accent, tick: int) -> None:
    """Docs editor: the agent edits the summary doc and resolves review comments."""
    x0, y0, x1, y1 = 18, 70, WIDTH - 18, HEIGHT - 30
    split = x0 + int((x1 - x0) * 0.6)
    f_mono, f_h, f_body = font("mono", 12), font("bold", 13), font("regular", 12)
    draw.rounded_rectangle((x0, y0, split - 8, y1), radius=8, fill=(13, 20, 36), outline=LINE)
    source = [
        "\\section{Summary}",
        "  Short description of the change.",
        "\\subsection{Checks}",
        "  \\begin{tabular}{lr}",
        "    Unit tests & 14 \\\\",
        "    Integration & 6 \\\\",
        "    Reviews & 2 \\\\",
        "  \\end{tabular}",
        "\\subsection{Notes}",
        "  Follow-up items are listed below.",
    ]
    editing = (tick // 3) % len(source)
    for row, line in enumerate(source):
        y = y0 + 12 + row * 19
        if y > y1 - 22:
            break
        draw.text((x0 + 10, y), f"{row + 1:02d}", font=font("mono", 10), fill=FAINT)
        text = line
        color = (203, 213, 225)
        if row == editing:
            text = typed(line, tick, speed=2, hold=10) or line[:max(1, (tick * 2) % len(line))]
            color = INK
            draw.rectangle((x0, y - 2, split - 8, y + 16), fill=(30, 44, 70))
            caret_x = x0 + 34 + int(draw.textlength(text, font=f_mono))
            if tick % 2 == 0:
                draw.line((caret_x + 1, y, caret_x + 1, y + 14), fill=accent, width=2)
        draw.text((x0 + 34, y), clip(text, f_mono, draw, split - x0 - 50), font=f_mono, fill=color)
    cx0 = split + 2
    draw.rounded_rectangle((cx0, y0, x1, y1), radius=8, fill=(21, 31, 52), outline=LINE)
    draw.text((cx0 + 12, y0 + 10), "Review comments", font=f_h, fill=INK)
    comments = (("Clarify the summary", 42), ("Add rollback steps", 84), ("Confirm the checks table", 126))
    for index, (text, offset) in enumerate(comments):
        top = y0 + offset
        resolved = tick >= (index + 1) * 4
        draw.rounded_rectangle((cx0 + 10, top, x1 - 10, top + 34), radius=6,
                               fill=(28, 42, 68) if not resolved else (20, 44, 46),
                               outline=accent if not resolved else (52, 211, 153))
        draw.text((cx0 + 18, top + 4), clip(text, f_body, draw, x1 - cx0 - 30), font=f_body, fill=INK)
        tag = "Resolved" if resolved else "Open"
        draw.text((cx0 + 18, top + 18), tag, font=font("bold", 10),
                  fill=(52, 211, 153) if resolved else (251, 191, 36))
    pointer(draw, cx0 + 90, y0 + 60 + (tick % 3) * 42, accent, click=tick % 5 == 0)


SCENE_DRAW = {"browser": scene_browser, "design": scene_design, "terminal": scene_terminal,
              "latex": scene_docs}
SCENE_NAMES = {"browser": "Browser", "design": "Design editor", "terminal": "Terminal",
               "latex": "Docs editor"}


def render(agent: dict, tick: int, started: float) -> bytes:
    accent = tuple(agent.get("accent") or (56, 189, 248))
    scene = agent.get("scene") or "terminal"
    image = Image.new("RGB", (WIDTH, HEIGHT), (10, 15, 28))
    draw = ImageDraw.Draw(image)
    draw_chrome(draw, agent, accent, SCENE_NAMES.get(scene, "Desktop"), tick)
    SCENE_DRAW.get(scene, scene_terminal)(draw, agent, accent, tick)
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
        directory = argv[2]
        os.makedirs(directory, exist_ok=True)
        samples = (
            ("Ada", "Token rotation endpoint", "terminal", (56, 189, 248)),
            ("Bram", "Workfloor tab layout", "design", (52, 211, 153)),
            ("Cleo", "Triage flaky CI phone pairing test", "browser", (251, 191, 36)),
            ("Elin", "Publish release notes draft", "latex", (167, 139, 250)),
        )
        for index, (name, title, scene, accent) in enumerate(samples):
            agent = {"name": name, "target": f"noca-{index + 1}", "title": title,
                     "accent": accent, "scene": scene}
            with open(os.path.join(directory, f"preview-{index + 1}-{scene}.png"), "wb") as handle:
                handle.write(render(agent, 7 + index * 5, time.time() - 14))
        print(f"previews written to {directory}")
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
        agent.setdefault("scene", SCENES[index % len(SCENES)])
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
            try:
                frame = render(agent, tick, started)
                status, _ = request(
                    f"{base}/v1/projects/{project}/agents/{agent['agent_id']}/screen", token, "PUT",
                    {"project_id": project, "run_id": agent["run_id"], "media_type": "image/png",
                     "data_base64": base64.b64encode(frame).decode("ascii"),
                     "alt_text": f"Live screen · {agent['name']} · {agent['target']}"})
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
