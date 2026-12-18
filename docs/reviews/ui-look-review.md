# UI/look improvement review

Review of the visual system behind the Hivemind dashboard shell (16 tabs), the Workfloor (embedded and standalone Neon view), and the Android Compose client. Look only: visual hierarchy, colour and contrast, type, spacing, component vocabulary, density, brand, motion, and iconography. Interaction flows belong to the UX reviewer.

## Scope and method

Inspected on disk:

- Live app screenshots in `docs/reviews/assets/`: `shell-board-1440.png`, `shell-taskboard-1440.png`, `shell-timers-1440.png`, `shell-standup-1440.png`, `shell-goals-1440.png`, `workfloor-1440.png` (all 1440x900), `shell-timers-390.png`, `shell-taskboard-390.png` (390x844).
- Product assets: `docs/assets/android-tablet-connect.png`, `android-tablet-chat.png`, `android-tablet-agents.png` (2560x1600), `workfloor-neon.png` (1280x900), `workfloor-mobile.png` (390x844).
- All 34 stylesheets in `dashboard/src/*.css`, with close reading of `tokens.css`, `style.css`, and the Workfloor pair (`workfloor.css`, `workfloor-chat.css`), plus the 18 feature stylesheets named in the brief.
- Markup-level look: `dashboard/src/main.tsx` (shell header, tabs, board heading), `dashboard/src/Workfloor.tsx` (station and HUD markup), `BrandMark.tsx`, `WorkfloorPixelIcon.tsx`.
- Android: `android/README.md`, `HivemindTheme.kt`, `AppShell.kt`, `ConnectScreen.kt`, `AgentsTab.kt`, `ChatTab.kt`.
- Contract and conventions: `AGENTS.md`, `docs/dashboard-live-studio.md`, `.hermes/reviews-work/author-ui.md`, `dashboard/index.html`, `dashboard/workfloor.html`, `dashboard/package.json`.

Quantitative checks run on the stylesheets:

- Literal `font-size` declarations: 562 across `dashboard/src/*.css`, in 25 distinct px values from 6px to 42px plus 10 `rem` declarations (6 distinct values) in `task-run-workspace.css`. 116 are below 11px (6px x3, 7px x13, 8px x8, 8.5px x1, 9px x18, 10px x73).
- `tokens.css` defines only two type sizes: `--font-small: 12px` and `--font-body: 14px` (`dashboard/src/tokens.css:55-56`).
- Hard-coded hex colours outside `tokens.css`: 218 in `workfloor.css`, 150 in `workfloor-chat.css`, 25 in `whiteboard.css`, 18 in `style.css`, 14 in `privacy-audit.css`, plus small counts elsewhere (intentional for Neon and sticky notes; accidental for `privacy-audit.css`).
- Contrast ratios computed from the literal hex values with the WCAG 2.1 relative luminance formula (no pixel sampling was done).

Not verified: no dev server was started, no browser layout was measured, and the Android client was not rebuilt or run. Screenshot observations come from the committed images only. `sketches/` (local, git-ignored mockups) was not opened and no finding depends on it.

## Scorecard

| Criterion | Score | Justification and evidence |
| --- | --- | --- |
| Brand identity and first impression | 3 | Gold honeycomb mark, header honeycomb/beacon and wordmark are distinct and coherent (`BrandMark.tsx:13-35`, `style.css:49-70`); the Android connect screen drops the mark and uses flat cyan/amber bars (`android-tablet-connect.png`, `ConnectScreen.kt:48-96`). |
| Colour and contrast | 3 | Core tokens pass comfortably (muted on bg 8.10:1, text on bg 16.01:1, `tokens.css:7-41`); failures remain on Workfloor stamps/placeholder 3.88-3.90:1 (`workfloor-chat.css:203-209,553-556`), Privacy selected tab white on accent 2.32:1 and `#b0533f` on bg 3.61:1 (`privacy-audit.css:8,20`), whiteboard meta 2.91-3.12:1 (`whiteboard.css:59`). |
| Typography and rhythm | 2 | 562 literal sizes, 25 px values plus rem declarations, 116 below 11px; `--font-small`/`--font-body` barely used; feature CSS mixes px and rem (`task-run-workspace.css:4,20,32`). |
| Spacing and layout consistency | 3 | Shared 24px/32px view gutters (`timers.css:5`, `standup.css:4`, `taskboard.css:4`) hold across tabs and full width is preserved; page-title scale differs (`style.css:37` vs `standup.css:7`), and the 390px header consumes about 36% of the viewport before content (`shell-taskboard-390.png`). |
| Component vocabulary consistency | 2 | More than a dozen badge/count pill variants (`style.css:115`, `taskboard.css:31`, `standup.css:77`, `handoff-inbox.css:59`, `agent-studio.css:27`), duplicated metrics blocks (`style.css:213-217` vs `credential-management.css:17-29`), and off-system Privacy CSS (`privacy-audit.css`). |
| Data-heavy view legibility | 3 | Board cards, tables and lists stay readable at 1440; 13-agent Workfloor crowds nameplates to mid-word ellipsis and a clipped station row (`workfloor-1440.png`), and board posts use tall 26px-radius rows for one line (`style.css:133`). |
| Workfloor Neon integrity | 4 | One theme, zeroed radii, bundled pixel fonts, scoped palette, room neon strips and pixel sprites hold (`workfloor.css:148-243`, `Workfloor.tsx:259-296`); deductions for truncated labels, micro type, the unknown-progress bar and the clipped floor row. |
| Motion and iconography | 3 | Global and Workfloor reduced-motion coverage plus 12 one-shot FX modules are solid (`style.css:325-327`, `workfloor.css:823-829`); two icons are duplicated across tabs (`main.tsx:946,952,964,968`) and shell labels carry non-ASCII glyphs (`main.tsx:911`, `Workfloor.tsx:1324`). |

## Strengths

