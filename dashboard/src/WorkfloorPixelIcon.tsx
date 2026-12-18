/**
 * 8-bit pixel honeycomb used by the header Workfloor full-view shortcut.
 * Drawn on a 16x16 grid with crisp edges so it reads as chunky pixel art at
 * 16px instead of a smooth vector glyph.
 */
const PIXELS = [
  ".....######.....",
  "...###....###...",
  "..##........##..",
  ".##..........##.",
  "##............##",
  "#..............#",
  "#..............#",
  "#......##......#",
  "#......##......#",
  "#..............#",
  "#..............#",
  "##............##",
  ".##..........##.",
  "..##........##..",
  "...###....###...",
  ".....######.....",
];

export function WorkfloorPixelIcon({className = "wf-pixel-icon"}: {className?: string}) {
  return <svg className={className} viewBox="0 0 16 16" width="16" height="16"
    shapeRendering="crispEdges" aria-hidden="true" focusable="false">
    {PIXELS.flatMap((row, y) => row.split("").map((cell, x) => cell === "#"
      ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="currentColor"/>
      : null))}
  </svg>;
}
