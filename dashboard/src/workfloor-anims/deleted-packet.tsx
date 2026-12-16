import type { CSSProperties } from "react";
import type { WorkfloorCard } from "../workfloor-model";
import "./deleted-packet.css";

export const meta = {
  key: "deleted-packet",
  kind: "deleted",
  durationMs: 1480,
  label: "Log-off packet",
} as const;

// 10x7 pixel courier envelope (stage cell = 5px -> 50x35 box at the sprite spot).
const ENV_MAP = [
  "##########",
  "#kkkkkkkk#",
  "#k#kkkk#k#",
  "#kk#kk#kk#",
  "#kkk##kkk#",
  "#kkkkkkkk#",
  "##########",
] as const;

const ENV_PALETTE: Record<string, string> = {
  "#": "#05070f",
  k: "#f2cc8f",
};

type EnvRect = { x: number; y: number; w: number; fill: string };

function envRects(): EnvRect[] {
  const out: EnvRect[] = [];
  for (let y = 0; y < ENV_MAP.length; y++) {
    const row = ENV_MAP[y];
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      let n = 1;
      while (x + n < row.length && row[x + n] === ch) n++;
      out.push({ x, y, w: n, fill: ENV_PALETTE[ch] ?? "#ff00ff" });
      x += n;
    }
  }
  return out;
}

const ENV_RECTS = envRects();

// One segment per light tube cell; each flickers out on a staggered delay.
const SEGMENT_DELAYS = [0, 85, 170, 255, 340, 425] as const;

export default function Fx({ card }: { card: WorkfloorCard }) {
  return (
    <span className="wf-anim-root" aria-hidden="true" data-agent={card.id}>
      <span className="wf-pkt-tube">
        {SEGMENT_DELAYS.map((delay) => (
          <i key={delay} style={{ "--sd": `${delay}ms` } as CSSProperties} />
        ))}
      </span>
      <span className="wf-pkt-courier">
        <svg
          className="wf-pkt-env"
          viewBox="0 0 10 7"
          width="50"
          height="35"
          preserveAspectRatio="none"
          shapeRendering="crispEdges"
          aria-hidden="true"
          focusable="false"
        >
          {ENV_RECTS.map((rect, index) => (
            <rect
              key={index}
              x={rect.x}
              y={rect.y}
              width={rect.w}
              height="1"
              style={{ fill: rect.fill }}
            />
          ))}
        </svg>
      </span>
    </span>
  );
}