- Token architecture is real: one dark palette plus a complete light remap (`tokens.css:4-127`), semantic surface/border pairs per state, one spacing scale (`--space-1..6`), one radius family, one shadow family. Every feature stylesheet can move with the app when it consumes these names.
- The Neon Workfloor is visually distinct without leaking: palette and fonts are scoped under `.workfloor[data-wf-theme="neon"]`, and `--radius-panel/control/tile/pill` are remapped to `0px` (`workfloor.css:148-201`). The room neon strips, desk sprites and plate drop shadow read as one designed world.
- Brand mark is genuinely crafted: honeycomb cell with an H cut out, two outline neighbours, and a gradient id per instance (`BrandMark.tsx:1-35`). The 8-bit pixel honeycomb shortcut is a fitting second mark (`WorkfloorPixelIcon.tsx:1-32`).
- Empty states share one visual recipe: dashed `--border-strong`, tile radius, dot-grid background at 18px (`style.css:175-177`, `taskboard.css:100-104`, `goal-board.css:48-53`, `handoff-inbox.css:34-39`, `standup.css:121-125`, `timers.css:148-152`).
- Honest state labels are carried by text plus tone, not colour alone, and the Workfloor keeps `PROGRESS UNKNOWN`, `self-reported`, `UNBOUND/UNKNOWN` chips visible (`Workfloor.tsx:283-294`, `workfloor.css:530-548`).
- Reduced motion is handled globally (`style.css:325-327`) and inside the Workfloor (`workfloor.css:823-829`), and the presence pulse is wrapped in `prefers-reduced-motion: no-preference` (`agent-studio.css:55-58`).
- Fonts are bundled locally through `@fontsource` (`main.tsx:5`, `Workfloor.tsx:3-4`), so the Inter/VT323/Press Start 2P hierarchy does not depend on the network.
- Android shares the dark palette language (`HivemindTheme.kt:8-26`) and draws its own honeycomb tab icons in cyan and gold (`AppShell.kt:273-306`), which keeps the phone client recognisably Hivemind.

## Findings

Twenty findings, ordered Major first, then Minor, then Polish except UI-20. Severity levels: Blocker, Major, Minor, Polish. Effort: S (small, one file or a few rules), M (multi-file or layout), L (systemic).

### UI-01 Page titles change size and structure between tabs
- **Severity:** Major | **Effort:** M
- **Evidence:** `dashboard/src/style.css:37-38` (28px `h1`, 10px eyebrow) and `dashboard/src/main.tsx:1104-1105` for Main board; `dashboard/src/standup.css:7-8`, `timers.css:9-10`, `taskboard.css:7-8`, `whiteboard.css:7-8`, `goal-board.css:16-17` use 15px `h2`; `operations-dashboard.css:4`, `agent-studio.css:4`, `conflict-control-console.css:8-11` use 20px `h1`. Screenshots: `docs/reviews/assets/shell-board-1440.png`, `shell-timers-1440.png`, `shell-standup-1440.png`, `shell-taskboard-1440.png`, `shell-goals-1440.png`.
- **Problem:** The page title is the first orientation cue and it shifts between 15px, 20px and 28px with three different surrounding patterns (eyebrow + h1 + count pill vs icon + h2 + count vs bare h1 + sample line). Tabs read like different products, and the board is the only page allowed a 28px headline.
- **Fix:** Introduce one surface header primitive (for example `.surface-head` with `.surface-head h1 { font-size: 24px; line-height: 1.25; margin: 0; }` and optional `.eyebrow`) in `dashboard/src/style.css`, then have `standup.css`, `timers.css`, `taskboard.css`, `whiteboard.css`, `goal-board.css`, `operations-dashboard.css`, `agent-studio.css`, `conflict-control-console.css` and the matching TSX views use it. Keep the board at 28px only if the primitive carries a `--page-title` variable.
- **Acceptance:** At 1440x900 every tab renders its page title with the same font size, weight, icon position and top gutter; screenshots of all 16 tabs show one title hierarchy.

### UI-02 Type scale is ad hoc and ignores the two type tokens
- **Severity:** Major | **Effort:** L
- **Evidence:** `dashboard/src/tokens.css:55-56` defines only `--font-small: 12px` and `--font-body: 14px`; the stylesheets contain 562 literal `font-size` declarations: 25 px values from 6px to 42px plus 10 rem declarations (0.72-1.1rem in `task-run-workspace.css:4,20,32`). 116 occurrences are below 11px (73 at 10px, 18 at 9px), for example `thread-pane.css:33,65,93,111`, `agent-studio.css:88,128,177`, `style.css:38`.
- **Problem:** The app has no usable type scale: 10px and 11px carry most labels, 12px and 13px carry most body text, and 17-19px appear as one-off card titles. Neighboring panels disagree on text size, and sub-11px copy is hard to read at 1440, let alone with scaling.
- **Fix:** Add a type scale to `tokens.css` (`--text-2xs: 10px`, `--text-xs: 11px`, `--text-sm: 12px`, `--text-md: 13px`, `--text-base: 14px`, `--text-lg: 17px`, `--text-xl: 20px`, `--text-2xl: 24px`, `--text-3xl: 28px`) and an informative-text floor of 11px. Replace literal sizes in the feature stylesheets with these tokens, raising 9px/10px labels and metadata to 11px and keeping sub-11px only for decorative marks. Remove the `rem` values in `task-run-workspace.css:4,7,20,27,30,32,38,39,41,53` in the same pass.
- **Acceptance:** Literal `font-size` declarations drop by at least 80%, no informative text renders below 11px, and 1440/390 screenshots show three or fewer text sizes per view.

