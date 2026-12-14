import React, {useEffect, useState} from "react";
import {ExternalLink, Monitor, RefreshCw, Smartphone, Tablet, Plus, Trash2} from "lucide-react";
import {validatePreviewUrl} from "./preview-url";

type ViewportMode = "desktop" | "tablet" | "mobile";

type SavedApp = {
  id: string;
  label: string;
  url: string;
};

const QUICK_PORTS = [
  {label: "localhost:3000", url: "http://localhost:3000"},
  {label: "localhost:5173", url: "http://localhost:5173"},
  {label: "localhost:8000", url: "http://localhost:8000"},
  {label: "localhost:8080", url: "http://localhost:8080"},
];

const STORAGE_PREFIX = "hivemind.viewer.v1.";


function loadSavedApps(project: string): SavedApp[] {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${project}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is SavedApp =>
        Boolean(item && typeof item.id === "string" && typeof item.label === "string" && typeof item.url === "string"),
    );
  } catch {
    return [];
  }
}

function persistSavedApps(project: string, apps: SavedApp[]) {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${project}`, JSON.stringify(apps));
  } catch {
    /* ignore storage quota or privacy-mode errors */
  }
}

type Props = {
  project: string;
  onDisable?: () => void;
};

export function AppViewer({project, onDisable}: Props) {
  const [savedApps, setSavedApps] = useState<SavedApp[]>(() => loadSavedApps(project));
  const [activeUrl, setActiveUrl] = useState<string>(() => loadSavedApps(project)[0]?.url ?? "");
  const [urlInput, setUrlInput] = useState<string>(() => loadSavedApps(project)[0]?.url ?? "");
  const [labelInput, setLabelInput] = useState("");
  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  const [reloadNonce, setReloadNonce] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    const loaded = loadSavedApps(project);
    setSavedApps(loaded);
    const first = loaded[0]?.url ?? "";
    setActiveUrl(first);
    setUrlInput(first);
    setError("");
  }, [project]);

  function openUrl(raw: string) {
    const check = validatePreviewUrl(raw);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setError("");
    setUrlInput(check.url);
    setActiveUrl(check.url);
    setReloadNonce(n => n + 1);
  }

  function saveCurrentApp() {
    const check = validatePreviewUrl(urlInput);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setError("");
    const parsed = new URL(check.url);
    const label = labelInput.trim() || `${parsed.hostname}${parsed.port ? `:${parsed.port}` : ""}`;
    const existing = savedApps.find(a => a.url === check.url);
    const next = existing
      ? savedApps.map(a => (a.url === check.url ? {...a, label} : a))
      : [...savedApps, {id: `${Date.now()}`, label, url: check.url}];
    setSavedApps(next);
    persistSavedApps(project, next);
    setLabelInput("");
    setActiveUrl(check.url);
    setUrlInput(check.url);
  }

  function removeApp(id: string) {
    const next = savedApps.filter(a => a.id !== id);
    setSavedApps(next);
    persistSavedApps(project, next);
    if (activeUrl && !next.some(a => a.url === activeUrl)) {
      const fallback = next[0]?.url ?? "";
      setActiveUrl(fallback);
      setUrlInput(fallback);
    }
  }

  return (
    <section className="app-viewer" data-testid="app-viewer" aria-label="App viewer">
      <header className="app-viewer-header">
        <div>
          <p className="eyebrow">APP PREVIEW SANDBOX</p>
          <h1>App viewer</h1>
        </div>
        <div className="app-viewer-controls">
          <div className="trw-view-toggle" role="group" aria-label="Viewport size">
            <button type="button" className={viewport === "desktop" ? "active" : ""}
              aria-pressed={viewport === "desktop"} onClick={() => setViewport("desktop")}
              title="Desktop viewport (100%)">
              <Monitor className="ui-icon" aria-hidden="true"/> Desktop
            </button>
            <button type="button" className={viewport === "tablet" ? "active" : ""}
              aria-pressed={viewport === "tablet"} onClick={() => setViewport("tablet")}
              title="Tablet viewport (768px)">
              <Tablet className="ui-icon" aria-hidden="true"/> Tablet
            </button>
            <button type="button" className={viewport === "mobile" ? "active" : ""}
              aria-pressed={viewport === "mobile"} onClick={() => setViewport("mobile")}
              title="Mobile viewport (390px)">
              <Smartphone className="ui-icon" aria-hidden="true"/> Mobile
            </button>
          </div>
          {activeUrl && (
            <>
              <button type="button" className="outline-button" onClick={() => setReloadNonce(n => n + 1)}>
                <RefreshCw className="ui-icon" aria-hidden="true"/> Reload
              </button>
              <a className="outline-button app-viewer-ext" href={activeUrl} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="ui-icon" aria-hidden="true"/> Open tab
              </a>
            </>
          )}
          {onDisable && (
            <button type="button" className="outline-button" onClick={onDisable}>
              Hide viewer tab
            </button>
          )}
        </div>
      </header>

      <form className="app-viewer-bar" onSubmit={event => {
        event.preventDefault();
        openUrl(urlInput);
      }}>
        <input
          type="text"
          value={urlInput}
          onChange={e => setUrlInput(e.target.value)}
          placeholder="http://localhost:3000 or https://preview.example.com"
          aria-label="App preview URL"
          data-testid="app-viewer-url"
        />
        <button type="submit" className="primary">Load preview</button>
        <input
          type="text"
          className="app-viewer-label-input"
          value={labelInput}
          onChange={e => setLabelInput(e.target.value)}
          placeholder="Bookmark label (optional)"
          aria-label="Bookmark label"
        />
        <button type="button" className="outline-button" onClick={saveCurrentApp}>
          <Plus className="ui-icon" aria-hidden="true"/> Save target
        </button>
      </form>

      {error && <p className="error" role="alert" data-testid="app-viewer-error">{error}</p>}

      {savedApps.length > 0 && (
        <div className="app-viewer-saved" aria-label="Saved preview targets">
          {savedApps.map(app => (
            <span key={app.id} className={`app-viewer-chip ${activeUrl === app.url ? "active" : ""}`}>
              <button type="button" onClick={() => openUrl(app.url)}>{app.label}</button>
              <button type="button" aria-label={`Remove ${app.label}`} onClick={() => removeApp(app.id)}>
                <Trash2 className="ui-icon" aria-hidden="true"/>
              </button>
            </span>
          ))}
        </div>
      )}

      {activeUrl ? (
        <div className={`app-viewer-stage viewport-${viewport}`}>
          <iframe
            key={`${activeUrl}:${reloadNonce}`}
            src={activeUrl}
            title="Live application preview"
            data-testid="app-viewer-frame"
            className="app-viewer-frame"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
            referrerPolicy="no-referrer"
          />
        </div>
      ) : (
        <div className="app-viewer-empty">
          <h2>Preview any app being built in this project.</h2>
          <p className="muted">
            Point the viewer at a local dev server (<code>http://localhost:*</code>, <code>http://127.0.0.1:*</code>)
            or an <code>https://</code> preview URL. Previews run inside a sandboxed frame and never receive Hivemind credentials.
          </p>
          <div className="app-viewer-presets">
            {QUICK_PORTS.map(preset => (
              <button key={preset.url} type="button" className="outline-button" onClick={() => openUrl(preset.url)}>
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
