import React, {useEffect, useState} from "react";
import {Activity, ArrowLeft, FileCode2, Terminal, Wrench} from "lucide-react";
import {api} from "./api";
import {RichText} from "./RichText";

type ToolEntry = {
  tool_call_id?: string;
  id?: string;
  name?: string;
  status?: string;
  progress?: unknown;
  history?: {status?: string; at?: string; message?: string}[];
};

type ArtifactRef = {
  id: string;
  revision?: number;
  kind?: string;
  title?: string;
  media_type?: string;
};

type ArtifactBody = {
  id: string;
  title?: string;
  kind?: string;
  content?: {media_type?: string; text?: string};
};

/**
 * Measured capture state for this run, as the server projects it from the run's
 * own `capture_health`. `unknown` means nothing was measured -- never "healthy".
 * Gap rows name a source id and a sequence range, which is structural, not
 * source content.
 */
export type CaptureHealth = {
  state: "healthy" | "gaps" | "unknown";
  basis?: string;
  missing_source_sequences?: {source_id: string; from: number; to: number}[];
  missing_sequences_truncated?: boolean;
  quarantined_event_count?: number | null;
};

type Props = {
  project: string;
  runId: string;
  agentName?: string;
  onBack: () => void;
  onOpenCoordination: () => void;
  onRevoked?: () => void;
};

const CAPTURE_STATES = ["healthy", "gaps", "unknown"] as const;

/**
 * Narrow a frame's capture block. An absent or off-vocabulary block is
 * `unknown` -- never coerced to `healthy`, which would turn "not measured" into
 * a false all-clear.
 */
export function asCapture(value: unknown): CaptureHealth | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const state = typeof record.state === "string"
    && (CAPTURE_STATES as readonly string[]).includes(record.state)
    ? record.state as CaptureHealth["state"] : "unknown";
  const gaps: {source_id: string; from: number; to: number}[] = [];
  if (Array.isArray(record.missing_source_sequences)) {
    for (const entry of record.missing_source_sequences) {
      if (!entry || typeof entry !== "object") continue;
      const gap = entry as Record<string, unknown>;
      if (typeof gap.source_id !== "string" || !gap.source_id) continue;
      if (!Number.isInteger(gap.from) || !Number.isInteger(gap.to)) continue;
      gaps.push({source_id: gap.source_id, from: gap.from as number, to: gap.to as number});
    }
  }
  return {
    state,
    basis: typeof record.basis === "string" ? record.basis : undefined,
    missing_source_sequences: gaps,
    missing_sequences_truncated: record.missing_sequences_truncated === true,
    quarantined_event_count: Number.isInteger(record.quarantined_event_count)
      ? record.quarantined_event_count as number : null,
  };
}

/** One line of measured capture facts; unknown never reads as healthy. */
export function captureSummary(capture: CaptureHealth | null): string {
  if (!capture) return "Capture state not reported for this run.";
  if (capture.state === "unknown") {
    return "Capture unmeasured: this run has not reported capture health.";
  }
  if (capture.state === "healthy") {
    return "Capture healthy: the runtime reported no gaps.";
  }
  const gaps = capture.missing_source_sequences?.length ?? 0;
  const quarantined = capture.quarantined_event_count ?? 0;
  const parts: string[] = [];
  if (gaps) parts.push(`${gaps} missing source ${gaps === 1 ? "sequence" : "sequences"}`);
  if (quarantined) parts.push(`${quarantined} quarantined ${quarantined === 1 ? "event" : "events"}`);
  return `Capture gaps: ${parts.length ? parts.join(", ") : "the runtime reported a gap with no detail"}.`;
}

/**
 * Unified Live Run Cockpit consuming ``GET /v1/projects/{id}/runs/{runId}:stream``.
 * Fails closed on terminal ``revoked`` frames and renders tool trajectories and
 * produced artifacts without polling.
 */