### UI-03 Workfloor labels and controls sit at 7-9px pixel type
- **Severity:** Major | **Effort:** M
- **Evidence:** `dashboard/src/workfloor-chat.css:624-629` (`.wfd-label` 7px), `:644-661` (`.wfd-chip` 7px), `:794-807` (`.wfd-send` 7px), `:203-209` (comms stamp 7px), `:394-431` (context menu 8px); `dashboard/src/workfloor.css:530-545` (runtime badge 8px), `:928-943` (HUD/dock buttons 9px pixel font), `:1031` (HUD title 8px at narrow widths). Screenshot: `docs/reviews/assets/workfloor-1440.png` (SEND, TO FLOOR, EXPAND, CLEAR, REPLY and the activity filter counts).
- **Problem:** Press Start 2P is a wide display face; at 7-9px its uppercase glyphs have very tight counters. Controls that carry real actions (SEND, CLEAR, REPLY, filter counts) become the least legible elements on the flagship screen, while station names are 15px Inter.
- **Fix:** Keep pixel type for signage and titles, not controls. In `workfloor.css:928-943` raise action keys to 10-11px pixel or 13-14px `--mono` (`:279` already uses 13px Inter for base buttons); in `workfloor-chat.css` set `.wfd-send`, `.wfd-label`, `.wfd-chip`, `.cd-line .fromto`, `.cd-clear` to at least 9px pixel with `letter-spacing: .02em` or move them to `--wf-ft` (VT323) at 15-16px, the comms line face. Raise the filter count `.hud .fbtn .n` at `workfloor.css:958` (11px pixel today; `:327` is already 16px mono) onto a readable size.
- **Acceptance:** At 1440x900 every actionable label in the HUD and dock is at least 9px pixel or 13px mono; a screenshot review shows SEND, REPLY, CLEAR, TO FLOOR and filter counts readable without zoom.

### UI-04 More than a dozen badge, chip and count variants
- **Severity:** Major | **Effort:** M
- **Evidence:** `style.css:115` (`.count`: 11px, 20px radius, surface + border), `style.css:131` (`.unread-badge`: 10px, success-surface, no border), `goal-board.css:20-22` (`.surface-count`: 10px, bg + border, 999px), `timers.css:12-14` (`.surface-count` again), `taskboard.css:31-33` (`.tb-count`: min-width 22px), `timers.css:126-128` (`.timer-badge`: 9px), `standup.css:77-79` (`.standup-badge`: 9px accent), `handoff-inbox.css:59-61` and `goal-board.css:70-72` (state pills), `agent-studio.css:27-29` (`.studio-badge`), `task-run-workspace.css:20-21` (`.trw-badge`, rem size, `rgba(127,127,127,0.4)` border), `board-unread.css:41-56` (`.board-unread-badge`), `privacy-audit.css:15-18` (`.pa-badge`), plus `workfloor.css:530-548` and `.wfd-chip`. Screenshots: `shell-board-1440.png` ("4 items" vs "SHARED BOARD"), `shell-timers-1440.png` (title count pill), `workfloor-1440.png`.
- **Problem:** Counts and states look different depending on which file they live in: bordered or filled, 9px or 11px, 4px or 8px radius. When a state chip and a count pill sit side by side (Goals, Handoffs, Timers) the reader must re-learn which small pill means what. `agent-studio.css:167-169` also gives the header fleet pill a 12px control radius and opaque surface while its neighbours use the pill recipe in `style.css:56`, breaking the header row (`shell-board-1440.png`).
- **Fix:** Define two primitives in `style.css`: `.chip` (11px, `--radius-pill`, `--surface`, `1px solid var(--border)`, `padding: 2px 8px`) with tone modifiers `.chip--ok`, `.chip--warn`, `.chip--danger`, `.chip--info`, `.chip--accent`, and `.count-pill` (10px tabular, `min-width: 20px`, same radius, `--bg` background). Map every selector above onto them and delete their local pill rules. For the header set `.agent-status-trigger` (`agent-studio.css:167-169`) to `border-radius: var(--radius-pill)` and `background: color-mix(in srgb, var(--raised) 30%, var(--surface))` to match `style.css:56`.
- **Acceptance:** All count and state chips across the 16 tabs and the Workfloor share one height, radius and padding; header controls share one pill shape at 1440 and 390.

### UI-05 Feature CSS drifts off the token system
- **Severity:** Major | **Effort:** M
- **Evidence:** `privacy-audit.css:5,8,12,19-20,26,30,42-44` uses nonexistent `--line` (fallback `#2c3242`), `--accent` (fallback `#4f7cff`), `#3fb27f`, `#b0533f`, `#fff`, 10px and 6px radii, and `min-width: 320px` inputs; the selected tab is white on `var(--accent)` `#8ea6ff` = 2.32:1 and `#b0533f` on `--bg` = 3.61:1. `credential-management.css:25,38,58,68,94,105` hard-codes 14px, 9px, 8px and 12px radii and duplicates the admin metric block with different values (26px/650 weight at `:29` vs 30px/600 at `style.css:216`). `context-explorer.css:32,47,63,100,113,145` uses 6px and 4px radii. `task-run-workspace.css:20-21` uses `rem` and `rgba(127,127,127,0.4)`. `conflict-control-console.css:103` uses `#0008` instead of `var(--overlay)`. `thread-pane.css:55,99` uses 12px and 8px radii.
- **Problem:** Privacy and audit, credentials, context explorer and the task workspace each look one step removed from the shell: sharper corners, different greys, and in Privacy a blue selected pill the rest of the app never uses. The soft-surface pass documented at `style.css:441-445` never reached these files.
- **Fix:** In `privacy-audit.css`: `var(--line, ...)` -> `var(--border)`; `.pa-tabs button.selected` -> `background: var(--accent-surface); color: var(--accent-text); box-shadow: inset 0 0 0 1px var(--accent-border)` (matching `style.css:103`); `.pa-badge.pa-ok` -> `var(--success)`/`var(--success-border)`; `.pa-off`, `.pa-danger` -> `var(--danger)`/`var(--danger-border)`; `.pa-panel input, .pa-panel select` -> `min-width: 0; border-radius: var(--radius-control); padding: 9px 12px;`. In `credential-management.css` use `var(--radius-tile)` for cards/metrics, `var(--radius-control)` for the notice, and reuse `.admin-metrics` instead of `.credential-metrics`. In `context-explorer.css` use `var(--radius-control)` for inputs and buttons and `var(--radius-pill)` for `.context-explorer-kind`; in `thread-pane.css` use `var(--radius-control)` for posts and the input; in `conflict-control-console.css` use `var(--overlay)`.
- **Acceptance:** `privacy-audit.css`, `credential-management.css`, `context-explorer.css`, `thread-pane.css`, `task-run-workspace.css` and `conflict-control-console.css` contain no raw hex colours and no literal `border-radius` values outside 50% and 999px; Privacy inputs match `.form-field` input height and radius; selected Privacy tab contrast is at least 4.5:1.

