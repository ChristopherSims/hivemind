# UX/design improvement review

## Scope and method

Reviewed: the dashboard shell (`main.tsx` and mounted project views), standalone Workfloor,
shared chat/mention/attachment components, the Android Compose client
(`android/.../workfloor/ui/`), and operator docs at commit `13d6861`. Read-only pass: no
server, no Playwright run, one file written; evidence is source, docs, the eight
`docs/reviews/assets/` and four `docs/assets/` screenshots.

Expected paths all exist; `AgentDetailsDrawer.tsx` is on disk but intentionally unmounted
(`docs/dashboard-search.md:93-99`, `main.tsx:1232-1235`), `docs/reviews/` held only
`assets/`, and `sketches/` is git-ignored. Method: journey map, onboarding walkthrough,
adapted heuristics, 8-criterion scorecard, prioritized findings with file-level fixes.

### Journey map

| Step | Screen / surface | What the user sees | Friction found | Evidence |
| --- | --- | --- | --- | --- |
| 1. First run | Login screen or silent loopback session | Trust-local opens the shell with no login; with `HIVEMIND_TRUST_LOCAL=0`, a "Local human credential" password field and a note about "your private owner credential file". | The note never names `<data-dir>/owner.json` or `hivemind issue-token`. | `main.tsx:337-342, 849-863`; `README.md:42-44` |
| 2. Pick workspace | Header select, seeded "Example workspace" | Workspace dropdown, `Live` pill, role badge, `4 working 2` pill, `Workfloor`, `+ Viewer`, `Pair phone`, `Cmd+K`, theme, `Sign out`; 16 tabs in two wrapped rows. | Flat 16-tab strip; at 390 px the header is roughly 240 px and the strip clips after two labels. | `shell-board-1440.png`, `shell-timers-390.png`; `main.tsx:886-925, 930-970`; `style.css:96-99, 273-292` |
| 3. Read the board | Main board (default tab) | "PROJECT BLACKBOARD / A shared view of the work.", four `Example:` posts, search row, `0 unread` toolbar, composer with `@` hint. | Tab says "Main board", eyebrow says "PROJECT BLACKBOARD"; counts repeat ("4 items" and "4 loaded items"); flagship Workfloor is not the landing. | `shell-board-1440.png`; `main.tsx:1104-1129, 1168-1170` |
| 4. Watch agents | Workfloor (header button opens `/workfloor/{id}` full page) | HUD with `LIVE`, `ACTIVITY`, layout button; six filters; rooms Build/Coordination/Review/Research; 13 stations; Activity panel; sticky comms dock. | Workfloor navigates out of the shell; `OPEN STANDALONE` links to itself on the standalone page; HUD and nameplate text render at 8-11 px. | `workfloor-1440.png`; `main.tsx:895-900`; `Workfloor.tsx:1323-1324`; `workfloor.css:753, 777, 972, 978`; `standalone-workfloor.tsx:129` |
| 5. Coordinate work | Inspector, station menu, comms dock | Station click opens task, self-report, edits, history; menu offers Send / Open agent / Copy / DELETE AGENT; dock takes text, `@mention` chips, attachments. | `CLEAR` sits beside `REPLY` with no tooltip or undo; "right-click an agent to send" hint is desktop-only; "Unbound" badges and truncated roles ("RELEASE MANAG...") are jargon. | `workfloor-1440.png`; `WorkfloorChat.tsx:264-310`; `FloorPanels.tsx:106-180` |
| 6. Schedule check-ins | Timers tab | Intro paragraph, "New timer" form (preset, title, markdown, `Every [1] [hours]`, `Enabled`, targets), Refresh; empty list below the fold. | Duplicate explanation; title placeholder equals first preset title; list hidden under a tall form; delete uses `window.confirm`. | `shell-timers-1440.png`; `TimersView.tsx:310, 338, 356, 470-471, 492-498` |
| 7. Review results | Standup, Tasks & runs, Live studio, Goals | Standup schedule, period chips, author switcher, rendered brief with `.md`; Goals and Handoffs stacked, each with its own Refresh. | No unsaved state on Standup settings; `Start cycle now` writes immediately; empty states cite API routes. | `shell-standup-1440.png`, `shell-goals-1440.png`; `StandupView.tsx:124-159, 269-274`; `GoalBoardView.tsx:118-126` |
| 8. Review memory and audit | Memory review, Privacy & audit, Administration | Memory cards with Verify / Reject, propose version, report contradiction; typed confirmations in Privacy; teams, policies, grants. | Verify/Reject disabled until a toolbar "Review reason" is filled, unexplained; RFC3339 text inputs; version ids printed as code. | `MemoryReview.tsx:114, 127-131, 146-148, 176-178`; `PrivacyAuditScreens.tsx:398-402` |

### Onboarding walkthrough

Traced from `main.tsx` flow and committed screenshots, not from a live session.

1. Start: `docker run` or `scripts/serve_ui.py`, open `http://127.0.0.1:8765`. Loopback
   trust opens a silent session, so the first paint is the seeded "Example workspace".
