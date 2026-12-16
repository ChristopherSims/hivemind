import type { CSSProperties } from "react";
import { pixelSprite } from "../workfloor-model";
import type { WorkfloorCard } from "../workfloor-model";
import "./deleted-dissolve.css";

export const meta = {
  key: "deleted-dissolve",
  kind: "deleted",
  durationMs: 1340,
  label: "Pixel dissolve",
} as const;

type Tile = {
  x: number;
  y: number;
  fill: string;
  dx: number;
  dy: number;
  delayMs: number;
};

// Deterministic pseudo-random from the sketch's rnd(n).
function rnd(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

// Every filled cell of the agent sprite becomes a 5x5 tile in stage coordinates
// (left 23 + x*5, top 1 + y*5), with its own drift and stagger.
function buildTiles(card: WorkfloorCard): Tile[] {
  const sprite = pixelSprite(card.id);
  const tiles: Tile[] = [];
  for (let y = 0; y < sprite.rows.length; y += 1) {
    const row = sprite.rows[y];
    for (let x = 0; x < row.length; x += 1) {
      const ch = row[x];
      if (ch === ".") continue;
      const r1 = rnd(x * 13 + y * 7 + 3);
      const r2 = rnd(x * 5 + y * 17 + 9);
      const r3 = rnd(x * 11 + y * 3 + 21);
      tiles.push({
        x,
        y,
        fill: sprite.palette[ch] ?? "#ff00ff",
        dx: Math.round((r1 * 2 - 1) * 30),
        dy: -Math.round(24 + r2 * 80),
        delayMs: Math.round(y * 10 + r3 * 120),
      });
    }
  }
  return tiles;
}

export default function Fx({card}: {card: WorkfloorCard}) {
  const tiles = buildTiles(card);
  return (
    <span className="wf-anim-root" aria-hidden="true" data-agent={card.id}>
      <span className="wf-dd-tiles">
        {tiles.map(tile => {
          const style = {
            left: `${23 + tile.x * 5}px`,
            top: `${1 + tile.y * 5}px`,
            background: tile.fill,
            "--wf-dd-tx": tile.fill,
            "--wf-dd-dx": `${tile.dx}px`,
            "--wf-dd-dy": `${tile.dy}px`,
            "--wf-dd-delay": `${tile.delayMs}ms`,
          } as CSSProperties;
          return <i key={`${tile.x}-${tile.y}`} className="wf-dd-tile" style={style} />;
        })}
      </span>
      <span className="wf-dd-vac">DELETED</span>
    </span>
  );
}