export function RunView({project, runId, agentName, onBack, onOpenCoordination, onRevoked}: Props) {
  const [status, setStatus] = useState("connecting");
  const [runStatus, setRunStatus] = useState("loading");
  const [taskId, setTaskId] = useState<string | null>(null);
  const [tools, setTools] = useState<ToolEntry[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactRef[]>([]);
  // Measured capture state, kept apart from tool/artifact evidence.
  const [capture, setCapture] = useState<CaptureHealth | null>(null);
  const [selectedArtifact, setSelectedArtifact] = useState<ArtifactBody | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setStatus("connecting");
    setError("");
    setSelectedArtifact(null);
    const url = `/v1/projects/${encodeURIComponent(project)}/runs/${encodeURIComponent(runId)}:stream`;
    const source = new EventSource(url, {withCredentials: true});

    const onSnapshot = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        setStatus("live");
        setRunStatus(data.status ?? "unknown");
        setTaskId(data.task_id ?? null);
        setTools(Array.isArray(data.tools) ? data.tools : []);
        setArtifacts(Array.isArray(data.artifacts) ? data.artifacts : []);
        setCapture(asCapture(data.capture_health));
      } catch {
        setError("Malformed run snapshot frame.");
      }
    };

    const onRunStatus = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        setRunStatus(data.status ?? "unknown");
        setTaskId(data.task_id ?? null);
      } catch {
        /* ignore malformed frame */
      }
    };

    const onToolEvent = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        const tool: ToolEntry = data.tool;
        if (!tool) return;
        const tid = data.tool_call_id ?? tool.tool_call_id ?? tool.id;
        setTools(prev => {
          const idx = prev.findIndex(item => (item.tool_call_id ?? item.id) === tid);
          if (idx === -1) return [...prev, tool];
          const next = [...prev];
          next[idx] = tool;
          return next;
        });
      } catch {
        /* ignore malformed frame */
      }
    };

    const onArtifact = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data);
        const art: ArtifactRef = data.artifact;
        if (!art) return;
        setArtifacts(prev => {
          const idx = prev.findIndex(item => item.id === art.id);
          if (idx === -1) return [...prev, art];
          const next = [...prev];
          next[idx] = art;
          return next;
        });
      } catch {
        /* ignore malformed frame */
      }
    };

    const onCapture = (event: MessageEvent) => {
      try {
        const next = asCapture(JSON.parse(event.data).capture_health);
        if (next) setCapture(next);
      } catch {
        /* ignore malformed frame */
      }
    };

    const onRevokeFrame = () => {
      source.close();
      setStatus("revoked");
      setTools([]);
      setArtifacts([]);
      setCapture(null);
      setSelectedArtifact(null);
      setError("Access to this run was revoked.");
      onRevoked?.();
    };

    source.addEventListener("run.snapshot", onSnapshot as EventListener);
    source.addEventListener("run.status", onRunStatus as EventListener);
    source.addEventListener("tool.started", onToolEvent as EventListener);
    source.addEventListener("tool.progressed", onToolEvent as EventListener);
    source.addEventListener("tool.completed", onToolEvent as EventListener);
    source.addEventListener("artifact.created", onArtifact as EventListener);
    source.addEventListener("capture.changed", onCapture as EventListener);
    source.addEventListener("revoked", onRevokeFrame as EventListener);
    source.onerror = () => {
      setStatus(prev => (prev === "revoked" ? "revoked" : "reconnecting"));
    };

    return () => {
      source.close();
    };
  }, [project, runId, onRevoked]);

  async function inspectArtifact(artifactId: string) {
    try {
      const data = await api<ArtifactBody>(`artifacts/${encodeURIComponent(artifactId)}`);
      setSelectedArtifact(data);
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <section className="run-cockpit" aria-label="Live run cockpit">
      <div className="timeline-heading">
        <div>
          <p className="eyebrow">LIVE RUN COCKPIT</p>
          <h1>{agentName ? `${agentName} · ` : ""}<code>{runId}</code></h1>
        </div>
        <div className="run-cockpit-actions">
          <span className={`connection ${status === "live" ? "live" : ""}`} role="status">
            <Activity className="ui-icon" aria-hidden="true"/> {status} · {runStatus}
          </span>
          <button type="button" onClick={onOpenCoordination}>Steer / Control</button>
          <button type="button" onClick={onBack}>
            <ArrowLeft className="ui-icon" aria-hidden="true"/> Back
          </button>
        </div>
      </div>
      {taskId && <p className="muted">Linked task: <code>{taskId}</code></p>}
      {error && <div className="error" role="alert">{error}</div>}
      <section className="run-capture" aria-label="Capture health" data-testid="run-capture"
        data-state={capture?.state ?? "unreported"}>
        <h2>Capture</h2>
        <p className={`run-capture-line run-capture--${capture?.state ?? "unreported"}`}
          data-testid="run-capture-summary" role="status">{captureSummary(capture)}</p>
        <p className="muted run-capture-basis">
          Capture is a measurement of this run's own event stream, separate from presence
          and from anything the agent reported about its work.
        </p>
        {Boolean(capture?.missing_source_sequences?.length) && <ul className="run-capture-gaps"
          data-testid="run-capture-gaps">
          {capture!.missing_source_sequences!.map(gap => <li key={`${gap.source_id}:${gap.from}`}>
            <code>{gap.source_id}</code> missing sequences {gap.from} to {gap.to}
          </li>)}
        </ul>}
        {capture?.missing_sequences_truncated && <p className="run-capture-more" data-testid="run-capture-truncated">
          More missing ranges were reported than are shown here; the list is capped.
        </p>}
        {capture?.quarantined_event_count !== null && capture?.quarantined_event_count !== undefined
          && <p className="run-capture-quarantine" data-testid="run-capture-quarantined">
          {capture.quarantined_event_count} quarantined {capture.quarantined_event_count === 1 ? "event" : "events"}
        </p>}
      </section>
      <div className="run-cockpit-grid">
        <div className="run-panel">
          <h2><Wrench className="ui-icon" aria-hidden="true"/> Tool Trajectory ({tools.length})</h2>
          {tools.length === 0
            ? <p className="muted">No tool calls recorded for this run yet.</p>
            : <ul className="run-tool-list">
                {tools.map((tool, index) => (
                  <li key={tool.tool_call_id ?? tool.id ?? index} className="run-tool-card">
                    <div className="run-tool-head">
                      <strong>{tool.name ?? "tool"}</strong>
                      <span className={`run-tool-badge status-${tool.status ?? "unknown"}`}>
                        {tool.status ?? "unknown"}
                      </span>
                    </div>
                    {tool.history && tool.history.length > 0 && (
                      <details>
                        <summary>{tool.history.length} progress events</summary>
                        <ul>
                          {tool.history.map((entry, idx) => (
                            <li key={idx}>{entry.status ?? "update"} {entry.at ? `· ${entry.at}` : ""} {entry.message ?? ""}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                ))}
              </ul>}
        </div>
        <div className="run-panel">
          <h2><FileCode2 className="ui-icon" aria-hidden="true"/> Artifacts &amp; Diffs ({artifacts.length})</h2>
          {artifacts.length === 0
            ? <p className="muted">No produced artifacts linked to this run yet.</p>
            : <ul className="run-artifact-list">
                {artifacts.map(art => (
                  <li key={art.id}>
                    <button type="button" onClick={() => void inspectArtifact(art.id)}>
                      <Terminal className="ui-icon" aria-hidden="true"/> {art.title ?? art.id}
                      <span className="muted"> · {art.kind ?? "artifact"}</span>
                    </button>
                  </li>
                ))}
              </ul>}
          {selectedArtifact && (
            <div className="run-artifact-viewer">
              <h3>{selectedArtifact.title ?? selectedArtifact.id}</h3>
              <RichText text={selectedArtifact.content?.text ?? "(empty artifact)"}/>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
