/**
 * Workfloor live view overlay: one agent's latest screen frame enlarged over the
 * floor. Opened from a station's right-click menu (Screen) or from the station
 * panel's live frame; clicking off the card, pressing Escape or Close dismisses it.
 * The frame keeps updating while open because the Workfloor polls the screen index.
 * Focus is contained while open and returns to the invoking control on close.
 */
import React, {useRef} from "react";
import {ageLabel} from "./agent-studio";
import {AgentFrame, useAgentFrame} from "./AgentFrame";
import {ComputerUseIcon} from "./ComputerUseIcon";
import type {AgentScreen} from "./screens";
import {useModalFocus} from "./useModalFocus";
import "./workfloor-screens.css";

export type WorkfloorLiveViewProps = {
  project: string;
  agent: {id: string; name: string};
  /** The agent's runtime and binding runtime, shown as the computer-use glyph. */
  runtime?: string | null;
  bindingRuntime?: string | null;
  state?: string | null;
  screen: AgentScreen | null;
  onClose: () => void;
  /** Fallback focus target when the opener (for example a context-menu item) is gone. */
  returnFocus?: () => HTMLElement | null;
};

export function WorkfloorLiveView({project, agent, runtime, bindingRuntime, state, screen, onClose,
  returnFocus}: WorkfloorLiveViewProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useModalFocus(dialogRef, onClose, {initialFocusRef: closeRef, returnFocus});
  const frame = useAgentFrame(screen, agent.id);
  const meta = frame.state === "loaded" && screen
    ? `Runtime-provided frame · ${ageLabel(screen.updated_at)} · not evidence`
    : frame.state === "failed"
      ? "Runtime-provided frame unavailable · retrying on the next poll · not evidence"
      : "The runtime has not published a frame for this agent yet · not evidence";
  return (
    <div className="wf-live-view" data-testid="wf-live-view" data-wf-modal="true"
      role="dialog" aria-modal="true" aria-label={`Live screen of ${agent.name}`}
      tabIndex={-1} ref={dialogRef}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="wf-live-view-card">
        <header className="wf-live-view-head">
          <h2>{agent.name}<ComputerUseIcon runtime={runtime} bindingRuntime={bindingRuntime}
            state={state} /> <span>· Live screen</span></h2>
          <button type="button" ref={closeRef} className="wf-live-view-close"
            onClick={onClose}>Close</button>
        </header>
        <AgentFrame project={project} agentId={agent.id} agentName={agent.name} screen={screen}
          frame={frame} imgClassName="wf-live-view-img" emptyClassName="wf-live-view-empty"
          absentLabel={`No screen yet for ${agent.name}`}
          alt={screen?.alt_text || `Live screen of ${agent.name}`} />
        <footer className="wf-live-view-meta">{meta}</footer>
      </div>
    </div>
  );
}
