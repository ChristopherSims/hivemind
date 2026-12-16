/**
 * Workfloor ADDED animation "added-crt" (CRT POWER-ON), ported from
 * sketches/workfloor/29-neon-agent-added-7.html card 02.
 *
 * Only the agent sprite (.pxav) boots like an old CRT: it collapses to a scanline,
 * snaps open in stepped scaleY jumps, over-brightens, then degauss wobbles back to
 * full picture. A crisp glowing CRT line snaps across the sprite centre and a soft
 * screen flash washes the sprite box. Desk, plate, bubble and room stay steady, and
 * the last frame equals the normal resting station.
 *
 * Styling and keyframes live in added-crt.css, scoped under
 * .workfloor[data-wf-theme="neon"] .wf-neon .station.wf-anim-added-crt.
 */
import type { WorkfloorCard } from "../workfloor-model";
import "./added-crt.css";

export const meta = {
  key: "added-crt",
  kind: "added",
  durationMs: 940,
  label: "CRT power-on",
} as const;

export default function Fx({card}: {card: WorkfloorCard}) {
  return (
    <span className="wf-anim-root" aria-hidden="true" data-fx="added-crt" data-agent={card.id}>
      <i className="crt-flash" />
      <i className="crt-line" />
    </span>
  );
}
