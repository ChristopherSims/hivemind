import type { WorkfloorCard } from "../workfloor-model";
import "./added-print.css";

/**
 * PRINT HEAD BUILD (sketch 29, card 03) for the real 96x84 stage.
 * A gantry print head sweeps the sprite box (x 23..73) four times on a thin rail
 * while the real .pxav reveals bottom-up in four stepped clip-path layers; one
 * small puff marks each pass and four tiny pips light with the layers. All
 * overlay nodes fade out before durationMs so the station ends fully normal.
 */
export const meta = {
  key: "added-print",
  kind: "added",
  durationMs: 1160,
  label: "Print head build",
} as const;

/** Pip delays: each pip lights (90ms step) as its layer completes at 260/480/700/920ms. */
const PIP_DELAYS_MS = [170, 390, 610, 830];

/** One puff per pass at the head's end-of-pass corner, stage px, 180ms each. */
const PUFFS = [
  {left: 64, top: 43, delayMs: 240},
  {left: 22, top: 29, delayMs: 460},
  {left: 64, top: 16, delayMs: 680},
  {left: 22, top: 3, delayMs: 900},
];

export default function Fx({card}: {card: WorkfloorCard}) {
  return (
    <span className="wf-anim-root" aria-hidden="true" data-fx={card.id}>
      <i className="wf-print-bed" />
      <i className="wf-print-rail" />
      <i className="wf-print-head" />
      <span className="wf-print-pips">
        {PIP_DELAYS_MS.map((delay, i) => (
          <i key={i} className="wf-print-pip" style={{animationDelay: `${delay}ms`}} />
        ))}
      </span>
      {PUFFS.map(puff => (
        <i key={puff.delayMs} className="wf-print-puff"
          style={{left: `${puff.left}px`, top: `${puff.top}px`, animationDelay: `${puff.delayMs}ms`}} />
      ))}
    </span>
  );
}