### UI-06 The unknown-progress bar reads as empty or as 38%
- **Severity:** Major | **Effort:** S
- **Evidence:** `dashboard/src/Workfloor.tsx:284-291` renders `<span class="sbar indet"><i /></span>` for indeterminate status; `workfloor.css:569-571` paints `.sbar` as a solid `#243558` track and `.indet i { width: 38%; animation: wf-plate-indet 2s linear infinite; }`. `workfloor.css:823-829` disables every animation under `prefers-reduced-motion`, freezing `.indet i` at a static 38% fill. `docs/dashboard-live-studio.md:274` promises a "striped indeterminate bar" and `PROGRESS UNKNOWN`. Screenshots: `docs/reviews/assets/workfloor-1440.png` (Cleo, Ada, Nexus), `docs/assets/workfloor-neon.png`.
- **Problem:** A still frame of the moving segment often shows an empty track next to `PROGRESS UNKNOWN`, which reads as zero; under reduced motion the same bar is a solid 38% fill, which reads as a real self-reported number with no label. Both contradict the rule that missing progress is never shown as a value, and the docs describe stripes the CSS never draws.
- **Fix:** In `workfloor.css:569-571` give `.sbar.indet` a full-width hatch (`background: repeating-linear-gradient(135deg, #2c476e 0 3px, #1b2a47 3px 6px); box-shadow: inset 0 0 0 1px #4a6590;`) and make `.indet i` a low-opacity full-width shimmer (`width: 100%; opacity: .35;`), not a partial fill. Under reduced motion keep the hatch with `opacity: .45` and show no animated segment.
- **Acceptance:** With and without `prefers-reduced-motion`, an indeterminate bar shows a full-width hatched track with no readable percentage, the `PROGRESS UNKNOWN` label sits beside it, and `docs/dashboard-live-studio.md:274` matches the rendered treatment.

### UI-07 Conflict console paints errors and warnings in accent blue
- **Severity:** Minor | **Effort:** S
- **Evidence:** `dashboard/src/conflict-control-console.css:18-24` (`.conflict-console-error` uses `background: var(--accent-surface); border: 1px solid var(--accent-border); color: var(--danger)`), `:66-68` (`.conflict-console-warning { color: var(--accent); }`), `:70-85` (buttons at 36px min-height vs `--control-height: 44px`). Compare the shell error recipe at `style.css:173` and `standup.css:12-14`.
- **Problem:** Every other surface signals an error with the red trio and a warning with amber; this console puts red text on a blue panel and uses blue for warnings, so an error block looks like an informational note until the text is read.
- **Fix:** In `conflict-control-console.css` set `.conflict-console-error` to `background: var(--danger-surface); border-color: var(--danger-border); color: var(--danger);`; set `.conflict-console-warning` to `color: var(--warning)` and any warning block to `--warning-surface`/`--warning-border`; set control `min-height: var(--control-height)`.
- **Acceptance:** Error and warning blocks use the same token pairs as `.caution` and `.standup-error`; a screenshot shows red error and amber warning with no blue containers.

### UI-08 The 13-agent Workfloor truncates nameplates and clips a station row
- **Severity:** Minor | **Effort:** M
- **Evidence:** `docs/reviews/assets/workfloor-1440.png` shows `RELEASE MANAG...` (Elin), `TECHNICAL WRI...` (Hana), `Unboun...` badges, and a station sprite clipped above the COMMS bar at lower left. Compare `docs/assets/workfloor-neon.png` (12 agents, 1280x900), where `RELEASE MANAGER`, `TECHNICAL WRITER` and full runtime badges read in full. Cause: `workfloor.css:473-475` applies `text-overflow: ellipsis` to `.role`, and `:533-537` applies it to the badge; `:526` reserves `margin-right: 29px` for the three-dot control; `:528` sets the role at 12px mono with `letter-spacing: -.4px`; `:530-545` caps the badge at 58% width and 8px type; `:833-844` switches to a 7-column `data-fit` map with `--seat: 121px` at `>= 1200px`, narrowing each bay once a 13th agent appears.
- **Problem:** The flagship floor degrades at the moment it becomes interesting: names stay readable, but role, runtime binding and a third row are cut, and the clipped sprite gives no cue that the floor scrolls further.
- **Fix:** Let the role wrap and move the runtime badge to its own line (`.plate-head .role-line { flex-wrap: wrap; }`, `.plate { height: auto; min-height: 65px; }` in `workfloor.css:509-548`), or shorten badge labels at `Workfloor.tsx:274-280` (for example `UNBND`/`BOUND`). Give `.wf-center` bottom padding `calc(var(--dock) + 10px)` in `workfloor.css:368-376`, or add a gradient shadow above `.wf-console-dock`, so continued scroll is visible.
- **Acceptance:** At 1440x900 with 13 agents every role label and runtime badge is readable in full (or uses a documented short form with a tooltip), and no sprite is cut mid-body above the dock at rest.

