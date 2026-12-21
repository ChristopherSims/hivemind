/**
 * Shared latest-frame grid for agent screens: one tile per agent.
 *
 * Used by the main "Agent screens" tab and the Workfloor screens wall. Tiles are
 * ordered attention-first like the studio queue, show the agent's name with the
 * computer-use marker, and render the shared AgentFrame (absent / failed / loaded).
 * Frames are runtime/agent-provided telemetry, not evidence; a tile without a frame
 * or with a failed load says so explicitly, and progress always carries the
 * self-reported qualifier.
 */
import React, {useMemo} from "react";
import {
  ageLabel, orderQueue, progressLabel, type StudioAgent,
} from "./agent-studio";
import {AgentFrame, useAgentFrame} from "./AgentFrame";
import {ComputerUseIcon, isComputerUseRuntime} from "./ComputerUseIcon";
import type {AgentScreen} from "./screens";
import "./agent-screens.css";

export type AgentScreenGridProps = {
  project: string;
  agents: StudioAgent[];
  screens: Map<string, AgentScreen>;
  onOpenAgent?: (agentId: string) => void;
  testId?: string;
  /** True while the screen index is unavailable: empty tiles say so instead of "No screen yet". */
  indexError?: boolean;
};

function humanize(value: string | null | undefined, fallback: string): string {
  const text = (value ?? "").trim();
  if (!text) return fallback;
  const words = text.replace(/[-_]+/g, " ").split(/\s+/).filter(Boolean);
  const joined = words.join(" ");
  return joined.charAt(0).toUpperCase() + joined.slice(1);
}

function ScreenTile({project, agent, screen, onOpenAgent, testId, indexError}: {
  project: string; agent: StudioAgent; screen: AgentScreen | null;
  onOpenAgent?: (agentId: string) => void; testId: string; indexError: boolean;
}) {
  const frame = useAgentFrame(screen, agent.id);
  const name = agent.display_name ?? agent.id;
  const task = agent.current_task;
  const computerUse = isComputerUseRuntime(agent.runtime)
    || isComputerUseRuntime(agent.runtime_binding?.runtime);
  const status = task
    ? humanize(task.status, "Status unknown")
    : `Presence ${humanize(agent.presence, "unknown").toLowerCase()}`;
  const progress = task ? progressLabel(task.progress) : "";
  const loaded = frame.state === "loaded" && screen;
  const frameAge = loaded ? ageLabel(screen.updated_at) : "";
  const frameStateText = frame.state === "failed"
    ? "frame unavailable"
    : frame.state === "absent"
      ? (indexError ? "screen index unavailable" : "no screen yet")
      : `frame ${frameAge}`;
  const meta = [status, progress, frameAge].filter(Boolean).join(" · ");
  const label = [
    name, computerUse ? "NOCA computer-use runtime" : "", status, progress, frameStateText,
  ].filter(Boolean).join(", ");
  const content = (
    <>
      <span className="agent-screen-name">{name}<ComputerUseIcon runtime={agent.runtime}
        bindingRuntime={agent.runtime_binding?.runtime} state={agent.runtime_binding?.state} /></span>
      <AgentFrame project={project} agentId={agent.id} agentName={name} screen={screen}
        frame={frame} className="agent-screen-frame" imgClassName="agent-screen-img"
        alt={`Screen of ${name}`}
        absentLabel={indexError ? "Screen index unavailable" : "No screen yet"} />
      <span className="agent-screen-meta">{meta}</span>
    </>
  );
  const shared = {
    className: "agent-screen-tile", "data-testid": testId, "data-agent-id": agent.id,
    "data-has-screen": screen ? "true" : "false", "data-frame-state": frame.state,
  } as const;
  return onOpenAgent
    ? <button type="button" key={agent.id} {...shared} aria-label={label}
        onClick={() => onOpenAgent(agent.id)}>{content}</button>
    : <div key={agent.id} {...shared}>{content}</div>;
}

export function AgentScreenGrid({project, agents, screens, onOpenAgent,
  testId = "agent-screen-tile", indexError = false}: AgentScreenGridProps) {
  const ordered = useMemo(() => orderQueue(agents), [agents]);
  return (
    <div className="agent-screen-grid" data-testid="agent-screen-grid">
      {ordered.map(agent => (
        <ScreenTile key={agent.id} project={project} agent={agent}
          screen={screens.get(agent.id) ?? null} onOpenAgent={onOpenAgent}
          testId={testId} indexError={indexError} />
      ))}
    </div>
  );
}
