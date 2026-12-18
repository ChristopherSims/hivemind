# Hivemind improvement reviews

Three evidence-backed review lenses over the Hivemind repository at commit `13d6861`
(2026-12-18): UI/look, UX/design, and AI integrations/improvements. Each lens was written by
an independent read-only author subagent, then audited by a fresh read-only reviewer against
the shared document contract (nine required sections, 8-criterion scorecard, findings with ID,
severity, file:line or screenshot evidence, concrete fix, effort, acceptance check, and a
"do not change" list). Every reviewer verdict was pass with zero blockers and zero majors.
The review changed no product code. Screenshots were captured from the live local stack into
[`assets/`](assets/).

| Lens | Document | Findings (Blocker / Major / Minor / Polish) | Total | Quick wins |
| --- | --- | --- | --- | --- |
| UI/look | [ui-look-review.md](ui-look-review.md) | 0 / 6 / 13 / 1 | 20 | 11 |
| UX/design | [ux-design-review.md](ux-design-review.md) | 0 / 10 / 8 / 1 | 19 | 12 |
| AI integrations | [ai-integrations-review.md](ai-integrations-review.md) | 0 / 5 / 10 / 1 | 16 | 10 |
| **All three** | | **0 / 21 / 31 / 3** | **55** | **33** |

## Scorecard summary

