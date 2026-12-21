/**
 * Live agent studio: a queue / inbox-triage view of the fleet.
 *
 * Structure: an attention-ordered agent queue on the left (J/K triage, local
 * read marks), the focused agent dossier plus studio feeds in the center, and a
 * docked operator preview drawer on the right.
 *
 * Evidence discipline (inherited from `agent-studio.ts` and the server):
 * - presence is heartbeat recency, not attestation;
 * - summaries/tool details are agent self-reports and stay attributed;
 * - the preview URL is typed by the operator, validated here, kept in this
 *   browser only, and loaded in a sandboxed frame on an explicit click;
 * - unmeasured values render "unknown" rather than a healthy default;
 * - read marks are local to this browser only and are labelled as local/demo.
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {ChatImage} from "./ChatImage";
import {AlertTriangle, ArrowUpRight, Clapperboard, ExternalLink, RefreshCw, ScanEye,
  Trash2, X} from "lucide-react";
import {AgentAvatar} from "./ui";
import {agentAppearance} from "./AgentIdentity";
import {CaptureTag} from "./AgentLiveStrip";
import {AgentScreenshots} from "./AgentScreenshots";
import {StudioFiles} from "./StudioFiles";
import {useStudio} from "./useStudio";
import {screenUrl, useAgentScreens} from "./screens";
import {AgentFrame, useAgentFrame} from "./AgentFrame";
import {ComputerUseIcon} from "./ComputerUseIcon";
import {validatePreviewUrl} from "./preview-url";
import {
  activityLine, ageLabel, agentTakeaway, attributionNote, capturePanel, editKey, filterAgents,
  filterEdits, isObserverRole, needsAttention, orderQueue, presenceLabel, progressLabel,
  progressPct, queueMark, statusLabel, unassigned, EDIT_FILTER_LABELS,
  type EditFilter, type StudioAgent, type StudioAssignment, type StudioFilter, type StudioSnapshot,
} from "./agent-studio";
import "./agent-studio.css";
import "./primitives.css";

export type AgentStudioProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
  onOpenAgent?: (id: string) => void;
  onOpenRun?: (runId: string) => void;
  /** Agent opened from the roster/tab live strip; highlighted, never hidden by filters. */
  focusAgent?: string | null;
};

const PRESET_FILTERS: {id: StudioFilter; label: string}[] = [
  {id: "all", label: "All agents"},
  {id: "live", label: "Live runs"},
  {id: "attention", label: "Needs attention"},
];

const PREVIEW_PREFIX = "hivemind.studio.preview.v1.";
const READ_PREFIX = "hivemind.studio.read.v1.";

function previewKey(project: string, agentId: string): string {
  return `${PREVIEW_PREFIX}${project}.${agentId}`;
}

function loadPreview(project: string, agentId: string): string {
  try {
    const raw = window.localStorage.getItem(previewKey(project, agentId)) ?? "";
    if (!raw) return "";
    const check = validatePreviewUrl(raw);
    return check.ok ? check.url : "";
  } catch { return ""; }
}

function persistPreview(project: string, agentId: string, url: string) {
  try {
    if (url) window.localStorage.setItem(previewKey(project, agentId), url);
    else window.localStorage.removeItem(previewKey(project, agentId));
  } catch { /* storage may be unavailable; the session copy still works */ }
}

/** Local read marks: per project, this browser only, never sent to the server. */
function loadReadMarks(project: string): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(`${READ_PREFIX}${project}`);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const marks: Record<string, boolean> = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === true) marks[id] = true;
    }
    return marks;
  } catch { return {}; }
}

function persistReadMarks(project: string, marks: Record<string, boolean>) {
  try {
    const ids = Object.keys(marks).filter(id => marks[id]);
    if (ids.length === 0) window.localStorage.removeItem(`${READ_PREFIX}${project}`);
    else window.localStorage.setItem(`${READ_PREFIX}${project}`, JSON.stringify(Object.fromEntries(ids.map(id => [id, true]))));
  } catch { /* storage may be unavailable; the session copy still works */ }
}

function presenceTone(agent: Pick<StudioAgent, "presence">): string {
  return agent.presence === "online" ? "ok"
    : agent.presence === "stale" ? "alert"
    : agent.presence === "offline" ? "alert" : "unknown";
}

function agentSelectorName(agents: StudioAgent[], id: string): string {
  return agents.find(agent => agent.id === id)?.display_name ?? id;
}

function TaskProgress({progress}: {progress: number | null | undefined}) {
  if (typeof progress !== "number") {
    return <span className="sub">Progress unknown</span>;
  }
  return <div className="sq-progress" role="img" aria-label={progressLabel(progress)}>
    <span className="sq-meter" aria-hidden="true"><i style={{width: progressPct(progress)}}/></span>
    <b>{progressLabel(progress)}</b>
  </div>;
}

function AssignmentRow({task, agentName, onOpenAgent}: {
  task: StudioAssignment; agentName: (id: string | null) => string; onOpenAgent?: (id: string) => void;
}) {
  const unknown = typeof task.progress !== "number";
  return <li className="sq-assign-row" data-testid="studio-assignment" data-task={task.task_id}>
    <div className="sq-assign-top">
      <span className="sq-assign-title">{task.title}</span>
      <span className={`sq-tag${task.status === "running" ? " ok" : ""}`} data-status={task.status}>{task.status}</span>
    </div>
    <div className="sq-assign-meta">
      <span className="holder">{task.agent_id
        ? (onOpenAgent
          ? <button type="button" className="sq-link" onClick={() => onOpenAgent(task.agent_id!)}>
            {agentName(task.agent_id)}</button>
          : agentName(task.agent_id))
        : "Unassigned"}</span>
      <span className={unknown ? "unknown" : ""}>{progressLabel(task.progress)}</span>
    </div>
    {task.summary && <p className="sq-assign-sum">{task.summary}</p>}
  </li>;
}

