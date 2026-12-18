"""Command-hook bridge and JSON bridge for host harness hooks/extensions.

Hosts run ``python -m hivemind.hooks --config <private JSON>`` with one native
hook payload on stdin. The trusted config selects the harness (``harness`` with
legacy ``runtime`` fallback); payload fields can never select a dialect. A
denial is always exit code 2 with a generic stderr line; the bridge never emits
a host "allow" decision and never echoes credentials, paths, or raw errors.
"""
import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

from .harness.dialects import normalize_event
from .harness.registry import resolve_harness
from .harness.tools import canonical_tool, mutation_paths_for, read_target
from .sdk import Capture, Client, ControlledAdapter, excluded
from .storage import digest, uid

DENY_MESSAGE = (
    "Hivemind denied this operation. Read the current assignment and obtain a valid work claim."
)
ERROR_MESSAGE = (
    "Hivemind could not validate this operation. Check service, claim, and adapter health."
)


def file_hash(path):
    if not path.is_file():
        return None
    hasher = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(65536), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def mutation_paths(name, tool_input):
    """Legacy single-tool path extraction kept for worker permissions and tests."""
    from .harness.registry import get_harness
    spec = get_harness("droid")
    return mutation_paths_for(spec, canonical_tool(spec, name), tool_input)


def check_read_scope(config, name, tool_input, spec=None):
    if not config.get("restrict_reads_to_workspace"):
        return
    if spec is None:
        from .harness.registry import get_harness
        spec = get_harness("droid")
    canonical = canonical_tool(spec, name)
    if canonical is None:
        canonical = name.lower() if isinstance(name, str) else ""
    path = read_target(spec, canonical, tool_input)
    if path is None:
        return  # Network read tools carry no local path.
    root = Path(config["workspace_root"]).resolve()
    target = Path(path)
    target = (root / target).resolve() if not target.is_absolute() else target.resolve()
    relative = target.relative_to(root)
    if excluded(relative):
        raise RuntimeError("Read path is excluded")


def _bounded_binding_string(config, key):
    value = config.get(key)
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip() or len(value) > 128:
        raise ValueError(f"{key} must be a bounded string")
    return value


def _interactive_binding(config, spec):
    """Build the trusted interactive writer binding from resolved config only."""
    return {
        "runtime": spec.id,
        "mode": "interactive",
        "role": "writer",
        "adapter_version": _bounded_binding_string(config, "adapter_version"),
        "model": _bounded_binding_string(config, "model_label"),
    }


def _canonical_or_native(spec, name):
    canonical = canonical_tool(spec, name)
    return canonical if canonical is not None else name


def invoke(config, payload):
    spec = resolve_harness(config)
    event = normalize_event(spec, payload)
    pre = event.kind == "pre"
    monitored = config.get("permission_monitor") is not None
    tool_input = event.tool_input
    try:
        if monitored and pre:
            from .worker_permissions import read_violation
            monitor = config["permission_monitor"]
            if read_violation(Path(monitor["incident_file"]),
                    {key: monitor[key] for key in ("worker_id", "launch_id", "nonce")}):
                raise PermissionError("Worker already has a safety incident")
        if pre and config.get("agent_permissions") is not None:
            from .worker_permissions import WorkerPermissions
            # MCP allowlist matching stays on the exact native tool id; all other
            # tools are checked under the canonical governed vocabulary.
            if event.tool_name in config.get("allowed_mcp_tools", []):
                permission_name = event.tool_name
            else:
                permission_name = canonical_tool(spec, event.tool_name) or event.tool_name
            WorkerPermissions(**config["agent_permissions"]).check(
                config, permission_name, tool_input)
        return _invoke(config, payload, spec, event)
    # Exception types vary by caller's httpx flavor (httpx vs namespace-collision aliases);
    # deny by presence, re-raise unchanged.
    except Exception as denial:  # noqa: BLE001 -- wrapper always re-raises
        if monitored and pre:
            from .worker_permissions import signal_violation
            signal_violation(config)
        # R4: denied mutations leave a canonical advisory trace -- an agent-reported
        # status event the ledger already types (no permission granted, no retry).
        if pre and config.get("record_denied_mutations", True):
            try:
                from .sdk import Capture
                state_dir = Path(config["state_dir"]).resolve()
                session_key = hashlib.sha256(event.session_id.encode()).hexdigest()
                state_file = state_dir / f"{session_key}.json"
                if state_file.exists():
                    denied_state = json.loads(state_file.read_text())
                    run_id = denied_state.get("run_id")
                    if run_id:
                        connection = Client(config["base_url"], config["token"])
                        capture = Capture(connection, config["project_id"],
                                          config["agent_id"], run_id,
                                          state_dir / f"{session_key}-spool.sqlite",
                                          start=False)
                        try:
                            tool_label = str(event.tool_name or "")[:64]
                            capture.observe("agent.status_reported", {"text":
                                f"mutation denied: {tool_label} -- {type(denial).__name__}"},
                                attribution="reported")
                        finally:
                            capture.db.close()
                            connection.close()
            except Exception:  # noqa: BLE001 -- advisory tracing must never mask the denial
                pass
        raise