| Lens | Average | Strongest criterion | Weakest criteria | Detail |
| --- | --- | --- | --- | --- |
| UI/look | 2.9 of 5 | Workfloor Neon integrity (4) | Typography and rhythm (2); component vocabulary consistency (2) | [Scorecard](ui-look-review.md#scorecard) |
| UX/design | 2.8 of 5 | Empty/loading/error/paused state clarity (4) | First-run and onboarding (2); navigation and IA (2); discoverability (2) | [Scorecard](ux-design-review.md#scorecard) |
| AI integrations | 3.6 of 5 | Adapter coverage (4); protocol runtimes (4); memory (4); context (4); orchestration (4) | MCP and tool surface quality (3); SDK and developer experience (3); worker reliability and observability (3) | [Scorecard](ai-integrations-review.md#scorecard) |

The scores agree on the shape of the problem: the foundations are strong (honest state
handling, token architecture, fail-closed authority boundaries, canonical scheduling), while
the operator-facing edges (type scale, onboarding, navigation, demo marking, small type) and
the agent-facing edges (MCP coverage of newer operations, hook context usage, transport
hardening, catalog pinning) carry the debt.

## Top 10 improvements (prioritized)

| Rank | Item | Lens / IDs | Impact | Effort | Touches | Why first |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | In-product "Connect an agent" flow with one-time credential reveal, plus onboarding script parity | UX / UX-01, AI-09 | High | L | `dashboard/src/main.tsx`, `dashboard/src/CredentialManagement.tsx`, `examples/connect.py`, `README.md` | The first-run loop ends outside the product today; every later feature depends on a real agent being connected. Script accepts only 2 legacy harness ids. |
| 2 | Type scale in tokens plus a readable floor for Workfloor action labels | UI, UX / UI-02, UI-03, UX-15 | High | L | `dashboard/src/tokens.css`, `dashboard/src/workfloor.css`, `dashboard/src/workfloor-chat.css`, feature stylesheets | 562 literal font sizes; 116 below 11px; action keys at 7-9px pixel type on the flagship screen. |
| 3 | Stop discarding the assembled hook context and fix registry context claims | AI / AI-01, AI-02 | High | M | `hivemind/context_assembly.py`, `hivemind/hooks.py`, `hivemind/harness/registry.py`, `adapters/pi`, `adapters/hermes`, `adapters/deepseek_harness`, `docs/adapters.md` | Every pre-tool hook pays for `context:assemble` then throws the packet away; three adapters are advertised as context consumers but discard it. |
| 4 | MCP tools and resources for timers, standups, goals, budgets and Workfloor chat; pin both catalogs with tests | AI / AI-03, AI-06, AI-16 | High | M | `hivemind/mcp.py`, `hivemind/worker_mcp.py`, `tests/test_mcp_resources.py`, `tests/test_worker_mcp_registration.py`, `docs/MCP.md` | MCP-only harnesses cannot touch the newest coordination features; docs already disagree with the 48-tool server and 9-tool worker catalog. |
| 5 | Guard the `mcp-http` transport against non-loopback binds and document it in the MCP guide | AI / AI-05 | High | S | `hivemind/mcp_http.py`, `tests/test_mcp_http.py`, `docs/MCP.md`, `docs/containers.md` | The streamable HTTP transport has no auth and accepts `0.0.0.0` with no refusal or warning; the MCP guide never mentions it. |
| 6 | Fix the indeterminate progress bar so it never reads as 0% or 38% | UI / UI-06 | High | S | `dashboard/src/workfloor.css`, `dashboard/src/Workfloor.tsx` (verify only), `docs/dashboard-live-studio.md` | Violates the honesty rule: missing progress shows an empty track or a frozen 38% fill instead of a hatched bar beside `PROGRESS UNKNOWN`. |
| 7 | Show DEMO markers on desktop Workfloor stations and comms rows | UX, UI / UX-02, UI-18 | High | S | `dashboard/src/workfloor-chat.ts`, `dashboard/src/WorkfloorChat.tsx`, `dashboard/src/workfloor-model.ts`, `dashboard/src/Workfloor.tsx`, `dashboard/src/workfloor-chat.css` | Backend already returns `demo: true` and Android renders DEMO; the desktop flagship floor hides it, weakening the honesty contract. |
| 8 | Grouped navigation, mobile shell header reduction, unique tab icons | UX, UI / UX-03, UI-10, UI-11 | High | L | `dashboard/src/main.tsx`, `dashboard/src/style.css`, `dashboard/src/tokens.css` | 16 flat tabs in two rows, clipped strip at 390px, four-row mobile header (36% of the viewport), duplicated icons, and the Workfloor escaping the shell. |
| 9 | Unify error reporting, confirmation dialogs, and the task-board empty state | UX, UI / UX-05, UX-06, UX-08, UI-13 | High | S | `dashboard/src/main.tsx`, `dashboard/src/AppNotice.tsx`, `dashboard/src/TimersView.tsx`, `dashboard/src/TaskBoardView.tsx`, `dashboard/src/taskboard.css`, `dashboard/src/PairPhone.tsx` | The same failure shows twice; confirmations use three idioms including native `window.confirm`; the task board shows two competing empty states. |
| 10 | Contrast and token-drift sweep across feature stylesheets | UI / UI-05, UI-09, UI-14 | Medium | M | `dashboard/src/privacy-audit.css`, `dashboard/src/credential-management.css`, `dashboard/src/context-explorer.css`, `dashboard/src/thread-pane.css`, `dashboard/src/task-run-workspace.css`, `dashboard/src/conflict-control-console.css`, `dashboard/src/workfloor-chat.css`, `dashboard/src/whiteboard.css` | Privacy selected tab is white on accent (2.32:1), Workfloor stamps 3.88-3.90:1, whiteboard note meta 2.91-3.12:1; several files use nonexistent tokens and raw hex. |

Selection rules applied: exactly 10 rows; every lens represented; 3 L-effort items at most;
overlapping findings merged with cross-references; every row names real files from the cited
review evidence. Items deliberately not ranked here that still matter: AI-04 (hard budgets on
stock runtimes, needs an operator decision on an honestly labelled advisory mode), AI-07/AI-08
and AI-14 (stale docs, already quick wins), UI-01/UI-04/UI-05 primitives (`.surface-head`,
`.chip`/`.count-pill`, token sweep) which pair naturally with item 2 and item 10, UI-08
(13-agent Workfloor nameplate truncation), and the Android tablet pass (UI-15, UI-16, UI-17,
UX-16, UX-17). See each lens document for full detail.

## Themes

- **Honesty leaks at the edges of flagship surfaces.** The indeterminate progress bar
  (UI-06), unmarked demo rows on the Workfloor (UI-18, UX-02), queued-but-unpolled timer tasks
  (UX-01 walkthrough, UX-13), and non-ASCII injected context punctuation (AI-15) all sit
  next to explicitly honest mechanisms.
- **Type and token drift has a measurable cost.** 562 literal font sizes with 116 below 11px
  (UI-02, UI-03), a dozen badge/count variants (UI-04), off-system feature CSS (UI-05), and
  contrast failures in Privacy, Workfloor dock and whiteboard notes (UI-05, UI-09, UI-14,
  UX-15).
- **Operator scaffolding is inconsistent.** Errors reported twice (UX-05), three confirmation
  idioms (UX-08), duplicate task-board empty states (UX-06, UI-13), silent draft loss (UX-07),
  and copy that leaks endpoints and raw ids (UX-04, UX-13, UX-14, UX-19).
- **Onboarding lives outside the product.** No in-product connect flow or credential reveal
  (UX-01), no in-product bridge from watching the demo floor to connecting a real agent, a
  connect screen without brand or code-step guidance on Android (UI-15, UX-16), and an
  onboarding script that rejects ten newer harness ids (AI-09).
- **Integration contracts drift from code.** Hook context discarded after assembly (AI-01),
  registry context claims that adapters ignore (AI-02), 48-vs-47 and 9-vs-8 MCP catalog drift
  (AI-06), stale lifecycle/wiring docs (AI-07, AI-08, AI-14), unexecutable budgets on stock
  runtimes (AI-04), thin MCP/SDK/telemetry coverage (AI-03, AI-10, AI-11), and no quality eval
  for extraction/ranking (AI-12).

## Quick wins (1 day or less)

From the UI/look review:

- [ ] UI-06 -- full-width hatched indeterminate track (removes false 0% / 38% reads)
- [ ] UI-07 -- conflict console error/warning token swap
- [ ] UI-09 -- lighten `#5f7187` dock stamps and placeholders
- [ ] UI-11 -- unique tab icons for Tasks and Coordination
- [ ] UI-12 -- uniform board post card corner and reduced padding
- [ ] UI-13 -- one task-board empty state plus mobile scroll cue
- [ ] UI-14 -- opaque 10px whiteboard note metadata
- [ ] UI-16 -- cap Android chat bubble width at 620dp
- [ ] UI-17 -- replace Android raw origin text with a status chip
- [ ] UI-18 -- DEMO chip for Workfloor comms rows already carrying `demo: true`
- [ ] UI-19 -- ASCII/SVG replacements for command and arrow glyphs

From the UX/design review:

- [ ] UX-02 -- demo tags on station plates and dock lines
- [ ] UX-04 -- strip endpoint paths, raw ids and `r{n}` from operator copy
- [ ] UX-05 -- single-owner error reporting; remove duplicate alerts
- [ ] UX-06 -- one task-board empty state with a primary action
- [ ] UX-07 -- dirty guard in task details; preserve or confirm discard
- [ ] UX-08 -- one shared confirm dialog replacing `window.confirm` and inline variants
- [ ] UX-11 -- palette combobox semantics and focus return; expose the status reading
- [ ] UX-13 -- timer placeholder, single note, list above form, absolute next-fire time
- [ ] UX-14 -- Standup dirty state and confirmation for `Start cycle now`
- [ ] UX-16 -- constrain and relabel the Android connect screen, mention the code step
- [ ] UX-17 -- collapse zero-counts and show a Message action on Android agent cards
- [ ] UX-18 -- dock Clear confirmation, pointer-aware hint, no self-link

From the AI integrations review:

- [ ] AI-02 -- stop computing/emitting context for adapters that discard it; fix registry claims
- [ ] AI-05 -- non-loopback opt-in/refusal for `mcp-http` and document the transport
- [ ] AI-06 -- correct MCP/worker tool docs and pin both catalogs with tests
- [ ] AI-07 -- fix stale "not registered implicitly" and "after wiring" doc claims
- [ ] AI-08 -- rewrite the stale interoperability bullet in `docs/limitations.md`
- [ ] AI-09 -- let `examples/connect.py` accept all canonical harness ids; mention VS Code
- [ ] AI-13 -- capped exponential backoff and a failure counter for the worker loop
- [ ] AI-14 -- rewrite `runtime-messaging.md` wiring sections as current usage
- [ ] AI-15 -- ASCII-only injected note and deduplicate the assignment line
- [ ] AI-16 -- sharper MCP annotations and enumerated action schemas (S/M)

## Rejected on constraint grounds

Candidate directions considered during synthesis and rejected because they conflict with
repository invariants:

- Reintroduce per-view `max-width` caps to shorten line lengths -- rejected: commit `d06a7c7`
  made every project view fill the workspace width and removed the blank right column; keep
  gutters full-width and constrain text inside cards instead.
- Restore the old Studio theme, the Agents sidebar, or a Workfloor tab -- rejected by
  `AGENTS.md`: Neon is the only Workfloor theme and the header pixel-honeycomb button is the
  entry point.
- Let the dashboard browser issue agent credentials or relax server authorization so the
  connect flow is simpler -- rejected: authority and verification stay server-side; UX-01 is
  constrained to existing create/credential routes and records the trust question as an open
  question.
- Claim hard-enforced token/time budgets on stock runtimes that lack budget hooks -- rejected
  by the honesty rule: only an explicitly labelled advisory mode (untrusted reported usage,
  fail-closed hard mode preserved) is acceptable, pending an operator decision (AI-04).
- Replace the token palette, add a new state library, or add a paid service as a dependency --
  rejected by project conventions.
- Render any percentage fill for unknown progress -- rejected: UI-06 must keep
  `PROGRESS UNKNOWN` and a hatched indeterminate track under reduced motion too.

## How to use this backlog

Each top-10 row is sized to become its own plan under `.hermes/plans/` with bite-sized tasks,
TDD steps, exact file paths and commands, and the same loop-and-review gate used for this
review set. Start with the S-effort rows (5, 6, 7, 9) for fast honesty and safety wins, or
bundle the three L-effort rows into a sequenced UI/onboarding programme. Every change must
preserve the "Do not change" lists in the three lens documents and the hard rules in
`AGENTS.md`. The full finding lists (55 items) remain in the three lens docs with evidence and
acceptance checks; nothing in this index overrides them.

Suggested first follow-up plans:

1. Honesty quick wins: UI-06, UX-02 + UI-18 (Top 10 ranks 6 and 7).
2. MCP hardening and coverage: AI-05, then AI-06 + AI-03 + AI-16 (ranks 4 and 5).
3. Connect-an-agent follow-up: UX-01 + AI-09 (rank 1), after a product decision on credential
   reveal inside the dashboard.

## Review method and limitations

The three lens documents were authored by independent read-only subagents from source files,
docs, the eight committed screenshots in `assets/`, and four existing Android/Workfloor
screenshots in `docs/assets/`; the AI lens also ran targeted offline pytest files (tool
context 7 passed, mcp_http + adapters 8 passed, worker budget governance 5 passed, 2690 tests
collected statically) and read-only code probes. No paid model calls, network provider calls,
Android rebuilds, Playwright runs, or product code changes were made during these reviews.
Fresh read-only reviewers then re-opened cited lines and screenshots, recomputed the
quantitative claims, and checked invariants; their verdicts were pass with minor citation
polish applied before commit. Limitations: the AI review is static plus targeted tests, live
provider/host behaviour is unverified, and the UX reviewer traced onboarding from code and
screenshots rather than a live session. Anything unverified is labelled as such in the lens
documents.
