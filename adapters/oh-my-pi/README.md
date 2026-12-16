# Oh my Pi adapter

This directory holds the in-process Oh my Pi extension bridge. The extension is
a transport only: it forwards native events to `python -m hivemind.hooks` and
maps a denied exit to `{block: true, reason}`. Policy, paths, and permissions
are computed only by the Python bridge from the trusted private config.

## Install target

- Load explicitly with an absolute path:
  `omp --extension <repo>/adapters/oh-my-pi/hivemind.ts`.
- Environment: `HIVEMIND_CONFIG` (absolute private config path, outside the
  workspace) and `HIVEMIND_PYTHON` (venv Python executable).
- Private config: copy `config.example.json` outside source control and fill in
  the IDs and paths. Use `"harness": "oh_my_pi"` (canonical id); legacy
  `"runtime": "oh-my-pi"` and `"runtime": "oh_my_pi"` remain accepted through
  the explicit alias table. Conflicting values fail closed.
- `hivemind.ts` and `worker-host.ts` are unchanged from the previous adapter
  contract.

## Event and tool coverage

- Events: native `session_start`, blocking `tool_call`, and `tool_result`. The
  dialect also accepts Droid-shaped `SessionStart`/`PreToolUse`/`PostToolUse`
  names for existing configurations and tests.
- Session start creates or reuses the session run and initial claim.
- `tool_call` runs read-scope checks, safe-boundary controls, mutation path
  checks, canonical permit checks, and context assembly.
- `tool_result` records completion and observed file hash changes with
  `confirmed` attribution.
- Read-only tools: `read`, `grep`, `glob`, `ls`, `websearch`, `fetchurl`,
  plus `ToolSearch` when discovery is enabled.
- Write tools: `write`, `edit`, `create` with a concrete `file_path` or `path`;
  `apply_patch`/`ApplyPatch` with the bounded `*** Begin Patch` envelope.
- Denied in controlled mode: shell `Execute`, delegated tools, Python,
  browser, notebook, custom mutations, and unknown or MCP mutations without an
  exact `allowed_mcp_tools` entry.

## What is NOT covered

- No OS sandbox or permission prompt. Oh my Pi itself has no permission system
  here, so Hivemind's guard is cooperative and process permissions remain the
  real boundary.
- No file content, transcript, prompt, or terminal output capture.
- Shell and custom tools cannot be bounded to explicit file paths.
- Only tools routed through the extension are governed.

## Output and deny contract

- Context is returned as raw JSON `{"additionalContext": "..."}`; the
  extension shim reads stdout and maps a non-zero exit to a block. The bridge
  exits `2` with a generic stderr line and never emits an allow decision.
- Host `tool_result` payloads carry `isError`; this is the one existing harness
  where `success: true/false` is reported from the host flag. Droid results
  without a reliable flag stay `success: unknown`.

## Verification status

Validated previously against installed Oh my Pi `18.3.2` extension types
(`session_start`, blocking `tool_call`, `tool_result`). Live Oh my Pi sessions
were not launched in that milestone and are not launched in this batch. Known
limit: no live host validation was added here.