def checkpoint_task(client, config, task_id, paths, call_id, run_id=None):
    """R5: file a self-reported progress checkpoint for the run's bound task.

    Only fires with a live execution this run owns (server-checked). The status
    stays ``running`` -- a checkpoint reports progress, never independent
    verification. Failure is advisory (the caller records the error name).
    """
    from .storage import uid
    task = client.request("GET", f"tasks/{task_id}")
    execution = task.get("execution") or {}
    if not execution.get("id"):
        # A provisioned-but-never-started task: the adapter starts it under this run
        # (fresh fenced execution) before checkpointing; the server gates start on
        # valid current claims, so a missing claim fails here and stays advisory.
        started = client.request("POST", f"tasks/{task_id}:start", {
            "run_id": run_id or config.get("run_id"),
            "expected_revision": task["revision"],
            "recover": False}, key="auto-start-" + call_id)
        task = started  # the start response carries the saved task (fresh revision)
        execution = task.get("execution") or {}
    if config.get("run_id") and execution.get("run_id") != config["run_id"]:
        raise RuntimeError("Auto-checkpoint: execution not bound to this run")
    client.checkpoint_task(task_id, {
        "expected_revision": task["revision"], "run_id": execution["run_id"],
        "execution_id": execution["id"], "checkpoint_id": uid("ckp"),
        "status": "running", "progress": max(int(execution.get("progress") or 0), 1),
        "summary": f"Auto-checkpoint after scoped write ({call_id}): "
                   f"{', '.join(paths or []) or 'no observed files'}",
    }, key="auto-" + call_id)


