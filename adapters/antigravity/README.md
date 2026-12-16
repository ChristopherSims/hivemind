# Antigravity (App, CLI `agy`, IDE) adapter

Adapter assets for Google Antigravity, a closed-source Go/proprietary harness
that succeeds Gemini CLI. Antigravity reads `hooks.json` files keyed by hook
group name, receives camelCase JSON on stdin, and returns JSON decisions on
stdout.

## Files

- `hooks.example.json` -- `hooks.json` template for `.agents/hooks.json`
  (workspace) or `~/.gemini/config/hooks.json` (global).
- `normalize_hook.py` -- thin transport normalizer that calls
  `python -m hivemind.hooks` and emits Antigravity JSON decisions with exit 0.
- `config.example.json` -- private Hivemind config template
  (`harness: "antigravity"`).

## Install

1. Register an agent credential and private config per `docs/adapters.md`, with
   `"harness": "antigravity"` in the config (see `config.example.json`). Keep the
   config and token outside the repository and workflow workspace.
2. Copy `hooks.example.json` and replace its three placeholders:
   `ABSOLUTE_VENV_PYTHON`, `ABSOLUTE_PATH_TO_NORMALIZE_HOOK_PY` and
   `ABSOLUTE_PRIVATE_CONFIG`. Merge the `hivemind` group into either:

   - workspace `.agents/hooks.json` in the workspace root (project-scoped
     control; note this file is visible to the workspace), or
   - global `~/.gemini/config/hooks.json` (operator-managed, recommended when
     the private config path should not be committed).

   Merge rather than overwrite other groups. The top-level key (`hivemind`) is
   the hook group name; `enabled` is optional and defaults to true.
3. Alternatively pass the config through `HIVEMIND_CONFIG` in the environment
   and drop `--config` from the command; `normalize_hook.py` uses
   `HIVEMIND_PYTHON` when set and otherwise the interpreter it runs under.
4. Run the capture daemon alongside the session:

   ```bash
   ABSOLUTE_VENV_PYTHON -m hivemind.capture_daemon --config ABSOLUTE_PRIVATE_CONFIG
   ```

## hooks.json schema (checked 2026-12-16)

From `https://antigravity.google/docs/hooks`:

```json
{
  "hivemind": {
    "enabled": true,
    "PreToolUse": [
      {"matcher": ".*", "hooks": [{"type": "command", "command": "...", "timeout": 20}]}
    ],
    "SessionStart": [{"type": "command", "command": "..."}]
  }
}
```

- Top-level object maps hook group names to event configurations (there is no
  outer `hooks` key).
- Events: `SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`,
  `PostInvocation`, `Stop`. `SessionStart` and `Stop` examples use a direct
  handler object in the event array; `PreToolUse` and `PostToolUse` accept a
  matcher group with a `hooks` array. Matchers are regular expressions over
  tool names (examples in docs: `run_command`, `run_command|read_file`,
  `call_mcp_tool|mcp_.*`, `browser_.*`).
- Handler fields: `type` (only `command`), `command` (run through `sh` on
  macOS/Linux, `cmd.exe` on Windows), `timeout` seconds (default 30).
- VERIFY schema caveats: the App, CLI and IDE surfaces have differed in hook
  scope wording and version-gated fields. `rootConversationId` is sent by App
  `v2.38.0+` and CLI `v1.5.22+`; `result`/`error` on `PostToolUse` are similarly
  version-gated. Verify on your installed version before relying on those
  fields, and treat the schema as unstable because the product is closed source.
  Whether global hooks are read by every surface (CLI versus App) should also
  be verified on your version.

## CRITICAL: Antigravity fails open on non-zero exit

The hooks documentation states that for user and workspace `hooks.json` hooks
across all event types, including `PreToolUse`, execution failures are logged
and ignored so the agent continues as if the hook produced no output. Execution
failures include a missing or non-executable binary, a non-zero exit code, a
timeout, invalid JSON output, or an unrecognized `decision` string.

Therefore:

- Do NOT call `python -m hivemind.hooks` directly from `hooks.json`: its exit
  code `2` denial would fail open in Antigravity.
- Use `normalize_hook.py`. It always exits `0`, prints valid JSON, and turns any
  Hivemind denial, timeout (20 s), spawn error, invalid input or invalid bridge
  output into `{"decision": "deny", "reason": "<generic>"}` on `PreToolUse`.
