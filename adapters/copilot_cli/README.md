# GitHub Copilot CLI adapter

This directory holds Hivemind's GitHub Copilot CLI hooks example. Copilot CLI
hook files use `{"version": 1, "hooks": {"<event>": [...]}}` with camelCase
event names (or PascalCase VS Code-compatible event names with snake_case
fields). Hivemind denies by exiting 2 and never returns an allow decision.

## Install target

- Repository hooks: `.github/hooks/hivemind.json` (this example).
- User hooks: `~/.copilot/hooks/*.json`, or `$COPILOT_HOME/hooks/*.json`.
- Also supported by the host: inline `hooks` in `.github/copilot/settings.json`,
  `.github/copilot/settings.local.json`, `~/.copilot/settings.json`, plugin
  `hooks.json`, and policy hooks under `/etc/github-copilot/policy.d/*.json`
  or the Windows registry (enterprise-managed; not shipped here).
- Copilot CLI also reads `.claude/settings.json` and
  `.claude/settings.local.json` for cross-tool compatibility. If a repository
  already installs the Claude Code adapter, do not also install this file or
  the same tool call will run two Hivemind hooks.
- Replace `{{HIVEMIND_PYTHON}}` with the absolute venv Python executable and
  export `HIVEMIND_CONFIG` as the absolute private config path outside the
  repository. Private config: copy `config.example.json` outside source
  control and fill in the IDs and paths. Select the harness with
  `"harness": "copilot_cli"`; the command also passes
  `--harness copilot_cli` and conflicts fail closed.
- Merge the `hooks` map; do not overwrite unrelated hooks. The matcher-group
  shape (`{"matcher": "*", "hooks": [{"type": "command", ...}]}`) follows the
  documented matcher-group format; exact handler field names are a VERIFY item.

## Event and tool coverage

- Installed events: `sessionStart`, `preToolUse`, `postToolUse`,
  `postToolUseFailure`.
  - `sessionStart` creates or reuses the run and initial claim.
  - `preToolUse` enforces read scope, pending-edit boundaries, canonical
    permits, context assembly, and policy denial.
  - `postToolUse` records completion and observed file hash changes with
    `confirmed` attribution.
  - `postToolUseFailure` records `success: false` without inventing changes.
  - PascalCase VS Code-compatible event names (`SessionStart`, `PreToolUse`,
    `PostToolUse`, `PostToolUseFailure`) are also accepted by the dialect, with
    either camelCase or snake_case payload fields.
- `permissionRequest` is intentionally NOT configured. Copilot's
  `permissionRequest` can return allow and would short-circuit Copilot's own
  permission service; this adapter only denies and never returns allow, so it
  stays out of the approval path.
- Covered tool names (case-insensitive; native names VERIFY):
  - Reads: `view`, `read`/`read_file`, `grep`/`grep_search`, `glob`, `ls`/
    `list_dir`, `web_fetch`/`fetch`/`webfetch`, `web_search`.
  - Writes: `write`/`write_file`, `create`, `edit`/`edit_file`/
    `str_replace_editor` with `file_path`/`path` (multi-edit `edits[]` bounded
    to 64 paths), `apply_patch`/`applypatch` with the bounded envelope.
  - Denied in controlled mode: `bash`, `shell`, `powershell`,
    `run_in_terminal`, and any unknown or MCP tool without an exact
    `allowed_mcp_tools` entry.

## What is NOT covered

- No OS sandbox and no replacement for Copilot's own approval modes or
  `--sandbox`/`--no-sandbox` settings.
- No file content, prompt, reasoning, session-record, or terminal output
  capture. Complete session records live under `~/.copilot/session-state/` and
  sync to GitHub by default; Hivemind does not copy them.
- Shell commands and arbitrary MCP mutations cannot be bounded to explicit
  paths and are denied in controlled mode.
- Other events (`permissionRequest`, `preCompact`, `preToolUse` subagent
  variants, `subagentStart`, `subagentStop`, `agentStop`, `sessionEnd`,
  `userPromptSubmitted`, `userPromptTransformed`, `errorOccurred`,
  `notification`) are not installed or claimed.
- Cloud agents support a subset of these events; surface parity is unverified.
- Context injection is emitted only at `preToolUse` in a Claude-style
  `hookSpecificOutput` object; exact Copilot output schema is unverified.

## Output and deny contract

- Context: `{"hookSpecificOutput": {"hookEventName": "<native event>",
  "additionalContext": "..."}}` on stdout with exit 0 (native event name as
  received, e.g. `preToolUse`).
- Denial: exit code `2` with a generic stderr line and no stdout. The bridge
  never emits `allow`, `modify`, `approve`, or any decision that bypasses
  Copilot's permission service, and never prints raw errors, payloads,
  credentials, or local paths.
- Optional MCP coordination (not hook capture): register
  `python -m hivemind.worker_mcp` as a custom MCP server; MCP tools do not
  intercept the harness's own file or shell tools.
- Managed enterprise policy hooks
  (`/etc/github-copilot/policy.d/*.json`, Windows registry) are out of scope
  for this adapter install.

## Verification status

- Contract-level only against the docs.github.com hooks reference recorded in
  the adapters research report (2026-12-16, npm `@github/copilot` 1.0.128,
  SDK `@github/copilot-sdk` 1.0.34).
- NOT validated against a live installed Copilot CLI. No live session was
  launched for this batch; live testing needs an active Copilot subscription,
  GitHub login, or BYOK and is excluded from CI.
- Known VERIFY items from the report: full JSON output schema for
  `preToolUse`/`permissionRequest` decisions, exact hook handler field names,
  plugin hook firing issue status, native tool names and input shapes, and
  cloud agent hook subset differences.
