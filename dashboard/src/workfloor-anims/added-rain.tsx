import type { CSSProperties } from "react";
import { pixelSprite, spriteRects } from "../workfloor-model";
import type { SpriteRect, WorkfloorCard } from "../workfloor-model";
import "./added-rain.css";

export const meta = {
  key: "added-rain",
  kind: "added",
  durationMs: 1400,
  label: "Data rain resolve",
} as const;

// Streak columns across the 96px stage (percent of stage width) and their order.
const RAIN_X = [6, 19, 33, 50, 66, 81, 92];
const RAIN_COLS = 5;
const SPRITE_COLS = 10;

type RainRow = { row: number; rects: SpriteRect[] };

function cssVars(vars: Record<string, string | number>): CSSProperties {
  return vars as CSSProperties;
}

/** Split the sprite rects into 5 vertical column groups, then into per-row bands so each
 *  column can lock in with a top-to-bottom scan. Rect runs are clipped at column edges. */
function columnRows(rows: readonly string[], palette: Record<string, string>): RainRow[][] {
  const rects = spriteRects(rows, palette);
  const cols: RainRow[][] = [];
  for (let ci = 0; ci < RAIN_COLS; ci += 1) {
    const x0 = Math.round((ci * SPRITE_COLS) / RAIN_COLS);
    const x1 = Math.round(((ci + 1) * SPRITE_COLS) / RAIN_COLS);
    const byRow = new Map<number, SpriteRect[]>();
    for (const rect of rects) {
      const a = Math.max(rect.x, x0);
      const b = Math.min(rect.x + rect.w, x1);
      if (b <= a) continue;
      const clipped: SpriteRect = { x: a, y: rect.y, w: b - a, fill: rect.fill };
      const list = byRow.get(rect.y);
      if (list) list.push(clipped);
      else byRow.set(rect.y, [clipped]);
    }
    cols.push(
      [...byRow.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([row, bandRects]) => ({ row, rects: bandRects })),
    );
  }
  return cols;
}

/** Seven falling code streaks with varied heights and delays, agent colour alternating honey. */
function rainStreaks() {
  return RAIN_X.map((x, i) => {
    const height = 46 + ((i * 17) % 34);
    const color = i % 3 === 1 ? "var(--wf-honey, #f2cc8f)" : "var(--ac, #7aa2ff)";
    const gap = 16 + (i % 3) * 4;
    return (
      <i key={i} className="wf-rain-streak" style={cssVars({
        left: `${x}%`,
        height: `${height}px`,
        background: `repeating-linear-gradient(180deg, ${color} 0 8px, transparent 8px ${gap}px)`,
        "--d": `${i * 46}ms`,
      })} />
    );
  });
}

export default function AddedRainFx({ card }: { card: WorkfloorCard }) {
  const sprite = pixelSprite(card.id);
  const cols = columnRows(sprite.rows, sprite.palette);
  return (
    <span className="wf-anim-root" aria-hidden="true">
      {rainStreaks()}
      <svg className="wf-rain-clone" viewBox="0 0 10 11" width={50} height={55}
        preserveAspectRatio="none" shapeRendering="crispEdges" aria-hidden="true" focusable="false">
        {cols.map((rows, ci) => (
          <g key={ci} className="wf-rain-col" style={cssVars({"--i": ci})}>
            {rows.map(({ row, rects }) => (
              <g key={row} className="wf-rain-row" style={cssVars({"--r": row})}>
                {rects.map((r, ri) => (
                  <rect key={ri} x={r.x} y={r.y} width={r.w} height={1} style={{fill: r.fill}} />
                ))}
              </g>
            ))}
          </g>
        ))}
      </svg>
      <i className="wf-rain-ring" />
      <i className="wf-rain-flash" />
    </span>
  );
}
