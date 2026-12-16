import type { CSSProperties } from "react";
import type { WorkfloorCard } from "../workfloor-model";
import { pixelSprite, spriteRects } from "../workfloor-model";
import "./deleted-vhs.css";

export const meta = {
  key: "deleted-vhs",
  kind: "deleted",
  durationMs: 1240,
  label: "VHS glitch collapse",
} as const;

// Five horizontal bands over the 50x55 sprite box (stage x 23..73, y 1..56).
// y is relative to the sprite box top; tx is the tear distance in stage px.
const BANDS = [
  { y: 0, h: 11, tx: 11 },
  { y: 11, h: 11, tx: -16 },
  { y: 22, h: 11, tx: 9 },
  { y: 33, h: 11, tx: -20 },
  { y: 44, h: 11, tx: 14 },
] as const;

const GHOST_RED = "#ff3b5c";
const GHOST_CYAN = "#39e6ff";
const SPRITE_CHARS = "hHbsemgc";

function flatPalette(color: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const ch of SPRITE_CHARS) out[ch] = color;
  return out;
}

function SpriteClone({
  rows,
  palette,
  className,
}: {
  rows: readonly string[];
  palette: Record<string, string>;
  className?: string;
}) {
  return (
    <svg
      className={className}
      viewBox="0 0 10 11"
      width="50"
      height="55"
      preserveAspectRatio="none"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      {spriteRects(rows, palette).map((rect, index) => (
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
  );
}

export default function Fx({ card }: { card: WorkfloorCard }) {
  const sprite = pixelSprite(card.id);
  return (
    <span className="wf-anim-root" aria-hidden="true" data-agent={card.id}>
      <span className="wf-vhs-ghost wf-vhs-ghost-r">
        <SpriteClone rows={sprite.rows} palette={flatPalette(GHOST_RED)} />
      </span>
      <span className="wf-vhs-ghost wf-vhs-ghost-c">
        <SpriteClone rows={sprite.rows} palette={flatPalette(GHOST_CYAN)} />
      </span>
      {BANDS.map((band, index) => (
        <span
          key={band.y}
          className="wf-vhs-slice"
          style={
            {
              top: `${1 + band.y}px`,
              height: `${band.h}px`,
              "--tx": `${band.tx}px`,
              "--sd": `${index * 30}ms`,
            } as CSSProperties
          }
        >
          <span className="wf-vhs-slice-in" style={{ top: `${-band.y}px` }}>
            <SpriteClone rows={sprite.rows} palette={sprite.palette} />
          </span>
        </span>
      ))}
      <i className="wf-vhs-static" />
    </span>
  );
}