### UI-09 Workfloor comms stamps and input placeholder fail contrast
- **Severity:** Minor | **Effort:** S
- **Evidence:** `dashboard/src/workfloor-chat.css:203-209` sets the comms `.stamp` to `#5f7187` at 7px pixel type on the dock background (`#070c1a` / `#0b1327`); computed contrast is 3.90:1 (3.66:1 on `#0b142a`). `:553-556` sets the composer input placeholder to `#5f7187` on `#070d1c` = 3.88:1; `:210-216` reuses `#5f7187` for `.cd-empty`. Placeholder visible in `workfloor-1440.png` and `workfloor-mobile.png`; `workfloor.css:724` already uses the lighter `#94acca` (8.32:1) for the dock field placeholder.
- **Problem:** Small pixel text needs the highest contrast, yet timestamps and the placeholder are the faintest elements in the dock, and the two composers use different placeholder colours for the same job.
- **Fix:** In `workfloor-chat.css` replace `#5f7187` with `#93a8c4` (about 8:1 on `#070c1a`) for `.cd-line .stamp`, `.cd-empty`, `.wfd-label`-adjacent muted text and the composer `::placeholder`; keep stamps at 8px minimum. Put both composer placeholders on one token, for example `--wf-muted-strong: #a7b9cf` in `workfloor.css:148-163`.
- **Acceptance:** Comms timestamps, empty-feed text and all Workfloor placeholders measure at least 4.5:1 against their actual backgrounds; both composers use one placeholder colour.

### UI-10 Mobile shell header takes a third of the viewport and the tab strip slices labels
- **Severity:** Minor | **Effort:** M
- **Evidence:** `dashboard/src/tokens.css:61` defines `--header-height: 80px` and `dashboard/src/style.css:46` consumes it for the grid; `style.css:273-288` makes the header wrap on small screens into brand row, workspace row, action-pill row and icon row; `style.css:98-100` switches `.tabs` to `flex-wrap: nowrap; overflow-x: auto;` with no edge cue; `style.css:291` gives embedded Workfloor a special `height: 100dvh`. Screenshots: `docs/reviews/assets/shell-timers-390.png` (first heading starts around y=300 of 844; tab strip shows "Main board" then "Agent conversa..." cut at the right edge), `shell-taskboard-390.png` (same header stack and cut tab).
- **Problem:** The user reaches the page title at about 36% of the viewport height on a phone, and the row that should orient them (tabs) is clipped mid-word with no fade or scroll hint.
- **Fix:** At `max-width: 800px` collapse header actions into one overflow menu: keep brand, workspace select and one menu control in the first row, hide `+ Viewer`, command palette and theme behind it (`style.css:273-288`), and move the tab strip directly under the header so the title starts near y=180. On `.tabs` add `scroll-snap-type: x proximity` plus a right-edge fade (`mask-image: linear-gradient(90deg, #000 88%, transparent)`) that ends at the scroll limit, or restore wrapping.
- **Acceptance:** At 390x844 the page title is visible within the first 200px, no header control is clipped, a scrolled tab strip shows a fade cue or wraps, and there is no horizontal document overflow.

### UI-11 Duplicate tab icons blur the 16-tab strip
- **Severity:** Minor | **Effort:** S
- **Evidence:** `dashboard/src/main.tsx:946` (Context explorer: `Layers`) and `:964` (Tasks & runs: `Layers`); `:952` (Operations: `Activity`) and `:968` (Coordination: `Activity`). Visible in `docs/reviews/assets/shell-board-1440.png` (two pulse icons, two stack icons in the strip).
- **Problem:** With 16 icon-plus-label pills, repeated icons remove the quickest scan cue and make Operations and Coordination look like the same page.
- **Fix:** In `main.tsx` give `tasks` a distinct icon (for example `ListTree` or `SquareStack`) and `coordination` another (for example `GitMerge` or `Users`), keeping `Activity` for Operations only and `Layers` for Context explorer.
- **Acceptance:** The 16 default tabs render 16 different icons; a 1440 screenshot shows no repeated glyph in the tab strip.

### UI-12 Board post cards have one square corner and tall one-line rows
- **Severity:** Minor | **Effort:** S
- **Evidence:** `dashboard/src/style.css:133` sets `.message { border-radius: var(--radius-tile); border-top-left-radius: 10px; padding: 18px 20px; margin: 0 0 12px; }` while `tokens.css:53` defines `--radius-tile: 26px` and other cards use a uniform radius (`style.css:200`, `taskboard.css:39`, `goal-board.css:61`). Screenshot `docs/reviews/assets/shell-board-1440.png`: two one-line posts occupy about 276px of card height together and the first card's top-left corner is visibly tighter than its other corners.
- **Problem:** The asymmetric corner looks like a rendering fault rather than a speech tail, and appears only on `.message`, so it does not read as a system. Vertical padding plus 26px corners makes a two-word post as tall as a small paragraph, lowering board density.
- **Fix:** Either remove `border-top-left-radius: 10px` in `style.css:133` for a uniform tile radius, or apply a deliberate tail consistently to all message cards and replies (including `thread-pane.css:53-59`, which uses 12px). Reduce height with `.message { padding: 14px 18px; }` and `.body { margin: 8px 0 2px; }`.
- **Acceptance:** All board cards have four equal corners or a consistent tail; at 1440 a one-line post card is no taller than about 120px including the reply row.

### UI-13 Task board shows two competing empty states and slices columns on mobile
- **Severity:** Minor | **Effort:** S
- **Evidence:** `dashboard/src/taskboard.css:35-36` draws a dashed "No cards here yet." box inside every empty column; `taskboard.css:100-106` draws a second large dot-grid empty state below the columns. Screenshot `docs/reviews/assets/shell-taskboard-1440.png` shows both at once. On mobile, `taskboard.css:121` sets `grid-auto-columns: minmax(200px, 82vw)`, and `shell-taskboard-390.png` shows the "To do" column cut at the right edge with no scroll cue.
- **Problem:** Two empty messages say the same thing in different visual languages; the column boxes look like cards even though no cards exist, and on a phone the board reads as broken rather than horizontally scrollable.
- **Fix:** In `taskboard.css`, hide `.tb-empty` when column placeholders are visible, or reduce empty columns to a plain "No cards" caption without the dashed box when the whole board is empty; keep the board-level `.tb-empty` only for zero cards. On small screens add `scroll-snap-type: x mandatory` on `.tb-columns` and `scroll-snap-align: start` on `.tb-column` plus a right-edge fade, or stack columns vertically below 700px when there are no cards.
- **Acceptance:** With zero cards only one empty-state message appears; with cards present the board-level empty box is gone; at 390px a cut column has a scroll cue or columns stack.

