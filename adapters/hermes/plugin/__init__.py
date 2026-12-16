"""Thin Hivemind hook bridge plugin for Hermes Agent.

Copy this directory to ~/.hermes/plugins/hivemind/ as an explicit operator
trust action. Set HIVEMIND_CONFIG and HIVEMIND_PYTHON in the environment.
Transport only: no policy logic, no approval directive, no argument rewrite.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys

DENIED_MESSAGE = (
    "Hivemind blocked this operation. Read the current assignment and obtain a valid work claim."
)
TIMEOUT_SECONDS = 20


def _env() -> tuple[str, str]:
    config = os.environ.get("HIVEMIND_CONFIG")
    python = os.environ.get("HIVEMIND_PYTHON") or sys.executable
    if not config:
        raise RuntimeError("HIVEMIND_CONFIG is required")
    return python, config


def _safe_extra(values: dict) -> dict:
    safe = {}
    for key, value in values.items():
        if isinstance(value, (str, int, float, bool)) or value is None:
            safe[key] = value
    return safe


def _payload(event: str, tool_name: str | None, args, session_id: str, **extra) -> dict:
    try:
        cwd = os.getcwd()
    except OSError:
        cwd = ""
    call_id = extra.pop("tool_call_id", None)
    payload = {
        "hook_event_name": event,
        "tool_name": tool_name,
        "tool_input": args if isinstance(args, dict) else None,
        "session_id": session_id or "default",
        "cwd": cwd,
        "extra": _safe_extra(extra),
    }
    if isinstance(call_id, str) and call_id:
        # Top-level alias for dialects that read the call id outside extra.
        payload["tool_call_id"] = call_id
    return payload


def _call_bridge(payload: dict) -> dict:
    python, config = _env()
    result = subprocess.run(
        [python, "-m", "hivemind.hooks", "--config", config],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SECONDS,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError("Hivemind denied the operation")
    stdout = result.stdout.strip()
    if not stdout:
        return {}
    reply = json.loads(stdout)
    if not isinstance(reply, dict):
        raise RuntimeError("Invalid Hivemind bridge output")
    return reply


def pre_tool_call(tool_name, args, task_id="", session_id="", **kwargs):
    payload = _payload(
        "pre_tool_call",
        tool_name,
        args,
        session_id or task_id,
        task_id=task_id,
        conversation_id=kwargs.get("conversation_id"),
        tool_call_id=kwargs.get("tool_call_id"),
        turn_id=kwargs.get("turn_id"),
    )
    try:
        reply = _call_bridge(payload)
    except Exception:
        return {"action": "block", "message": DENIED_MESSAGE}
    action = reply.get("action") or reply.get("decision")
    if action == "block":
        message = reply.get("message") or reply.get("reason")
        if not isinstance(message, str) or not message:
            message = DENIED_MESSAGE
        return {"action": "block", "message": message}
    return None


def post_tool_call(tool_name, args, result="", task_id="", duration_ms=0, session_id="", **kwargs):
    # The result text is intentionally not forwarded: it may contain secrets.
    payload = _payload(
        "post_tool_call",
        tool_name,
        args,
        session_id or task_id,
        task_id=task_id,
        duration_ms=duration_ms,
        tool_call_id=kwargs.get("tool_call_id"),
        turn_id=kwargs.get("turn_id"),
    )
    try:
        _call_bridge(payload)
    except Exception:
        pass
    return None


def on_session_start(session_id="", **kwargs):
    payload = _payload("on_session_start", None, None, session_id, **kwargs)
    try:
        _call_bridge(payload)
    except Exception:
        pass
    return None


def register(ctx):
    ctx.register_hook("pre_tool_call", pre_tool_call)
    ctx.register_hook("post_tool_call", post_tool_call)
    ctx.register_hook("on_session_start", on_session_start)
