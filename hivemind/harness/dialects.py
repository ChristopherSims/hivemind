"""Native hook payload normalization.

Dialect selection comes from the trusted harness spec only. Payload fields such
as ``harness``, ``runtime`` or ``dialect`` are never consulted. Unknown events,
non-object payloads, oversized payloads, and missing required session ids raise
``ValueError`` so the hook bridge exits 2 (fail closed).
"""

import json
from dataclasses import dataclass

MAX_PAYLOAD_BYTES = 8 * 1024 * 1024
_UNSET = object()


@dataclass(frozen=True)
class HookEvent:
    kind: str               # pre | post | session_start | session_end
    session_id: str
    tool_name: str
    tool_input: object
    call_id: str | None
    is_error: bool | None
    cwd: str | None
    native_event: str


def _check_size(payload):
    try:
        encoded = json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8")
    except (TypeError, ValueError) as error:
        raise ValueError("Hook payload is not serializable") from error
    if len(encoded) > MAX_PAYLOAD_BYTES:
        raise ValueError("Hook payload exceeds the size budget")


def _field(payload, aliases):
    for key in aliases or ():
        if key in payload and payload[key] is not None:
            return payload[key]
    return None


def _reverse_events(spec):
    reverse = {}
    for kind, names in spec.event_names.items():
        for native in names:
            reverse[native] = kind
    return reverse


def _detect_native(spec, payload):
    for field in spec.event_fields:
        value = payload.get(field)
        if isinstance(value, str) and value:
            return value
    return None


def _resolve_is_error(spec, payload, native):
    if native in spec.error_events:
        return bool(spec.error_events[native])
    if spec.flags.get("tool_result_error_flag"):
        value = _field(payload, spec.field_aliases.get("is_error", ("is_error", "isError")))
        if isinstance(value, bool):
            return value
    return None


def _build(spec, payload, native, kind, *, tool_name=_UNSET, tool_input=_UNSET,
           call_id=_UNSET, session_id=_UNSET, cwd=_UNSET, is_error=_UNSET):
    if session_id is _UNSET:
        value = _field(payload, spec.field_aliases.get("session_id", ("session_id",)))
        if value is None:
            if spec.flags.get("require_session_id"):
                raise ValueError("Hook payload is missing a session id")
            value = "default"
        if not isinstance(value, str) or not value:
            raise ValueError("Invalid session id")
        session_id = value
    if not isinstance(session_id, str) or not session_id:
        raise ValueError("Invalid session id")
    if tool_name is _UNSET:
        value = _field(payload, spec.field_aliases.get("tool_name", ("tool_name", "toolName")))
        if value is None:
            value = ""
        if not isinstance(value, str):
            raise ValueError("Invalid tool name")
        tool_name = value
    if not isinstance(tool_name, str):
        raise ValueError("Invalid tool name")
    if tool_input is _UNSET:
        value = _field(payload, spec.field_aliases.get(
            "tool_input", ("tool_input", "toolInput", "input")))
        tool_input = {} if value is None else value
    if call_id is _UNSET:
        value = _field(payload, spec.field_aliases.get(
            "call_id", ("tool_use_id", "toolCallId", "tool_call_id")))
        if value is None:
            call_id = None
        elif isinstance(value, str) and value:
            call_id = value
        else:
            raise ValueError("Invalid tool call id")
    if call_id is not None and (not isinstance(call_id, str) or not call_id):
        raise ValueError("Invalid tool call id")
    if cwd is _UNSET:
        value = _field(payload, spec.field_aliases.get("cwd", ("cwd",)))
        cwd = value if isinstance(value, str) and value else None
    if cwd is not None and not isinstance(cwd, str):
        cwd = None
    if is_error is _UNSET:
        is_error = _resolve_is_error(spec, payload, native)
    if is_error is not None and type(is_error) is not bool:
        is_error = None
    return HookEvent(kind=kind, session_id=session_id, tool_name=tool_name,
                     tool_input=tool_input, call_id=call_id, is_error=is_error,
                     cwd=cwd, native_event=native)


def _standard(spec, payload):
    native = _detect_native(spec, payload)
    kind = _reverse_events(spec).get(native)
    if kind is None:
        raise ValueError("Unsupported hook event")
    return _build(spec, payload, native, kind)