### UI-14 Whiteboard sticky-note metadata is below 4.5:1 on every note colour
- **Severity:** Minor | **Effort:** S
- **Evidence:** `dashboard/src/whiteboard.css:31-36` defines six pastel note backgrounds (`#f6e7a8`, `#cfe2ff`, `#f6d2e2`, `#cdeccf`, `#dfd2f7`, `#f8d7b4`); `:59-60` sets `.wb-note-meta { font-size: 9px; color: #3a3f4b99; }`. Compositing the 60%-alpha ink over each note yields 2.91:1 (purple) to 3.12:1 (yellow), all below 4.5:1, at 9px. `:43-45` also uses a 10px select on the note.
- **Problem:** The tiny edited-time readout is nearly invisible on every note, and the pastel notes are the only light surfaces in the dark shell, so that metadata is the weakest text on the page.
- **Fix:** In `whiteboard.css:59-60` set `.wb-note-meta { font-size: 10px; color: #2f3440; }` (opaque, about 7:1 on all six pastels) and raise the note colour select (`:43-45`) to `font-size: 11px`. Optionally add `box-shadow: var(--shadow-card)` on `.wb-note-card` (`:24-27`) so notes sit on the dark board.
- **Acceptance:** `.wb-note-meta` computes at least 4.5:1 against all six note backgrounds and renders at 10px or larger.

### UI-15 Android connect screen breaks the brand and stacks two full-width bars
- **Severity:** Minor | **Effort:** M
- **Evidence:** `android/app/src/main/java/org/hivemind/workfloor/ui/ConnectScreen.kt:39-61` lays out a 24sp cyan monospace title, a message, then two `fillMaxWidth()` buttons: cyan `SCAN PAIRING QR CODE` (`:62-71`) and amber `CONNECT / HTTPS 8443` (`:83-96`), with 48dp top padding and no honeycomb mark. `HivemindTheme.kt:14-17` maps primary to cyan and secondary to amber. Screenshot `docs/assets/android-tablet-connect.png` (2560x1600): the two bars span nearly the whole logical width, roughly 60% of the screen below them is empty, and the title sits alone with no app mark.
- **Problem:** The first Android screen shares no visual anchor with the dashboard or Workfloor except dark navy and cyan; two equally loud full-bleed primary and secondary bars compete, and the button caption bakes in a fixed port.
- **Fix:** Wrap content in a centred `widthIn(max = 440.dp)` column/surface with `RoundedCornerShape(20.dp)` and `surfaceVariant`, draw the honeycomb mark above the title (reuse the hexagon path logic from `AppShell.kt:308-318` in a shared `HivemindMark` composable), make `SCAN PAIRING QR CODE` an `OutlinedButton` and keep amber only for `Connect`, and move the port into supporting text such as "Mobile HTTPS" instead of the button label.
- **Acceptance:** A tablet connect capture shows the honeycomb mark, a bounded card no wider than 440dp, one clear primary action, and no empty half-screen void.

### UI-16 Android tablet chat bubbles fill 78% of a very wide window
- **Severity:** Minor | **Effort:** S
- **Evidence:** `android/app/src/main/java/org/hivemind/workfloor/ui/ChatTab.kt:176-180` sets each message column to `fillMaxWidth(0.78f)` with a 12dp corner shape; the tablet rail is about 60dp wide (`AppShell.kt:226-239`). Screenshot `docs/assets/android-tablet-chat.png`: bubbles run from x=72 to x=1008 of 1280 on a 2560x1600 device, all left-aligned. In the same capture, `AgentsTab.kt:110-122` uses `GridCells.Adaptive(340.dp)`, so agent cards form 4 short columns and leave the lower half of the tablet empty (`docs/assets/android-tablet-agents.png`).
- **Problem:** Line length on a tablet is far past a comfortable reading measure, every message looks like a full-width card, and operator-versus-agent alignment has no rhythm; the Agents grid spreads sparse text across four columns and abandons half the canvas.
- **Fix:** In `ChatTab.kt` cap the bubble with `Modifier.widthIn(max = 620.dp).fillMaxWidth(0.78f)`, keep operator rows end-aligned and agent rows start-aligned. In `AgentsTab.kt` use `GridCells.Fixed(3)` at `maxWidth >= 840.dp` or `Adaptive(420.dp)` and give cards `heightIn(min = 230.dp)` so the grid uses the tablet height.
- **Acceptance:** A 2560x1600 tablet capture shows bubbles no wider than about 620dp with visible left/right alignment contrast, and an Agents grid of three columns whose cards fill more of the height.

### UI-17 Android top bar prints the raw server origin at 11sp
- **Severity:** Minor | **Effort:** S
- **Evidence:** `android/app/src/main/java/org/hivemind/workfloor/ui/AppShell.kt:198-205` renders `server.origin` as an 11sp `onSurfaceVariant` text action in the top bar; `:170-196` puts the project title in cyan 18sp as the only other top-bar content. Screenshots `docs/assets/android-tablet-chat.png` and `android-tablet-agents.png`: `https://10.0.2.2:8443` sits top-right on every tab.
- **Problem:** A raw URL in the top bar reads as debug output, competes with the project picker, truncates unpredictably with long hostnames, and is the only top-bar element with no tap target or explanation.
- **Fix:** Replace the origin `Text` with a compact status chip ("Live" dot plus short host label) at 12sp in a rounded `surfaceVariant` container, and move the full origin into a small overflow menu or the pairing details screen.
- **Acceptance:** Tablet top bar shows the project title and one status chip with no raw URL; the full origin is reachable from a menu or settings surface.

