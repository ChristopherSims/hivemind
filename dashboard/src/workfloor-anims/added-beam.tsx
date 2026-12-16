import type { CSSProperties } from "react";
import type { WorkfloorCard } from "../workfloor-model";
import "./added-beam.css";

export const meta = {
  key: "added-beam",
  kind: "added",
  durationMs: 1140,
  label: "Transporter beam",
} as const;

type Spark = {
  x: number;
  y: number;
  dx: number;
  dy: number;
  delay: number;
};

// Offsets are relative to the sprite box centre (x = 48px) and its top (y = 1px) in stage coords.
const SPARKS: Spark[] = [
  {x: -24, y: 6, dx: -34, dy: -26, delay: 300},
  {x: 22, y: 4, dx: 36, dy: -22, delay: 330},
  {x: -28, y: 30, dx: -42, dy: 10, delay: 420},
  {x: 26, y: 26, dx: 40, dy: 16, delay: 450},
  {x: -10, y: -2, dx: -14, dy: -34, delay: 360},
  {x: 12, y: -2, dx: 18, dy: -32, delay: 380},
  {x: -20, y: 52, dx: -30, dy: 22, delay: 520},
  {x: 18, y: 56, dx: 30, dy: 26, delay: 560},
];

export default function Fx({card}: {card: WorkfloorCard}) {
  return (
    <span className="wf-anim-root" aria-hidden="true" data-agent={card.id}>
      <i className="wf-beam-pillar" />
      <i className="wf-beam-ring" />
      <i className="wf-beam-flash" />
      <i className="wf-beam-scan" />
      {SPARKS.map((spark, index) => (
        <i
          key={index}
          className="wf-beam-spark"
          style={{
            "--x": `${spark.x}px`,
            "--y": `${spark.y}px`,
            "--dx": `${spark.dx}px`,
            "--dy": `${spark.dy}px`,
            "--d": `${spark.delay}ms`,
          } as CSSProperties}
        />
      ))}
    </span>
  );
}
