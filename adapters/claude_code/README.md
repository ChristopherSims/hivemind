# Claude Code adapter

This directory holds Hivemind's Claude Code command-hook configuration and
private config examples. Claude Code runs the hook command with a native JSON
payload on stdin; Hivemind treats exit code 2 as a block and never emits an
`allow` permission decision.

## Install target

- Host settings (project, committable): `.claude/settings.json`.
- Local override (not committed): `.claude/settings.local.json`.
- User settings: `~/.claude/settings.json` (or under `$CLAUDE_CONFIG_DIR`).
- Merge the `hooks` object from `settings.example.json` into the existing
  `hooks` map. Do not overwrite unrelated hooks or settings.
- Replace `{{HIVEMIND_PYTHON}}` with the absolute venv Python executable.
  Keep the private config path out of project settings: export
  `HIVEMIND_CONFIG` as the absolute path to the private config file. Hooks
  inherit the environment of the Claude Code process. For a private user-level
  hook you may instead pass `--config <absolute private path>` directly.
- Private config: copy `config.example.json` outside source control and fill
  in the IDs and paths. Select the harness with `"harness": "claude_code"`.
  The command also passes `--harness claude_code`; a conflicting harness in
  config or CLI fails closed. Legacy `"runtime"` values remain accepted only
  when they resolve to the same harness.

## Event and tool coverage

- Installed events: `SessionStart`, `PreToolUse`, `PostToolUse`,
  `PostToolUseFailure`.
  - `SessionStart` creates or reuses the session run and initial claim.
  - `PreToolUse` enforces read scope, pending-edit boundaries, canonical
    permits, and context assembly (`matcher: "*"` routes every tool here).
  - `PostToolUse` records completion and observed file hash changes with
    `confirmed` attribution; Claude Code fires it on success.
  - `PostToolUseFailure` records a failed completion (`success: false`) without
    inventing file changes.
- Covered tool names (case-insensitive):
  - Reads: `Read`, `Grep`, `Glob`, `LS`, `WebSearch`, `WebFetch` (plus
    `ToolSearch` only when `allow_tool_discovery` is enabled).
  - Writes: `Write` and `Edit` with `file_path`/`path`; `MultiEdit` bounded to
    its `file_path` plus every `edits[].file_path` (64 path limit);
    `NotebookEdit` bounded to `notebook_path`; `apply_patch`/`ApplyPatch`
    with the bounded `*** Begin Patch` envelope.
  - Denied in controlled mode: `Bash`, `KillShell`, `Task` (subagent
    delegation), `Skill`, and any unknown or MCP tool without an exact
    `allowed_mcp_tools` entry.
- Payload contract used: `hook_event_name`, `tool_name`, `tool_input`,
    `tool_use_id`, `session_id`, `cwd`. Unknown event names fail closed.

## What is NOT covered

- No OS sandbox, syscall interception, or protection against code outside the
  configured hooks. Use Claude Code's own permission modes as defense in depth.
- No capture of file contents, prompts, reasoning, transcripts, or terminal
  output. Only tool events and file hashes/metadata are recorded.
- Shell commands and arbitrary MCP mutations cannot be bounded to explicit
  file paths and are denied in controlled mode.
- `Task` subagents, plan-mode or todo-style tools, and other tools outside the
  read/write vocabulary above are denied when routed through `PreToolUse`.
  Other Claude Code hook events (`PermissionRequest`, `PostToolBatch`,
  `Stop`, `SubagentStart`, `SubagentStop`, `UserPromptSubmit`, `PreCompact`,
  `PostCompact`, `SessionEnd`, `Notification`, model-switch and worktree
  events) are not installed or claimed.
- Cloud and desktop surfaces may expose fewer events than the CLI; that
  surface parity is unverified.
- Context injection is emitted only at `PreToolUse`
  (`hookSpecificOutput.hookEventName: "PreToolUse"`, `additionalContext`).
  `SessionStart` context is not emitted in this phase.

## Output and deny contract

- Context: `{"hookSpecificOutput": {"hookEventName": "PreToolUse",
  "additionalContext": "..."}}` on stdout with exit 0.
- Denial: exit code `2` with a generic stderr line and no stdout. The bridge
  never emits `permissionDecision: "allow"`, `approve`, or any decision that
  skips Claude Code's own approval prompting. It never prints raw errors,
  payload values, credentials, or local paths.
- Optional MCP coordination (not hook capture): register the read-only worker
  catalog with
  `claude mcp add --scope project hivemind -- <python> -m hivemind.worker_mcp`
  with `HIVEMIND_CONFIG` in the environment. MCP tools do not intercept the
  harness's own file or shell tools.

## Verification status

- Contract-level only against the documented Claude Code hook payload
  (`hook_event_name`, `tool_name`, `tool_input`, `session_id`, `cwd`,
  `tool_use_id`) and settings `hooks.<EventName>` matcher-group shape as
  recorded in the adapters research report (2026-12-16, npm
  `@anthropic-ai/claude-code` 2.1.349).
- NOT validated against a live installed Claude Code host. No live session was
  launched for this batch.
- Known VERIFY items from the report: exact `PostToolUse` structured output
  fields (this adapter only emits context at `PreToolUse`), availability and
  names of `MultiEdit`/`NotebookEdit` across versions, current MCP server mode
  flag, plugin "mods" stability, and whether cloud/desktop surfaces expose the
  same hook events.