### UI-18 Demo rows have no visual marker on the dashboard Workfloor
- **Severity:** Minor | **Effort:** S
- **Evidence:** `dashboard/src/workfloor-chat.ts:7,38` carries a `demo?: boolean` field on feed items, but a search of `dashboard/src/*.css` and `*.tsx` finds no `demo` class or badge; in `docs/reviews/assets/workfloor-1440.png` seeded chatter is marked only by the seed text "Example:" and station names look identical to real agents. Android renders a DEMO tag (`ChatTab.kt:190-199`, visible in `android-tablet-chat.png`).
- **Problem:** The honesty rule says demo rows carry `demo: true`; the phone client communicates that and the desk client does not. On the flagship floor, seeded demo stations carry no demo chip (Pip's role text happens to say DEMO INTERN); comms lines rely on reading the message text.
- **Fix:** Add a `.wf-demo` chip in `workfloor-chat.css` (pixel 8px minimum, honey outline, `background: #2b2536; color: #fff3ab`) and render it on comms lines where `item.demo` is true in `Workfloor.tsx` / `WorkfloorChat.tsx`. For nameplates, carry `demo` through the Workfloor card model and show the same chip in the plate header; do not change authorization or data rules.
- **Acceptance:** Dashboard Workfloor comms lines and nameplates show a DEMO chip on demo rows and nothing on real rows, matching the Android chat tab.

### UI-19 Non-ASCII glyphs appear in shell and Workfloor UI labels
- **Severity:** Polish | **Effort:** S
- **Evidence:** `dashboard/src/main.tsx:911` uses the U+2318 command glyph plus "K" as the command-palette button label; `Workfloor.tsx:1324` ends the "OPEN STANDALONE" link with U+2197 (north-east arrow); `main.tsx` also uses U+00D7 for close buttons at `:974,982` and U+2026 for ellipses at `:856`. `AGENTS.md:166-167` asks for ASCII in UI labels and reserves the middot as the only typographic exception.
- **Problem:** Visible controls carry typographic glyphs the product rules exclude, which also render inconsistently across system fonts.
- **Fix:** Change the palette label to "Ctrl K" (or a small SVG keyboard glyph plus "K"), replace the standalone arrow with a 10px inline SVG arrow consistent with the Lucide 16px set, and use a Lucide `X` for close buttons; keep U+2026 only if documented as an exception.
- **Acceptance:** A non-ASCII scan of `main.tsx` and `Workfloor.tsx` shows only the allowed middot and test data; screenshots show no command or arrow glyphs.

### UI-20 Workfloor chat CSS and base CSS both style the dock with conflicting values
- **Severity:** Minor | **Effort:** M
- **Evidence:** `dashboard/src/workfloor.css:692` overrides `.cd-line` to `font: 14px/1.3 var(--mono)` while `workfloor-chat.css:137-148` sets 19px `--wf-ft`; `workfloor.css:960` sets `.fromto` to 9px pixel while `workfloor-chat.css:163-170` sets 8px; `workfloor.css:710-716` strips the padding, border and background `workfloor-chat.css:600-612` draws on `.wf-dock-composer`; the `+` button is 38px at `workfloor-chat.css:837-841` and 32px inside the bubble composer at `:852-855`; `.wf-reply` is 34px at `workfloor.css:273`, 29px at `:698`, and 44px at `:808-810`.
- **Problem:** Each value is decided twice in two files that both claim the same components, so rendered size depends on import order and later edits silently miss. Visually it leaves reply/clear buttons at 29px beside 44px touch targets and two `+` sizes.
- **Fix:** Move all dock and comms rules into `workfloor-chat.css`, leave `workfloor.css` with only the variables and `@container` overrides, and delete the duplicated `.cd-line`, `.fromto`, `.wf-dock-composer`, `.wf-reply` declarations from `workfloor.css:684-728,955-961`. Keep one reply height per breakpoint (29px desktop, 44px at `width < 530px`).
- **Acceptance:** `.cd-line`, `.fromto`, `.wf-dock-composer` and `.wf-reply` are each declared in one file; dock sizes at 1440 match intent and touch targets at 390 stay 44px.

## Quick wins

- **UI-06** -- Full-width hatched indeterminate track; removes a false "0%" and a false "38%" read in one CSS block.
- **UI-07** -- Swapping accent tokens for danger/warning tokens makes the conflict console speak the shell's error language.
- **UI-09** -- Lightening `#5f7187` stamps and placeholders fixes four contrast failures with one colour value.
- **UI-11** -- Unique icons for Tasks and Coordination remove the only repeated glyphs in the tab strip.
- **UI-12** -- Dropping the lone 10px corner or making the tail systematic ends a rendering-fault impression.
- **UI-13** -- Hiding the duplicate empty state and adding scroll-snap fixes the task board's double message and sliced columns.
- **UI-14** -- Darkening whiteboard note metadata and raising it to 10px clears 4.5:1 on all six pastels.
- **UI-16** -- Capping chat bubble width with `widthIn(max = 620.dp)` restores readable lines and alignment on tablets.
- **UI-17** -- Replacing the raw origin text with a status chip removes debug-looking chrome from every Android tab.
- **UI-18** -- Adding a DEMO chip for comms rows that already carry `demo: true` brings parity with the Android client.
- **UI-19** -- Swapping U+2318 and U+2197 for ASCII/SVG matches the repo's UI-label rule.

## Bigger changes

- **UI-01** -- One `.surface-head` primitive across 16 tabs; ends three title scales and unifies board, studio, operations and conflict pages.
- **UI-02** -- A real type scale in `tokens.css` and a sweep of 555 literals; highest leverage for readability and later feature stylesheets.
- **UI-03** -- Rework Workfloor action keys off 7-9px pixel type while keeping pixel signage; protects flagship legibility.
- **UI-04** -- Consolidating a dozen-plus badge/count variants into `.chip` and `.count-pill` makes state scanning uniform and fixes the header pill.
- **UI-05** -- Bringing five feature stylesheets onto the tokens (including Privacy colours and selected-tab contrast) removes the last "other app" surfaces.
- **UI-08** -- Redesigning the nameplate and floor padding for 13+ agents; needed before the full Example roster becomes the default floor.
- **UI-10** -- Collapsing the 390px header into a menu row and adding tab-strip scroll cues recovers a third of the phone viewport.
- **UI-15** -- Rebuilding the Android connect screen around the honeycomb mark and a bounded card; the first impression should match the product.
- **UI-20** -- One owner for Workfloor dock CSS prevents size drift and settles phone/desktop touch targets.

## Do not change

- Neon as the only Workfloor theme, the scoped palette and zeroed radii (`workfloor.css:148-201`), the pixel sprites, room strips and desk gear.
- The gold honeycomb brand mark, header honeycomb and beacon backdrop, and the warm right-edge header light (`BrandMark.tsx:13-35`, `style.css:49-70`).
- The soft dark palette and its semantic surface/border/tone triplets in `tokens.css`; the contrast failures above are specific literals, not the token pairs.
- Full-width project views and the 24px/32px view gutters (commit d06a7c7); do not add per-view max-width caps.
- Honest state vocabulary: `PROGRESS UNKNOWN`, `self-reported`, `capture unmeasured`, `demo: true`, `UNBOUND/UNKNOWN`, and text-plus-tone labelling. Fixes must strengthen these, never render an unmeasured number or green tone.
- Empty-state dot-grid recipe, the `--radius-tile` panel family, and the shadow tokens.
- Reduced-motion handling in `style.css:325-327` and `workfloor.css:823-829`, the 12 spawn/despawn FX modules, and operator packet flight at 600ms.
- The standalone Workfloor having no shell chrome, and the shell header keeping its Workfloor shortcut as the entry point.
- Android's Material 3 dark scheme base and honeycomb tab icons; the asks above are layout and surface refinements, not a new visual language.

## Open questions

1. Is the 7-9px Press Start 2P scale in the Workfloor dock an approved part of the Neon visual contract, or may action labels move to VT323/13px mono?
2. `docs/dashboard-live-studio.md:274` describes a "striped indeterminate bar"; was that the intended look, making UI-06 a bug fix rather than a redesign?
3. Does the studio projection expose `demo` for agents, or only for chat feed items? If only chat, should station nameplates stay unmarked until the projection carries it?
4. Is the 8.5px header caption "Memory & coordination" intentional, or a leftover from fitting the 1440 header? It sits below the readable floor I would propose.
5. Is `privacy-audit.css` still a separate embeddable screen, or may it be restyled with the shell tokens?
6. Should the Android top bar keep the server origin visible for trust or pairing reasons, or is a menu or status chip acceptable?
7. For UI-10, is an overflow menu acceptable on phones, or must Workfloor, Viewer, Pair phone, palette and theme stay one tap away at all widths?
8. Were the 1440 screenshots captured with the Example workspace at 13 agents, and is that the intended steady state (seed plus ephemeral visitor), so UI-08 should target 13 rather than 12?

## Evidence index

Screenshots inspected (all committed):

- `docs/reviews/assets/shell-board-1440.png` -- shell header, 2-row tab strip, board heading, post cards, unread toolbar, composer.
- `docs/reviews/assets/shell-taskboard-1440.png` -- page header at 15px, five columns, double empty state.
- `docs/reviews/assets/shell-timers-1440.png` -- form density, title scale, count chip.
- `docs/reviews/assets/shell-standup-1440.png` -- schedule row, history pills, brief card.
- `docs/reviews/assets/shell-goals-1440.png` -- Goals card plus Handoffs card, nested empty states, filter chips.
- `docs/reviews/assets/workfloor-1440.png` -- 13-agent floor, truncated roles/badges, clipped station above dock, HUD filter row, activity panel, comms dock.
- `docs/reviews/assets/shell-timers-390.png`, `shell-taskboard-390.png` -- four-row mobile header, clipped tab strip, stacked form, sliced board column.
- `docs/assets/android-tablet-connect.png` -- unbranded connect screen, two full-width bars, large empty area.
- `docs/assets/android-tablet-chat.png` -- 78% wide bubbles, raw origin in top bar, DEMO tag.
- `docs/assets/android-tablet-agents.png` -- four-column card grid, muted repeated metadata, unused lower half.
- `docs/assets/workfloor-neon.png` -- 12-agent 1280x900 baseline with full role names.
- `docs/assets/workfloor-mobile.png` -- 390px floor, two-column stations, comms dock truncation.

Source files opened (cited or read in full):

- Design system and shell: `dashboard/src/tokens.css`, `style.css`, `main.tsx`, `BrandMark.tsx`, `WorkfloorPixelIcon.tsx`, `board-unread.css`, `standalone-workfloor.css`, `dashboard/index.html`, `dashboard/workfloor.html`, `dashboard/package.json`.
- Feature stylesheets: `standup.css`, `timers.css`, `taskboard.css`, `whiteboard.css`, `goal-board.css`, `privacy-audit.css`, `git-surface.css`, `task-run-workspace.css`, `conflict-control-console.css`, `operations-dashboard.css`, `context-explorer.css`, `agent-studio.css`, `chat-images.css`, `composer-attach.css`, `mention-composer.css`, `thread-pane.css`, `handoff-inbox.css`, `credential-management.css`.
- Workfloor: `dashboard/src/workfloor.css`, `workfloor-chat.css`, `Workfloor.tsx` (station, HUD, dock markup regions).
- Android: `android/README.md`, `android/app/src/main/java/org/hivemind/workfloor/ui/HivemindTheme.kt`, `AppShell.kt`, `ConnectScreen.kt`, `AgentsTab.kt`, `ChatTab.kt`.
- Contracts and task inputs: `AGENTS.md`, `docs/dashboard-live-studio.md`, `.hermes/reviews-work/author-ui.md`.

Expected paths that did not exist: none. All brief-listed screenshots, stylesheets, components and Android files were present. At inspection time `docs/reviews/` contained only `assets/`; `sketches/` exists locally but is git-ignored and was not used as evidence.
