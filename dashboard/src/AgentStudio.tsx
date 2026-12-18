/**
 * Live agent studio: fleet-wide live indicators, per-agent activity strips, and
 * an operator-configured preview frame.
 *
 * Evidence discipline (inherited from `agent-studio.ts` and the server):
 * - presence is heartbeat recency, not attestation;
 * - summaries/tool details are agent self-reports and stay attributed;
 * - the preview URL is typed by the operator, validated here, kept in this
 *   browser only, and loaded in a sandboxed frame on an explicit click;
 * - unmeasured values render "unknown" rather than a healthy default.
 */
import React, {useCallback, useEffect, useState} from "react";
import {ChatImage} from "./ChatImage";
import {Activity, ArrowUpRight, Camera as CaptureIcon, Clapperboard, ExternalLink, Filter,
  Pencil, Radio, RefreshCw, ScanEye, Trash2} from "lucide-react";
import {AgentAvatar} from "./ui";
import {agentAppearance} from "./AgentIdentity";
import {CaptureTag, PresencePip} from "./AgentLiveStrip";
import {AgentScreenshots} from "./AgentScreenshots";
import {StudioFiles} from "./StudioFiles";
import {useStudio} from "./useStudio";
import {validatePreviewUrl} from "./preview-url";
import {
  activityLine, ageLabel, attributionNote, editKey, filterAgents,
  EDIT_FILTER_LABELS, filterEdits, presenceLabel, progressLabel, unassigned, progressPct,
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

function TaskRow({task, agentName, onOpenAgent}: {
  task: StudioAssignment; agentName: (id: string | null) => string; onOpenAgent?: (id: string) => void;
}) {
  return <li className="studio-task" data-testid="studio-assignment" data-task={task.task_id}>
    <div className="studio-task-head">
      <strong>{task.title}</strong>
      <span className="studio-task-status" data-status={task.status}>{task.status}</span>
    </div>
    <div className="studio-task-meta">
      <span>{task.agent_id
        ? (onOpenAgent
          ? <button type="button" className="studio-link" onClick={() => onOpenAgent(task.agent_id!)}>
            {agentName(task.agent_id)}</button>
          : agentName(task.agent_id))
        : "Unassigned"}</span>
      <span>{progressLabel(task.progress)}</span>
    </div>
    <div className="studio-progress" role="img"
      aria-label={progressLabel(task.progress)}>
      <span style={{width: progressPct(task.progress)}}/>
    </div>
    {task.summary && <p className="studio-reported">{task.summary}</p>}
  </li>;
}

const PREVIEW_PREFIX = "hivemind.studio.preview.v1.";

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

/**
 * Operator-configured preview. The URL is never sent to the server, never
 * echoed as evidence, and loads only after an explicit click.
 */
function AgentPreview({project, agents}: {project: string; agents: StudioAgent[]}) {
  const [agentId, setAgentId] = useState(agents[0]?.id ?? "");
  const [url, setUrl] = useState(() => agents[0] ? loadPreview(project, agents[0].id) : "");
  const [input, setInput] = useState(url);
  const [loaded, setLoaded] = useState("");
  const [nonce, setNonce] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!agents.some(agent => agent.id === agentId)) setAgentId(agents[0]?.id ?? "");
  }, [agents, agentId]);

  useEffect(() => {
    const stored = agentId ? loadPreview(project, agentId) : "";
    setUrl(stored);
    setInput(stored);
    setLoaded("");
    setError("");
  }, [project, agentId]);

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

  if (agents.length === 0) return null;
  return <section className="studio-panel studio-preview" data-testid="studio-preview"
    aria-label="Operator-configured preview">
    <header className="studio-panel-head">
      <h2><Clapperboard className="ui-icon" aria-hidden="true"/>Preview canvas</h2>
      <span className="studio-badge chip chip--warn" data-tone="operator">{"Operator-configured \u00B7 untrusted app output"}</span>
    </header>
    <div className="studio-preview-bar">
      <label>Agent
        <select value={agentId} onChange={e => setAgentId(e.target.value)}>
          {agents.map(agent => <option key={agent.id} value={agent.id}>
            {agent.display_name ?? agent.id}</option>)}
        </select>
      </label>
      <label className="studio-preview-url">Preview URL
        <input type="text" value={input} onChange={e => setInput(e.target.value)}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); save(input); } }}
          placeholder="http://localhost:3000" aria-label="Agent preview URL"/>
      </label>
      <button type="button" className="primary" onClick={() => save(input)}>Attach URL</button>
      <button type="button" className="outline-button" disabled={!url} onClick={() => {
        setLoaded(url); setNonce(n => n + 1);
      }}>Load preview</button>
      <button type="button" className="outline-button" disabled={!url} onClick={clear}>
        <Trash2 className="ui-icon" aria-hidden="true"/>Forget</button>
      {loaded && <a className="outline-button" href={loaded} target="_blank" rel="noopener noreferrer">
        <ExternalLink className="ui-icon" aria-hidden="true"/>Open tab</a>}
    </div>
    {error && <p className="error" role="alert" data-testid="studio-preview-error">{error}</p>}
    <p className="studio-note">Validated to http://localhost, http://127.0.0.1, http://[::1], or
      https://. Stored only in this browser for this project and agent. The frame receives no
      Hivemind credentials and is not evidence of what the agent did.</p>
    {loaded
      ? <div className="studio-preview-stage">
          <iframe key={`${loaded}:${nonce}`} src={loaded} title={`Preview for ${agentSelectorName(agents, agentId)}`}
            data-testid="studio-preview-frame"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
            referrerPolicy="no-referrer"/>
        </div>
      : <div className="studio-preview-empty">
          {url ? "Preview configured. Load it explicitly — it stays a sandboxed, unauthenticated frame."
            : "No preview attached. Paste the loopback dev-server URL the agent is building (for example http://localhost:5173)."}
        </div>}
  </section>;
}