2. Land: default tab is `board` (`main.tsx:153, 382, 426`): four `Example:` posts, a
   search row, "0 unread 4 of your own posts are never counted as unread", a composer
   hinting `@`. Hero copy sets tone, not a next step.
3. Notice the floor: the only entry is the header pixel-honeycomb button
   (`main.tsx:895-900`), which navigates the same tab to `/workfloor/{id}` outside the
   shell. The embedded view has no way back; only the standalone page renders `Overview`
   (`standalone-workfloor.tsx:129`), returning to `/projects/{id}/board`.
4. Explore: 12-13 pixel stations, six filters, Activity panel with two "Needs attention"
   rows, comms dock. Clicking a station opens the inspector; the first useful result in
   the demo is sending a dock message or `@mention` and seeing it land.
5. Connect a real agent: no in-app path exists. No view registers an agent or issues a
   credential (`grep -rln "issue-token|Register agent|New agent|Add agent" dashboard/src`
   returns nothing). The user leaves for `README.md:125-131`, runs the Python example,
   and configures an adapter; the floor stays demo-only until an adapter heartbeats (15 s
   threshold, `docs/dashboard-live-studio.md:29-31`).
6. Schedule check-ins: a saved timer only queues tasks; nothing fires until the target
   agent's own worker polls (`docs/timers.md:117-120`). The UI shows no queued/unpolled
   state.
7. Read results: Standup, Tasks & runs and Memory review stay empty until agents create
   briefs, tasks and memories; those empty states explain an API route, not a human step.

Drop-off risks: the login note never names the credential file; demo chatter reads as
live activity on a floor with no demo marker (backend `demo: true`,
`workfloor_chat.py:233, 259`; Android `ChatTab.kt:194` shows `DEMO`); no in-product bridge
from watching to connecting agents; Workfloor leaves the shell; 16 flat tabs.

### Heuristic evaluation

| Heuristic | Verdict | Evidence |
| --- | --- | --- |
| Visibility of system status | Strong: connection pill, `aria-busy` per view, busy labels, notices. Weak: status pill accessible name is only "Agent status"; standalone self-link. | `main.tsx:891`; `TimersView.tsx:422, 480`; `AgentStatusBar.tsx:76-88`; `Workfloor.tsx:1323` |
| Match to the real world | Mixed: "Needs attention", "Heartbeat stale", "Paused" are plain; "Unbound", "canonical goal endpoints", `POST /v1/...`, `r3`, RFC3339 inputs are machine vocabulary. | `workfloor-1440.png`; `TimersView.tsx:487, 497`; `StandupView.tsx:272`; `WhiteboardView.tsx:379`; `MemoryReview.tsx:176-178` |
| User control and recovery | Good: 412 reload-and-report, stale snapshot retry, inline confirms, typed confirmations. Gaps: no undo for dock `CLEAR`, no unsaved guard in Task details or Standup, native `window.confirm` for timers and phones. | `TimersView.tsx:226-229, 310`; `TaskBoardView.tsx:67-77`; `WorkfloorChat.tsx:305`; `PairPhone.tsx:105, 181` |
| Consistency and standards | Same surface pattern on newer views (icon, title, count, note, actions; `alert` for errors, `status` for progress). Inconsistent: two page-header hierarchies, two confirm idioms, duplicate error display. | `TimersView.tsx:465-480`; `main.tsx:1104-1105`; `shell-board-1440.png` vs `shell-taskboard-1440.png` |
| Error prevention | Good: observer locks, revision fences, typed project-title delete, click-gated preview. Weak: `Start cycle now` unconfirmed; timer delete via browser dialog; Task details discards drafts. | `PrivacyAuditScreens.tsx:398-402`; `docs/dashboard-administration.md:33-42`; `StandupView.tsx:156-159`; `TaskBoardView.tsx:67-77` |
| Recognition over recall | Search, palette, `@` suggestions, inspector help. Fails where a prerequisite sits away from the action (Review reason; RFC3339; right-click hint) and where times are relative-only. | `MemoryReview.tsx:114, 127-131`; `WorkfloorChat.tsx:307-310`; `TimersView.tsx:432-436, 446` |
| Flexibility and efficiency | Real keyboard reach: `Ctrl/Cmd+K`, `/`, `M`, `A`, `F`, skip link, arrow moves, drag and drop. Shortcuts are listed only in a settings popover and the README. | `main.tsx:262-283`; `Workfloor.tsx:1189, 1308`; `TaskBoardView.tsx:460-469`; `README.md:80-83` |
| Aesthetic and minimalist design | Calm dark system, AA-checked shared contrast. Density fights legibility on the floor (8-11 px) and in repeated scaffolding (two task board empty states, duplicate Timers notes). | `ui-design.spec.ts:24-38`; `workfloor.css:972, 978`; `TaskBoardView.tsx:473, 502-506`; `TimersView.tsx:338, 470-471` |
| Error diagnosis and recovery | One pinned shell notice plus inline errors and retries, specific 412 and stale-snapshot copy. The same failure often appears twice; some messages are raw exception strings. | `AppNotice.tsx:31-36`; `main.tsx:928, 862`; `TimersView.tsx:479`; `TaskBoardView.tsx:408` |
| Help and documentation | Rich docs and per-view hints. Help is outside the product exactly when needed: connecting an agent, issuing a credential, what a queued timer task needs. | `README.md:125-142, 144-158`; `TimersView.tsx:470-471` |

