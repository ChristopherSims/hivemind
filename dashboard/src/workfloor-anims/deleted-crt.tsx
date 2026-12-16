import type { WorkfloorCard } from "../workfloor-model";
import "./deleted-crt.css";

export const meta = {
  key: "deleted-crt",
  kind: "deleted",
  durationMs: 1300,
  label: "CRT power-off",
} as const;

export default function Fx({ card }: { card: WorkfloorCard }) {
  return (
    <span className="wf-anim-root" aria-hidden="true" data-agent={card.id}>
      <i className="wf-crt-line" />
      <i className="wf-crt-dot" />
      <i className="wf-crt-after" />
    </span>
  );
}
