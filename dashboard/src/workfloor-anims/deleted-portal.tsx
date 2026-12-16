import type { WorkfloorCard } from "../workfloor-model";
import "./deleted-portal.css";

export const meta = {
  key: "deleted-portal",
  kind: "deleted",
  durationMs: 1380,
  label: "Hex portal vacuum",
} as const;

export default function Fx({ card }: { card: WorkfloorCard }) {
  return (
    <span className="wf-anim-root wf-portal-root" aria-hidden="true" data-agent-id={card.id}>
      {/* three concentric hex rings on the floor pad, centred at stage (48, 68) */}
      <span className="wf-portal-ring wf-portal-r1">
        <svg viewBox="0 0 64 40" aria-hidden="true" focusable="false">
          <polygon pathLength={100} points="1,20 16.5,3 47.5,3 63,20 47.5,37 16.5,37" />
        </svg>
      </span>
      <span className="wf-portal-ring wf-portal-r2">
        <svg viewBox="0 0 46 30" aria-hidden="true" focusable="false">
          <polygon pathLength={100} points="1,15 12,2.5 34,2.5 45,15 34,27.5 12,27.5" />
        </svg>
      </span>
      <span className="wf-portal-ring wf-portal-r3">
        <svg viewBox="0 0 28 20" aria-hidden="true" focusable="false">
          <polygon pathLength={100} points="1,10 7.5,2 20.5,2 27,10 20.5,18 7.5,18" />
        </svg>
      </span>
      {/* powered-down pad outline left behind at the end */}
      <span className="wf-portal-off">
        <svg viewBox="0 0 56 34" aria-hidden="true" focusable="false">
          <polygon points="1,17 14.5,3 41.5,3 55,17 41.5,31 14.5,31" />
        </svg>
      </span>
      {/* white / honey flare blooming at the pad centre */}
      <span className="wf-portal-flare" />
    </span>
  );
}
