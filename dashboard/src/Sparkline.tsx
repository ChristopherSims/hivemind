import React from "react";

export function Sparkline({values, label, color = "var(--accent)"}: {
  values: number[];
  label: string;
  color?: string;
}) {
  if (values.length < 2) return null;
  const width = 120;
  const height = 28;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = Math.max(1, max - min);
  const points = values.map((v, idx) => {
    const x = (idx / (values.length - 1)) * width;
    const y = height - 3 - ((v - min) / span) * (height - 6);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");

  return (
    <svg className="ops-sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`}
      role="img" aria-label={label}>
      <polyline fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" points={points}/>
    </svg>
  );
}
