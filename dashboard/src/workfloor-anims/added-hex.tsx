import type { WorkfloorCard } from "../workfloor-model";
import "./added-hex.css";

export const meta = {
  key: "added-hex",
  kind: "added",
  durationMs: 1580,
  label: "Hex pad boot",
} as const;

export default function Fx({card}: {card: WorkfloorCard}) {
  return (
    <span className="wf-anim-root wf-hex-root" aria-hidden="true" data-agent-id={card.id}>
      <span className="wf-hex-emitter" />
      <span className="wf-hex-pillar" />
      <span className="wf-hex-pad">
        <svg className="wf-hex-svg" viewBox="0 0 92 28" aria-hidden="true" focusable="false">
          <polygon className="wf-hex-o" pathLength={100} points="14,1.5 78,1.5 90,14 78,26.5 14,26.5 2,14" />
          <polygon className="wf-hex-i" points="25,6.5 67,6.5 75,14 67,21.5 25,21.5 17,14" />
          <polygon className="wf-hex-c" points="46,10 54,14 46,18 38,14" />
        </svg>
      </span>
      <span className="wf-hex-flash" />
      <span className="wf-hex-rip" />
    </span>
  );
}
