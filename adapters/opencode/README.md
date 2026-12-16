# OpenCode (Anomaly) adapter

Thin OpenCode V2 server plugin transport for Hivemind. The plugin registers V2
hook callbacks and forwards tool/session events to the shared Python hook bridge
(`python -m hivemind.hooks --config <private config>`). It contains no policy
logic: every denial, timeout, spawn error or unparsable bridge reply rejects the
pending tool call by throwing.

## Files

- `hivemind.ts` -- OpenCode V2 plugin (`Plugin.define({id, setup})`).
- `bridge.ts` -- shared thin subprocess transport (keep beside the plugin).
- `opencode.jsonc.example` -- `plugins` entry plus a worker MCP example.
- `config.example.json` -- private Hivemind config template (`harness: "opencode"`).
- `bridge.smoke.test.mjs` -- optional `node --test` smoke test with a fake bridge.

## Install

1. Register an agent credential and private config per `docs/adapters.md`, with
   `"harness": "opencode"` in the config (see `config.example.json`). Keep the
   config and token outside the repository and agent workspace.
2. Copy this directory's plugin files into an OpenCode plugin directory, for
   example `.opencode/plugins/hivemind/` (project) or
   `~/.config/opencode/plugins/hivemind/` (global):

   ```text
   .opencode/plugins/hivemind/
     index.ts      (copy of hivemind.ts)
     bridge.ts
   ```

   OpenCode V2 discovers immediate plugin directories under `.opencode/plugins/`
   and `.opencode/plugin/`; use `.opencode/plugins/` for V2. A configured local
   path in `plugins` must name a directory (a bare `.ts` file path is skipped).
   `opencode.jsonc.example` shows the explicit `plugins` object form.
3. Export environment variables before starting OpenCode:

   ```bash
   export HIVEMIND_CONFIG=/absolute/private/config.json
   export HIVEMIND_PYTHON=/absolute/path/to/venv/bin/python
   ```

4. Run the capture daemon alongside OpenCode:

   ```bash
   "$HIVEMIND_PYTHON" -m hivemind.capture_daemon --config "$HIVEMIND_CONFIG"
   ```

## Hooks and mapping

| V2 hook | Forwarded payload | Behavior | Result |
| --- | --- | --- | --- |
| `ctx.session.hook("prompt", ...)` | First prompt per session emits `{type: "session.start", sessionID, session_id, cwd}`. | Creates the run/claim mapping. | Failures ignored; tool guard stays fail closed. |
| `ctx.tool.hook("execute.before", ...)` | `{...event, type: "tool.execute.before", tool, args, input, sessionID, session_id, callID, toolCallId, cwd}` (`args` and `input` carry the same object). | Pre-tool guard and capture; bridge exit `0` allows. | Any non-zero exit, timeout (20 s), spawn error or invalid JSON throws `Error(DENIED_MESSAGE)`, denying the call. |
| `ctx.tool.hook("execute.after", ...)` | `{...event, type: "tool.execute.after", tool, args, input, sessionID, session_id, callID, toolCallId, cwd, isError?}`. | Completion capture. | Failures ignored; result is never modified. |

- Native tool names are forwarded unchanged (`read`, `write`, `edit`, `bash`,
  custom/MCP tool names). The hook dialect must map OpenCode's tool names to the
  canonical vocabulary; the fixtures use the built-in `edit`, `read` and `bash`
  names with camelCase `filePath` arguments (matching the V2 migration example).
- Denial uses the documented V2 pattern: throwing inside the hook rejects the
  pending call. The plugin never returns an approval or rewrites `event.input`.
- Context injection is not implemented. The plugin ignores `additionalContext`
  output from the bridge; use the worker MCP entry for assignment context.
- The plugin does not read session stores or transcripts.

## Verified versus unverified (2026-12-16)

Checked against the public OpenCode V2 documentation
(`https://opencode.ai/docs/build/plugins/server`,
`https://v2.opencode.ai/docs/build/plugins/migrate-v1`,
`https://opencode.ai/docs/plugins/`):

- Verified from docs: plugin package import `import { Plugin } from "@opencode/plugin"`;
  `export default Plugin.define({id, async setup(ctx) {...}})`; `setup` runs at
  load and may return a cleanup function; local plugin paths must be directories;
  config key is `plugins` in V2 (V1 used `plugin`); V2 hooks register on domains
  with `ctx.tool.hook("execute.before", (event) => ...)`,
  `ctx.tool.hook("execute.after", ...)` and `ctx.session.hook("prompt", ...)`;
  the hook callback receives one mutable event; `event.tool` and `event.input`
  appear in the documented migration example; throwing an `Error` rejects the
  call; V1 plugin implementations do not run in V2; `ctx.location.directory` is
  the plugin instance location.
- Unverified / VERIFY: exact extra fields on the tool-hook event (`sessionID`,
  `callID`, result/error fields on `execute.after`). The plugin reads common
  aliases defensively; the golden fixtures in
  `tests/fixtures/harness_payloads/opencode/` use event labels
  `tool.execute.before`, `tool.execute.after` and `session.start` with `args`
  (matching the tolerant V1/V2 naming noted in their meta), so the plugin emits
  those labels plus `args`/`input` aliases. The `mcp` config shape in
  `opencode.jsonc.example` is also unverified against a live OpenCode 2 install.
- No live OpenCode session was launched for this adapter. Pin the OpenCode 2
  version in your environment and re-check hook fields on upgrade.

## V1 migration limit

OpenCode 1 plugins return a hooks object from a default-exported function. Those
plugins are not compatible with V2 (OpenCode docs: "V1 plugin implementations do
not run in V2"). No V1 shim is shipped here. If you run OpenCode 1, keep the V1
plugin API (a different adapter) or pin OpenCode 2 with this plugin; do not load
this file in V1.

## ACP alternative

`opencode acp` serves ACP v1 over newline-delimited JSON-RPC on stdio (per the
research report). Hivemind's existing `protocol_runtimes.acp_runtime` is narrow:
text prompts only, no MCP injection, and all permission requests are denied. This
plugin adapter does not use ACP. Evaluating `opencode acp` as a managed worker
runtime is separate future work and must keep permission requests denied by
default and fail closed on unadvertised methods.

## Security notes

- Cooperative tool-boundary guard only; not an OS sandbox. OpenCode's own
  permission rules still govern its native tools.
- Session transcripts are not captured wholesale; only tool events forwarded by
  the hooks reach the bridge.
- A bridge timeout or crash blocks the tool (fail closed). The plugin refuses to
  load if `HIVEMIND_CONFIG` or `HIVEMIND_PYTHON` is missing.