def _invoke(config, payload, spec, event):
    client = Client(config["base_url"], config["token"])
    runtime_label = config.get("runtime") if isinstance(config.get("runtime"), str) else None
    if not runtime_label:
        runtime_label = spec.id
    session_id = event.session_id
    # A separate session mapping keeps multiple runs independent.
    state_dir = Path(config["state_dir"]).resolve()
    state_dir.mkdir(parents=True, exist_ok=True)
    session_key = hashlib.sha256(session_id.encode()).hexdigest()
    # Server idempotency keys are namespaced by the trusted harness as well as the
    # session so two harness adapters sharing a session id cannot replay each other's
    # run or claim. The local session mapping keeps its session-only identity.
    idempotency_session = spec.id + "-" + session_key
    mapping = state_dir / f"{session_key}.json"
    if mapping.exists():
        state = json.loads(mapping.read_text())
        state.setdefault("session_id", session_id)
        # A mapping without a persisted claim (claim POST failed mid-session earlier)
        # retries claim creation on the next invocation instead of staying claimless.
        if not state.get("claim_id") and state.get("scope_ids") and not config.get("managed_run_id"):
            state["claim_id"] = client.request(
                "POST", "work-claims", {
                    "project_id": config["project_id"], "agent_id": config["agent_id"],
                    "run_id": state["run_id"], "scope_ids": state["scope_ids"],
                    "intent": config.get("intent", "Instrumented agent work"),
                    "ttl_seconds": config.get("initial_claim_ttl_seconds", 120),
                }, key="initial-claim-" + idempotency_session)["id"]
            mapping.write_text(json.dumps(state))
    else:
        if config.get("managed_run_id"):
            run = client.request("GET", f"runs/{config['managed_run_id']}")
            if (run["project_id"], run["agent_id"]) != (config["project_id"], config["agent_id"]):
                raise RuntimeError("Managed runtime identity mismatch")
        else:
            run = client.request("POST", "runs", {
                "project_id": config["project_id"], "agent_id": config["agent_id"],
                "runtime_binding": _interactive_binding(config, spec),
            }, key="session-" + idempotency_session)
        state = {"run_id": run["id"], "session_id": session_id, "scope_ids": config.get("scope_ids", [])}
        # The claim must exist before the mapping does: a mapping written first sticks
        # forever claimless when the claim POST fails (session reruns skip creation).
        if state["scope_ids"] and not config.get("managed_run_id"):
            claim = client.request("POST", "work-claims", {
                "project_id": config["project_id"], "agent_id": config["agent_id"], "run_id": run["id"],
                "scope_ids": state["scope_ids"], "intent": config.get("intent", "Instrumented agent work"),
                "ttl_seconds": config.get("initial_claim_ttl_seconds", 120),
            }, key="initial-claim-" + idempotency_session)
            state["claim_id"] = claim["id"]
        mapping.write_text(json.dumps(state))
    run_id = state["run_id"]
    if config.get("managed_run_id"):
        if run_id != config["managed_run_id"]:
            raise RuntimeError("Managed run changed")
        task = client.task(config["managed_task_id"])
        if ((task.get("execution") or {}).get("id") != config["managed_execution_id"]
                or (task.get("execution") or {}).get("run_id") != run_id
                or task["status"] not in ("running", "paused")):
            raise RuntimeError("Managed execution is stale")
        state["scope_ids"] = task["scope_ids"]
    adapter = ControlledAdapter(client, config["project_id"], config["agent_id"], run_id,
                                 state_dir / f"{session_key}-controls.json")
    if not adapter.state["scope_ids"]:
        adapter.state["scope_ids"] = state["scope_ids"]
        adapter.persist()
    if config.get("managed_run_id"):
        adapter.state.update(task_id=config["managed_task_id"], scope_ids=state["scope_ids"])
        adapter.persist()
    elif config.get("provisioned_task_id") and not adapter.state.get("task_id"):
        # Provisioned (non-managed) worker sessions still know their assigned task.
        adapter.state["task_id"] = config["provisioned_task_id"]
        adapter.persist()
    name = event.tool_name
    tool_input = event.tool_input
    canonical = canonical_tool(spec, name)
    gateway_name = canonical if canonical is not None else name
    # Opt-in governed tool gateway: applies the trusted operator GatewayPolicy
    # before any tool executes. Strictness comes only from the config file,
    # never from the payload. Existing checks below are preserved unchanged.
    gateway_config = config.get("gateway")
    if gateway_config is not None:
        if not isinstance(gateway_config, dict) or type(gateway_config.get("enabled")) is not bool:
            raise RuntimeError("Gateway configuration requires an explicit boolean enabled flag")
        if gateway_config["enabled"] and event.kind == "pre":
            from .control_capture import GatewayPolicy, ToolGateway
            allowed_tools = gateway_config.get("allowed_tools")
            policy = GatewayPolicy(
                strict=gateway_config.get("strict", True) is True,
                allowed_tools=frozenset(allowed_tools) if allowed_tools is not None else None,
                allowed_namespaces=frozenset(gateway_config.get(
                    "allowed_namespaces", ["filesystem", "network", "discovery"])),
                allowed_mcp_tools=tuple(config.get("allowed_mcp_tools", [])),
                restrict_reads_to_workspace=config.get("restrict_reads_to_workspace",
                                                       True) is True)
            decision = ToolGateway(policy, workspace_root=config["workspace_root"]).evaluate(
                gateway_name, tool_input, calls_made=state.get("tool_call_count", 0))
            if not decision.allowed:
                client.close()
                raise RuntimeError("Gateway policy denied this tool request")
    call_key = digest({"name": name, "input": tool_input})
    explicit_call = event.call_id
    if event.kind == "pre":
        call_id = explicit_call or uid("call")
        state.setdefault("pending_tool_ids", {})[call_key] = call_id
    elif event.kind == "post":
        call_id = explicit_call or state.get("pending_tool_ids", {}).pop(call_key, None) or uid("partial")
    else:
        call_id = explicit_call or uid("partial")
    if event.kind == "pre" and config.get("max_tool_calls") is not None:
        state["tool_call_count"] = state.get("tool_call_count", 0) + 1
        mapping.write_text(json.dumps(state))
        if state["tool_call_count"] > config["max_tool_calls"]:
            client.close()
            raise RuntimeError("Live integration tool-call budget exhausted")
    mutating = canonical not in ("read", "grep", "glob", "ls", "websearch", "fetchurl")
    approved_mcp = name in config.get("allowed_mcp_tools", [])
    approved_discovery = (
        (name == "ToolSearch" or canonical == "toolsearch")
        and config.get("allow_tool_discovery", False)
    )
    allowed_names = config.get("allowed_tool_names")
    if event.kind == "pre" and allowed_names is not None and (
            name not in allowed_names
            and (canonical is None or canonical not in allowed_names)
            and not approved_mcp):
        client.close()
        raise RuntimeError("Tool is not in the administrator-configured allowlist")
    if approved_mcp:
        # Explicit administrator-configured tool IDs only. API identity/policy still applies.
        mutating = False
    if approved_discovery:
        # Loading a schema does not authorize execution; every discovered tool
        # still goes through the exact tool allowlist and normal host approvals.
        mutating = False
    output = {}
    if event.kind == "pre":
        if canonical in ("read", "grep", "glob", "ls") and not approved_mcp:
            check_read_scope(config, name, tool_input, spec=spec)
        if state.get("calls"):
            client.close()
            raise RuntimeError("An earlier controlled edit has not reached its completion boundary")
        previous_task = adapter.state.get("task_id")
        if not config.get("managed_run_id"):
            adapter.boundary()
        if adapter.state.get("task_id") != previous_task and mutating:
            client.close()
            raise RuntimeError("Assignment changed; obtain new task context before retrying this tool")
        # Only typed file edits and bounded patch headers are enforceable here.
        if mutating:
            root = Path(config["workspace_root"]).resolve()
            observations = []
            for path in mutation_paths_for(spec, canonical, tool_input):
                target = Path(path)
                target = (root / target).resolve() if not target.is_absolute() else target.resolve()
                relative = target.relative_to(root)
                if excluded(relative):
                    client.close()
                    raise RuntimeError("Path excluded from capture and controlled edits")
                observations.append({"path": relative.as_posix(), "before": file_hash(target)})
            paths = [item["path"] for item in observations]
            if config.get("managed_run_id"):
                client.request("POST", f"runs/{run_id}/permits:check",
                               {"scope_ids": state["scope_ids"], "paths": paths})
            else:
                adapter.permit(paths)
            state.setdefault("calls", {})[call_id] = {"files": observations, "name": name}
            mapping.write_text(json.dumps(state))
        context = adapter.state
        if context.get("cancelled"):
            raise RuntimeError("Run cancelled")
        output_context = None
        if event.kind in spec.context_events:
            if context.get("task_id"):
                from .context_assembly import session_context_note
                output_context = session_context_note(
                    client, config, request=({
                        "project_id": config["project_id"], "agent_id": config["agent_id"],
                        "run_id": run_id, "task_id": context["task_id"]}),
                    task_id=context["task_id"], state=state)
            elif config.get("session_context"):
                from .context_assembly import session_context_note
                output_context = session_context_note(
                    client, config, request=({
                        "project_id": config["project_id"], "agent_id": config["agent_id"],
                        "run_id": run_id, "task_id": None}),
                    task_id=context.get("task_id"), state=state)
        if output_context:
            output = {"additionalContext": output_context}
    capture = Capture(client, config["project_id"], config["agent_id"], run_id,
                      state_dir / f"{session_key}-spool.sqlite", start=False)
    try:
        if event.kind == "pre":
            capture.observe("tool.started", {"call_id": call_id, "name": name}, attribution="confirmed")
        elif event.kind == "post":
            # Completion is observed; success is unknown when the host exposes no reliable flag.
            success = None if event.is_error is None else not event.is_error
            capture.observe("tool.completed", {"call_id": call_id, "success": success},
                            attribution="confirmed")
            previous = state.get("calls", {}).pop(call_id, None)
            if previous:
                root = Path(config["workspace_root"]).resolve()
                changed = False
                changed_paths = []
                for file in previous.get("files", []):
                    target = (root / file["path"]).resolve()
                    target.relative_to(root)  # Recheck symlink containment after the tool.
                    after = file_hash(target)
                    if after != file["before"]:
                        changed = True
                        changed_paths.append(file["path"])
                        change = "created" if file["before"] is None else "deleted" if after is None else "modified"
                        capture.observe("file.changed", {"path": file["path"], "change": change},
                                        attribution="confirmed")
                success_confirmed = (
                    spec.flags.get("tool_result_error_flag", False) and event.is_error is False
                )
                if changed or success_confirmed:
                    adapter.confirm_transition()
                    # R5: adapter-side automatic checkpoint. A confirmed scoped write on
                    # a run with a bound task execution files a self-reported checkpoint
                    # (status running; never an independent verification claim).
                    if config.get("auto_checkpoint") is True and adapter.state.get("task_id"):
                        try:
                            checkpoint_task(client, config, adapter.state["task_id"],
                                            changed_paths, call_id, run_id=run_id)
                        except Exception as checkpoint_error:  # noqa: BLE001
                            state["last_checkpoint_error"] = repr(checkpoint_error)[:200]
                mapping.write_text(json.dumps(state))
        elif event.kind == "session_start":
            capture.observe("agent.status_reported", {"text": f"{runtime_label} runtime connected"},
                            critical=True)
        # Periodic drain daemon handles the five-second cadence. Hook invocations only spool.
    finally:
        mapping.write_text(json.dumps(state))
        capture.db.close()
        client.close()
    return output


