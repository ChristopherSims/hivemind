import React, {useMemo, useState} from "react";

export type GraphNode = {
  id: string;
  label: string;
  subtitle?: string;
  status?: string;
};

export type GraphEdge = {
  source: string;
  target: string;
  label?: string;
};

type Props = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  ariaLabel: string;
};

const NODE_W = 190;
const NODE_H = 56;
const COL_GAP = 64;
const ROW_GAP = 26;

function statusFill(status?: string): string {
  switch ((status ?? "").toLowerCase()) {
    case "completed":
    case "verified":
    case "done":
      return "var(--success-surface)";
    case "in_progress":
    case "running":
    case "active":
      return "var(--info-surface)";
    case "blocked":
    case "disputed":
    case "paused":
      return "var(--warning-surface)";
    case "failed":
    case "cancelled":
    case "invalidated":
      return "var(--danger-surface)";
    default:
      return "var(--raised)";
  }
}

/**
 * Interactive layered SVG DAG / relationship graph viewer.
 * Zero external layout bloat; supports zoom, hover edge highlighting, and node selection.
 */
export function GraphView({nodes, edges, selectedId, onSelect, ariaLabel}: Props) {
  const [zoom, setZoom] = useState(1);
  const [hovered, setHovered] = useState<string | null>(null);

  const layout = useMemo(() => {
    const idSet = new Set(nodes.map(n => n.id));
    const indeg = new Map<string, number>();
    const out = new Map<string, string[]>();
    for (const n of nodes) {
      indeg.set(n.id, 0);
      out.set(n.id, []);
    }
    for (const e of edges) {
      if (!idSet.has(e.source) || !idSet.has(e.target) || e.source === e.target) continue;
      out.get(e.source)!.push(e.target);
      indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
    }
    const layer = new Map<string, number>();
    const queue: string[] = [];
    for (const [id, deg] of indeg) {
      if (deg === 0) {
        layer.set(id, 0);
        queue.push(id);
      }
    }
    while (queue.length) {
      const curr = queue.shift()!;
      const currLayer = layer.get(curr) ?? 0;
      for (const next of out.get(curr) ?? []) {
        layer.set(next, Math.max(layer.get(next) ?? 0, currLayer + 1));
        const rem = (indeg.get(next) ?? 1) - 1;
        indeg.set(next, rem);
        if (rem === 0) queue.push(next);
      }
    }
    for (const n of nodes) {
      if (!layer.has(n.id)) layer.set(n.id, 0);
    }
    const cols = new Map<number, GraphNode[]>();
    for (const n of nodes) {
      const col = layer.get(n.id) ?? 0;
      if (!cols.has(col)) cols.set(col, []);
      cols.get(col)!.push(n);
    }
    const positions = new Map<string, {x: number; y: number; node: GraphNode}>();
    let maxCol = 0;
    let maxRows = 1;
    for (const [col, list] of cols) {
      maxCol = Math.max(maxCol, col);
      maxRows = Math.max(maxRows, list.length);
      list.forEach((node, row) => {
        positions.set(node.id, {
          x: 24 + col * (NODE_W + COL_GAP),
          y: 24 + row * (NODE_H + ROW_GAP),
          node,
        });
      });
    }
    const width = Math.max(420, (maxCol + 1) * (NODE_W + COL_GAP) + 48);
    const height = Math.max(180, maxRows * (NODE_H + ROW_GAP) + 48);
    return {positions, width, height};
  }, [nodes, edges]);

  if (nodes.length === 0) {
    return <p className="muted">No graph nodes available.</p>;
  }

  return (
    <div className="graph-view-wrap">
      <div className="graph-view-toolbar">
        <span className="muted">{nodes.length} nodes · {edges.length} edges</span>
        <div>
          <button type="button" onClick={() => setZoom(z => Math.max(0.5, Number((z - 0.15).toFixed(2))))}>−</button>
          <button type="button" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
          <button type="button" onClick={() => setZoom(z => Math.min(1.6, Number((z + 0.15).toFixed(2))))}>+</button>
        </div>
      </div>
      <div className="graph-view-canvas">
        <svg
          role="img"
          aria-label={ariaLabel}
          width={layout.width * zoom}
          height={layout.height * zoom}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
        >
          <defs>
            <marker id="gv-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--border-strong)"/>
            </marker>
          </defs>
          {edges.map((edge, index) => {
            const from = layout.positions.get(edge.source);
            const to = layout.positions.get(edge.target);
            if (!from || !to) return null;
            const x1 = from.x + NODE_W;
            const y1 = from.y + NODE_H / 2;
            const x2 = to.x;
            const y2 = to.y + NODE_H / 2;
            const midX = (x1 + x2) / 2;
            const active = hovered === edge.source || hovered === edge.target
              || selectedId === edge.source || selectedId === edge.target;
            return (
              <g key={`${edge.source}-${edge.target}-${index}`} className={active ? "gv-edge active" : "gv-edge"}>
                <path
                  d={`M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}`}
                  fill="none"
                  stroke={active ? "var(--accent)" : "var(--border-strong)"}
                  strokeWidth={active ? 2.2 : 1.4}
                  markerEnd="url(#gv-arrow)"
                />
                {edge.label && (
                  <text x={midX} y={(y1 + y2) / 2 - 4} textAnchor="middle" fill="var(--muted)" fontSize="10">
                    {edge.label}
                  </text>
                )}
              </g>
            );
          })}
          {Array.from(layout.positions.values()).map(({x, y, node}) => {
            const selected = selectedId === node.id;
            return (
              <g
                key={node.id}
                transform={`translate(${x},${y})`}
                className="gv-node"
                tabIndex={0}
                role="button"
                aria-label={`${node.label}${node.status ? ` (${node.status})` : ""}`}
                onMouseEnter={() => setHovered(node.id)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => onSelect?.(node.id)}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onSelect?.(node.id);
                  }
                }}
              >
                <rect
                  width={NODE_W}
                  height={NODE_H}
                  rx="10"
                  fill={statusFill(node.status)}
                  stroke={selected ? "var(--honey)" : "var(--border-strong)"}
                  strokeWidth={selected ? 2.4 : 1.2}
                />
                <text x="12" y="23" fill="var(--text)" fontSize="12" fontWeight="600">
                  {node.label.length > 24 ? `${node.label.slice(0, 23)}…` : node.label}
                </text>
                <text x="12" y="42" fill="var(--muted)" fontSize="11">
                  {(node.subtitle ?? node.status ?? node.id).slice(0, 26)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
