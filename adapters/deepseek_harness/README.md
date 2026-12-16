# DeepSeek Harness (`dsh`) adapter

Adapter assets for DeepSeek Harness (`@deepseek-ai/dsh`, MIT), a Cordis-based
"everything is a plugin" harness in developer preview. Because the harness API
and compatibility bridges are still changing, this adapter ships templates and
one thin native-plugin transport, and documents the limits honestly.

## Files

- `claude-hooks.example.json` -- Claude Code `hooks.json` template for the
  `@deepseek-ai/dsh-hooks-claude-code` compatibility bridge (recommended path).
- `codex-hooks.example.json` -- Codex `hooks.json` template for
  `@deepseek-ai/dsh-hooks-codex` (with an important input-shape limit below).
- `cordis.config.example.yaml` -- example Cordis plugin mount entries.
- `cordis-plugin.ts` -- minimal native Cordis plugin template (thin transport).
- `config.example.json` -- private Hivemind config template
  (`harness: "deepseek_harness"`).

## Recommended path: Claude Code hooks bridge

Mount `@deepseek-ai/dsh-hooks-claude-code` and point `configPath` at a copy of
`claude-hooks.example.json` with placeholders replaced. The package config fields
documented on 2026-12-16 are `configPath` (required),
`pluginRoot`, `projectDir`, `defaultTimeoutMs` (default `600,000`) and
`stderrSummaryMaxChars` (default `500`). Example mount in
`cordis.config.example.yaml`:

```yaml
- name: '@deepseek-ai/dsh-hooks-claude-code'
  config:
    configPath: ./claude-hooks.example.json
    projectDir: .
```

Set `HIVEMIND_CONFIG` and `HIVEMIND_PYTHON` when the harness process runs if you
prefer environment-based config over inline placeholders; the hooks command in
the template passes `--config "ABSOLUTE_PRIVATE_CONFIG"` and uses
`"ABSOLUTE_VENV_PYTHON"` for the interpreter. Keep the private config outside the
repository and workspace.

Supported hook events in the bridge: `SessionStart` (attach context),
`UserPromptSubmit` (block or attach context), `PreToolUse` (deny or ask),
`PostToolUse` (block with feedback or attach context), `Stop` (force another
step), plus `SubagentStart` and `SubagentStop`. Only synchronous `command`
handlers run; `http`, `mcp_tool`, `prompt`, `agent`, and `async: true` handlers
are skipped. Matched handlers run serially in config order. Payloads are
Claude-shaped: base `session_id`, `transcript_path` (always `""`),
`cwd`, `hook_event_name`, plus per-event fields (`tool_name`, `tool_input`,
`tool_use_id` for tool events). Exit code `2` blocks a tool call or prompt with
stderr as the reason. Merge precedence across matching hooks is
`deny > ask > allow`. `PreToolUse` has no `allow`/`ask` path from Hivemind: it
returns only exit `2` denial or exit `0`.

### Documented bridge limits

- `updatedInput` is parsed/logged but not honored; `additionalContext` on
  `PreToolUse` is ignored.
- `allow` decisions do not pre-approve; `defer` is unsupported.
- `Stop` is partial (`stop_hook_active` always `false`, consecutive-block cap not
  implemented); an unconditional blocking hook can force-continue forever.
- `transcript_path` is always the empty string; session logs are not readable by
  hooks.
- One process-level `configPath` is parsed once at load; Claude Code's layered
  project/user/plugin/policy discovery and live reload are not implemented.
- Config read/parse failure logs a warning and runs no hooks while the agent
  still starts; a hook crash is logged and the agent continues. Configuration
  therefore does not prove enforcement: verify a startup event reaches Hivemind
  before trusting the guard.
- `{"continue": false}` is recorded but does not halt the run; `systemMessage`,
  `suppressOutput`, `stopReason` and terminal sequences are not surfaced.

## Codex hooks bridge (input-shape limit)

`@deepseek-ai/dsh-hooks-codex` accepts the same `configPath`/`model` fields and
runs Codex `hooks.json` command hooks for `SessionStart`, `UserPromptSubmit`,
`PreToolUse`, `PostToolUse` and `Stop` (see `codex-hooks.example.json`).

Important limit from the package README (checked 2026-12-16): the Codex-shaped
payload exposes a tool call as `tool_input: { command }` (the `command` argument
when present, else `""`). Non-shell tool arguments are not faithfully exposed,
so a `write`/`edit` file path is not available. Do not rely on the Codex bridge
for file-edit path enforcement. Use the Claude bridge (which forwards Claude
`tool_input`) or the native Cordis plugin for file-scope guards; the Codex bridge
is suitable at most for command-level blocking and turn lifecycle events.

## Native Cordis plugin template (developer preview)

`cordis-plugin.ts` is a minimal Cordis plugin that registers
`ctx.on("tools/pre-execute", async (exec, next) => ...)` and returns
`{kind: "deny", reason}` when the Python bridge denies, otherwise `next()`. It
also listens on `tools/result` for observational completion capture. Mount it
from the Cordis plugin config (see `cordis.config.example.yaml` comments) and
pin the exact `@deepseek-ai/dsh` version.

VERIFY before using: the template types the hook arguments loosely because the
exact `ToolExecution` field names (`tool`, `toolName`, `input`, `args`,
`sessionID`, `callID`) were not verified against a live preview build. The
extension cookbook documents `ctx.on('tools/pre-execute', async (exec, next)):
Promise<PreToolDecision>` with `{ kind: 'deny', reason }` and `next()`, plus
`ctx.tools.guard()` for monotonic final denial, `tools/execute`,
`tools/post-execute` for result transformation and `tools/result` for
observation; it does not print the concrete `ToolExecution` shape. The plugin
never parses policy, never rewrites input and fails closed on any bridge error.
If the interception point is absent in the installed version, remove the
adapter rather than silently falling back to no guard.

## Worker MCP and ACP notes

- Worker MCP: `@deepseek-ai/dsh-mcp-client` is opt-in, one entry per server in
  the intended Cordis scope; MCP tools arrive as raw JSON-Schema definitions.
  Point it at `python -m hivemind.worker_mcp` with `HIVEMIND_CONFIG` set. The
  exact plugin config keys are VERIFY (not captured in the research report).
- ACP: `packages/acp/acp` exposes fresh text sessions for automation. Hivemind's
  existing ACP runtime is text-only, denies permissions and injects no MCP; not
  wired by this adapter. Treat as experimental.

## Version pinning and churn

DeepSeek Harness is explicitly documented as a developer preview with
compatibility-breaking changes. Version strings differed across mirrors on
2026-12-16 (`0.2.2-rc.5` in one guide, `0.3.0-rc.3` on npm). Pin the exact
`@deepseek-ai/dsh`, bridge package and Cordis versions in your environment, and
re-run the asset and dialect tests after every upgrade. No live DeepSeek Harness
session was launched for this adapter.

## Deny and context behavior

- Deny: exit code `2` from `hivemind.hooks` (Claude bridge) or
  `{kind: "deny", reason}` (native plugin). Hivemind never emits `allow`, and
  the bridge's `ask` mapping is not requested by this adapter.
- Context: `SessionStart` `hookEventName` with `hookSpecificOutput` from the
  bridge may be consumed by the bridge; `PreToolUse` additional context is
  documented as ignored. The fixtures use Claude-style shapes and should be
  normalized by the `deepseek_harness` dialect.