## Scorecard

| Criterion | Score (1-5) | Evidence |
| --- | --- | --- |
| First-run and onboarding | 2 | Seeded workspace and silent loopback session are good; no in-app agent onboarding, login note does not name the credential file, demo data unmarked on the floor. `main.tsx:337-342, 849-863`; `README.md:125-131`. |
| Navigation and information architecture | 2 | 16 flat tabs, two rows at 1440 px, clipped strip at 390 px; two header hierarchies; "Main board" vs "PROJECT BLACKBOARD"; Workfloor leaves the shell. `main.tsx:930-970, 1104-1105`; `style.css:96-99`. |
| Empty / loading / error / paused state clarity | 4 | Explicit `role="status"` loaders, empty copy, paused banner, observer notices, truncation notices, honest unknown labels; loses a point for the doubled task board empty state and doubled errors. `StandupView.tsx:265-274`; `TimersView.tsx:479-498`; `TaskBoardView.tsx:473, 502-506`. |
| Feedback and confirmations for async actions | 3 | Busy labels, save/pause/fire notices, in-flight disabling, 412 reload. Native confirms, no Standup dirty state, no queued-task visibility, no undo on `CLEAR`. `TimersView.tsx:310, 422-423`; `StandupView.tsx:239-260`; `WorkfloorChat.tsx:305`. |
| Form and validation design | 3 | Client mirrors server bounds and 412 handling; labels present on most inputs. Errors are one paragraph without field association; review reason is a toolbar prerequisite; RFC3339 inputs; ambiguous timer placeholder. `TimersView.tsx:201-236, 355-357, 420`; `MemoryReview.tsx:114, 127-131, 176-178`. |
| Accessibility (keyboard, focus, ARIA/labels, touch) | 3 | Skip link, `aria-current`, combobox mention list, arrow-key note moves, focus-visible in six CSS files, 44 px composer send, AA shared text. Palette lacks combobox roles and focus return; status label hides its reading; `outline: none` without replacement; small touch targets. `CommandPalette.tsx:46, 81-92`; `AgentStatusBar.tsx:77`; `whiteboard.css:57`; `ui-design.spec.ts:67-73`. |
| Mobile and tablet experience | 3 | No page overflow 320-1920 px per spec; bottom-sheet inspector; native Android tabs. Phone header takes four rows; strip shows two labels; desktop-only controls remain; Android connect screen stretches full width on a tablet. `ui-design.spec.ts:41-76`; `shell-timers-390.png`; `ConnectScreen.kt:48-96`. |
| Discoverability of agent workflows and power features | 2 | Palette, shortcuts and inspector serve users who already know the model. Agent registration, credentials, timer dispatch and the polls-for-tasks expectation live in README/API text. `main.tsx:262-283, 739-812`; `Workfloor.tsx:1308`; `docs/timers.md:117-120`. |

## Strengths

- Honesty is designed in: `PROGRESS UNKNOWN`, `Capture unmeasured`, `Next unknown`,
  self-report suffixes, striped indeterminate bars, never `0%`
  (`docs/dashboard-live-studio.md:33-42`, `Workfloor.tsx:220-227`).
- Recovery is thought through: 412 reload-and-report (`TimersView.tsx:226-229`), stale
  snapshot retry (`main.tsx:588-612`), `Recheck access` (`main.tsx:987-999`), one pinned
  `AppNotice` for background failures (`AppNotice.tsx:3-15`).
- Access-changing actions on newer surfaces are fenced: typed workspace delete
  (`docs/dashboard-administration.md:33-42`), typed resource confirmations and explicit
  exports (`PrivacyAuditScreens.tsx:398-420`), confirmed grant revocation.
- The command palette works by keyboard end to end (`CommandPalette.tsx:62-108`), and the
  Workfloor is a distinctive documented concept: rooms by zone, derived states, FX
  contract with reduced motion (`docs/dashboard-live-studio.md:182-294`).
- Tests encode UX expectations, not snapshots: overflow at five widths, 44 px send target,
  contrast pairs, palette focus, reduced motion, validation blocks, role read-only locks
  (`ui-design.spec.ts:24-120`, `timers.spec.ts:360-390`, `standup.spec.ts:246-264`).

## Findings

### UX-01: No in-product way to connect an agent or issue its credential [Major]
- Evidence: `README.md:125-131` lists three manual steps; no view in `dashboard/src/`
  registers an agent or issues a token (grep for register/issue-token UI returns nothing);
  the palette (`main.tsx:739-812`) has no connect action.
- Impact: after exploring the demo floor the operator must leave the product and read
  docs to do the one thing that makes it useful; largest onboarding drop-off.
