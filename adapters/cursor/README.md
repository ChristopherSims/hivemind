# Cursor / Grok Build adapter

This directory holds Hivemind's Cursor Agents Window and CLI hooks example.
Cursor (rebranded Grok Build) uses camelCase hook events in `hooks.json` with
`"version": 1`; every permission hook can block, and malformed responses block
permission hooks. The adapter only emits a deny response or exit 2 and never
emits an allow decision.

## Install target

- Project hooks: `.cursor/hooks.json`.
- User hooks: `~/.cursor/hooks.json`.
- Merge `hooks.example.json` into the existing file; do not overwrite other
  hooks. Replace `{{HIVEMIND_PYTHON}}` with the absolute venv Python executable
  and export `HIVEMIND_CONFIG` as the absolute private config path outside the
  repository.
- Private config: copy `config.example.json` outside source control and fill in
  the IDs and paths. Select the harness with `"harness": "cursor"`; the command
  also passes `--harness cursor` and conflicts fail closed.
- The `"version": 1` key and `hooks` map shape come from the documentation
  recorded in the research report. The flat `{command, timeout, failClosed}`
  entry shape and the placement of `failClosed` are VERIFY items against the
  installed host; confirm them before rolling out.
- Cloud agents and the Cursor CLI run a supported subset of `.cursor/hooks.json`
  (the report notes no `sessionStart`/`sessionEnd` on cloud agents and
  deferred MCP hooks). Community reports say some hook events do not fire in
  headless `agent -p/--print` mode, so do not rely on hooks alone for headless
  runs.

## Event and tool coverage

- Installed events: `sessionStart`, `preToolUse`, `postToolUse`,
  `postToolUseFailure`, `beforeShellExecution`, `beforeReadFile`,
  `afterFileEdit`.
  - `sessionStart` maps `conversation_id` to the session id and creates or
    reuses the run and initial claim.
  - `preToolUse` is the primary guard: read scope, pending-edit boundaries,
    canonical permits, and capture.
  - `beforeShellExecution` is normalized as a `Shell` execute tool with
    `{"command": ...}` input, so it is denied in controlled mode.
  - `beforeReadFile` is normalized as a `Read` tool with
    `{"file_path": ...}` and receives the read-scope check.
  - `postToolUse` records completion and observed file hash changes.
    `postToolUseFailure` records `success: false` without inventing changes.
  - `afterFileEdit` is accepted as a post completion with `Edit` and
    `{"file_path", "edits"}`; it has no call id correlation with a prior
    `preToolUse`, so it is recorded as its own completion observation.
- Session id comes from `conversation_id` (fallback `session_id`); cwd comes
  from `cwd` or the first entry of `workspace_roots`.
- Covered tool names (case-insensitive; native names VERIFY):
  - Reads: `read`/`read_file`, `grep`/`grep_search`, `glob`/`glob_file_search`,
    `ls`/`list_dir`, `webfetch`/`web_fetch`, `websearch`/`web_search`.
  - Writes: `write`/`write_file`, `edit`/`edit_file`/`str_replace` with
    `file_path`/`path`, multi-edit `edits[]` bounded to 64 paths,
    `apply_patch`/`applypatch` with the bounded `*** Begin Patch` envelope.
  - Denied in controlled mode: `shell`, `bash`, `terminal`,
    `run_terminal_cmd`, and any unknown or MCP tool without an exact
    `allowed_mcp_tools` entry.

## What is NOT covered

- No OS sandbox or syscall interception. Cursor's own sandbox and approval
  settings remain the real boundary.
- No file content, prompt, reasoning, transcript, or terminal output capture.
- No context injection. This batch found no documented additional-context field
  for these Cursor hook events, so `context_events` is empty and steering
  context is not delivered through hooks; the bridge still enforces boundaries
  and captures events. Confirm whether a supported context field exists before
  promising steering delivery (VERIFY).
- The separate Grok Build terminal dialect (`.grok/hooks/`, PascalCase events,
  `/hooks-trust`) is NOT covered by this template; a hook written for the
  editor surface does not run on the terminal surface as-is.
- Other Cursor hook events (`sessionEnd`, `subagentStart`, `subagentStop`,
  `beforeMCPExecution`, `afterMCPExecution`, `afterShellExecution`,
  `beforeSubmitPrompt`, `preCompact`, `stop`, `afterAgentResponse`,
  `afterAgentThought`, Tab hooks, `workspaceOpen`) are not installed or claimed.
- The optional third-party Claude hook compatibility shim in the Agents Window
  is not configured here.

## Output and deny contract

- Context: none emitted (`output_format: none`).
- Denial: stdout `{"permission": "deny", "userMessage": "<generic denial>"}`
  plus exit code `2` and the generic stderr line. The report documents that
  every permission hook can block and that a deny response is required; the
  exact JSON field names (`permission`, `userMessage`) and exit-2 handling are
  VERIFY items. The bridge never emits `allow`, `ask`, or any approval, and
  never prints payload values, credentials, raw errors, or local paths.
- Fail-closed: `failClosed: true` is included on permission entries so crashes
  or timeouts block rather than allowing; confirm the accepted field placement.

## Verification status

- Contract-level only against the Cursor agents-window hooks documentation
  recorded in the adapters research report (2026-12-16). Cursor is proprietary
  and mid-rebrand (Cursor/Grok Build), so URLs, binary names, and hook dialects
  can move.
- NOT validated against a live installed Cursor or Grok Build host. No live
  session was launched for this batch; live testing needs a subscription or API
  key and is excluded from CI.
- Known VERIFY items from the report: exact JSON output schema for permission
  hooks, exact `hooks.json` entry fields and `failClosed` placement, the
  third-party Claude hook shim, and `.cursor/mcp.json` config path. MCP hooks
  are deferred on cloud agents.