def _cursor(spec, payload):
    native = _detect_native(spec, payload)
    kind = _reverse_events(spec).get(native)
    if kind is None:
        raise ValueError("Unsupported hook event")
    tool_name = _field(payload, spec.field_aliases.get("tool_name", ()))
    tool_name = tool_name if isinstance(tool_name, str) else ""
    tool_input = _field(payload, spec.field_aliases.get("tool_input", ()))
    if native == "beforeShellExecution":
        if not tool_name:
            tool_name = "Shell"
        if not isinstance(tool_input, dict) or not tool_input:
            tool_input = {"command": payload.get("command")}
    elif native == "beforeReadFile":
        if not tool_name:
            tool_name = "Read"
        if not isinstance(tool_input, dict) or not tool_input:
            tool_input = {"file_path": payload.get("file_path", payload.get("path"))}
    elif native == "afterFileEdit":
        if not tool_name:
            tool_name = "Edit"
        if not isinstance(tool_input, dict) or not tool_input:
            tool_input = {"file_path": payload.get("file_path", payload.get("path")),
                          "edits": payload.get("edits", [])}
    cwd = _field(payload, spec.field_aliases.get("cwd", ("cwd",)))
    if not isinstance(cwd, str) or not cwd:
        roots = payload.get("workspace_roots")
        cwd = roots[0] if isinstance(roots, list) and roots and isinstance(roots[0], str) else None
    return _build(spec, payload, native, kind, tool_name=tool_name,
                  tool_input={} if tool_input is None else tool_input, cwd=cwd)


def _cline(spec, payload):
    reverse = _reverse_events(spec)
    folded = {key.casefold(): key for key in reverse}
    native = None
    for field_name in spec.event_fields:
        value = payload.get(field_name)
        if isinstance(value, str) and value:
            if value in reverse:
                native = value
            elif value.casefold() in folded:
                native = folded[value.casefold()]
            if native is not None:
                break
    if native is None:
        for key in payload:
            if isinstance(key, str) and key in reverse:
                native = key
                break
    if native is None:
        raise ValueError("Unsupported hook event")
    kind = reverse[native]
    camel = native[0].lower() + native[1:]
    body = payload.get(camel)
    if not isinstance(body, dict):
        body = payload.get(native)
    if not isinstance(body, dict):
        body = {}
    tool_name = body.get("tool", body.get("toolName", body.get("name")))
    if not isinstance(tool_name, str) or not tool_name:
        fallback = _field(payload, spec.field_aliases.get("tool_name", ()))
        tool_name = fallback if isinstance(fallback, str) else ""
    tool_input = body.get("parameters", body.get("tool_input"))
    if tool_input is None:
        tool_input = _field(payload, spec.field_aliases.get("tool_input", ()))
    if tool_input is None:
        tool_input = {}
    call_id = _UNSET
    for key in ("toolUseId", "tool_use_id", "toolCallId", "call_id"):
        value = body.get(key, payload.get(key))
        if isinstance(value, str) and value:
            call_id = value
            break
    success = body.get("success", payload.get("success"))
    is_error = (not success) if isinstance(success, bool) else None
    cwd = _field(payload, spec.field_aliases.get("cwd", ("workspacePath", "cwd")))
    return _build(spec, payload, native, kind, tool_name=tool_name, tool_input=tool_input,
                  call_id=call_id, cwd=cwd, is_error=is_error)


def _antigravity(spec, payload):
    native = _detect_native(spec, payload)
    kind = _reverse_events(spec).get(native)
    if kind is None:
        raise ValueError("Unsupported hook event")
    tool_call = payload.get("toolCall")
    tool_call = tool_call if isinstance(tool_call, dict) else {}
    tool_name = _field(payload, spec.field_aliases.get("tool_name", ()))
    if isinstance(tool_call.get("name"), str):
        tool_name = tool_call["name"]
    if not isinstance(tool_name, str):
        tool_name = ""
    if "args" in tool_call:
        tool_input = tool_call.get("args")
    else:
        tool_input = _field(payload, spec.field_aliases.get("tool_input", ()))
        if tool_input is None:
            tool_input = {}
    call_id = tool_call.get("id")
    if call_id is None:
        call_id = _field(payload, spec.field_aliases.get("call_id", ()))
    if call_id is None:
        call_id = _UNSET
    is_error = None
    if kind == "post":
        error = payload.get("error")
        if isinstance(error, bool):
            is_error = error if error else (False if "result" in payload else None)
        elif error:
            is_error = True
        elif "result" in payload:
            is_error = False
    return _build(spec, payload, native, kind, tool_name=tool_name, tool_input=tool_input,
                  call_id=call_id, is_error=is_error)


DIALECTS = {
    "droid": _standard,
    "oh_my_pi": _standard,
    "claude": _standard,
    "codex": _standard,
    "cursor": _cursor,
    "copilot_cli": _standard,
    "cline": _cline,
    "pi": _standard,
    "opencode": _standard,
    "hermes": _standard,
    "antigravity": _antigravity,
}


def normalize_event(spec, payload):
    """Normalize one native payload using only the trusted ``spec``."""
    if not isinstance(payload, dict):
        raise ValueError("Hook payload must be an object")
    _check_size(payload)
    dialect = DIALECTS.get(spec.dialect)
    if dialect is None:
        raise ValueError("Unsupported hook dialect")
    return dialect(spec, payload)
