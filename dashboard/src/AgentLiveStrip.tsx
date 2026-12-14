/**
 * Compact live indicator for one agent, shared by the roster card, the per-agent
 * tab header, and the studio itself.
 *
 * It renders only what the studio projection measured: heartbeat presence, the
 * reported current tool, the reported summary, and the count of observed edits.
 * No label here implies verification, and unknown stays unknown.
 */
import React from "react";
import {Activity} from "lucide-react";
import {activityLine, captureNote, isLive, presenceLabel, type StudioAgent} from "./agent-studio";
import "./agent-studio.css";

export function PresencePip({agent}: {agent: Pick<StudioAgent, "presence">}) {
  return <span className="studio-pip" data-presence={agent.presence} role="img"
    aria-label={presenceLabel(agent)}/>;
}

/**
 * Capture indicator: measured state only. A degraded or unmeasured capture path is
 * never drawn as healthy, and the gap detail says what the runtime reported missing.
 */
export function CaptureTag({agent, compact = false}: {agent: StudioAgent; compact?: boolean}) {
  const note = captureNote(agent);
  if (!note) return null;
  return <span className="studio-capture" data-testid="agent-live-capture" data-state={note.state}
    role="img" aria-label={note.detail ? `${note.label}: ${note.detail}` : note.label}
    title={note.detail ? `${note.label} — ${note.detail}` : note.label}>
    {compact ? (note.state === "healthy" ? "capture ok" : note.state === "gaps"
      ? "capture gaps" : "capture ?") : note.label}
    {!compact && note.detail && <span className="studio-capture-detail"> · {note.detail}</span>}
  </span>;
}

export function AgentLiveStrip({agent, onOpenRun, onOpenStudio, onOpenAgent}: {
  agent: StudioAgent;
  onOpenRun?: (runId: string) => void;
  onOpenStudio?: () => void;
  onOpenAgent?: () => void;
}) {
  return <div className="studio-live-strip" data-testid="agent-live-strip" data-agent={agent.id}
    data-presence={agent.presence} data-live={isLive(agent) ? "true" : "false"}>
    <PresencePip agent={agent}/>
    <span className="studio-live-state">{presenceLabel(agent)}</span>
    <CaptureTag agent={agent} compact/>
    {agent.current_tool && <span className="studio-live-tool" data-testid="agent-live-tool">
      <Activity className="ui-icon" aria-hidden="true"/>{agent.current_tool.name}</span>}
    <span className="studio-live-line">{activityLine(agent)}</span>
    {agent.recent_edits.length > 0 && <span className="studio-live-edits">
      {agent.recent_edits.length} edit{agent.recent_edits.length === 1 ? "" : "s"}</span>}
    <span className="studio-live-actions">
      {agent.run_id && onOpenRun && <button type="button"
        onClick={() => onOpenRun(agent.run_id!)}>Live run</button>}
      {onOpenStudio && <button type="button" onClick={onOpenStudio}>Studio</button>}
      {onOpenAgent && <button type="button" onClick={onOpenAgent}>Open</button>}
    </span>
  </div>;
}
