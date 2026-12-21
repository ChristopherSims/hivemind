/**
 * Workfloor "Screens" wall: an overlay dialog with one tile per agent.
 * Data is polled once by the Workfloor through `useAgentScreens` and passed down.
 * The overlay uses the shared modal-focus helper: focus stays inside the wall,
 * the floor behind it is inert, and closing returns focus to the Screens toggle.
 */
import React, {useRef} from "react";
import {AgentScreenGrid} from "./AgentScreenGrid";
import type {StudioAgent} from "./agent-studio";
import {ComputerUseLegend, isComputerUseRuntime} from "./ComputerUseIcon";
import type {AgentScreen} from "./screens";
import {useModalFocus} from "./useModalFocus";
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
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useModalFocus(dialogRef, onClose, {initialFocusRef: closeRef});
  const anyComputerUse = agents.some(agent => isComputerUseRuntime(agent.runtime)
    || isComputerUseRuntime(agent.runtime_binding?.runtime));
  return (
    <div className="wf-screens" data-testid="wf-screens-wall" data-wf-modal="true"
      role="dialog" aria-modal="true" aria-label="Live agent screens" tabIndex={-1}
      ref={dialogRef}>
      <header className="wf-screens-head">
        <h2>Agent screens</h2>
        <span className="wf-screens-count" data-testid="wf-screens-count">
          {agents.length} agents · {screens.size} screens
        </span>
        <span className="wf-screens-note" data-testid="wf-screens-note">
          Runtime-provided frames · not evidence
        </span>
        {anyComputerUse && <ComputerUseLegend className="wf-screens-legend" />}
        {error && <span className="wf-screens-error" role="alert">{error}</span>}
        <button type="button" ref={closeRef} className="wf-screens-close" onClick={onClose}>Close</button>
      </header>
      <AgentScreenGrid project={project} agents={agents} screens={screens}
        onOpenAgent={onOpenAgent} testId="wf-screen-tile" indexError={Boolean(error)} />
    </div>
  );
}
