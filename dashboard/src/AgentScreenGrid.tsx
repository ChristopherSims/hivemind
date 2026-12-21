/**
 * Shared latest-frame grid for agent screens: one tile per agent.
 *
 * Used by the main "Agent screens" tab and the Workfloor screens wall. Frames are
 * runtime/agent-provided telemetry, not evidence; a tile without a frame says so,
 * and a frame that fails to load falls back to that same empty state.
 */
import React, {useState} from "react";
import {ageLabel, type StudioAgent} from "./agent-studio";
import {screenUrl, type AgentScreen} from "./screens";
import {ComputerUseIcon} from "./ComputerUseIcon";
import "./agent-screens.css";

export type AgentScreenGridProps = {
  project: string;
  agents: StudioAgent[];
  screens: Map<string, AgentScreen>;
  onOpenAgent?: (agentId: string) => void;
  testId?: string;
};

export function AgentScreenGrid({project, agents, screens, onOpenAgent,
  testId = "agent-screen-tile"}: AgentScreenGridProps) {
  const [broken, setBroken] = useState<Set<string>>(new Set());
  return (
    <div className="agent-screen-grid" data-testid="agent-screen-grid">
      {agents.map(agent => {
        const screen = screens.get(agent.id);
        const key = screen ? `${agent.id}:${screen.sha256}` : "";
        const showImage = Boolean(screen) && !broken.has(key);
        const task = agent.current_task;
        const content = (
          <>
            <span className="agent-screen-name">{agent.display_name ?? agent.id}<ComputerUseIcon
              runtime={agent.runtime} bindingRuntime={agent.runtime_binding?.runtime}
              state={agent.runtime_binding?.state} /></span>
            {showImage && screen
              ? <img className="agent-screen-img" src={screenUrl(project, agent.id, screen.sha256)}
                  alt={screen.alt_text || `Screen of ${agent.display_name ?? agent.id}`}
                  onError={() => setBroken(previous => new Set(previous).add(key))} />
              : <span className="agent-screen-empty">No screen yet</span>}
            <span className="agent-screen-meta">
              {task ? `${task.status} · ${task.progress === null || task.progress === undefined
                ? "PROGRESS UNKNOWN" : task.progress + "%"}` : `presence ${agent.presence ?? "unknown"}`}
              {screen ? ` · ${ageLabel(screen.updated_at)}` : ""}
            </span>
          </>
        );
        return onOpenAgent
          ? <button type="button" key={agent.id} className="agent-screen-tile"
              data-testid={testId} data-agent-id={agent.id}
              data-has-screen={screen ? "true" : "false"}
              onClick={() => onOpenAgent(agent.id)}>{content}</button>
          : <div key={agent.id} className="agent-screen-tile" data-testid={testId}
              data-agent-id={agent.id} data-has-screen={screen ? "true" : "false"}>{content}</div>;
      })}
    </div>
  );
}
