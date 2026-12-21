/**
 * Workfloor "Screens" wall: an overlay dialog with one tile per agent.
 * Data is polled once by the Workfloor through `useAgentScreens` and passed down.
 */
import React, {useEffect, useRef} from "react";
import {AgentScreenGrid} from "./AgentScreenGrid";
import type {StudioAgent} from "./agent-studio";
import type {AgentScreen} from "./screens";
import "./workfloor-screens.css";

export type WorkfloorScreensProps = {
  project: string;
  agents: StudioAgent[];
  screens: Map<string, AgentScreen>;
  error?: string;
  onOpenAgent: (agentId: string) => void;
  onClose: () => void;
};

export function WorkfloorScreens({project, agents, screens, error = "", onOpenAgent, onClose}
  : WorkfloorScreensProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="wf-screens" data-testid="wf-screens-wall" role="dialog" aria-modal="true"
      aria-label="Live agent screens">
      <header className="wf-screens-head">
        <h2>Agent screens</h2>
        <span className="wf-screens-count" data-testid="wf-screens-count">
          {agents.length} agents · {screens.size} screens
        </span>
        {error && <span className="wf-screens-error" role="alert">{error}</span>}
        <button type="button" ref={closeRef} className="wf-screens-close" onClick={onClose}>Close</button>
      </header>
      <AgentScreenGrid project={project} agents={agents} screens={screens}
        onOpenAgent={onOpenAgent} testId="wf-screen-tile" />
    </div>
  );
}
