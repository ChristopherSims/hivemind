/**
 * Computer-use runtime marker: a small monitor glyph shown next to an agent's name
 * when the agent runs on the NOCA computer-use runtime. The agent's own name stays
 * the primary label; the glyph replaces the runtime text chip for those agents.
 */
import React from "react";
import {Monitor} from "lucide-react";
import "./computer-use-icon.css";

/** True when a runtime id names the NOCA computer-use runtime. */
export function isComputerUseRuntime(runtime?: string | null): boolean {
  return typeof runtime === "string" && runtime.trim().toLowerCase() === "noca";
}

export type ComputerUseIconProps = {
  /** The agent's configured runtime (studio `runtime` field). */
  runtime?: string | null;
  /** A runtime binding's runtime, used when the agent runtime is not projected. */
  bindingRuntime?: string | null;
  /** Binding state, surfaced in the tooltip only when present. */
  state?: string | null;
  className?: string;
};

export function ComputerUseIcon({runtime, bindingRuntime, state, className}: ComputerUseIconProps) {
  const agentMatched = isComputerUseRuntime(runtime);
  const bindingMatched = isComputerUseRuntime(bindingRuntime);
  if (!agentMatched && !bindingMatched) return null;
  const detail = `NOCA computer-use runtime${bindingMatched && state ? ` · binding ${state}` : ""}`;
  return (
    <span className={className ? `computer-use-icon ${className}` : "computer-use-icon"}
      data-testid="computer-use-icon" data-runtime="noca" role="img"
      aria-label={detail} title={detail}>
      <Monitor aria-hidden="true" />
    </span>
  );
}

/** One-line legend so the monitor glyph is decodable without hovering or a screen reader. */
export function ComputerUseLegend({className}: {className?: string}) {
  return (
    <span className={className ? `computer-use-legend ${className}` : "computer-use-legend"}
      data-testid="computer-use-legend">
      <span className="computer-use-icon" aria-hidden="true"><Monitor aria-hidden="true" /></span>
      <span>monitor icon = NOCA computer-use runtime</span>
    </span>
  );
}
