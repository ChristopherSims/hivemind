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

type Props = {
  project: string;
  runId: string;
  agentName?: string;
  onBack: () => void;
  onOpenCoordination: () => void;
  onRevoked?: () => void;
};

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

    const onRevokeFrame = () => {
      source.close();
      setStatus("revoked");
      setTools([]);
      setArtifacts([]);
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
