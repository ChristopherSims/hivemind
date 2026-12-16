import type { CSSProperties } from "react";
import type { WorkfloorCard } from "../workfloor-model";
import "./deleted-beam.css";

export const meta = {
  key: "deleted-beam",
  kind: "deleted",
  durationMs: 1300,
  label: "Teleporter beam-out",
} as const;

type Spark = {
  x: number;
  y: number;
  dx: number;
  dy: number;
  delay: number;
  color: string;
};

// Offsets from the spark ring centre (x = 48px, y = 4px) in stage coordinates.
const SPARKS: Spark[] = [
  {x: -28, y: -2, dx: -16, dy: -8, delay: 800, color: "#d8f2ff"},
  {x: 26, y: -2, dx: 16, dy: -8, delay: 810, color: "#d8f2ff"},
  {x: -20, y: 2, dx: -14, dy: 10, delay: 830, color: "#f2cc8f"},
  {x: 18, y: 2, dx: 14, dy: 10, delay: 840, color: "#f2cc8f"},
  {x: -8, y: -4, dx: -6, dy: -14, delay: 820, color: "#ffffff"},
  {x: 8, y: -4, dx: 6, dy: -14, delay: 820, color: "#ffffff"},
  {x: -32, y: 4, dx: -14, dy: 4, delay: 850, color: "#5be7ff"},
  {x: 30, y: 4, dx: 12, dy: 4, delay: 860, color: "#5be7ff"},
];

export default function Fx({card}: {card: WorkfloorCard}) {
  return (
    <span className="wf-anim-root" aria-hidden="true" data-agent={card.id}>
      <span className="wf-dbeam-beam">
        <i className="wf-dbeam-scan" />
      </span>
      <i className="wf-dbeam-line" />
      <i className="wf-dbeam-ring wf-dbeam-ring-top" />
      <i className="wf-dbeam-ring wf-dbeam-ring-base" />
      {SPARKS.map((spark, index) => (
        <i
          key={index}
          className="wf-dbeam-spark"
          style={{
            "--x": `${spark.x}px`,
            "--y": `${spark.y}px`,
            "--dx": `${spark.dx}px`,
            "--dy": `${spark.dy}px`,
            "--d": `${spark.delay}ms`,
            "--c": spark.color,
          } as CSSProperties}
        />
      ))}
    </span>
  );
}
