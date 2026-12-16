# Pi (Earendil) adapter

Thin TypeScript extension transport for Pi (`@earendil-works/pi-coding-agent`, MIT).
The extension forwards Pi lifecycle events to the shared Python hook bridge
(`python -m hivemind.hooks --config <private config>`). It contains no policy logic,
no path parsing and no approval bypass: every denial, timeout, spawn error or
unparsable bridge reply blocks the pending tool call.

## Files

- `hivemind.ts` -- Pi extension (transport only).
- `config.example.json` -- private Hivemind config template (`harness: "pi"`).
- `settings.example.json` -- Pi `settings.json` snippet to load the extension by path.
- `bridge.smoke.test.mjs` -- optional `node --test` smoke test with a fake bridge.

## Install and load

1. Register an agent credential and private config as described in
   `docs/adapters.md`. Use `"harness": "pi"` in the private config (see
   `config.example.json`). Keep the config outside the repository and outside the
   agent workspace; it contains the agent token.
2. Choose one load path:

   Quick test with an explicit path:

   ```bash
   pi -e /absolute/path/to/adapters/pi/hivemind.ts
   ```

   Global auto-discovery (all projects). Copy `hivemind.ts` to
   `~/.pi/agent/extensions/hivemind.ts`.

   Project-local auto-discovery (loads only after Pi trusts the project). Copy
   `hivemind.ts` to `.pi/extensions/hivemind.ts`.

   Settings entry: add the extension path to `~/.pi/agent/settings.json` or
   `.pi/settings.json`, for example `settings.example.json`:

   ```json
   {
     "extensions": ["/absolute/path/to/adapters/pi/hivemind.ts"]
   }
   ```

3. Export environment variables in the shell that launches Pi:

   ```bash
   export HIVEMIND_CONFIG=/absolute/private/config.json
   export HIVEMIND_PYTHON=/absolute/path/to/venv/bin/python
   ```

   On Windows git-bash the venv Python is typically
   `/g/path/to/repo/.venv/Scripts/python.exe`; in PowerShell set the equivalent
   `$env:HIVEMIND_CONFIG` and `$env:HIVEMIND_PYTHON`.
4. Run the capture daemon alongside the session:

   ```bash
   "$HIVEMIND_PYTHON" -m hivemind.capture_daemon --config "$HIVEMIND_CONFIG"
   ```

## Supported events and mapping

| Pi event | Forwarded payload | Bridge behavior | Result |
| --- | --- | --- | --- |
| `session_start` | `{...event, type: "session_start", session_id, cwd}` | Creates the run/claim mapping and a status event. | Bridge errors are ignored; session startup is not blocked. |
| `tool_call` | `{...event, type: "tool_call", session_id, cwd}` | Pre-tool guard and capture. Exit `0` allows, non-zero denies. | Returns `{block: true, reason}` on exit `2`, any non-zero exit, timeout (20 s), spawn error or invalid JSON. Otherwise returns `undefined`. |
| `tool_result` | `{...event, type: "tool_result", session_id, cwd}` | Completion capture; native `isError` is passed through when present. | Bridge errors are ignored; the result is never rewritten. |

Shim-added fields: `type`, `session_id` (from `ctx.sessionManager.getSessionId()`,
fallback `"default"`), `cwd` (from `ctx.cwd`). Native Pi event fields are preserved:
`toolName`, `toolCallId`, `input`, `isError`, `parentToolCallId`, `content`,
`details` and any other host fields. Pi tool names documented by the extension docs
include `bash`, `read`, `write`, `edit`.

Not forwarded: `tool_execution_start`, `tool_execution_update`,
`tool_execution_end`, `session_shutdown`, model and message events. In particular
`tool_call` does not fire for unknown tools or invalid arguments, and blocked calls
skip `tool_result` (documented by Pi); use `tool_execution_end` in a separate
extension if every finalized call must be observed.

## Deny and context behavior

- Deny mechanism: the extension returns Pi's documented blocking return value
  `{block: true, reason}`. It never approves a call or mutates `event.input`.
- Context injection: this adapter does not inject Hivemind assignment context into
  Pi. Pi `tool_call` return values control blocking only; the extension ignores an
  `additionalContext` field from the bridge. Agents should read the assignment via
  the worker MCP surface or the Hivemind API/CLI.
- If the bridge exits `0` with empty stdout, the call is allowed by Hivemind and
  Pi's own behavior continues. Pi has no built-in permission prompts or OS sandbox
  (per the adapter research report), so this guard is cooperative only and the
  process permissions are the real boundary.

## Verified versus unverified

Checked on 2026-12-16 against the public Pi extension documentation
(`https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/docs/extensions.md`):

- Verified from docs: default-export factory receiving `ExtensionAPI`;
  `pi.on("session_start" | "tool_call" | "tool_result", handler)`; `tool_call`
  event fields `toolName`, `toolCallId`, mutable `input`; blocking return
  `{block: true, reason?, terminate?}`; `tool_result` fields `toolName`,
  `toolCallId`, `input`, `parentToolCallId`, `content`, `details`,
  `isError`, `usage`; extension locations (`~/.pi/agent/extensions/`,
  `.pi/extensions/`, `pi -e`); settings `extensions` array;
  `ctx.sessionManager.getSessionId()` used in Pi docs examples.
- Not verified by a live Pi run: exact `write`/`edit` tool input field names.
  The golden fixtures use Claude-style aliases (`file_path`, `old_string`,
  `new_string`) and mark this as VERIFY in
  `tests/fixtures/harness_payloads/pi/meta.json`; the bridge dialect must map
  whatever native keys Pi actually sends for `write`/`edit`.
- Report-only (VERIFY): `~/.pi/agent/mcp.json` schema for worker MCP; the private
  config route is preferred until confirmed. `appendSystemPrompt`,
  `registerTool` and other ExtensionAPI helpers were not exercised.

## Security notes

- The extension reads `HIVEMIND_CONFIG` only to pass the path to the bridge; the
  private token stays in the config file and never enters the Pi process.
- Forwarded payloads can contain file paths and tool arguments. The bridge treats
  them as untrusted evidence and writes only hashed file observations.
- No transcript or session JSONL file is read by this adapter. Pi session files
  contain full conversations and must not be copied into Hivemind state.
- No OS sandbox claim: a tool the host does not route through `tool_call`, or
  code running outside Pi, is not constrained.
