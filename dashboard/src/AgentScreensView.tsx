/**
 * Main-shell "Agent screens" tab: every project agent's latest screen in one grid.
 *
 * Roster comes from the same live studio projection the Workfloor uses; frames come
 * from the bounded latest-wins index. Frames are runtime-provided telemetry, not
 * evidence, and a missing frame renders an explicit empty tile.
 */
import React from "react";
import {AgentScreenGrid} from "./AgentScreenGrid";
import {useStudio} from "./useStudio";
import {useAgentScreens} from "./screens";
import "./agent-screens.css";

export type AgentScreensViewProps = {
  project: string;
  pollMs?: number;
  onOpenAgent: (agentId: string) => void;
  onError?: (message: string) => void;
};

export function AgentScreensView({project, pollMs = 2000, onOpenAgent, onError}
  : AgentScreensViewProps) {
  const studio = useStudio({project, onError});
  const {screens, error: screensError} = useAgentScreens(project, pollMs);
  const agents = studio.snapshot?.agents ?? [];
  return (
    <section className="agent-screens-view" data-testid="agent-screens-view"
      aria-label="Agent screens">
      <header className="agent-screens-head">
        <div>
          <h1>Agent screens</h1>
          <p className="muted">Latest runtime-provided frame per agent · not evidence</p>
        </div>
        <span className="agent-screens-count" data-testid="agent-screens-count">
          {agents.length} agents · {screens.size} screens
        </span>
      </header>
      {studio.error && <div className="agent-screens-error" role="alert"
        data-testid="agent-screens-error">
        <p>{studio.error}</p>
        <button type="button" onClick={() => void studio.refresh()}>Retry</button>
      </div>}
      {screensError && <p className="agent-screens-error" role="alert">{screensError}</p>}
      {studio.loading && !studio.snapshot
        ? <p className="muted" role="status">Loading agents...</p>
        : !studio.error && agents.length === 0
          ? <p className="muted">No agents in this project yet.</p>
          : <AgentScreenGrid project={project} agents={agents} screens={screens}
              onOpenAgent={onOpenAgent} />}
    </section>
  );
}