/**
 * Operator-configured preview drawer. The URL is never sent to the server,
 * never echoed as evidence, and loads only after an explicit click.
 */
function AgentPreviewDrawer({project, agents, selectedId, onSelectAgent, onConfigured, onClose}: {
  project: string;
  agents: StudioAgent[];
  selectedId: string | null;
  onSelectAgent: (id: string) => void;
  onConfigured: (agentId: string, configured: boolean) => void;
  onClose: () => void;
}) {
  const initialId = selectedId && agents.some(agent => agent.id === selectedId)
    ? selectedId : (agents[0]?.id ?? "");
  const [agentId, setAgentId] = useState(initialId);
  const [url, setUrl] = useState(() => initialId ? loadPreview(project, initialId) : "");
  const [input, setInput] = useState(url);
  const [loaded, setLoaded] = useState("");
  const [nonce, setNonce] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    if (selectedId && agents.some(agent => agent.id === selectedId)) setAgentId(selectedId);
  }, [selectedId, agents]);

  useEffect(() => {
    const stored = agentId ? loadPreview(project, agentId) : "";
    setUrl(stored);
    setInput(stored);
    setLoaded("");
    setError("");
  }, [project, agentId]);

  useEffect(() => {
    if (agentId) onConfigured(agentId, Boolean(url));
  }, [agentId, url, onConfigured]);

  const save = useCallback((raw: string) => {
    if (!agentId) return;
    const check = validatePreviewUrl(raw);
    if (!check.ok) { setError(check.error); return; }
    setError("");
    setUrl(check.url);
    setInput(check.url);
    persistPreview(project, agentId, check.url);
  }, [project, agentId]);

  const clear = useCallback(() => {
    if (!agentId) return;
    persistPreview(project, agentId, "");
    setUrl("");
    setInput("");
    setLoaded("");
    setError("");
  }, [project, agentId]);

  return <aside className="sq-drawer" id="sq-preview-drawer" data-testid="studio-preview"
    aria-labelledby="sq-drawer-title">
    <div className="sq-dr-head">
      <div className="sq-dr-titles">
        <h2 id="sq-drawer-title"><Clapperboard className="ui-icon" aria-hidden="true"/>Preview canvas</h2>
        <span className="studio-badge chip chip--warn" data-tone="operator">{"Operator-configured · untrusted app output"}</span>
      </div>
      <button type="button" className="sq-dr-close" aria-label="Close preview drawer" onClick={onClose}>
        <X className="ui-icon" aria-hidden="true"/>
      </button>
    </div>
    <div className="sq-dr-body">
      <div className="sq-field">
        <label htmlFor="sq-preview-agent">Agent</label>
        <select id="sq-preview-agent" value={agentId} onChange={event => {
          const next = event.target.value;
          setAgentId(next);
          onSelectAgent(next);
          setError("");
          setLoaded("");
        }}>
          {agents.map(agent => <option key={agent.id} value={agent.id}>
            {agent.display_name ?? agent.id}</option>)}
        </select>
      </div>
      <div className="sq-field">
        <label htmlFor="sq-preview-url">Preview URL</label>
        <input id="sq-preview-url" type="text" value={input}
          className={error ? "invalid" : ""}
          onChange={event => { setInput(event.target.value); if (error) setError(""); }}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); save(input); } }}
          placeholder="http://localhost:3000" aria-label="Agent preview URL"
          autoComplete="off" spellCheck={false}/>
      </div>
      <div className="sq-dr-btns">
        <button type="button" className="sq-btn primary" onClick={() => save(input)}>Attach URL</button>
        <button type="button" className="sq-btn" disabled={!url} onClick={() => {
          if (!url) return;
          setLoaded(url); setNonce(n => n + 1); setError("");
        }}>Load preview</button>
        <button type="button" className="sq-btn" disabled={!url} onClick={clear}>
          <Trash2 className="ui-icon" aria-hidden="true"/>Forget</button>
      </div>
      {error && <p className="error sq-preview-error" role="alert" data-testid="studio-preview-error">{error}</p>}
      <div className={`sq-stage${loaded ? " is-loaded" : ""}`}>
        <div className="sq-stage-bar">
          {url
            ? <span className={`sq-tag${loaded ? " ok" : ""}`}>{loaded ? "Loaded state (local)" : "Configured, not loaded"}</span>
            : <span className="sq-tag unknown">No preview attached</span>}
          {url && <code className="sq-stage-url">{url}</code>}
        </div>
        <p className="sq-stage-note">{url
          ? "Preview configured. Load it explicitly -- it stays a sandboxed, unauthenticated frame."
          : "No preview attached. Paste the loopback dev-server URL the agent is building (for example http://localhost:5173)."}</p>
        {loaded && <div className="studio-preview-stage">
          <iframe key={`${loaded}:${nonce}`} src={loaded}
            title={`Preview for ${agentSelectorName(agents, agentId)}`}
            data-testid="studio-preview-frame"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
            referrerPolicy="no-referrer"/>
        </div>}
      </div>
      {loaded && <div className="sq-dr-btns">
        <a className="sq-btn" href={loaded} target="_blank" rel="noopener noreferrer">
          <ExternalLink className="ui-icon" aria-hidden="true"/>Open tab</a>
      </div>}
      <p className="sq-dr-note">Validated to http://localhost, http://127.0.0.1, http://[::1], or https://.
        Stored only in this browser for this project and agent. The frame receives no Hivemind
        credentials and is not evidence of what the agent did.</p>
    </div>
  </aside>;
}

