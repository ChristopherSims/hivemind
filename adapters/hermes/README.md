# Hermes Agent adapter

Adapter assets for Hermes Agent (Nous Research, MIT). Two thin routes share the
same Python bridge:

1. Shell hooks in the profile `config.yaml` `hooks:` block (no plugin code, works
   on CLI, Gateway, Desktop, TUI and dashboard chat), recommended first.
2. An optional Python plugin directory (`plugin/`) using `ctx.register_hook`
   for `pre_tool_call`, `post_tool_call` and `on_session_start`.

Neither route contains policy logic. Both call
`python -m hivemind.hooks --config <private config>` and treat any failure as a
block on `pre_tool_call` (fail closed).

## Files

- `config.hooks.example.yaml` -- `hooks:` block to merge into `~/.hermes/config.yaml`.
- `config.example.json` -- private Hivemind config template (`harness: "hermes"`).
- `mcp.example.yaml` -- `mcp_servers:` entry for read-only `hivemind.worker_mcp`.
- `plugin/plugin.yaml`, `plugin/__init__.py` -- optional thin plugin shim.

## Route 1: shell hooks (recommended, no install)

Hermes shell hooks read the same Claude/Cursor-style JSON dialect that
`hivemind.hooks` already accepts. Merge `config.hooks.example.yaml` under the
top-level `hooks:` key of your profile `config.yaml` (for the default profile
`~/.hermes/config.yaml`), replacing `ABSOLUTE_VENV_PYTHON` and
`ABSOLUTE_PRIVATE_CONFIG`. Set `harness: "hermes"` in the private config.

Shell-hook wire contract (from `agent/shell_hooks.py`, checked 2026-12-16):

- stdin JSON: `{hook_event_name, tool_name, tool_input, session_id, cwd, profile, extra}`.
  `extra` holds event-specific kwargs such as `task_id`, `tool_call_id`,
  `turn_id`, `duration_ms` and `kanban_task_id`; `tool_input` is null when args
  are not a dict.
- Event names are the plugin hook names (`pre_tool_call`, `post_tool_call`,
  `on_session_start`, ...). `matcher` is a full-match regex honored only on
  `pre_tool_call` and `post_tool_call`.
- Per entry fields: `command` (required), `matcher`, `timeout` (default 60 s,
  max 300 s), `fail_closed` (default false; `failClosed` alias accepted;
  honored only on `pre_tool_call`).
- Exit code `2` blocks `pre_tool_call` even without JSON output; stderr becomes
  the block message. stdout JSON may be `{"action": "block", "message": ...}` or
  Claude-style `{"decision": "block", "reason": ...}`. `hivemind.hooks` exits `2`
  with a generic stderr line on any denial or bridge error, which Hermes turns
  into a block. It never emits an allow or approve directive.
- `pre_tool_call` shell response parsing does not consume `context` or
  `additionalContext`; Hivemind's context note is not injected by this route.
  Use the worker MCP surface or the API/CLI for assignment context.

Consent and verification:

- Hermes requires first-use consent per `(event, command)` pair, recorded in
  `shell-hooks-allowlist.json`. Without consent the hook is skipped with a
  warning -- configuration alone does not prove the hook runs. Approve at the
  CLI prompt, or for vetted automation use `--accept-hooks`,
  `HERMES_ACCEPT_HOOKS=1` or `hooks_auto_accept: true`. Do not script around
  consent in production.
- Check with `hermes hooks list` and exercise events with
  `hermes hooks test pre_tool_call` (and the other configured events).
- Set `fail_closed: true` on `pre_tool_call` so spawn errors, timeouts and
  non-zero exits other than `2` also block. Hermes shell hooks fail open by
  default; `fail_closed` is ignored on non-blocking events.
- `HERMES_SAFE_MODE=1` skips all shell-hook registration.

## Route 2: optional thin plugin shim

Copy `plugin/` to `~/.hermes/plugins/hivemind/` (placing files there is the
explicit operator trust opt-in; do not auto-install). Export `HIVEMIND_CONFIG`
and `HIVEMIND_PYTHON` before launching Hermes.

- Registers `pre_tool_call`, `post_tool_call` and `on_session_start` through
  `ctx.register_hook`.
- `pre_tool_call` forwards `tool_name`, `args`, `session_id` and selected
  identifiers, and returns `{"action": "block", "message": ...}` on any bridge
  denial, timeout, spawn error or invalid output. It never returns `approve`,
  `modify` or a rewritten argument set.
- `post_tool_call` is observational metadata only; the tool result string is
  not forwarded into Hivemind state (it may contain secrets), and errors are
  ignored. `on_session_start` is observational.
- Manifest fields `provides_hooks` and `requires_env` in `plugin/plugin.yaml`
  follow the research report; VERIFY the manifest schema against your installed
  Hermes version. The plugin callback signatures (`tool_name`, `args`,
  `task_id`, ...) and directive return shape are taken from the public plugin
  hooks documentation checked 2026-12-16.
- Gateway hooks (`~/.hermes/hooks/HOOK.yaml` + `handler.py`) are NOT used: they
  run in-process in the gateway with full gateway access and only cover the
  gateway. Use shell hooks or the plugin instead.

## Worker MCP

Merge `mcp.example.yaml` into the profile `config.yaml` (or use
`hermes mcp add/configure`). Hermes supports `${ENV}` substitution in command,
args, url and headers; keep the private config path out of source control and
add `tools.exclude` or `tools.include` only with exact IDs from the installed
`hivemind.worker_mcp` catalog. MCP gives the agent Hivemind coordination tools;
it does not intercept Hermes' own tools, which is what the hooks above do.

## ACP note

Hermes exposes `hermes acp` (used with VS Code, Zed, JetBrains) and a TUI
gateway. Hivemind's existing `protocol_runtimes.acp_runtime` is text-only, sends
no MCP servers and denies every permission request. This adapter does not wire
ACP; before enabling `hermes acp` under the ACP runtime, review its permission
denials against Hermes' approval prompts and opt in per host.

## Verified versus unverified (2026-12-16)

- Verified from public sources: `agent/shell_hooks.py` wire fields, config keys,
  exit-2 blocking, fail-open default with `fail_closed` only on
  `pre_tool_call`, allowlist consent behavior; plugin hook names and signatures
  in the hooks documentation; `VALID_HOOKS` includes `pre_tool_call`,
  `post_tool_call`, `on_session_start`, `on_session_open`; `on_session_start` is
  accepted but its exact callback kwargs for shell hooks were not exercised.
- Unverified by a live Hermes run: plugin manifest schema details, exact
  `on_session_start` shell payload shape (fixture marks `extra` fields as
  derived), and `post_tool_call` result/error semantics (no documented boolean
  success flag; the dialect leaves `is_error` unset).
- `hermes acp` capability negotiation was not exercised.

## Security notes

- Cooperative tool-boundary guard only, not an OS sandbox. Shell hooks run with
  the user's full credentials; review the exact command before consenting.
- Hermes `state.db` holds full conversation history. This adapter never reads
  it and never copies transcripts into Hivemind state.
- The shell hooks fail-open default is the main footgun: without
  `fail_closed: true` or allowlist consent, a misconfigured hook silently does
  not guard. Verify with `hermes hooks list` and a startup event.
