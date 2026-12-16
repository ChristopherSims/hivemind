# Codex CLI adapter

This directory holds Hivemind's Codex CLI command-hook configuration. Codex
runs command hooks with snake_case JSON on stdin (including `turn_id`), blocks a
PreToolUse call on exit code 2, and requires non-managed hooks to be trusted by
hash through `/hooks`.

## Install target

- Trusted project hooks: `.codex/hooks.json`.
- User hooks: `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`).
- Managed policy: `requirements.toml` (operator-managed; not shipped here).
- Inline `[hooks]` tables in `~/.codex/config.toml` are also supported by the
  host; the exact inline table encoding is unverified, so
  `hooks.example.json` is the provided example.
- Merge the `hooks` object from `hooks.example.json`. Do not overwrite
  unrelated hooks. Replace `{{HIVEMIND_PYTHON}}` with the absolute venv Python
  executable and export `HIVEMIND_CONFIG` as the absolute private config path
  so the private path is not committed in project settings.
- Private config: copy `config.example.json` outside source control and fill
  in the IDs and paths. Select the harness with `"harness": "codex"`; the hook
  command also passes `--harness codex` and conflicting selections fail closed.
- Trust step (operator action): after installing, run `/hooks` once in Codex
  to review and trust the exact hook hash. Codex silently skips untrusted hooks
  while the agent still starts, so verify the `SessionStart` handshake lands a
  run before relying on enforcement. Do not use
  `--dangerously-bypass-hook-trust` in production; reserve it for disposable
  test fixtures.
- Optional MCP coordination: `config.example.toml` shows the documented
  `[mcp_servers.hivemind]` registration for the read-only worker catalog.

## Event and tool coverage

- Installed events: `SessionStart`, `PreToolUse`, `PostToolUse` with
  `matcher: "*"`.
  - `SessionStart` creates or reuses the run and initial claim.
  - `PreToolUse` enforces read scope, safe-boundary controls, canonical
    permits, and context assembly.
  - `PostToolUse` records completion and observed file hash changes with
    `confirmed` attribution.
- Payload fields used: `hook_event_name`, `tool_name`, `tool_input`,
  `tool_use_id` (or `tool_call_id`/`call_id`), `session_id`, `cwd`, optional
  `turn_id` is ignored. Event and field names are snake_case; the dialect also
  accepts Droid-style camelCase aliases for compatibility.
- Covered tool names (documented shape; native names VERIFY):
  - `apply_patch` / `applypatch` with the bounded `*** Begin Patch` envelope
    supplied as raw text or `patch`/`input`.
  - `read_file`, `read`, `view_image` as reads; `grep`, `glob`, `ls` reads;
    `web_search`, `web_fetch` as network reads.
  - `write_file`, `edit_file`, `write`, `edit`, `create_file` when the host
    exposes them.
  - Denied in controlled mode: `shell`, `shell_command`, `exec_command`,
    `local_shell`, `unified_exec`, `container.exec`, and any unknown or MCP
    tool without an exact `allowed_mcp_tools` entry.

## What is NOT covered

- No OS sandbox and no replacement for Codex's native sandbox or approval
  modes. Keep Codex's own sandbox in read-only or workspace-write mode as
  defense in depth.
- No capture of file contents, prompts, reasoning, rollout transcripts, or
  shell output. Only tool events and file hashes/metadata are recorded.
- Shell tools and arbitrary MCP mutations cannot be bounded to explicit paths
  and are denied in controlled mode.
- Codex runs matching hooks concurrently, so one hook cannot stop another
  hook's process from starting.
- Other events (`PermissionRequest`, `PreCompact`, `PostCompact`,
  `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `Stop`, `SessionEnd`,
  `PreModelRequest`, `PostModelRequest`, `Interrupt`) are not installed or
  claimed. There is no documented `PostToolUseFailure` in the report; a failed
  tool is observed only when the payload carries an explicit boolean
  `is_error`, otherwise success is unknown.
- Context injection is emitted only at `PreToolUse` in a Claude-style
  `hookSpecificOutput` object; the exact structured output schema for Codex is
  unverified.

## Output and deny contract

- Context: `{"hookSpecificOutput": {"hookEventName": "PreToolUse",
  "additionalContext": "..."}}` on stdout with exit 0.
- Denial: exit code `2` with a generic stderr line and no stdout. The report
  documents exit 2 as a block with stderr as reason. The bridge never emits an
  allow/approve decision and never prints raw errors, payloads, credentials, or
  local paths.

## Verification status

- Contract-level only against the documented Codex hooks contract
  (`hooks.json`, `$CODEX_HOME`, `.codex/hooks.json`, command handlers, exit-2
  blocking, snake_case payload with `turn_id`) recorded in the adapters research
  report (2026-12-16, npm `@openai/codex` 0.178.0).
- NOT validated against a live installed Codex CLI. No live session was
  launched for this batch.
- Known VERIFY items from the report: exact rollout session filename pattern
  for 0.178, agent definition config key, current `codex mcp-server` status,
  structured hook output schema, native tool names and input shapes, and the
  inline `[hooks]` table shape in `config.toml`.
