#!/usr/bin/env python3
"""Container-side bridge that feeds live agent screens into Hivemind.

Runs INSIDE the NVIDIA NOCA agent image (``ghcr.io/nvidia/noca:latest``,
entrypoint overridden to ``python3``). For each configured agent it renders a
desktop/app frame with the image's Pillow and PUTs it to the real Hivemind
``agent_screens`` route, then heartbeats the agent's run so presence stays
online.

This is a visual-test fixture, not a real NOCA task: real frames come from
``noca task view`` against a linked Lite sandbox on a target VM. Each agent
gets one of four desktop scenes (browser form, photo editor, terminal, LaTeX
editor) whose content advances every tick, so a still frame looks like a
working screen and consecutive frames visibly move.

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

SCENES = ("browser", "photo", "terminal", "latex")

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
    draw.text((30, 7), f"{agent.get('name', 'NOCA')}  ·  sandbox {agent.get('target', 'noca')}  ·  {app_name}",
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
    title = f"{agent.get('title', 'Task')}"
    draw.text((64, 41), clip(title, f_title, draw, 360), font=f_title, fill=(203, 213, 225))
    left = f"frame {tick:04d} · noca-agent {noca_version()} · runtime-provided, not evidence"
    draw.text((18, HEIGHT - 22), left, font=f_tiny, fill=FAINT)


def scene_browser(draw: ImageDraw.ImageDraw, agent: dict, accent, tick: int) -> None:
    x0, y0, x1, y1 = 18, 70, WIDTH - 18, HEIGHT - 30
    f_url, f_h, f_label, f_input, f_btn = (font("regular", 11), font("bold", 17), font("regular", 10),
                                          font("regular", 13), font("bold", 12))
    # URL bar.
    draw.rounded_rectangle((x0, y0, x1, y0 + 22), radius=11, fill=(30, 41, 59))
    slug = "".join(ch if ch.isalnum() else "-" for ch in str(agent.get("title", "task")).lower())[:22].strip("-")
    url = f"https://desk.example/{slug or 'work'}"
    draw.text((x0 + 12, y0 + 5), "lock  " + url, font=f_url, fill=MUTED)
    # Page header.
    draw.text((x0 + 6, y0 + 36), clip(str(agent.get("title", "Task")), f_h, draw, x1 - x0 - 12),
              font=f_h, fill=INK)
    draw.line((x0, y0 + 62, x1, y0 + 62), fill=LINE)
    # Two form fields with text typing in.
    fields = (("From", "Champaign, IL", 3), ("To", "Chicago, IL", 11))
    input_boxes = []
    for index, (label, value, start) in enumerate(fields):
        top = y0 + 76 + index * 50
        draw.text((x0 + 8, top), label.upper(), font=f_label, fill=FAINT)
        box = (x0 + 8, top + 14, x1 - 8, top + 40)
        draw.rounded_rectangle(box, radius=6, fill=(24, 34, 56), outline=(56, 74, 105), width=1)
        text = typed(value, tick, start=start, speed=2, hold=14)
        draw.text((box[0] + 10, box[1] + 7), text, font=f_input, fill=INK)
        if (tick // 2) % 2 == 0 and index == (tick // 8) % 2 and len(text) < len(value):
            caret_x = box[0] + 10 + int(draw.textlength(text, font=f_input))
            draw.line((caret_x + 1, box[1] + 6, caret_x + 1, box[3] - 6), fill=accent, width=2)
        input_boxes.append((box, label, len(text) < len(value)))
    # Button + results.
    button_y = y0 + 186
    pressed = tick % 5 == 0
    button = (x0 + 8, button_y, x0 + 170, button_y + 34)
    draw.rounded_rectangle(button, radius=8, fill=accent if not pressed else (255, 255, 255))
    draw.text((button[0] + 22, button[1] + 9), "Search trains", font=f_btn, fill=(12, 20, 36))
    rows = 1 + (tick // 4) % 3
    for row in range(rows):
        top = button_y + 46 + row * 26
        if top + 20 > y1:
            break
        active = row == (tick // 4) % rows
        draw.rounded_rectangle((x0 + 8, top, x1 - 8, top + 20), radius=4,
                               fill=(36, 52, 82) if active else (21, 31, 52),
                               outline=accent if active else LINE)
        draw.text((x0 + 16, top + 4), f"{8 + row:02d}:{(row * 17) % 60:02d}  ·  $4{row * 10 + 2}.00  ·  1 change",
                  font=f_label, fill=INK if active else MUTED)
    # Pointer walks through field 1, field 2, button, first result.
    stops = [(input_boxes[0][0][0] + 90, input_boxes[0][0][1] + 14),
             (input_boxes[1][0][0] + 120, input_boxes[1][0][1] + 14),
             ((button[0] + button[2]) // 2, (button[1] + button[3]) // 2),
             (x0 + 90, button_y + 56)]
    px, py = stops[(tick // 3) % len(stops)]
    pointer(draw, px - 4, py - 4, accent, click=tick % 3 == 0)


def scene_photo(draw: ImageDraw.ImageDraw, agent: dict, accent, tick: int) -> None:
    x0, y0, x1, y1 = 18, 70, WIDTH - 18, HEIGHT - 30
    canvas_w = int((x1 - x0) * 0.64)
    cx0, cy0, cx1, cy1 = x0 + 4, y0 + 4, x0 + 4 + canvas_w, y1 - 4
    f_label, f_h, f_btn = font("regular", 11), font("bold", 13), font("bold", 11)
    # "Photo" with a moving colour grade (warmth) and crop rectangle.
    phase = (tick % 12) / 12.0
    warmth = int(40 * math.sin(phase * math.tau))
    for band in range(6):
        t = band / 5.0
        r = int(40 + 160 * t) + warmth
        g = int(90 + 90 * t)
        b = int(170 - 100 * t) - warmth // 2
        top = cy0 + int((cy1 - cy0) * band / 6)
        bottom = cy0 + int((cy1 - cy0) * (band + 1) / 6) + 1
        draw.rectangle((cx0, top, cx1, bottom), fill=(max(0, min(255, r)), max(0, min(255, g)),
                                                     max(0, min(255, b))))
    hill = [(cx0, cy1), (cx0 + 90, cy1 - 84), (cx0 + 150, cy1 - 42), (cx0 + 230, cy1 - 104),
            (cx1, cy1 - 30), (cx1, cy1)]
    draw.polygon(hill, fill=(28 + warmth // 4, 52, 78))
    sun_x = cx0 + 60 + (tick * 9) % max(1, canvas_w - 120)
    draw.ellipse((sun_x - 18, cy0 + 18, sun_x + 18, cy0 + 54), fill=(255, 214, 132))
    # Crop rectangle (rule-of-thirds guides) drifting with the tick.
    pad = 18 + (tick % 4) * 6
    crop = (cx0 + pad, cy0 + pad, cx1 - pad, cy1 - pad - (tick % 3) * 8)
    for gx in (1, 2):
        x = crop[0] + int((crop[2] - crop[0]) * gx / 3)
        draw.line((x, crop[1], x, crop[3]), fill=(255, 255, 255, 128), width=1)
    for gy in (1, 2):
        y = crop[1] + int((crop[3] - crop[1]) * gy / 3)
        draw.line((crop[0], y, crop[2], y), fill=(226, 232, 240), width=1)
    draw.rectangle(crop, outline=(255, 255, 255), width=2)
    for corner in ((crop[0], crop[1]), (crop[2], crop[1]), (crop[0], crop[3]), (crop[2], crop[3])):
        draw.rectangle((corner[0] - 4, corner[1] - 4, corner[0] + 4, corner[1] + 4), fill=accent)
    # Right inspector panel.
    px0 = cx1 + 12
    draw.rounded_rectangle((px0, y0, x1, y1), radius=8, fill=(21, 31, 52), outline=LINE)
    draw.text((px0 + 12, y0 + 10), "Edit photo", font=f_h, fill=INK)
    for index, name in enumerate(("Exposure", "Contrast", "Colour")):
        top = y0 + 44 + index * 42
        draw.text((px0 + 12, top), name, font=f_label, fill=MUTED)
        value = 0.5 + 0.42 * math.sin(phase * math.tau + index * 1.3)
        draw.rounded_rectangle((px0 + 12, top + 16, x1 - 12, top + 22), radius=3, fill=(44, 60, 92))
        knob = px0 + 12 + int((x1 - 24 - px0) * value)
        draw.ellipse((knob - 6, top + 13, knob + 6, top + 25), fill=accent)
    export = (px0 + 12, y1 - 62, x1 - 12, y1 - 30)
    draw.rounded_rectangle(export, radius=6, fill=accent)
    label = "Export" if tick % 4 else "Exporting..."
    draw.text((export[0] + 16, export[1] + 8), label, font=f_btn, fill=(12, 20, 36))
    name = "IMG_7318_edited.jpg"
    draw.text((px0 + 12, y1 - 92), typed(name, tick, speed=1, hold=18), font=f_label, fill=MUTED)
    # Pointer drags the bottom-right crop handle.
    pointer(draw, crop[2] - 2, crop[3] - 2, accent, click=tick % 4 == 0)


def scene_terminal(draw: ImageDraw.ImageDraw, agent: dict, accent, tick: int) -> None:
    x0, y0, x1, y1 = 18, 70, WIDTH - 18, HEIGHT - 30
    draw.rounded_rectangle((x0, y0, x1, y1), radius=8, fill=(4, 9, 18), outline=LINE)
    f_mono = font("mono", 12)
    target = agent.get("target", "noca-1")
    lines = [
        ("$ noca task start " + target + " --task-id hm-demo --query \"drive the desktop\"",
         (226, 232, 240)),
        ("started harness task hm-demo on " + target, MUTED),
        ("[step 01] observe screen -> 1280x720 frame captured", MUTED),
        ("[step 02] plan: open browser tab 'Booking'", MUTED),
        ("[step 03] click 'From' field at (412, 186)", MUTED),
        ("[step 04] type 'Champaign, IL'", MUTED),
        ("[step 05] click 'To' field at (418, 236)", MUTED),
        ("[step 06] type 'Chicago, IL'", MUTED),
        ("[step 07] select date 2026-12-24", MUTED),
        ("[step 08] click 'Search trains'", (226, 232, 240)),
        ("[step 09] 3 results listed; compare price and duration", MUTED),
        ("[step 10] select 08:10 departure with 1 change", MUTED),
        ("[step 11] traveller details filled", MUTED),
        ("[step 12] review total: $92.00 for 2 travellers", (226, 232, 240)),
        ("[assess] requirements checked: 3/3", (52, 211, 153)),
        ("PASS  task completed · 27 model requests", (52, 211, 153)),
    ]
    visible = min(len(lines), 4 + tick)
    first = max(0, visible - 10)
    for row, (text, color) in enumerate(lines[first:visible]):
        y = y0 + 12 + row * 20
        if row == visible - first - 1 and visible < len(lines):
            text = typed(text, tick, speed=3, hold=6) or text[:max(1, tick * 3)]
        draw.text((x0 + 12, y), clip(text, f_mono, draw, x1 - x0 - 24), font=f_mono, fill=color)
    caret_y = y0 + 12 + min(9, visible - first) * 20
    if caret_y < y1 - 18:
        draw.rectangle((x0 + 12, caret_y, x0 + 20, caret_y + 14), fill=accent)
    # Pointer parked at the right edge of the terminal so it never hides output.
    pointer(draw, x1 - 70, y1 - 46, accent, click=tick % 6 == 0)


def scene_latex(draw: ImageDraw.ImageDraw, agent: dict, accent, tick: int) -> None:
    x0, y0, x1, y1 = 18, 70, WIDTH - 18, HEIGHT - 30
    split = x0 + int((x1 - x0) * 0.6)
    f_mono, f_h, f_body = font("mono", 12), font("bold", 13), font("regular", 12)
    # Editor pane.
    draw.rounded_rectangle((x0, y0, split - 8, y1), radius=8, fill=(13, 20, 36), outline=LINE)
    source = [
        "\\section{Results}",
        "\\begin{table}[h]",
        "  \\centering",
        "  \\caption{Run summary}",
        "  \\label{tab:runs}",
        "  \\begin{tabular}{lr}",
        "    Predictions & 25 \\\\",
        "    Terminal & 7 \\\\",
        "  \\end{tabular}",
        "\\end{table}",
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
            if (tick // 1) % 2 == 0:
                draw.line((caret_x + 1, y, caret_x + 1, y + 14), fill=accent, width=2)
        draw.text((x0 + 34, y), clip(text, f_mono, draw, split - x0 - 50), font=f_mono, fill=color)
    # Comments pane.
    cx0 = split + 2
    draw.rounded_rectangle((cx0, y0, x1, y1), radius=8, fill=(21, 31, 52), outline=LINE)
    draw.text((cx0 + 12, y0 + 10), "Review comments", font=f_h, fill=INK)
    comments = (("Check table label", 42), ("Add units to caption", 84), ("Confirm column order", 126))
    for index, (text, offset) in enumerate(comments):
        top = y0 + offset
        resolved = tick >= (index + 1) * 4
        draw.rounded_rectangle((cx0 + 10, top, x1 - 10, top + 34), radius=6,
                               fill=(28, 42, 68) if not resolved else (20, 44, 46),
                               outline=accent if not resolved else (52, 211, 153))
        draw.text((cx0 + 18, top + 4), clip(text, f_body, draw, x1 - cx0 - 90), font=f_body, fill=INK)
        tag = "Resolved" if resolved else "Open"
        draw.text((cx0 + 18, top + 18), tag, font=font("bold", 10),
                  fill=(52, 211, 153) if resolved else (251, 191, 36))
    pointer(draw, cx0 + 90, y0 + 60 + (tick % 3) * 42, accent, click=tick % 5 == 0)


def render(agent: dict, tick: int, started: float) -> bytes:
    accent = tuple(agent.get("accent") or (56, 189, 248))
    scene = agent.get("scene") or "browser"
    image = Image.new("RGB", (WIDTH, HEIGHT), (10, 15, 28))
    draw = ImageDraw.Draw(image)
    names = {"browser": "Browser", "photo": "Photo editor", "terminal": "Terminal",
             "latex": "Overleaf editor"}
    draw_chrome(draw, agent, accent, names.get(scene, "Desktop"), tick)
    {"browser": scene_browser, "photo": scene_photo, "terminal": scene_terminal,
     "latex": scene_latex}.get(scene, scene_browser)(draw, agent, accent, tick)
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
        for index, scene in enumerate(SCENES):
            agent = {"name": f"NOCA {index + 1}", "target": f"noca-{index + 1}",
                     "title": ("Book a train trip for two", "Colour-grade a photo from a reference pair",
                               "Inspect recorded OSWorld run", "Resolve Overleaf review comments")[index],
                     "accent": ((56, 189, 248), (52, 211, 153), (251, 191, 36), (167, 139, 250))[index],
                     "scene": scene}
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