- Fix: add a "Connect an agent" panel in `Administration` reusing the canonical create
  and credential routes plus the `CredentialManagement.tsx` one-time masked reveal, with a
  copy-paste snippet per harness; no new authority. (Effort L)
- Acceptance: Given an admin opens the panel and names an agent, When they confirm, Then
  a credential appears once with reveal/copy, clears on dismiss, and the agent appears in
  `GET /v1/agents`; Given an observer, Then the panel is absent and the route answers 403.

### UX-02: Demo rows and stations are not visibly marked on the desktop Workfloor [Major]
- Evidence: `workfloor-1440.png` shows stations and dock lines with no demo marker;
  `workfloor-chat.ts:38` parses `demo?` but neither `WorkfloorChat.tsx` nor `Workfloor.tsx`
  renders it; the backend returns it (`hivemind/workfloor_chat.py:233, 259`) and Android
  Chat prints `DEMO` (`ChatTab.kt:194`).
- Impact: demo stations, seeded chatter and the 8 s ephemeral visitor read as real activity
  on the surface where a visitor judges whether agents work now.
- Fix: carry `demo` into the card model (`workfloor-model.ts`); render a `DEMO` tag on
  station plates (`Workfloor.tsx` plate block ~268-300) and dock lines
  (`WorkfloorChat.tsx:264-296`); show one non-blocking HUD banner when the visible roster
  is demo-only; omit for real rows. (Effort S)