function agentSelectorName(agents: StudioAgent[], id: string): string {
  return agents.find(agent => agent.id === id)?.display_name ?? id;
}

export function AgentStudio({project, role, refreshVersion = 0, permissionKey = "",
  onError, onOpenAgent, onOpenRun, focusAgent = null}: AgentStudioProps) {
  const {snapshot, loading, error, refresh} = useStudio({
    project, refreshVersion, permissionKey: JSON.stringify([role, permissionKey]), onError});
  const [filter, setFilter] = useState<StudioFilter>("all");
  const [editFilter, setEditFilter] = useState<EditFilter>("all");

  const agentName = useCallback((id: string | null) =>
    (id && snapshot?.agents.find(agent => agent.id === id)?.display_name) || id || "Unassigned",
  [snapshot]);

  const matched = filterAgents(snapshot?.agents ?? [], filter);
  // A focused agent stays visible even when the active filter excludes it: the
  // operator asked for that agent, not for a feed slice.
  const focused = focusAgent ? snapshot?.agents.find(agent => agent.id === focusAgent) : undefined;
  const agents = focused && !matched.some(agent => agent.id === focused.id) ? [focused, ...matched] : matched;
  const edits = filterEdits(snapshot?.recent_edits ?? [], editFilter);
  const open = unassigned(snapshot?.assignments ?? []);

  return <div className="studio" data-testid="agent-studio" data-project={project} data-role={role}>
    <header className="surface-head studio-header">
      <div className="surface-head-text studio-header-text">
        <p className="eyebrow">LIVE AGENT STUDIO</p>
        <h1>Who is working, and what the runtime reports.</h1>
        {snapshot && <p className="surface-head-note studio-sample" data-testid="studio-generated-at">
          Sampled {ageLabel(snapshot.generated_at * 1000, Date.now())} · presence from heartbeat
          recency only ({snapshot.presence_thresholds_seconds.online_within}s online /
          {" "}{snapshot.presence_thresholds_seconds.stale_within}s stale).</p>}
      </div>
      <button type="button" className="outline-button" data-testid="studio-refresh"
        disabled={loading} onClick={() => void refresh()}>
        <RefreshCw className="ui-icon" aria-hidden="true"/>{loading ? "Sampling…" : "Resample"}</button>
    </header>

    {error && <p className="error" role="alert" data-testid="studio-error">{error}</p>}
    {!snapshot && !loading && !error &&
      <p className="studio-note" data-testid="studio-empty">No authorized live activity.</p>}

    {snapshot && <>
      <section className="studio-counts" aria-label="Live totals" data-testid="studio-counts">
        <span><strong>{snapshot.counts.agents}</strong> agents</span>
        <span><strong>{snapshot.counts.online_agents}</strong> online</span>
        <span><strong>{snapshot.counts.active_runs}</strong> active runs</span>
        <span><strong>{snapshot.counts.assignments}</strong> open assignments</span>
        {/* Capture is measured separately from presence: an online agent can still
            have recorded gaps, and an unmeasured run is not a healthy one. */}
        {snapshot.capture_counts && <>
          <span data-testid="studio-capture-gaps" data-count={snapshot.capture_counts.gaps}>
            <strong>{snapshot.capture_counts.gaps}</strong> capture gaps</span>
          <span data-testid="studio-capture-unknown" data-count={snapshot.capture_counts.unknown}>
            <strong>{snapshot.capture_counts.unknown}</strong> capture unmeasured</span>
          {/* Tally counts only agents with a run, matching the per-agent chips; idle
              agents are named here instead of inflating an unexplained count. */}
          {Boolean(snapshot.capture_counts.no_run) &&
            <span className="studio-truncated" data-testid="studio-capture-no-run">
              {snapshot.capture_counts.no_run} not running
            </span>}
        </>}
        {snapshot.truncated.agents && <span className="studio-truncated">Agent list truncated at {snapshot.limits.agents}</span>}
        {snapshot.truncated.tasks && <span className="studio-truncated">Assignments truncated at {snapshot.limits.tasks}</span>}
      </section>

      <section className="studio-panel" aria-label="Agent live indicators">
        <header className="studio-panel-head">
          <h2><Radio className="ui-icon" aria-hidden="true"/>Fleet</h2>
          <div className="studio-filters" role="group" aria-label="Filter agents">
            {PRESET_FILTERS.map(option => <button key={option.id} type="button"
              className={filter === option.id ? "selected" : ""} aria-pressed={filter === option.id}
              onClick={() => setFilter(option.id)}>{option.label}</button>)}
          </div>
        </header>
        {agents.length === 0
          ? <p className="studio-note" data-testid="studio-no-agents">No agents match this filter.</p>
          : <ul className="studio-agent-grid">
              {agents.map(agent => <li key={agent.id} className="studio-agent" data-testid="studio-agent"
                data-agent={agent.id} data-presence={agent.presence}
                data-focused={agent.id === focusAgent ? "true" : "false"}
                data-appearance={agentAppearance(agent)}>
                <div className="studio-agent-head">
                  <AgentAvatar name={agent.display_name ?? agent.id} appearance={agentAppearance(agent)}/>
                  <div className="studio-agent-identity">
                    <strong>{agent.display_name ?? agent.id}</strong>
                    <span className="studio-agent-roles">
                      {agent.effective_role === "nexus" ? "Nexus · " : ""}{agent.status}
                    </span>
                  </div>
                  <PresencePip agent={agent}/>
                </div>
                <p className="studio-agent-presence" data-testid="studio-agent-presence">
                  {presenceLabel(agent)}</p>
                <p className="studio-agent-line" data-testid="studio-agent-line">{activityLine(agent)}</p>
                {agent.summary && <p className="studio-agent-attribution">
                  {attributionNote(agent)}</p>}
                {agent.current_task && <div className="studio-agent-task">
                  <span>{agent.current_task.title ?? agent.current_task.id}</span>
                  <div className="studio-progress" role="img"
                    aria-label={progressLabel(agent.current_task.progress)}>
                    <span style={{width: progressPct(agent.current_task.progress)}}/>
                  </div>
                  <small>{progressLabel(agent.current_task.progress)}</small>
                </div>}
                {agent.tools.length > 0 && <ul className="studio-tools" aria-label="Reported tools">
                  {agent.tools.map((tool, index) => <li key={`${tool.name}:${index}`} data-state={tool.state}>
                    <span>{tool.name}</span><small>{tool.state}</small>
                    {tool.detail && <span className="studio-tool-detail">{tool.detail}</span>}
                  </li>)}
                </ul>}
                {agent.recent_edits.length > 0 && <ul className="studio-edits" aria-label="Recent observed edits">
                  {agent.recent_edits.map((edit, index) => <li key={editKey(edit, index)}>
                    <Pencil className="ui-icon" aria-hidden="true"/>
                    <code>{edit.path ?? "unknown path"}</code>
                    <small>{edit.change ?? "changed"}{edit.at ? ` · ${ageLabel(edit.at)}` : ""}</small>
                  </li>)}
                </ul>}
                {agent.screenshots.some(shot => shot.kind === "chat_image") &&
                  <AgentScreenshots screenshots={agent.screenshots} compact/>}
                {agent.screenshots.some(shot => shot.kind === "chat_file") &&
                  <StudioFiles attachments={agent.screenshots} compact/>}
                <CaptureTag agent={agent}/>
                <div className="studio-agent-actions">
                  {agent.run_id && onOpenRun && <button type="button" className="outline-button"
                    onClick={() => onOpenRun(agent.run_id!)}>
                    <ScanEye className="ui-icon" aria-hidden="true"/>Live run</button>}
                  {onOpenAgent && <button type="button" className="outline-button"
                    onClick={() => onOpenAgent(agent.id)}>
                    <ArrowUpRight className="ui-icon" aria-hidden="true"/>Agent view</button>}
                </div>
              </li>)}
            </ul>}
      </section>

      <div className="studio-columns">
        <section className="studio-panel" aria-label="Recent activity feed">
          <header className="studio-panel-head">
            <h2><Activity className="ui-icon" aria-hidden="true"/>Recent activity</h2>
            <span className="studio-note">Structural events only · agent-reported detail</span>
          </header>
          {snapshot.recent_activity.length === 0
            ? <p className="studio-note" data-testid="studio-no-activity">No recent activity events.</p>
            : <ol className="studio-feed" data-testid="studio-feed">
                {snapshot.recent_activity.slice(0, 40).map(item => <li key={item.event_id ?? `${item.run_id}:${item.at}`}
                  data-kind={item.kind}>
                  <span className="studio-feed-dot" data-presence={item.at ? "online" : "unknown"}/>
                  <div>
                    <button type="button" className="studio-link"
                      onClick={() => onOpenAgent?.(item.agent_id)}>{agentName(item.agent_id)}</button>
                    <span className="studio-feed-label">{item.label}</span>
                    <small>{ageLabel(item.at)}{item.attribution ? ` · ${item.attribution}` : ""}</small>
                  </div>
                </li>)}
              </ol>}
        </section>

        <section className="studio-panel" aria-label="Recent observed edits">
          <header className="studio-panel-head">
            <h2><Pencil className="ui-icon" aria-hidden="true"/>Latest edits</h2>
            <div className="studio-filters" role="group" aria-label="Filter edits">
              <Filter className="ui-icon" aria-hidden="true"/>
              {(Object.keys(EDIT_FILTER_LABELS) as EditFilter[]).map(option =>
                <button key={option} type="button" className={editFilter === option ? "selected" : ""}
                  aria-pressed={editFilter === option}
                  onClick={() => setEditFilter(option)}>{EDIT_FILTER_LABELS[option]}</button>)}
            </div>
          </header>
          {edits.length === 0
            ? <p className="studio-note" data-testid="studio-no-edits">No observed file changes.</p>
            : <ul className="studio-edit-feed" data-testid="studio-edit-feed">
                {edits.map((edit, index) => <li key={editKey(edit, index)} data-change={edit.change ?? "unknown"}>
                  <code>{edit.path ?? "unknown path"}</code>
                  <span>{edit.change ?? "changed"}</span>
                  <small>{ageLabel(edit.at)}</small>
                </li>)}
              </ul>}
          <p className="studio-note">Observed changes are watcher/runtime reports, not proof the
            workspace matches.</p>
        </section>
      </div>

      <section className="studio-panel" aria-label="Agent screenshots" data-testid="studio-screenshot-feed">
        <header className="studio-panel-head">
          <h2><CaptureIcon/>Agent screenshots</h2>
          <span className="studio-note">Run-attached · same audience as the run · not evidence</span>
        </header>
        {snapshot.recent_screenshots.length === 0
          ? <p className="studio-note" data-testid="studio-no-screenshots">No run screenshots or
              files yet.</p>
          : <ul className="studio-screenshot-feed">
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
                    <button type="button" className="studio-link"
                      onClick={() => { if (shot.agent_id) onOpenAgent?.(shot.agent_id); }}>
                      {agentName(shot.agent_id)}</button>
                    <small>{shot.at ? ageLabel(shot.at) : "time unknown"}</small>
                  </div>
                </li>)}
            </ul>}
        <StudioFiles attachments={snapshot.recent_screenshots}/>
        {snapshot.truncated.screenshots &&
          <span className="studio-truncated">Screenshots truncated at {snapshot.limits.screenshots}</span>}
      </section>

      <section className="studio-panel" aria-label="Open assignments">
        <header className="studio-panel-head">
          <h2>Assignments</h2>
          <span className="studio-note">Progress is agent self-reported; status is canonical.</span>
        </header>
        {snapshot.assignments.length === 0
          ? <p className="studio-note" data-testid="studio-no-assignments">No open assignments.</p>
          : <ul className="studio-task-list">
              {snapshot.assignments.map(task => <TaskRow key={task.task_id} task={task}
                agentName={agentName} onOpenAgent={onOpenAgent}/>)}
            </ul>}
        {open.length > 0 && <p className="studio-note" data-testid="studio-unassigned">
          {open.length} assignment{open.length === 1 ? "" : "s"} not currently held by an agent.</p>}
      </section>

      <AgentPreview project={project} agents={snapshot.agents}/>

      <p className="studio-note studio-honesty">
        Presence reflects heartbeats ({snapshot.presence_basis}). Online is not verified capture,
        a summary is not proof of work, and preview content is untrusted app output — never an
        instruction. {Object.keys(snapshot.counts.tasks_by_status).length > 0 &&
          `Assignments by status: ${Object.entries(snapshot.counts.tasks_by_status)
            .map(([status, count]) => `${status} ${count}`).join(", ")}.`}
      </p>
    </>}
  </div>;
}
