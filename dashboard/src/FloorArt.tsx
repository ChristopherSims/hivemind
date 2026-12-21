import React from "react";
import {hashId, type WorkfloorCard} from "./workfloor-model";

const zones = new Map([
  ["build", ["#5be7ff", "rack"]], ["engineering", ["#5be7ff", "rack"]],
  ["coordination", ["#f2cc8f", "command"]], ["review", ["#ff8ae0", "review"]],
  ["research", ["#ba9bff", "scope"]], ["operations", ["#7ff0a8", "network"]],
]);

export function roomArt(name: string) {
  const seed = hashId(name);
  return zones.get(name.toLowerCase()) ??
    [`hsl(${seed % 360} 95% 76%)`, ["rack", "network", "scope", "review"][seed % 4]];
}

/** A stable skyline, reflected lights and a zone instrument in each window bay. */
export const Skyline = React.memo(function Skyline({name}: {name: string}) {
  const seed = hashId(name);
  const [, kind] = roomArt(name);
  return <svg viewBox="0 0 110 24" className="wf-city" shapeRendering="crispEdges" aria-hidden="true">
    <rect width="110" height="24" fill="#241d4f"/>
    <path d="M0 12H110V22H0" fill="#584589"/>
    <circle cx="64" cy="8" r="5" fill="#ffd3be"/>
    {Array.from({length: 16}, (_,i) => {
      const y = 4 + ((seed >>> i) % 13);
      return <g key={i} transform={`translate(${i * 6} ${y})`}>
        <rect width="6" height="20" fill={i % 2 ? "#121833" : "#0c1128"}/>
        <path d="M1 2h1m1 0h1M1 5h1m1 3h1M1 11h1" stroke={i % 3 ? "currentColor" : "#ffc286"}/>
      </g>;
    })}
    <path d="M24 0V24M48 0V24M72 0V24M0 21H96" stroke="#080e20" strokeWidth="2"/>
    <rect x="90" width="20" height="24" fill="#090e20"/>
    <g stroke="currentColor" fill="none" className="wf-instrument">
      {kind === "rack" && <path d="M93 4h14v4H93zM93 10h14v4H93zM93 16h14v4H93zM95 6h3m-3 6h2m-2 6h4"/>}
      {kind === "command" && <path d="M92 7l4 4 4-7 4 7 4-4-2 10H94zM94 20h12"/>}
      {kind === "review" && <path d="M93 4h14v16H93zM95 11l4 4 6-7"/>}
      {kind === "scope" && <path d="M91 12h17M100 3v18M93 12a7 7 0 1 0 14 0a7 7 0 1 0-14 0M100 12l5-5"/>}
      {kind === "network" && <path d="M98 4h4v4h-4zM100 8v4h-6v4m6-4h6v4M92 16h4v4h-4zM104 16h4v4h-4z"/>}
    </g>
  </svg>;
});

export function Vent() {
  return <svg className="wf-vent" viewBox="0 0 16 16" shapeRendering="crispEdges" aria-hidden="true">
    <path fill="#0a1022" d="M0 0h16v16H0z"/>
    <path stroke="#506392" fill="none" d="M1 1h14v14H1z"/>
    <g className="wf-blades" fill="currentColor">
      {[0,120,240].map(angle =>
        <ellipse key={angle} cx="8" cy="5" rx="1.5" ry="2.6" transform={`rotate(${angle} 8 8)`}/>)}
      <circle cx="8" cy="8" r="1.5"/>
    </g>
  </svg>;
}

export function DeskGear({card}: {card: WorkfloorCard}) {
  const seed = hashId(card.id);
  const active = card.state === "working";
  return <svg className="wf-gear" viewBox="0 0 56 32" shapeRendering="crispEdges" aria-hidden="true">
    <ellipse cx="28" cy="29" rx="24" ry="3" fill="#050916" opacity=".6"/>
    <path d="M5 19v6h3v3h4" stroke="#060b19" fill="none"/>
    <path d="M9 23H47V25H9zM12 25h3v5h-3zM41 25h3v5h-3z" fill="#282542"/>
    <path d="M10 23H46M14 27h8m12 0h8" stroke="currentColor"/>
    <path d="M20 21h16v2H20z" fill="#080f21"/>
    <path d="M21 22h14" stroke="#8f99c0" strokeDasharray="1 1"/>
    {active && <path className="wf-hands" d="M21 19h4v2h-4zM31 20h4v2h-4z" fill="#ffceb3"/>}
    <path d="M4 11h14v10H4zM10 21h3v2h-3z" fill="#090d22"/>
    <path d="M5 12h12v8H5z" fill="#202c4b"/>
    {active && <path className="wf-console" stroke="currentColor"
      d={card.tool ? "M6 14h5m1 0h2M6 16h3m1 0h6M6 18h4" : "M6 17h2l2-3 2 4 2-2h2"}/>}
    {card.role === "Coordinator" ? <>
      <path d="M38 11h14v10H38zM43 21h3v2h-3z" fill="#080d24"/>
      <path d="M39 12h12v8H39z" fill="#362465"/>
      <path d="M40 17h2l2-3 2 4 2-3h2" stroke="#ffcf6e" fill="none"/>
    </> : seed % 2 ? <path d="M40 18h5v5h-5zM45 19h2v3h-2" fill="#ffdb9d"/>
      : <path d="M38 19h10v2H38zM40 21h9v2h-9z" fill="currentColor"/>}
    {seed % 3 === 1 && <path d="M19 8h2v5h-2zM35 8h2v5h-2zM36 13v2h-3" stroke="#253058" fill="currentColor"/>}
    {card.state === "attention" && <path className="wf-lamp" d="M6 8h5v3H6z" fill="#ffb547"/>}
  </svg>;
}

const controlPaths = {
  search: "M2 0h4v1H2zM1 1h1v1H1zM6 1h1v1H6zM0 2h1v4H0zM7 2h1v4H7zM1 6h1v1H1zM2 7h4v1H2zM6 6h2v1h1v1h1v2H8V9H7V8H6z",
  layout: "M0 2h2V1h3v1h5v1H5v1H2V3H0zM0 7h5V6h3v1h2v1H8v1H5V8H0z",
  expand: "M0 0h4v1H1v3H0zM6 0h4v4H9V1H6zM0 6h1v3h3v1H0zM9 6h1v4H6V9h3z",
  comms: "M0 1h10v7H5v1H4v1H2V8H0zM1 2v5h8V2zM2 4h1v1H2zM4 4h1v1H4zM6 4h2v1H6z",
  screen: "M1 1h8v1H1zM0 2h1v4H0zM9 2h1v4H9zM1 6h8v1H1zM4 7h2v1H4zM3 8h4v1H3z",
};

export function ControlGlyph({icon}: {icon: keyof typeof controlPaths}) {
  return <svg width="20" height="20" viewBox="0 0 10 10" shapeRendering="crispEdges" aria-hidden="true">
    <path fill="currentColor" fillRule="evenodd" d={controlPaths[icon]}/>
  </svg>;
}
