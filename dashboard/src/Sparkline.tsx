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
  // A series with no variation has no shape to show. Drawing it in the accent colour makes a
  // flat rule that reads as decoration or, worse, as a measured trend; a hairline baseline says
  // "this is flat" and stays out of the way.
  const flat = values.every(value => value === values[0]);
  const stroke = flat ? "var(--border-strong)" : color;
  const points = values.map((v, idx) => {
    const x = (idx / (values.length - 1)) * width;
    const y = height - 3 - ((v - min) / span) * (height - 6);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");

  return (
    <svg className="ops-sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`}
      role="img" aria-label={label}>
      <polyline fill="none" stroke={stroke} strokeWidth={flat ? 1 : 2}
        strokeLinejoin="round" strokeLinecap="round" points={points}/>
    </svg>
  );
}
