# Cline adapter

This directory holds Hivemind's Cline file-hook launcher and install manifest.
Cline file hooks are executable scripts, not JSON hook settings: the host runs
the script for an event with JSON on stdin and reads JSON from stdout
(`{"cancel", "contextModification", "errorMessage"}`). `hooks.example.json` in
this directory is a Hivemind install manifest (event name, install target,
script) and is NOT read by Cline directly.

## Install target

- Project hooks directory: `.clinerules/hooks/` (commit-safe install target for
  this adapter). Copy the script to the exact event file names listed in the
  manifest and make each executable.
- CLI hooks directory: `~/.cline/hooks` by default, or `--hooks-dir <dir>` for
  isolated runs.
- Global IDE hooks directory: `~/Documents/Cline/Hooks/` (operator-managed).
- Both global and workspace hooks can run; either can cancel.
- Replace `{{HIVEMIND_PYTHON}}` with the absolute venv Python executable and
  export `HIVEMIND_CONFIG` as the absolute private config path outside the
  repository. Private config: copy `config.example.json` outside source
  control and fill in the IDs and paths. Select the harness with
  `"harness": "cline"`; the command also passes `--harness cline` and conflicts
  fail closed.
- The report documents the hooks directories and the eight event types but not
  the exact executable filename convention. Copying the script to a file named
  exactly after the event (`PreToolUse`, `PostToolUse`, `TaskStart`,
  `TaskResume`) is the documented convention assumed here; confirm it against
  the installed Cline version before rollout (VERIFY).

## Event and tool coverage

- Installed events: `TaskStart`, `TaskResume`, `PreToolUse`, `PostToolUse`.
  - `TaskStart` and `TaskResume` normalize as session start and create or
    reuse the run and initial claim.
  - `PreToolUse` reads the nested camelCase `preToolUse: {tool, parameters}`
    object, enforces read scope, pending-edit boundaries, canonical permits,
    and context delivery.
  - `PostToolUse` reads `postToolUse: {tool, parameters, result, success,
    durationMs}` and records completion plus observed file hash changes.
    `success: true` reports `success: true`, `success: false` reports failure,
    and a missing flag stays `success: unknown`.
  - `TaskComplete` and `TaskCancel` are accepted by the normalizer as session
    end, but are not installed in the manifest.
- Common payload fields used: `taskId` (session id), `workspacePath` (cwd),
  `clineVersion`, `timestamp`; event name is read from `hookName` or the
  nested camelCase key (`preToolUse`, `postToolUse`, ...). Unknown event
  shapes fail closed.
- Covered tool names (case-insensitive; native names VERIFY):
  - Reads: `read_file`, `list_files`, `search_files`,
    `list_code_definition_names`.
  - Writes: `write_to_file` with `path`/`file_path`; `replace_in_file` and
    `edit_file` with `path`/`file_path` (multi-edit `edits[]` bounded to 64
    paths); `apply_patch` when the host exposes it (bounded envelope).
  - Denied in controlled mode: `execute_command`, `browser_action`, and any
    unknown or MCP tool without an exact `allowed_mcp_tools` entry.

## What is NOT covered

- No OS sandbox or syscall interception. Cline's own approvals and host
  sandbox settings remain the real boundary.
- No file content, prompt, reasoning, transcript, or terminal output capture.
- Shell commands and arbitrary MCP mutations cannot be bounded to explicit
  paths and are denied in controlled mode.
- Controlled mode denies every non-read tool without a bounded file effect.
  Cline tools such as `attempt_completion`, `ask_followup_question`,
  `new_task`, `plan_mode_respond`, `use_mcp_tool`, and `access_mcp_resource`
  are therefore denied when routed through the installed `PreToolUse` hook.
  This is intentionally strict; an operator who needs those tools must not
  route them through Hivemind hooks or must use an exact `allowed_mcp_tools`
  entry where applicable.
- Other file hook events (`TaskCancel`, `TaskComplete`, `UserPromptSubmit`,
  `PreCompact`) are not installed. Cline SDK in-process runtime hooks
  (`beforeRun`, `afterRun`, `beforeModel`, `afterModel`, `beforeTool`,
  `afterTool`, `onEvent`) are a separate surface and are not covered.
- Hook coverage of Cline subagents is not documented in the hooks page
  reviewed by the research report (VERIFY).
- The Cline CLI runs in yolo mode by default for a prompt; use
  `--auto-approve false` or `--plan` for guarded runs.

## Output and deny contract

- Context at `PreToolUse`: stdout `{"contextModification": "..."}` with exit
  code 0.
- Denial: stdout `{"cancel": true, "errorMessage": "<generic denial>"}` plus
  exit code `2` and the generic stderr line. `cancel: true` is Cline's
  documented block field. The bridge never emits an allow/approve field (Cline
  has none) and never prints raw errors, payloads, credentials, or local paths.

## Verification status

- Contract-level only against the Cline hooks documentation recorded in the
  adapters research report (2026-12-16, npm `cline` 3.0.77, GitHub stars
  72,213, VS Code installs 6.24M).
- NOT validated against a live installed Cline host. No live session was
  launched for this batch; live testing needs a Cline account, ClinePass, or
  provider credentials and is excluded from CI.
- Known VERIFY items from the report: subagent coverage for file hooks, the
  exact executable filename convention for hook events, native tool names and
  parameter schemas, and whether exit code 2 alone also cancels in addition to
  the documented `cancel` stdout field.
