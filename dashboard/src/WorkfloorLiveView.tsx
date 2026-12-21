/**
 * Workfloor live view overlay: one agent's latest screen frame enlarged over the
 * floor. Opened from a station's right-click menu (Screen) or from the station
 * panel's live frame; clicking off the card, pressing Escape or Close dismisses it.
 * The frame keeps updating while open because the Workfloor polls the screen index.
 */
import React, {useEffect, useRef} from "react";
import {ageLabel} from "./agent-studio";
import {screenUrl, type AgentScreen} from "./screens";
import {ComputerUseIcon} from "./ComputerUseIcon";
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
};

export function WorkfloorLiveView({project, agent, runtime, bindingRuntime, state, screen, onClose}
  : WorkfloorLiveViewProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus({preventScroll: true});
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return (
    <div className="wf-live-view" data-testid="wf-live-view" role="dialog" aria-modal="true"
      aria-label={`Live screen of ${agent.name}`}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="wf-live-view-card">
        <header className="wf-live-view-head">
          <h2>{agent.name}<ComputerUseIcon runtime={runtime} bindingRuntime={bindingRuntime}
            state={state} /> <span>· Live screen</span></h2>
          <button type="button" ref={closeRef} className="wf-live-view-close"
            onClick={onClose}>Close</button>
        </header>
        {screen
          ? <img className="wf-live-view-img" src={screenUrl(project, agent.id, screen.sha256)}
              alt={screen.alt_text || `Live screen of ${agent.name}`} />
          : <p className="wf-live-view-empty" role="status">No screen yet for {agent.name}.</p>}
        <footer className="wf-live-view-meta">
          {screen
            ? `Runtime-provided frame · ${ageLabel(screen.updated_at)} · not evidence`
            : "The runtime has not published a frame for this agent yet."}
        </footer>
      </div>
    </div>
  );
}
