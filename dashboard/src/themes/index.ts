/* Named UI theme registry. A named theme is separate from the color mode: the theme id
   lands on <html data-ui-theme="..."> and the mode lands on <html data-theme="light|dark">.
   Adding a theme means adding one UiTheme entry, one themes/<id>.css file and a test. */

export type ThemeMode = "light" | "dark";

export type UiTheme = {
  id: string;
  label: string;
  description: string;
};

export const UI_THEMES: UiTheme[] = [
  {id: "bento", label: "Bento", description: "Warm cream, honey and teal soft surfaces"},
];

export const DEFAULT_THEME = "bento";
export const DEFAULT_MODE: ThemeMode = "light";

export const THEME_STORAGE_KEY = "hivemind.uiTheme";
export const MODE_STORAGE_KEY = "hivemind.mode";

/* Browser chrome color that matches each mode's Bento ground. */
export const THEME_COLOR: Record<ThemeMode, string> = {
  light: "#ece6db",
  dark: "#100f0e",
};

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark";
}

export function themeById(id: string): UiTheme {
  return UI_THEMES.find(theme => theme.id === id) ?? UI_THEMES[0];
}

/* Optional persistence. Storage can be denied (private mode, embedded webview), so every
   access is best-effort and falls back to the defaults. */
export function readStoredThemeId(): string {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return stored ? themeById(stored).id : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function readStoredMode(): ThemeMode {
  try {
    const stored = window.localStorage.getItem(MODE_STORAGE_KEY);
    return isThemeMode(stored) ? stored : DEFAULT_MODE;
  } catch {
    return DEFAULT_MODE;
  }
}

export function persistTheme(themeId: string, mode: ThemeMode) {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, themeById(themeId).id);
    window.localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    /* storage unavailable: the in-memory theme still applies for this page */
  }
}

export function applyTheme(themeId: string, mode: ThemeMode) {
  const theme = themeById(themeId);
  if (typeof document === "undefined") return {uiTheme: theme.id, mode};
  const root = document.documentElement;
  root.dataset.uiTheme = theme.id;
  root.dataset.theme = mode;
  root.style.colorScheme = mode;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", THEME_COLOR[mode]);
  return {uiTheme: theme.id, mode};
}
