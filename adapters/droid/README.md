# Factory Droid adapter

This directory holds the Factory Droid command-hook example for Hivemind.
Droid runs `python -m hivemind.hooks` at tool boundaries, reads one native
payload from stdin, and treats exit code 2 as a block. The adapter is a
cooperative tool-boundary guard and capture bridge, not an OS sandbox.

## Install target

- Host settings: `.factory/settings.json` for the intended project (merged
  through Droid's `/hooks` manager). Do not overwrite existing hooks.
- Example: `hooks.example.json` in this directory. Replace both absolute
  placeholders (`ABSOLUTE_VENV_PYTHON`, `ABSOLUTE_PRIVATE_CONFIG`) or copy the
  command using the `HIVEMIND_CONFIG` environment variable.
- Private config: copy `config.example.json` outside source control, fill in
  the IDs and paths, and issue the agent credential with
  `hivemind issue-token --role agent --project ... --agent ... --capture-authority`.
- The hook config can select the harness with `"harness": "droid"` (new) or the
  legacy `"runtime": "droid"`. Legacy `"runtime": "oh-my-pi"` maps to the
  canonical `oh_my_pi` id. Conflicting `harness` and `runtime` values fail closed.

## Event and tool coverage

- Events: `SessionStart`, `PreToolUse`, `PostToolUse`. The dialect also accepts
  the Oh my Pi event aliases (`session_start`, `tool_call`, `tool_result`) for
  backward compatibility with existing hook payloads.
- Session start creates or reuses the session run and initial work claim.
- PreToolUse checks read scope, pending-edit boundaries, canonical permits, and
  context assembly. PostToolUse records completion and observed file hash
  changes (`created`, `modified`, `deleted`) with `confirmed` attribution.
- Read-only tools: `Read`, `Grep`, `Glob`, `LS`, `WebSearch`, `FetchUrl`,
  plus `ToolSearch` only when `allow_tool_discovery` is enabled.
- Write tools: `Create`, `Edit`, `Write` with one concrete `file_path` or
  `path`; `ApplyPatch` with a bounded `*** Begin Patch` envelope supplied as raw
  text or in a `patch`/`input` field. Every add/update/delete/move path
  including both sides of a move is checked before the tool runs. Unknown patch
  directives, empty paths, more than 64 paths, and unsupported shapes fail closed.
- Denied in controlled mode: shell `Execute`, delegated tools, `Skill`, and any
  unknown or MCP mutation without an explicit exact `allowed_mcp_tools` entry.

## What is NOT covered

- No OS sandbox, syscall interception, or protection for tools, plugins, or
  malicious code outside the configured hooks.
- No file content, prompt, reasoning, or terminal output capture. Only tool
  events and file hashes/metadata are recorded.
- Shell commands and arbitrary MCP mutations cannot be bounded to explicit file
  paths and are denied rather than parsed.
- Droid `PostToolUse` payloads do not carry a reliable success flag, so
  `tool.completed` reports `success: unknown` rather than asserting success.
- Subagents and work outside the hook surface are not constrained.

## Output and deny contract

- Context at PreToolUse is wrapped for Droid as
  `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "additionalContext": "..."}}`.
- A denial exits `2` with a generic stderr line. The bridge never prints raw
  errors, credentials, payloads, or local paths and never emits an `allow`
  decision that would bypass Droid's ordinary approval flow.

## Verification status

Validated previously against Droid `0.233.0` documented
`SessionStart`/`PreToolUse`/`PostToolUse` JSON contract (see `docs/adapters.md`).
This batch did not run a new live Droid session. Known limits: the
`ApplyPatch` envelope is bounded by header parsing only; no content diff is
verified.
