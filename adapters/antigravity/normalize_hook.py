#!/usr/bin/env python3
"""Thin Antigravity hooks.json transport normalizer for Hivemind.

Antigravity hook execution failures (non-zero exit, timeout, missing binary,
invalid JSON) fail OPEN for user and workspace hooks, including PreToolUse
(checked 2026-12-16 at https://antigravity.google/docs/hooks). This shim
therefore ALWAYS exits 0 and emits a documented JSON decision:

- PreToolUse: {"decision": "deny", "reason": ...} on any bridge denial,
  timeout, spawn error, invalid input or invalid bridge output; otherwise {}.
- Other events: {} on success and on failure (observation only).

It never emits allow, auto_approve, ask, force_ask, deny_unless_prior_grant,
overwrite or permissionOverrides. It contains no policy logic: it only
unnests Antigravity's toolCall wrapper into flat bridge fields and passes the
original payload keys through unchanged. Tool arguments keep their native
PascalCase shape (Path, CommandLine, ...) for the harness dialect to map.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys

DENIED_MESSAGE = (
    "Hivemind blocked this operation. Read the current assignment and obtain a valid work claim."
)
TIMEOUT_SECONDS = 20
BLOCKING_EVENTS = frozenset({"PreToolUse"})


def normalize(payload: dict) -> dict:
    tool_call = payload.get("toolCall")
    normalized = dict(payload)
    normalized.setdefault("hook_event_name", payload.get("hookEventName"))
    if isinstance(tool_call, dict):
        normalized.setdefault("tool_name", tool_call.get("name"))
        normalized.setdefault("tool_input", tool_call.get("args"))
        call_id = tool_call.get("id")
        if call_id is not None:
            normalized.setdefault("toolCallId", call_id)
            normalized.setdefault("tool_use_id", call_id)
    normalized.setdefault(
        "session_id",
        payload.get("conversationId") or payload.get("rootConversationId") or "default",
    )
    normalized.setdefault("cwd", payload.get("cwd"))
    return normalized


def run_bridge(config: str, python: str, payload: dict) -> tuple[int, str]:
    result = subprocess.run(
        [python, "-m", "hivemind.hooks", "--config", config],
        input=json.dumps(payload),
        capture_output=True,
        text=True,
        timeout=TIMEOUT_SECONDS,
        check=False,
    )
    return result.returncode, result.stdout


def decide(payload: object, config: str | None, python: str) -> dict:
    if not isinstance(payload, dict):
        return {"decision": "deny", "reason": DENIED_MESSAGE}
    event = payload.get("hookEventName")
    if not isinstance(event, str) or not event:
        # Unknown or malformed payload: fail closed.
        return {"decision": "deny", "reason": DENIED_MESSAGE}
    blocking = event in BLOCKING_EVENTS
    denied = {"decision": "deny", "reason": DENIED_MESSAGE} if blocking else {}
    if not config:
        return denied
    try:
        code, stdout = run_bridge(config, python, normalize(payload))
    except Exception:
        return denied
    if code != 0:
        return denied
    text = stdout.strip()
    if text:
        try:
            parsed = json.loads(text)
        except Exception:
            return denied
        if not isinstance(parsed, dict):
            return denied
        # Defensive: if a future bridge emits an explicit deny, honor it only.
        if parsed.get("decision") == "deny" or parsed.get("block") is True:
            return {"decision": "deny", "reason": DENIED_MESSAGE} if blocking else {}
    return {}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", default=os.environ.get("HIVEMIND_CONFIG"))
    parser.add_argument("--python", default=os.environ.get("HIVEMIND_PYTHON") or sys.executable)
    args = parser.parse_args()
    try:
        payload = json.load(sys.stdin)
    except Exception:
        payload = None
    decision = decide(payload, args.config, args.python)
    print(json.dumps(decision))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
