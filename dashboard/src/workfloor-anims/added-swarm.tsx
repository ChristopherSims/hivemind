import type { CSSProperties } from "react";
import type { WorkfloorCard } from "../workfloor-model";
import { pixelSprite } from "../workfloor-model";
import "./added-swarm.css";

export const meta = {
  key: "added-swarm",
  kind: "added",
  durationMs: 1180,
  label: "Pixel swarm",
} as const;

const TILE = 5;
const ORIGIN_X = 23;
const ORIGIN_Y = 1;

function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) || 1;
}

function makeRng(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

type TileSpec = {
  x: number;
  y: number;
  fill: string;
  sx: number;
  sy: number;
  mx: number;
  my: number;
  delay: number;
};

function buildTiles(id: string): TileSpec[] {
  const { rows, palette } = pixelSprite(id);
  const seed = hashSeed(id);
  const r = makeRng(seed + 9187);
  const tiles: TileSpec[] = [];
  let index = 0;
  for (let y = 0; y < rows.length; y += 1) {
    const row = rows[y];
    for (let x = 0; x < row.length; x += 1) {
      const ch = row[x];
      if (ch === ".") continue;
      const dir = (x + y + index) % 3;
      let sx: number;
      let sy: number;
      if (dir === 0) {
        sx = -(120 + r() * 80);
        sy = -34 + r() * 90;
      } else if (dir === 1) {
        sx = 120 + r() * 80;
        sy = -34 + r() * 90;
      } else {
        sx = -54 + r() * 108;
        sy = -(104 + r() * 36);
      }
      const mx = sx * 0.6;
      const my = sy * 0.6 - 26 - r() * 14;
      const bucket = (x * 7 + y * 5 + (seed % 5)) % 16;
      const delay = 20 + bucket * 12 + Math.round(r() * 8);
      tiles.push({
        x,
        y,
        fill: palette[ch] ?? "#ff00ff",
        sx,
        sy,
        mx,
        my,
        delay,
      });
      index += 1;
    }
  }
  return tiles;
}

const SPARKS = [
  { x: 22, y: 24, dx: -16, dy: -14, d: 0, tone: "honey" },
  { x: 69, y: 26, dx: 16, dy: -12, d: 8, tone: "teal" },
  { x: 29, y: 2, dx: -10, dy: -18, d: 16, tone: "honey" },
  { x: 65, y: 2, dx: 12, dy: -16, d: 24, tone: "teal" },
  { x: 25, y: 51, dx: -14, dy: 10, d: 32, tone: "teal" },
  { x: 67, y: 49, dx: 14, dy: 8, d: 40, tone: "honey" },
] as const;

export default function Fx({ card }: { card: WorkfloorCard }) {
  const tiles = buildTiles(card.id);
  return (
    <span className="wf-anim-root" aria-hidden="true">
      <span className="wf-swarm-reticle" />
      <span className="wf-swarm-arena">
        {tiles.map((tile, idx) => (
          <i
            key={idx}
            className="wf-swarm-tile"
            style={
              {
                left: `${ORIGIN_X + tile.x * TILE}px`,
                top: `${ORIGIN_Y + tile.y * TILE}px`,
                background: tile.fill,
                "--sx": `${tile.sx.toFixed(1)}px`,
                "--sy": `${tile.sy.toFixed(1)}px`,
                "--mx": `${tile.mx.toFixed(1)}px`,
                "--my": `${tile.my.toFixed(1)}px`,
                "--d": `${tile.delay}ms`,
              } as CSSProperties
            }
          />
        ))}
      </span>
      {SPARKS.map((spark, idx) => (
        <i
          key={idx}
          className={`wf-swarm-spark ${spark.tone === "honey" ? "is-honey" : "is-teal"}`}
          style={
            {
              left: `${spark.x}px`,
              top: `${spark.y}px`,
              "--sdx": `${spark.dx}px`,
              "--sdy": `${spark.dy}px`,
              animationDelay: `${820 + spark.d}ms`,
            } as CSSProperties
          }
        />
      ))}
      <span className="wf-swarm-ring" />
      <span className="wf-swarm-flash" />
    </span>
  );
}
