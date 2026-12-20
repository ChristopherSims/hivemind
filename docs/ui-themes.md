# Dashboard UI themes

The dashboard separates a **named UI theme** from a **color mode**.

| Concern | Attribute on `<html>` | Values | Stored key |
|---|---|---|---|
| Named theme | `data-ui-theme` | `bento` (default) | `hivemind.uiTheme` |
| Color mode | `data-theme` | `light` (default), `dark` | `hivemind.mode` |

`data-theme` stays on `<html>` because existing components and tests read it; the named
theme adds `data-ui-theme` beside it. Switching Light/Dark only changes `data-theme` and
the `color-scheme` property; it never changes `data-ui-theme`.

## Bento foundation

Bento is the locked default look: a warm cream ground (`--bento-ground`), paper tiles
(`--bento-tile`, `--bento-tile-strong`), ink text (`--bento-ink`), a teal action color
(`--bento-teal` / `--bento-teal-btn`) and an orange signal color (`--bento-orange`),
with dedicated composer, shadow, focus-ring and status tokens for light and dark. View
stylesheets consume the semantic tokens (`--bg`, `--surface`, `--raised`, `--text`,
`--muted`, `--border`, `--text-*`, `--radius-*`, `--shadow-*`, `--accent-*`,
`--success-*`, `--warning-*`, `--danger-*`, `--info-*`, `--agent-*`) and use
`var(--bento-*, <legacy token>)` only where a component needs a Bento-specific value
with an isolated-harness fallback. Shared primitives live in `dashboard/src/primitives.css`
(surface header, `.chip`, `.count-pill`) and the shell chrome reads the same tokens
through `dashboard/src/style.css`, `dashboard/src/app-header.css` and `dashboard/src/main-board.css`.
Raw palette hex values live in `tokens.css` (legacy/Workfloor) and `themes/bento.css`
(theme blocks and the Workfloor compatibility block). Shared component stylesheets use
tokens; remaining literal values are intentional media backgrounds, sticky-note pastels,
alpha masks or isolated-harness fallbacks.

## Files

- `dashboard/src/themes/index.ts` -- the `UI_THEMES` registry (`id`, `label`,
  `description`), `DEFAULT_THEME = "bento"`, `DEFAULT_MODE = "light"`, plus
  `themeById`, `applyTheme`, `readStoredThemeId`, `readStoredMode` and `persistTheme`.
  `applyTheme(themeId, mode)` writes `data-ui-theme`, `data-theme`, `color-scheme` and the
  `<meta name="theme-color">` value, and returns `{uiTheme, mode}`.
- `dashboard/src/themes/bento.css` -- the Bento token layer:
  - `:root[data-ui-theme="bento"]` (the `:root` selector outranks the legacy
    `:root[data-theme="light"]` block at equal import order) defines the Bento light
    primitives (`--bento-*`), the derived semantic helpers, and the legacy semantic mapping
    (`--bg`, `--surface`, `--text`, `--accent`, `--radius-*`, `--shadow-*`, ...).
  - `:root[data-ui-theme="bento"][data-theme="dark"]` redefines the same names for dark.
  - The final block restores the original dark legacy tokens on
    `.workfloor[data-wf-theme="neon"]` so the Workfloor is unchanged.
- `dashboard/src/tokens.css` -- the legacy default palette used by Workfloor and by the
  isolated component harnesses. It is not edited by the named-theme work.
- `dashboard/src/style.css` -- imports `tokens.css`, then `themes/bento.css`, then
  `primitives.css`. Import order matters: later imports win at equal specificity.
- `dashboard/index.html` -- sets the first-paint defaults `data-ui-theme="bento"`,
  `data-theme="light"` and `theme-color` `#ece6db`.

## Runtime contract

- On boot `main.tsx` reads `hivemind.uiTheme` and `hivemind.mode` from `localStorage` (best
  effort; storage may be denied) and falls back to the registry defaults.
- One effect calls `applyTheme(uiTheme, theme)` and `persistTheme(...)` so attributes,
  `color-scheme`, the meta theme color and storage stay in sync.
- Invalid stored values fall back to `bento` and `light` via `themeById` and
  `isThemeMode`.
- A visible `Bento` label (`data-testid="theme-name"`, accessible name `Theme: Bento`)
  sits with the Light/Dark theme control.
- The mode toggle buttons use the accessible names `Switch to light theme` and
  `Switch to dark theme`.

## Workfloor isolation rule

The Workfloor is Neon-only and out of scope for theme work. Bento overrides legacy
variables globally, so every legacy variable that the Bento blocks override must be
restored to its original dark value in the compatibility block:

```css
html[data-ui-theme="bento"] .workfloor[data-wf-theme="neon"] { ... }
```

When a theme overrides a legacy variable that the Workfloor reads (for example `--bg`,
`--text`, `--accent-*`, `--radius-*`, `--shadow-*`, `--grad-*`, `--glow-accent`,
`--hairline`), add the original `tokens.css` dark value to that block. Never edit
Workfloor files to fix a theme leak, and never restyle Workfloor from a theme file.
The standalone Workfloor page imports `tokens.css` directly and never loads
`themes/bento.css`.

## Adding another theme

1. Add an entry to `UI_THEMES` in `dashboard/src/themes/index.ts`:

   ```ts
   {id: "aurora", label: "Aurora", description: "Short description"}
   ```

   Keep `DEFAULT_THEME` and `DEFAULT_MODE` as they are unless the default is meant to
   change.
2. Create `dashboard/src/themes/<id>.css`. It must provide the same CSS contract as
   `bento.css`:
   - a light block `:root[data-ui-theme="<id>"]` and a dark block
     `:root[data-ui-theme="<id>"][data-theme="dark"]` (use `:root` rather than `html` so the
     block outranks the legacy `:root[data-theme="light"]` tokens at equal specificity);
   - every legacy semantic variable consumed by existing component stylesheets (`--bg`,
     `--surface`, `--raised`, `--text`, `--muted`, `--border`, `--border-strong`, the
     accent/success/warning/danger/info/direct/agent groups, `--focus`, `--overlay`,
     `--radius-*`, `--shadow-*`, `--glow-accent`, `--grad-accent`, `--grad-panel`);
   - AA (4.5:1) text contrast for text/bg, muted/surface, muted/raised, accent-ink on
     accent and accent-hover, accent-text on accent-surface, success/warning/danger/info
     on their surface tokens, and every agent color on surface, in both modes;
   - a `.workfloor[data-wf-theme="neon"]` compatibility block restoring every legacy
     variable the theme overrides.
3. Import it in `dashboard/src/style.css` after `tokens.css` (and after `bento.css` if
   order matters for equal-specificity selectors). Different `data-ui-theme` selectors do
   not collide, so order only matters for shared declarations.
4. Add a test (extend `dashboard/tests/theme-bento.spec.ts` or add
   `dashboard/tests/theme-<id>.spec.ts`) that checks the registry entry,
   `applyTheme("<id>", ...)`, the token contrast block, and Workfloor isolation while the
   theme is active.
5. Show the theme in the theme control when more than one theme exists (the control lists
   `UI_THEMES` and calls the theme setter; the mode toggle stays separate).

A new theme must not change the Workfloor. Run `dashboard/tests/theme-bento.spec.ts`,
`dashboard/tests/ui-design.spec.ts` and the Workfloor specs after adding one.