- The generic reason never includes credentials, local paths or raw error text.

## Event and decision mapping

| Antigravity event | stdin fields used | Output from `normalize_hook.py` |
| --- | --- | --- |
| `PreToolUse` | `toolCall.{id,name,args}`, `stepIdx`, `hookEventName`, `cwd`, `conversationId`, `workspacePaths`, `transcriptPath`, `artifactDirectoryPath`, `modelName`, `lastUserInput` | `{"decision": "deny", "reason": ...}` on denial or any failure; `{}` otherwise. |
| `PostToolUse` | `toolCall.{id,name,args}`, `stepIdx`, `result`, `error`, common fields | `{}` always; observation only, tool output left unchanged. |
| `SessionStart` | `hookEventName`, `cwd`, `conversationId`, common fields | `{}` (context injection via `injectSteps` is not implemented). |
| `Stop` | `executionNum`, `terminationReason`, `fullyIdle`, `continuationActive`, common fields | `{}` (never forces continuation). |

Decision semantics used honestly:

- Only `deny` and the omitted-decision default `{}` are emitted. `{}` defaults to
  `allow` in Antigravity, which delegates to remaining hooks and normal
  permission checks; it is not an auto-approval.
- `normalize_hook.py` never emits `allow`, `auto_approve`, `ask`, `force_ask`,
  `deny_unless_prior_grant`, `overwrite`, `overwriteResult`,
  `permissionOverrides`, `injectSteps` or `terminationBehavior`.
- No argument or result rewriting is performed.

## Payload normalization

Antigravity nests the tool call under `toolCall` and uses PascalCase argument
keys. `normalize_hook.py` copies the original payload and adds flat transport
aliases without changing the original keys:

- `hook_event_name` from `hookEventName`
- `tool_name` from `toolCall.name` (native names: `read_file`, `write_file`,
  `edit_file`, `run_command`, `manage_task`, `schedule`, `call_mcp_tool`,
  `mcp_<server>_<tool>`, `list_resources`, `read_resource`, `search_web`,
  `invoke_subagent`, `define_subagent`, `send_message`, `manage_subagents`,
  `ask_question`, `generate_image`, `browser_*`)
- `tool_input` from `toolCall.args` unchanged (PascalCase keys such as `Path`,
  `Content`, `Target`, `Replacement`, `CommandLine`, `ServerName`, `ToolName`,
  `Arguments`)
- `toolCallId` and `tool_use_id` from `toolCall.id`
- `session_id` from `conversationId` (fallback `rootConversationId`, then
  `"default"`)
- `cwd`

The `antigravity` dialect in `hivemind` is responsible for mapping the tool
names, PascalCase argument keys and `error` field; the shim contains no policy.

## ACP note

`agy acp` serves ACP over stdio JSON-RPC for editor clients. Hivemind's existing
`protocol_runtimes.acp_runtime` sends text prompts only, injects no MCP servers
and denies every permission request. This adapter does not wire ACP. Verify that
the runtime's permission-request denial does not wedge Antigravity's approval
flow before enabling it, and opt in per host.

## Verified versus unverified (2026-12-16)

- Verified from official docs fetched 2026-12-16: hooks.json group schema,
  event names, matcher behavior, handler fields and defaults, PreToolUse and
  PostToolUse input/output fields, fail-open execution-failure behavior.
- Corrects the earlier research report: exit code `2` does NOT block in
  Antigravity user/workspace hooks; only exit `0` with valid JSON is honored.
- Not verified by a live Antigravity run: whether every surface (App, CLI, IDE)
  reads both workspace and global files identically; exact error/result fields
  on older versions; closed-source schema stability. No Google account was used.
- Gemini CLI (legacy, retired for consumer tiers on 2026-06-18) uses different
  hook names (`BeforeTool`, `AfterTool`, ...) and settings shape; no adapter is
  provided. Do not feed Gemini CLI payloads to this adapter.

## Security notes

- Cooperative tool-boundary guard only, not an OS sandbox. Antigravity is closed
  source and has undocumented internals; do not rely on it for isolation.
- Prefer hooks over reading `transcript.jsonl`; this adapter never reads the
  transcript or artifact directory. If transcript observation is ever added,
  hash identifiers and never copy content.
- Antigravity collects interaction data by default unless opted out in settings;
  keep the private config and tokens out of workspaces and prompts.