def wrap_output(spec, event, output):
    """Wrap the computed context note in the host's documented output shape."""
    if not output:
        return None
    if "additionalContext" not in output:
        return output
    text = output.get("additionalContext") or ""
    if not text or event.kind not in spec.context_events:
        return None
    fmt = spec.output_format
    if fmt == "droid_hook_specific":
        if event.kind != "pre":
            return None
        return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "additionalContext": text}}
    if fmt == "claude_hook_specific":
        return {"hookSpecificOutput": {"hookEventName": event.native_event,
                                       "additionalContext": text}}
    if fmt == "raw_context":
        return {"additionalContext": text}
    if fmt == "hermes_context":
        return {"context": text}
    if fmt == "cline_stdout":
        return {"contextModification": text}
    return None


def deny_output(spec):
    """Host-shaped denial payloads where the host documents a structured deny.

    These are emitted in addition to exit code 2 and the generic stderr line,
    and never contain an allow/approve decision or any payload/credential data.
    """
    if spec is None:
        return None
    fmt = spec.deny_output_format
    if fmt == "cline_cancel":
        return {"cancel": True, "errorMessage": DENY_MESSAGE}
    if fmt == "cursor_deny":
        return {"permission": "deny", "userMessage": DENY_MESSAGE}
    if fmt == "antigravity_deny":
        return {"decision": "deny", "reason": DENY_MESSAGE}
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", default=os.environ.get("HIVEMIND_CONFIG"))
    parser.add_argument("--harness", default=None)
    args = parser.parse_args()
    if not args.config:
        print(ERROR_MESSAGE, file=sys.stderr)
        return 2
    spec = None
    try:
        config = json.loads(Path(args.config).read_text(encoding="utf-8"))
        spec = resolve_harness(config, override=args.harness)
        from filelock import FileLock
        payload = json.load(sys.stdin)
        event = normalize_event(spec, payload)
        key = hashlib.sha256(event.session_id.encode()).hexdigest()
        state_dir = Path(config["state_dir"])
        state_dir.mkdir(parents=True, exist_ok=True)
        with FileLock(str(state_dir / f"{key}.lock"), timeout=10):
            output = invoke(config, payload)
        wrapped = wrap_output(spec, event, output)
        if wrapped:
            print(json.dumps(wrapped))
        return 0
    except Exception:
        # Fail closed without printing raw credential-bearing requests, payloads or local paths.
        denied = deny_output(spec)
        if denied:
            print(json.dumps(denied))
        print(ERROR_MESSAGE, file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