export function AgentStudio({project, role, refreshVersion = 0, permissionKey = "",
  onError, onOpenAgent, onOpenRun, focusAgent = null}: AgentStudioProps) {
  const {snapshot, loading, error, refresh} = useStudio({
    project, refreshVersion, permissionKey: JSON.stringify([role, permissionKey]), onError});
  const {screens: liveScreens} = useAgentScreens(project, 2000);
  const [filter, setFilter] = useState<StudioFilter>("all");
  const [editFilter, setEditFilter] = useState<EditFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [readMarks, setReadMarks] = useState<Record<string, boolean>>({});
  const readRef = useRef<Record<string, boolean>>({});
  readRef.current = readMarks;
  const [previewConfigured, setPreviewConfigured] = useState<Record<string, boolean>>({});
  const toggleRef = useRef<HTMLButtonElement>(null);
  const dossierRef = useRef<HTMLElement>(null);
  const observer = isObserverRole(role);

  const allAgents = useMemo<StudioAgent[]>(() => snapshot?.agents ?? [], [snapshot]);
  const agentName = useCallback((id: string | null) =>
    (id && allAgents.find(agent => agent.id === id)?.display_name) || id || "Unassigned",
  [allAgents]);

  const focused = useMemo(
    () => focusAgent ? allAgents.find(agent => agent.id === focusAgent) : undefined,
    [allAgents, focusAgent]);
  const matched = useMemo(() => orderQueue(filterAgents(allAgents, filter)), [allAgents, filter]);
  // A focused agent stays visible even when the active filter excludes it: the
  // operator asked for that agent, not for a feed slice.
  const agents = useMemo(
    () => focused && !matched.some(agent => agent.id === focused.id) ? [focused, ...matched] : matched,
    [focused, matched]);
  const selected = useMemo(
    () => (selectedId ? agents.find(agent => agent.id === selectedId) : undefined) ?? agents[0] ?? null,
    [agents, selectedId]);
  const selectedScreen = useMemo(
    () => (selected ? liveScreens.get(selected.id) ?? null : null), [selected, liveScreens]);
  const selectedFrame = useAgentFrame(selectedScreen, selected?.id ?? "");
  const selectedScreenNote = selectedFrame.state === "loaded" && selectedScreen
    ? `Runtime-provided frame · ${ageLabel(selectedScreen.updated_at)} · not evidence`
    : selectedFrame.state === "failed"
      ? "Runtime-provided frame · unavailable · not evidence"
      : "Runtime-provided frame · none yet · not evidence";

  const edits = useMemo(() => filterEdits(snapshot?.recent_edits ?? [], editFilter), [snapshot, editFilter]);
  const open = useMemo(() => unassigned(snapshot?.assignments ?? []), [snapshot]);

  useEffect(() => {
    const loaded = loadReadMarks(project);
    readRef.current = loaded;
    setReadMarks(loaded);
  }, [project]);
  useEffect(() => { if (focusAgent) setSelectedId(focusAgent); }, [focusAgent]);
  useEffect(() => {
    if (agents.length === 0) { if (selectedId !== null) setSelectedId(null); return; }
    if (!selectedId || !agents.some(agent => agent.id === selectedId)) {
      setSelectedId(focusAgent && agents.some(agent => agent.id === focusAgent) ? focusAgent : agents[0].id);
    }
  }, [agents, selectedId, focusAgent]);

  const applyReadMark = useCallback((id: string, value: boolean) => {
    const next = {...readRef.current};
    if (value) next[id] = true; else delete next[id];
    readRef.current = next;
    setReadMarks(next);
    persistReadMarks(project, next);
  }, [project]);

  const chooseAgent = useCallback((id: string) => {
    setSelectedId(id);
    applyReadMark(id, true);
  }, [applyReadMark]);

  const toggleRead = useCallback((id: string) => {
    applyReadMark(id, !readRef.current[id]);
  }, [applyReadMark]);

  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    requestAnimationFrame(() => toggleRef.current?.focus());
  }, []);

  const toggleDrawer = useCallback(() => {
    setDrawerOpen(prev => {
      if (prev) requestAnimationFrame(() => toggleRef.current?.focus());
      return !prev;
    });
  }, []);

  const moveSelection = useCallback((direction: number) => {
    if (agents.length === 0) return;
    const current = selectedId ? agents.findIndex(agent => agent.id === selectedId) : -1;
    const index = current < 0 ? 0 : (current + direction + agents.length) % agents.length;
    chooseAgent(agents[index].id);
  }, [agents, selectedId, chooseAgent]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = (target?.tagName ?? "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select"
        || Boolean(target?.isContentEditable);
      // Never steal keys from an open dialog/panel (status sheet, command palette,
      // confirm dialogs); Escape there belongs to that surface.
      if (target?.closest?.('[role="dialog"]') || document.querySelector('[role="dialog"]')) return;
      if (event.key === "Escape") {
        if (drawerOpen) { event.preventDefault(); closeDrawer(); }
        return;
      }
      if (event.defaultPrevented || typing || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "j" || key === "k") {
        if (agents.length === 0) return;
        event.preventDefault();
        moveSelection(key === "j" ? 1 : -1);
      } else if (key === "enter") {
        if (target?.closest?.("button, a, input, textarea, select")) return;
        if (!selected) return;
        event.preventDefault();
        applyReadMark(selected.id, true);
        dossierRef.current?.focus();
      } else if (key === "m") {
        if (!selected) return;
        event.preventDefault();
        toggleRead(selected.id);
      } else if (key === "p") {
        event.preventDefault();
        toggleDrawer();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [agents, selected, selectedId, drawerOpen, moveSelection, chooseAgent, applyReadMark,
    toggleRead, closeDrawer, toggleDrawer]);

  const notifyConfigured = useCallback((agentId: string, configured: boolean) => {
    setPreviewConfigured(prev => prev[agentId] === configured ? prev : {...prev, [agentId]: configured});
  }, []);

  const selectedRead = selected ? Boolean(readMarks[selected.id]) : false;
  const queuePosition = selected
    ? (() => {
        const index = agents.findIndex(agent => agent.id === selected.id);
        return index >= 0 ? `Queue ${index + 1} of ${agents.length}` : "Not in this filter";
      })()
    : "";
  const queueCountLabel = snapshot
    ? `${agents.length} of ${allAgents.length} in queue`
    : loading ? "Sampling..." : "0 of 0 in queue";

  return <div className="studio studio-ui" data-testid="agent-studio" data-project={project} data-role={role}
    data-observer={observer ? "true" : "false"}
    data-drawer={snapshot && allAgents.length > 0 && drawerOpen ? "open" : "closed"}>
    <section className="sq-queue" aria-labelledby="sq-queue-title">
      <div className="sq-q-head">
        <div className="sq-q-title-row">
          <h2 id="sq-queue-title"><span className="sq-eyebrow-mark" aria-hidden="true"/>Fleet</h2>
          <span className="sq-q-count" data-testid="studio-queue-count" aria-live="polite">{queueCountLabel}</span>
        </div>
        <div className="sq-filters" role="group" aria-label="Filter agents">
          {PRESET_FILTERS.map(option => {
            const count = option.id === "all" ? allAgents.length : filterAgents(allAgents, option.id).length;
            return <button key={option.id} type="button" className="sq-filter-btn"
              data-fleet={option.id} aria-pressed={filter === option.id}
              onClick={() => setFilter(option.id)}>
              {option.label}<span className="sq-fcount">{count}</span>
            </button>;
          })}
        </div>
        <p className="sq-q-hint">
          <span className="sq-kbd-row"><kbd className="key">J</kbd><kbd className="key">K</kbd></span>move
          {" · "}<span className="sq-kbd-row"><kbd className="key">Enter</kbd></span>dossier
          {" · "}<span className="sq-kbd-row"><kbd className="key">M</kbd></span>read (local)
          {" · "}<span className="sq-kbd-row"><kbd className="key">P</kbd></span>preview
        </p>
      </div>
      {agents.length > 0
        ? <div className="sq-q-list" id="sq-queue-list" role="listbox"
            aria-label="Agent queue, J and K to move" tabIndex={-1}>
            {agents.map(agent => {
              const read = Boolean(readMarks[agent.id]);
              const line = activityLine(agent);
              const dim = !agent.current_tool && !agent.summary && !agent.current_task?.summary;
              return <button key={agent.id} type="button" role="option"
                id={`sq-q-${agent.id}`}
                className={`sq-q-item${selected?.id === agent.id ? " is-selected" : ""}${read ? " is-read" : ""}${liveScreens.has(agent.id) ? " has-screen" : ""}`}
                aria-selected={selected?.id === agent.id}
                data-testid="studio-agent" data-agent={agent.id}
                data-presence={agent.presence}
                data-focused={agent.id === focusAgent ? "true" : "false"}
                data-appearance={agentAppearance(agent)}
                data-read={read ? "true" : "false"}
                onClick={() => chooseAgent(agent.id)}>
                <span className={`sq-qi-mark ${queueMark(agent)}`} aria-hidden="true"/>
                <span className="sq-qi-body">
                  <span className="sq-qi-top">
                    <span className="sq-qi-name">{agent.display_name ?? agent.id}<ComputerUseIcon
                      runtime={agent.runtime} bindingRuntime={agent.runtime_binding?.runtime}
                      state={agent.runtime_binding?.state} /></span>
                    <span className={`sq-tag ${presenceTone(agent)}`} data-testid="studio-agent-presence">
                      {presenceLabel(agent)}</span>
                    {read && <span className="sq-read-tag" data-testid="studio-agent-read">Read · local</span>}
                  </span>
                  <span className={`sq-qi-line${dim ? " dim" : ""}`} data-testid="studio-agent-line">{line}</span>
                  <span className="sq-qi-tags">
                    <span className={`sq-tag${needsAttention(agent) ? " alert" : ""}`}>{statusLabel(agent)}</span>
                    <CaptureTag agent={agent} compact/>
                    {agent.current_task && <span className="sq-tag">{agent.current_task.title ?? agent.current_task.id}</span>}
                    {agent.recent_edits[0]?.path && <span className="sq-tag">{agent.recent_edits[0].path}</span>}
                  </span>
                </span>
                {liveScreens.has(agent.id) && <span className="sq-qi-screen" aria-hidden="true">
                  <img src={screenUrl(project, agent.id, liveScreens.get(agent.id)!.sha256)} alt=""
                    onError={event => { event.currentTarget.style.visibility = "hidden"; }} />
                </span>}
              </button>;
            })}
          </div>
        : <div className="sq-q-empty" data-testid="studio-no-agents">
            <p>{snapshot
              ? (allAgents.length === 0 ? "No agents in this snapshot." : "No agents match this filter.")
              : error ? "Snapshot unavailable." : loading ? "Sampling the fleet..." : "No agents to show."}</p>
            {snapshot && allAgents.length > 0 && <button type="button" className="sq-btn"
              onClick={() => setFilter("all")}>Show all agents</button>}
          </div>}
      <div className="sq-q-foot" aria-label="Queue keyboard shortcuts">
        <span className="sq-kbd-stat"><span className="k">Move</span><span className="v"><kbd className="key">J</kbd> <kbd className="key">K</kbd></span></span>
        <span className="sq-kbd-stat"><span className="k">Read</span><span className="v"><kbd className="key">M</kbd></span></span>
        <span className="sq-kbd-stat"><span className="k">Preview</span><span className="v"><kbd className="key">P</kbd></span></span>
        <span className="sq-kbd-stat"><span className="k">Close</span><span className="v"><kbd className="key">Esc</kbd></span></span>
        <span className="sq-kbd-note" data-testid="studio-read-note">Read marks are local to this
          browser (local demo), never synced to the server.</span>
      </div>
    </section>

    <section className="sq-dossier" aria-labelledby="studio-title" ref={dossierRef} tabIndex={-1}
      data-testid="studio-dossier">
      <div className="sq-dossier-scroll">
        <header className="sq-head">
          <div className="sq-head-top">
            <div className="sq-head-titles">
              <p className="sq-eyebrow"><span className="sq-eyebrow-mark" aria-hidden="true"/>LIVE AGENT STUDIO</p>
              <h1 id="studio-title">Who is working, and what the runtime reports.</h1>
            </div>
            <button type="button" className="sq-btn primary" data-testid="studio-refresh"
              disabled={loading} onClick={() => void refresh()}>
              <RefreshCw className={loading ? "ui-icon sq-spin" : "ui-icon"} aria-hidden="true"/>
              {loading ? "Sampling..." : "Resample"}
            </button>
          </div>
          {snapshot && <p className="sq-sample-note" data-testid="studio-generated-at">
            <span className="sq-sdot" aria-hidden="true"/>
            {`Sampled ${ageLabel(snapshot.generated_at * 1000, Date.now())} · presence from heartbeat recency only (${snapshot.presence_thresholds_seconds.online_within}s online / ${snapshot.presence_thresholds_seconds.stale_within}s stale).`}
          </p>}
          {snapshot && <div className="sq-totals" aria-label="Live totals" data-testid="studio-counts">
            <span className="sq-total"><b>{snapshot.counts.agents}</b> agents</span>
            <span className="sq-total"><b>{snapshot.counts.online_agents}</b> online</span>
            <span className="sq-total"><b>{snapshot.counts.active_runs}</b> active runs</span>
            <span className="sq-total"><b>{snapshot.counts.assignments}</b> open assignments</span>
            {/* Capture is measured separately from presence: an online agent can still
                have recorded gaps, and an unmeasured run is not a healthy one. */}
            {snapshot.capture_counts && <>
              <span className={`sq-total${snapshot.capture_counts.gaps ? " is-warn" : ""}`}
                data-testid="studio-capture-gaps" data-count={snapshot.capture_counts.gaps}>
                <b>{snapshot.capture_counts.gaps}</b> capture gaps</span>
              <span className={`sq-total${snapshot.capture_counts.unknown ? " is-warn" : ""}`}
                data-testid="studio-capture-unknown" data-count={snapshot.capture_counts.unknown}>
                <b>{snapshot.capture_counts.unknown}</b> capture unmeasured</span>
              {Boolean(snapshot.capture_counts.no_run) &&
                <span className="sq-total sq-truncated" data-testid="studio-capture-no-run">
                  <b>{snapshot.capture_counts.no_run}</b> not running</span>}
            </>}
            {snapshot.truncated.agents &&
              <span className="sq-truncated">Agent list truncated at {snapshot.limits.agents}</span>}
            {snapshot.truncated.tasks &&
              <span className="sq-truncated">Assignments truncated at {snapshot.limits.tasks}</span>}
          </div>}
        </header>

        {error && <div className="sq-banner err" role="alert" data-testid="studio-error">
          <AlertTriangle className="ui-icon" aria-hidden="true"/>
          <p>The live studio snapshot could not be refreshed. <span className="sq-error-detail">{error}</span></p>
          <button type="button" className="sq-btn sm" data-testid="studio-error-retry"
            disabled={loading} onClick={() => void refresh()}>Retry</button>
        </div>}

        {observer && <div className="sq-banner sq-observer" role="status" data-testid="studio-observer">
          <span className="sq-observer-badge">Observer</span>
          <p>Observer read-only. This view only reads the live studio snapshot; nothing here
            changes server state. Read marks stay local to this browser.</p>
        </div>}

        {loading && !snapshot && !error && <div className="sq-state" role="status" data-testid="studio-loading">
          <p>Reading the live studio snapshot...</p>
          <span>Requesting the authorized projection. Nothing is inferred while it loads.</span>
        </div>}

        {!snapshot && !loading && !error && <div className="sq-state" data-testid="studio-empty">
          <p>No authorized live activity.</p>
          <span>This operator session has no live studio snapshot to show. Resample once the
            session can read the project.</span>
        </div>}

        {snapshot && allAgents.length === 0 && <div className="sq-state" data-testid="studio-empty">
          <p>No authorized live activity.</p>
          <span>This snapshot reports no agents. Resample once agents report heartbeats.</span>
        </div>}

        {snapshot && allAgents.length > 0 && agents.length === 0 && !selected &&
          <div className="sq-state" data-testid="studio-dossier-empty">
            <p>No agent selected.</p>
            <span>No agents match this filter. Show all agents to inspect the fleet.</span>
          </div>}

        {snapshot && selected && agents.length > 0 && <div className="sq-dossier-body">
          <div className="sq-d-head">
            <div className="sq-d-ident" data-appearance={agentAppearance(selected)}>
              <AgentAvatar name={selected.display_name ?? selected.id} appearance={agentAppearance(selected)}/>
              <div className="sq-d-name-block">
                <h2 className="sq-d-name" data-testid="studio-dossier-name">{selected.display_name ?? selected.id}<ComputerUseIcon
                  runtime={selected.runtime} bindingRuntime={selected.runtime_binding?.runtime}
                  state={selected.runtime_binding?.state} /></h2>
                <p className="sq-d-role">
                  <span className={`sq-tag${needsAttention(selected) ? " alert" : ""}`} data-testid="studio-dossier-status">
                    {statusLabel(selected)}</span>
                  <span className={`sq-tag ${presenceTone(selected)}`} data-testid="studio-dossier-presence">
                    {presenceLabel(selected)}</span>
                  {selected.description && <span className="sq-d-desc">{selected.description}</span>}
                </p>
              </div>
            </div>
            <div className="sq-d-actions">
              <span className="sq-d-queue-pos" data-testid="studio-queue-pos">{queuePosition}</span>
              {selected.run_id && onOpenRun && <button type="button" className="sq-btn sm"
                onClick={() => onOpenRun(selected.run_id!)}>
                <ScanEye className="ui-icon" aria-hidden="true"/>Live run</button>}
              {onOpenAgent && <button type="button" className="sq-btn sm"
                onClick={() => onOpenAgent(selected.id)}>
                <ArrowUpRight className="ui-icon" aria-hidden="true"/>Agent view</button>}
              <button type="button" className="sq-btn sm" data-testid="studio-dossier-read"
                aria-pressed={selectedRead} onClick={() => toggleRead(selected.id)}>
                {selectedRead ? "Read (local)" : "Mark read (local)"}</button>
            </div>
          </div>

          <section className="sq-live-screen" data-testid="studio-live-screen" aria-label="Live screen"
            data-frame-state={selectedFrame.state}>
            <div className="sq-block-h">
              <h3>Live screen</h3>
              <span className="sq-bh-note">{selectedScreenNote}</span>
            </div>
            <AgentFrame project={project} agentId={selected.id}
              agentName={selected.display_name ?? selected.id} screen={selectedScreen}
              frame={selectedFrame} imgClassName="sq-live-screen-img"
              emptyClassName="sq-live-screen-empty"
              alt={selectedScreen?.alt_text || `Live screen of ${selected.display_name ?? selected.id}`} />
          </section>

          <div className="sq-d-grid">
            <section className="sq-block" aria-labelledby="sq-b-task">
              <div className="sq-block-h">
                <h3 id="sq-b-task">Current task</h3>
                {(selected.current_task || selected.tasks.length > 0) &&
                  <span className="sq-bh-note">Status is canonical; progress is self-reported</span>}
              </div>
              {selected.current_task
                ? <div className="sq-kv">
                    <div className="sq-kv-row">
                      <span className="k">Task</span>
                      <span className="v">
                        <span className="main">{selected.current_task.title ?? selected.current_task.id}</span>
                        <span className="sub">status: {selected.current_task.status}</span>
                        {selected.current_task.summary &&
                          <span className="sub">reported: {selected.current_task.summary}</span>}
                      </span>
                    </div>
                    <div className="sq-kv-row">
                      <span className="k">Progress</span>
                      <span className="v"><TaskProgress progress={selected.current_task.progress}/></span>
                    </div>
                  </div>
                : selected.tasks.length > 0
                  ? <div className="sq-kv">
                      {selected.tasks.map(task => <div className="sq-kv-row" key={task.task_id}>
                        <span className="k">Task</span>
                        <span className="v">
                          <span className="main">{task.title}</span>
                          <span className="sub">status: {task.status}</span>
                          <TaskProgress progress={task.progress}/>
                        </span>
                      </div>)}
                    </div>
                  : <div className="sq-kv-row">
                      <span className="k">Task</span>
                      <span className="v"><span className="sub">No current task reported for this agent.</span></span>
                    </div>}
            </section>

            <section className="sq-block" aria-labelledby="sq-b-summary">
              <div className="sq-block-h"><h3 id="sq-b-summary">Summary and reported tools</h3></div>
              <div className="sq-kv">
                <div className="sq-kv-row">
                  <span className="k">Summary</span>
                  <span className="v">
                    {selected.summary
                      ? <>
                          <span className="sq-attrib">{attributionNote(selected)}</span>
                          <span className="main">{selected.summary}</span>
                          <span className="sub">Self-reported by the agent; not proof of work.</span>
                        </>
                      : <span className="sub">No reported summary.
                          {selected.recent_activity?.label ? ` Latest structural event: ${selected.recent_activity.label}.` : ""}
                        </span>}
                  </span>
                </div>
                <div className="sq-kv-row">
                  <span className="k">Tools</span>
                  <span className="v">
                    {selected.tools.length > 0
                      ? selected.tools.map((tool, index) => <div className="sq-tool-line"
                          key={`${tool.name}:${index}`} data-state={tool.state}>
                          <code>{tool.name}</code>
                          <span className={`sq-tag${tool.state === "active" ? " ok" : ""}`}>{tool.state}</span>
                          {tool.detail && <span className="sq-tdetail">{tool.detail}</span>}
                        </div>)
                      : <span className="sub">No reported tools for this agent.</span>}
                  </span>
                </div>
              </div>
            </section>

            <section className="sq-block" aria-labelledby="sq-b-run">
              <div className="sq-block-h"><h3 id="sq-b-run">Run and capture</h3></div>
              {selected.run_id
                ? <>
                    <div className="sq-kv-row">
                      <span className="k">Run</span>
                      <span className="v">
                        <span className="main">{selected.run_id}</span>
                        <span className="sub">status: {selected.run_status ?? "unknown"}</span>
                      </span>
                    </div>
                    <div className="sq-capture-box" data-testid="studio-capture-box"
                      data-state={selected.capture_health?.state ?? "unknown"}>
                      <p><b>{capturePanel(selected).label}</b>
                        <span className="sq-cap-detail">{capturePanel(selected).detail}</span></p>
                    </div>
                  </>
                : <>
                    <div className="sq-kv-row">
                      <span className="k">Run</span>
                      <span className="v">
                        <span className="main">No run</span>
                        <span className="sub">not running</span>
                      </span>
                    </div>
                    <div className="sq-capture-box clean" data-testid="studio-capture-box" data-state="none">
                      <p><b>{capturePanel(selected).label}</b>
                        <span className="sq-cap-detail">{capturePanel(selected).detail}</span></p>
                    </div>
                  </>}
            </section>

            <section className="sq-block" aria-labelledby="sq-b-edits">
              <div className="sq-block-h">
                <h3 id="sq-b-edits">Recent observed edits</h3>
                <span className="sq-bh-note">Watcher report, not proof the workspace matches</span>
              </div>
              {selected.recent_edits.length === 0
                ? <div className="sq-edit-row">
                    <span className="sub">No recent observed edit for this agent.</span>
                  </div>
                : <div className="sq-edit-list">
                    {selected.recent_edits.map((edit, index) => <div className="sq-edit-row"
                      key={editKey(edit, index)} data-change={edit.change ?? "unknown"}>
                      <code>{edit.path ?? "unknown path"}</code>
                      <span className="sq-tag">{edit.change ?? "changed"}</span>
                      <span className="when">{edit.at ? ageLabel(edit.at) : "time unknown"}</span>
                    </div>)}
                  </div>}
            </section>
          </div>

          {selected.screenshots.some(shot => shot.kind === "chat_image") &&
            <AgentScreenshots screenshots={selected.screenshots} compact/>}
          {selected.screenshots.some(shot => shot.kind === "chat_file" || shot.kind === "chat_media") &&
            <StudioFiles attachments={selected.screenshots} compact/>}

          <p className="sq-takeaway" data-testid="studio-takeaway">
            <b>Read:</b> {agentTakeaway(selected)}</p>
        </div>}

        {snapshot && <div className="sq-feeds" aria-label="Studio feeds">
          <p className="sq-feeds-title"><span className="sq-eyebrow-mark" aria-hidden="true"/>Studio feeds</p>
          <div className="sq-feeds-grid">
            <section className="sq-panel" aria-labelledby="sq-pa-title">
              <div className="sq-panel-h">
                <h3 id="sq-pa-title">Recent activity</h3>
                <span className="sq-pcount">{snapshot.recent_activity.length}</span>
              </div>
              <p className="sq-panel-note">Structural events only · agent-reported detail</p>
              {snapshot.recent_activity.length === 0
                ? <p className="sq-panel-empty" data-testid="studio-no-activity">No recent activity events.</p>
                : <ol className="sq-feed-list" data-testid="studio-feed">
                    {snapshot.recent_activity.slice(0, 40).map(item =>
                      <li key={item.event_id ?? `${item.run_id}:${item.at}`} data-kind={item.kind}>
                        <span className="sq-feed-main">
                          <b>{onOpenAgent
                            ? <button type="button" className="sq-link"
                                onClick={() => onOpenAgent(item.agent_id)}>{agentName(item.agent_id)}</button>
                            : agentName(item.agent_id)}</b> -- {item.label}
                        </span>
                        <span className="sq-feed-meta">
                          {ageLabel(item.at)}{item.attribution
                            ? <> · <span className={`src ${item.attribution}`}>{item.attribution}</span></>
                            : null}
                        </span>
                      </li>)}
                  </ol>}
            </section>

            <section className="sq-panel" aria-labelledby="sq-pe-title">
              <div className="sq-panel-h">
                <h3 id="sq-pe-title">Latest edits</h3>
                <span className="sq-pcount">{edits.length}</span>
              </div>
              <div className="sq-edit-filters" role="group" aria-label="Filter edits">
                {(Object.keys(EDIT_FILTER_LABELS) as EditFilter[]).map(option =>
                  <button key={option} type="button" className="sq-ef-btn"
                    aria-pressed={editFilter === option}
                    onClick={() => setEditFilter(option)}>{EDIT_FILTER_LABELS[option]}</button>)}
              </div>
              {edits.length === 0
                ? <p className="sq-panel-empty" data-testid="studio-no-edits">No observed file changes.</p>
                : <ul className="sq-feed-list" data-testid="studio-edit-feed">
                    {edits.map((edit, index) => <li key={editKey(edit, index)}
                      data-change={edit.change ?? "unknown"}>
                      <span className="sq-feed-main"><code>{edit.path ?? "unknown path"}</code></span>
                      <span className="sq-feed-meta">
                        <span className="sq-tag">{edit.change ?? "changed"}</span> {ageLabel(edit.at)}
                      </span>
                    </li>)}
                  </ul>}
              <p className="sq-panel-note after">Observed changes are watcher/runtime reports, not proof
                the workspace matches.</p>
            </section>

            <section className="sq-panel" aria-labelledby="sq-ps-title" data-testid="studio-screenshot-feed">
              <div className="sq-panel-h">
                <h3 id="sq-ps-title">Agent screenshots</h3>
                <span className="sq-pcount">{snapshot.recent_screenshots.length}</span>
              </div>
              <p className="sq-panel-note">Run-attached · same audience as the run · not evidence</p>
              {snapshot.recent_screenshots.length === 0
                ? <p className="sq-panel-empty" data-testid="studio-no-screenshots">No run screenshots or files yet.</p>
                : snapshot.recent_screenshots.some(shot => shot.kind === "chat_image") &&
                  <ul className="sq-shot-feed">
                    {snapshot.recent_screenshots.filter(shot => shot.kind === "chat_image").map(shot =>
                      <li key={shot.image_id} data-image-id={shot.image_id ?? ""}
                        data-agent={shot.agent_id ?? ""}>
                        <ChatImage
                          segment={{kind: "image", image_id: shot.image_id ?? "",
                            alt: shot.alt_text ?? undefined}}
                          image={{media_type: shot.media_type ?? undefined, width: shot.width,
                            height: shot.height, alt_text: shot.alt_text ?? undefined}}
                          className="studio-screenshot"/>
                        <div>
                          <button type="button" className="sq-link"
                            onClick={() => { if (shot.agent_id) onOpenAgent?.(shot.agent_id); }}>
                            {agentName(shot.agent_id)}</button>
                          <small>{shot.at ? ageLabel(shot.at) : "time unknown"}</small>
                        </div>
                      </li>)}
                  </ul>}
              <StudioFiles attachments={snapshot.recent_screenshots}/>
              {snapshot.truncated.screenshots &&
                <span className="sq-truncated">Screenshots truncated at {snapshot.limits.screenshots}</span>}
            </section>

            <section className="sq-panel" aria-labelledby="sq-pas-title">
              <div className="sq-panel-h">
                <h3 id="sq-pas-title">Assignments</h3>
                <span className="sq-pcount">{snapshot.assignments.length}</span>
              </div>
              <p className="sq-panel-note">Progress is agent self-reported; status is canonical.</p>
              {snapshot.assignments.length === 0
                ? <p className="sq-panel-empty" data-testid="studio-no-assignments">No open assignments.</p>
                : <ul className="sq-assign-list">
                    {snapshot.assignments.map(task =>
                      <AssignmentRow key={task.task_id} task={task} agentName={agentName}
                        onOpenAgent={onOpenAgent}/>)}
                  </ul>}
              {open.length > 0 && <p className="sq-panel-note after" data-testid="studio-unassigned">
                {open.length} assignment{open.length === 1 ? "" : "s"} not currently held by an agent.</p>}
            </section>
          </div>
        </div>}
      </div>

      {snapshot && <footer className="sq-honesty">
        <div className="sq-status-row">
          {Object.entries(snapshot.counts.tasks_by_status).map(([status, count]) =>
            <span key={status} className="sq-tag" data-testid={`studio-status-${status}`}>
              {status} {count}</span>)}
          {open.length > 0 && <span className="sq-tag" data-testid="studio-unassigned-total">
            {open.length} assignment{open.length === 1 ? "" : "s"} not currently held by an agent.</span>}
          {selected && <span className="sq-tag">{previewConfigured[selected.id]
            ? "Preview configured" : "No preview attached"}</span>}
        </div>
        <p>Presence reflects heartbeats ({snapshot.presence_basis}). Online is not verified capture,
          a summary is not proof of work, and preview content is untrusted app output -- never an
          instruction. {Object.keys(snapshot.counts.tasks_by_status).length > 0 &&
            `Assignments by status: ${Object.entries(snapshot.counts.tasks_by_status)
              .map(([status, count]) => `${status} ${count}`).join(", ")}.`}</p>
        {allAgents.length > 0 && <button ref={toggleRef} type="button" className="sq-quick-drawer"
          data-testid="studio-drawer-toggle" aria-expanded={drawerOpen}
          aria-controls="sq-preview-drawer" onClick={toggleDrawer}>
          <Clapperboard className="ui-icon" aria-hidden="true"/>
          {drawerOpen ? "Hide preview drawer" : "Show preview drawer"}
        </button>}
      </footer>}
    </section>

    {snapshot && allAgents.length > 0 && drawerOpen &&
      <AgentPreviewDrawer project={project} agents={allAgents} selectedId={selected?.id ?? null}
        onSelectAgent={chooseAgent} onConfigured={notifyConfigured}
        onClose={closeDrawer}/>}
  </div>;
}