- Acceptance: Given the Example workspace, When the floor renders, Then every seeded
  station and dock line shows an accessible `DEMO` tag, and a project with no `demo` rows
  shows none (harness test driven by the feed's `demo` flag).

### UX-03: Flat 16-tab navigation with drifting labels and a clipped mobile strip [Major]
- Evidence: `main.tsx:930-970` renders 16 tabs for an admin; `style.css:96, 99` wrap them
  into two rows at 1440 px and clip the strip at narrow widths (`shell-timers-390.png`
  clips after "Main board" and "Agent conversa"); tab "Main board" vs eyebrow "PROJECT
  BLACKBOARD" (`main.tsx:1104`); timeline views use a hero heading, newer views a compact
  icon + count header (`TimersView.tsx:465-477`).
- Impact: no signal of which of 16 destinations is primary; the strip end is invisible; naming drifts.
- Fix: group tabs in `main.tsx` (Work: Main board, Task board, Whiteboard, Goals, Standup;
  Agents: Live studio, Tasks & runs, Agent conversations, Timers, Coordination; System:
  Context explorer, Operations, Repository, Privacy & audit, Memory review, Admin) behind
  one overflow at `<= 800 px`; unify the eyebrow to "MAIN BOARD"; compact headers. (Effort L)
- Acceptance: Given any role at 390 px and 1440 px, When the shell loads, Then no nav
  label is clipped, every project view is reachable in at most two clicks, `aria-current`
  is preserved, and `ui-design.spec.ts` overflow and focus checks pass.

### UX-04: Developer-facing copy and raw identifiers on operator surfaces [Major]
- Evidence: `StandupView.tsx:272` names `/v1/agents/<id>/standups`; `TimersView.tsx:487,
  497` name `POST /v1/agents/<agent_id>/timers`; `GoalBoardView.tsx:118-119` cites
  "canonical goal endpoints" and `101, 208` print raw `assigned_agent_id`;
  `MemoryReview.tsx:146-148` prints `memory_version_id` as code; `WhiteboardView.tsx:379`
  prints `r{revision}`.
- Impact: non-API operators cannot act on these strings; raw ids break the `AgentIdentity`
  treatment used elsewhere.
- Fix: replace endpoint copy with the human next step; pass `agents` into
  `GoalBoardView` (`main.tsx:1050`) and resolve names; move ids and revisions to title
  attributes or a details block in `MemoryReview.tsx` and `WhiteboardView.tsx`. (Effort S)
- Acceptance: Given those views, When lists or empty states render, Then no visible text
  matches `/v1/`, `POST `, `canonical .* endpoints`, `agt_`, and goal task rows show
  display names via `AgentIdentity`.

### UX-05: The same failure is reported twice (shell banner and inline error) [Major]
- Evidence: `TimersView.tsx:479-480` renders `error` while `noteFailure` (`195-199`) calls
  `onErrorRef`; `main.tsx:1080-1083` wires `onError={setError}` into the single `AppNotice`
  (`main.tsx:928`, `AppNotice.tsx:31-36`). Same in `TaskBoardView.tsx:408`, `StandupView.tsx:225`,
  `WhiteboardView.tsx:329`, `GoalBoardView.tsx:130`.
- Impact: two copies of one failure compete; the banner covers the pane top and persists
  until dismissed; users learn to dismiss without reading.
- Fix: split ownership: views render action-scoped errors inline and never call `onError`
  for the same message; the shell notice handles cross-view failures only and clears on
  the next good snapshot; document the `onError` contract in `main.tsx`. (Effort S)
- Acceptance: Given a 500 on `GET /v1/projects/{id}/timers`, When the view fails, Then
  exactly one alert region is in the DOM; Given a successful Refresh, Then no stale error
  remains.

### UX-06: Task board shows six empty-state messages at once [Major]
- Evidence: `TaskBoardView.tsx:473` renders "No cards here yet." in each of five columns
  and `502-506` adds a full-width "This project has no cards yet." panel; both appear in
  `shell-taskboard-1440.png` and `shell-taskboard-390.png`.
- Impact: a new project's first impression is repeated "nothing here" copy, with the one
  actionable prompt competing against five identical stubs.
- Fix: when the board has zero cards, render one empty state with a primary
  `Add your first task` button in `TaskBoardView.tsx` and suppress per-column stubs
  (keep columns as drop targets); keep stubs only when at least one card exists. (Effort S)
- Acceptance: Given zero cards, When the board renders, Then "No cards here yet." appears
  zero times and exactly one `tb-empty` is visible; Given one card, Then stubs may show.

### UX-07: Unsaved task edits are discarded silently when another card is selected [Major]
- Evidence: `TaskBoardView.tsx:67-77` resets all detail fields on `task.id` or
  `task.revision` change; `445-446` changes selection on card click and `498-500` remounts
  `TaskDetail`; `saveTask` (`259-275`) writes only on Save.
- Impact: typing a description then clicking another card loses the text with no warning;
  a background revision change also clears an in-progress edit.
- Fix: track dirty state in `TaskDetail`; keep drafts keyed by task id in
  `TaskBoardView` state or show an inline keep-editing/discard choice before switching; on
  revision-only change keep the draft and use the existing conflict path. (Effort S)
- Acceptance: Given an edited title, When the user selects another card, Then the draft
  is preserved or a discard confirmation appears, asserted by a harness test.

### UX-08: Destructive confirmations use three idioms, with native browser dialogs at two sites [Major]
- Evidence: `TimersView.tsx:310` and `PairPhone.tsx:105, 181` use `window.confirm`; newer
  views use inline confirm (`TaskBoardView.tsx:154-161`, `WhiteboardView.tsx:361-370`,
  `WorkfloorChat.tsx:345-440`); typed confirmation for the strongest actions
  (`PrivacyAuditScreens.tsx:398-402`, `docs/dashboard-administration.md:33-42`).
- Impact: native dialogs are unstyled, cannot explain consequences and are suppressible
  in embedded contexts, so users cannot form a model of how danger is confirmed.
- Fix: add one shared `ConfirmDialog` (native `<dialog>` like `FloorPanels.tsx:35-44`,
  role dialog, aria-modal, initial focus on Cancel, Escape cancels, focus returns) and use
  it in `TimersView.tsx`, `PairPhone.tsx`, `WhiteboardView.tsx`, `TaskBoardView.tsx`. (Effort S)
- Acceptance: Given Delete on a timer, When pressed, Then a modal names the timer, Cancel
  has focus, Escape closes without a request, and `window.confirm` is never called; Given
  a confirmed delete, focus returns to the heading.

### UX-09: Memory review blocks Verify/Reject on a hidden prerequisite and asks for raw timestamps [Major]
- Evidence: `MemoryReview.tsx:114` holds the only "Review reason" input in the toolbar;
  `127-131` disables Verify and Reject while it is empty, with no nearby explanation;
  `172-178` asks for Valid from/until and Expires at as hand-typed "UTC RFC3339"; `116`
  says "No authorized memories match this status." even with no filter.
- Impact: disabled buttons look broken; the user must guess the toolbar field gates them;
  hand-typed RFC3339 is error-prone and hides the timezone assumption.
- Fix: move the reason into each card's action group with a visible label and
  `aria-describedby` on the buttons; use `datetime-local` converted to UTC with the
  canonical value shown read-only; split filtered vs empty-all copy. (Effort M)
- Acceptance: Given a proposed memory and empty reason, When the card renders, Then the
  disabled reason is exposed via `aria-describedby`; Given a picker date, Then the payload
  carries the same UTC instant (model unit test).

### UX-10: Mobile header and tab strip crowd the workspace and keep desktop-only controls [Major]
- Evidence: `shell-timers-390.png` and `shell-taskboard-390.png` show four header rows
  (~240 px of 844) then a strip clipped mid-label; `main.tsx:908-911` renders `Pair phone`
  and `Cmd+K` at every width; `style.css:277-286` hides only the role badge; only the
  composer send reaches 44 px (`style.css:304-305`).
- Impact: the chrome takes about a third of a phone screen and offers a keyboard shortcut
  and phone pairing on a phone; touch targets in the strip and toolbars stay desktop-size.
- Fix: in `main.tsx` gate `PairPhone` and the kbd glyph on coarse pointer or `> 800 px`;
  move `+ Viewer` and theme into one "More" menu at narrow widths; in `style.css` raise
  strip and surface action buttons to at least 44 px at `<= 800 px`. (Effort M)
- Acceptance: Given 390x844, When the shell loads, Then the header is at most two rows, no
  "Cmd+K" or "Pair phone" control renders, every tab button is at least 44 px tall, and no
  horizontal page overflow occurs (extend `ui-design.spec.ts`).

### UX-11: Command palette and status popover lack dialog and focus semantics [Minor]
- Evidence: `CommandPalette.tsx:46` returns `null` on close with no focus restore;
  `81-92` puts `aria-activedescendant` on a plain search input without `role="combobox"`
  or `aria-controls`. `AgentStatusBar.tsx:76-77` sets `aria-label="Agent status"`,
  overriding the visible "4 working" and attention count; `92-93` opens a `role="dialog"`
  without moving focus in or back.
- Impact: keyboard and screen-reader users lose their place and cannot hear the fleet reading.
- Fix: ref the opener in `main.tsx` and restore focus on close in `CommandPalette.tsx`;
  add combobox roles and listbox id link. In `AgentStatusBar.tsx` keep the visible reading
  as the accessible name (add `aria-describedby` detail), focus the first row on open,
  return focus on close. (Effort S)
- Acceptance: Given the palette closed with Escape, Then focus is on the header button;
  Given 4 working and 2 attention, Then the trigger's accessible name includes both.

### UX-12: Whiteboard interaction is hard to discover and awkward on small screens [Minor]
- Evidence: `WhiteboardView.tsx:341-343` renders a fixed 1600x1000 canvas in a scrolling
  viewport (`whiteboard.css:17-22`) with no fit or zoom control; `353-355` makes the drag
  grip a `<span aria-label="Drag note">` with only pointer handlers; `372-378` saves text
  only on blur; `379` shows `r{revision}`; text 12 px, meta 9 px (`whiteboard.css:55-60`).
- Impact: on a phone a new note is often off-screen with no whole-board view; keyboard
  users are told "Drag note" on an object they cannot drag; blur-save is invisible.
- Fix: add a fit-width toggle or minimum zoom; make the grip focusable or describe the
  arrow-key path via `aria-describedby`; show Saving/Saved and an unsaved dot; drop
  `r{n}`. (Effort M)
- Acceptance: Given 390x844 with six notes, When the board loads in fit mode, Then every
  note's left edge is in the viewport and a harness test moves a note by keyboard only.

### UX-13: Timers form has ambiguous defaults, duplicate copy, and hides the list [Minor]
- Evidence: `shell-timers-1440.png` and `shell-timers-390.png`: Preset reads "Custom
  instructions" while the empty Title shows "Status check-in" as placeholder
  (`TimersView.tsx:356`); the "one task per target agent" note appears twice (`470-471`,
  `338`); the form fills the viewport so list and recent fires sit below the fold; cards
  show relative next-fire only (`432-436, 446`).
- Impact: the placeholder reads as a value, duplicated copy adds noise, and the list is hidden.
- Fix: neutral title placeholder or select the first preset on load; keep one explanatory
  line; place list above the form or collapse the form behind "New timer"; show absolute
  local next-fire next to the relative label. (Effort S)
- Acceptance: Given no timers, When the view loads at 1280x900, Then the empty state is
  visible without scrolling, no placeholder equals a preset title, and cards show relative
  and absolute next-fire text.

### UX-14: Standup edits look saved before Save, and "Start cycle now" acts immediately [Minor]
- Evidence: `StandupView.tsx:239-260` binds the cadence checkbox, preset chips and minutes
  input to local state with no dirty marker and an always-enabled Save; `156-159` writes
  `anchor_at: now` on one click with no confirmation or explanation.
- Impact: changing the cadence and navigating away silently loses the edit; "Start cycle
  now" unexpectedly moves the period boundary.
- Fix: compute dirty against `payload.settings`, disable Save when clean, show "Unsaved
  schedule changes"; put `Start cycle now` behind the shared confirm naming the period it
  begins. (Effort S)
- Acceptance: Given saved 15 minutes, When "Hourly" is clicked, Then Save enables and an
  unsaved marker shows; Given clean state, Then Save is disabled; Given "Start cycle now",
  Then a confirmation precedes the PUT.

### UX-15: Small type, missing focus rings, and undersized touch controls [Minor]
- Evidence: 282 `font-size` declarations at 6-11 px in `dashboard/src/*.css`, led by
  `agent-studio.css` (36), `style.css` (34), `workfloor-chat.css` (22); Workfloor HUD
  buttons and dock labels are 8 px (`workfloor.css:972, 978`), signs 9 px (`777, 814`);
  `workfloor-1440.png` truncates roles to two words ("RELEASE MANAG..."). Only six CSS
  files define `:focus-visible`; `whiteboard.css:57`, `thread-pane.css:15`,
  `workfloor-chat.css:549, 721` set `outline: none` with no replacement; only the composer
  send is asserted at 44 px (`ui-design.spec.ts:67-73`).
- Impact: low-vision and phone users strain to read status and actions; keyboard users
  lose focus in those panes; touch users miss small chips and icon buttons.
- Fix: raise persistent labels to at least 11-12 px (keep 9 px for decorative glyphs only),
  add a global `:focus-visible` fallback in `style.css` for `outline: none` controls, and
  audit strip, chip and menu targets at `<= 800 px`. (Effort M)
- Acceptance: Given any interactive element reached by Tab, When focused, Then a visible
  ring renders; Given the 390 px shell and Workfloor, Then interactive controls are at
  least 44x44 px or listed as exemptions in a test.

### UX-16: Android connect screen stretches across the tablet and hides the code step [Minor]
- Evidence: `android-tablet-connect.png` shows a full-width 1280 px scan button, one
  "Server IP" field and a "CONNECT / HTTPS 8443" button (`ConnectScreen.kt:48-96`); the
  instruction never says the eight-digit code is requested after connecting.
- Impact: on a tablet the primary action is a metre-wide bar and the screen looks
  unfinished; the manual fallback is only in the README and the transport detail reads
  like a requirement.
- Fix: cap the connect column near 480 dp and centre it; label the action "Connect to
  server" with "Uses HTTPS on port 8443" as supporting text; add "You will enter the
  eight-digit pairing code on the next screen." (Effort S)
- Acceptance: Given a 12-inch landscape tablet, Then the form column is at most 480 dp
  wide; Given a submitted address, Then the next screen visibly asks for the code.

### UX-17: Android Agents tab is an undifferentiated wall of zeroes with no visible action [Minor]
- Evidence: `android-tablet-agents.png` shows eight near-identical cards reading "No
  current task", "No reported activity", "Capture unmeasured", "0 tasks - 0 tools - 0
  edits"; "7 online" above eight cards with one "Stale heartbeat" unitemised
  (`AgentsTab.kt:151, 190-240`); "Message {name}" sits only in the tapped sheet
  (`298-300`); the zone is an unlabelled right-aligned word.
- Impact: the list cannot be scanned for differences and tap-to-message is invisible until
  after a tap.
- Fix: collapse zero counters and "Capture unmeasured" into one muted footer line; add a
  visible "Message" button per card; label the zone ("Build"); summarise "7 online, 1
  stale heartbeat". (Effort S)
- Acceptance: Given agents with no tasks, Then each card shows at most two muted status
  lines plus a visible Message action, asserted by a Compose UI test.

### UX-18: Workfloor dock "CLEAR" is ambiguous, the touch hint is wrong, and standalone links to itself [Minor]
- Evidence: `WorkfloorChat.tsx:305` renders `CLEAR` beside `REPLY` with no title, confirm
  or undo; `307-310` prints "right-click an agent to send" on touch too;
  `Workfloor.tsx:1323-1324` renders `OPEN STANDALONE` even on the standalone page
  (`standalone-workfloor.tsx:129`; `workfloor-1440.png` shows `OVERVIEW` and it together).
- Impact: one misclick hides local history with no recovery; the hint teaches an
  impossible gesture on phones; the self-link reads as a bug.
- Fix: move Clear into a dock overflow with a short confirm ("Clear history on this
  device? The floor keeps its messages."); word the hint per pointer type; hide
  `OPEN STANDALONE` when `overviewHref` is present. (Effort S)
- Acceptance: Given a touch pointer, Then no "right-click" text renders; Given the
  standalone page, Then no `OPEN STANDALONE` anchor exists; Given Clear, Then cancelling
  keeps the log unchanged.

### UX-19: Goals and Handoffs each carry their own Refresh and show no last-updated time [Polish]
- Evidence: `shell-goals-1440.png` shows two stacked surfaces each with a Refresh
  (`GoalBoardView.tsx:125-126`, `HandoffInbox.tsx` header); Timers, Task board, Whiteboard
  and Standup also add a per-view Refresh beside live invalidation (`main.tsx:491-529`).
- Impact: two identical controls with no indication of scope or freshness.
- Fix: one Refresh per view plus an "Updated just now" timestamp from the snapshot time;
  move Handoffs under a shared view-level toolbar. (Effort S)
- Acceptance: Given the Goals tab, Then exactly one Refresh is present and a `role="status"`
  timestamp updates on refresh.

## Quick wins

- UX-02: demo tags on station plates and dock lines; backend already returns `demo`.
- UX-04: strip endpoint paths, raw ids and `r{n}` from operator copy.
- UX-05: single-owner error reporting; remove duplicate alerts.
- UX-06: one task board empty state with a primary action.
- UX-07: dirty guard in task details; preserve or confirm discard.
- UX-08: one shared confirm dialog replacing `window.confirm` and inline variants.
- UX-11: palette combobox semantics and focus return; expose the status reading.
- UX-13: timer placeholder, single note, list above form, absolute next-fire time.
- UX-14: Standup dirty state and confirmation for `Start cycle now`.
- UX-16: constrain and relabel the Android connect screen, mention the code step.
- UX-17: collapse zero-counts and show a Message action on agent cards.
- UX-18: dock Clear confirmation, pointer-aware hint, no self-link.

## Bigger changes

- UX-01: in-product "Connect an agent" flow with one-time credential reveal.
- UX-03: grouped navigation with overflow at narrow widths and one header pattern.
- UX-09: per-card review reason, date pickers, honest empty wording.
- UX-10: mobile chrome reduction and 44 px targets across shell controls.
- UX-12: whiteboard fit/zoom, keyboard access to note movement, save feedback.
- UX-15: type scale floor, global focus-visible fallback, touch-target audit.

## Do not change

- Neon-only Workfloor theme, room-by-zone layout, 12-module spawn/despawn FX contract with
  reduced-motion handling (`docs/dashboard-live-studio.md:191-193, 281-294`).
- Honesty rules: `PROGRESS UNKNOWN`, `Capture unmeasured`, heartbeat presence, self-report
  labels, `demo: true` data, unknown-is-not-offline, no invented ETA or token figures.
- Full-width project views from commit `d06a7c7`; no per-view max-width caps.
- Single-owner loopback trust, server-side authorization, revision and idempotency fencing.
- Typed confirmations and impact reviews in Privacy/Administration, and the one-time
  credential reveal rules in `CredentialManagement.tsx`.
- Shared chat primitives (`MentionComposer`, `ComposerAttach`, `SegmentList`, `ChatImage`,
  `ChatFileLink`, `ChatMedia`) and operator packet flight timing.
- Parked `AgentDetailsDrawer`, the removed Agents sidebar and removed Workfloor tab; keep
  Workfloor reachable from header button, palette and standalone route.
- No new state libraries, themes or paid services.

## Open questions

1. Should a fresh seeded session land on the Workfloor, and should the header Workfloor
   button open the shell-embedded view instead of navigating out of the shell?
2. May the dashboard issue agent credentials under the single-owner model, or must
   credential creation stay CLI/API-only for trust reasons?
3. Should the Example workspace mark itself demo at floor level and offer a "start with
   an empty workspace" shortcut?
4. Which of the 16 tabs are primary for one operator, and which belong in grouped menus?
5. Should timers show absolute local next-fire time and the anchor, given UTC anchors?
6. Should "Start cycle now" resetting the Standup period boundary require confirmation?
7. Should Android Agents cards carry a Message action, and does connect need a picker?

## Evidence index

- Brief and rules: `.hermes/reviews-work/author-ux.md`, `AGENTS.md`.
- Docs: `README.md`, `docs/dashboard-live-studio.md`, `docs/dashboard-administration.md`,
  `docs/taskboard-whiteboard-standup.md`, `docs/timers.md`, `docs/dashboard-search.md`,
  `docs/agent-conversations.md`, `docs/dashboard-feature-plan.md`, `CHANGELOG.md`.
- Shell: `dashboard/src/main.tsx`, `CommandPalette.tsx`, `AppNotice.tsx`,
  `ErrorBoundary.tsx`, `view-state.ts`, `PairPhone.tsx`, `useStudio.ts`, `style.css`.
- Views: `TimersView.tsx`, `StandupView.tsx`, `TaskBoardView.tsx`, `WhiteboardView.tsx`,
  `GoalBoardView.tsx`, `QuickCreate.tsx`, `AgentStudio.tsx`, `AgentStatusBar.tsx`,
  `ConflictControlConsole.tsx`, `ContextExplorer.tsx`, `OperationsDashboard.tsx`,
  `PrivacyAuditScreens.tsx`, `MemoryReview.tsx`, `GitSurface.tsx`, `Workfloor.tsx`,
  `WorkfloorChat.tsx`, `standalone-workfloor.tsx`, `FloorPanels.tsx`, `MentionComposer.tsx`,
  `workfloor-chat.ts`, `workfloor-model.ts`; styles `style.css`, `workfloor.css`,
  `whiteboard.css`, `taskboard.css`, `timers.css`, `standup.css`, `goal-board.css`,
  `workfloor-chat.css`, `agent-studio.css`.
- Specs skimmed: `ui-design.spec.ts`, `workspace-integration.spec.ts`, `timers.spec.ts`,
  `standup.spec.ts`, `workfloor.spec.ts` (under `dashboard/tests/`).
- Android: `android/README.md`, `ConnectScreen.kt`, `ChatTab.kt`, `AgentsTab.kt`,
  `AppShell.kt`, `DashboardWebView.kt`.
- Screenshots (vision): `docs/reviews/assets/shell-board-1440.png`,
  `shell-taskboard-1440.png`, `shell-timers-1440.png`, `shell-standup-1440.png`,
  `shell-goals-1440.png`, `workfloor-1440.png`, `shell-timers-390.png`,
  `shell-taskboard-390.png`; `docs/assets/workfloor-mobile.png`,
  `android-tablet-connect.png`, `android-tablet-chat.png`, `android-tablet-agents.png`.
- Read-only commands: `ls docs/reviews/`, `wc -l`, `grep` sweeps for `window.confirm`,
  `role="status"`, `demo`, `/v1/` copy, small fonts, `focus-visible`, `touch-action`,
  `git log --oneline -15`, `git show --stat d06a7c7`, `head -40 CHANGELOG.md`. No server
  was started and no Playwright suite was executed for this review.
