/**
 * Artifact contracts: pure views over the canonical contract, output and gate shapes.
 *
 * Everything here is a rendering decision, never an authorization one. The server
 * already decided what this principal may see; these helpers only decide how to say
 * it, and what "unknown" looks like when a field is absent rather than zero.
 */

export type OutputType = "json" | "text" | "file";

export interface ContractOutputView {
  name: string;
  type: OutputType;
  media_type?: string | null;
  /** Wire name is `schema`; the server aliases it from `json_schema`. */
  schema?: unknown;
  min_length?: number | null;
  max_length?: number | null;
  max_bytes?: number | null;
  checks?: string[] | null;
}

export interface ContractView {
  id: string;
  revision: number;
  title: string;
  status: string;
  task_id: string;
  outputs?: ContractOutputView[] | null;
  created_at?: string | null;
}

export interface GateDiagnostic {
  code?: string;
  reason?: string;
  contract_id?: string;
  output?: string;
}

export interface GateVerdict {
  approved: boolean;
  reason: string;
  task_id: string;
  dependency_id: string;
  diagnostics?: GateDiagnostic[] | null;
}

/** A contract's output is a promise; it says nothing about what was submitted. */
export function outputLabel(output: ContractOutputView): string {
  const media = output.media_type ? ` ${output.media_type}` : "";
  return `${output.name} · ${output.type}${media}`;
}

/**
 * The declared bound, in words. Absent bounds stay absent: an output with no
 * `max_bytes` is unbounded, not zero bytes, and a json output carries no length
 * bounds at all because its schema is the contract.
 */
export function outputBound(output: ContractOutputView): string {
  const parts: string[] = [];
  if (output.type === "json") {
    parts.push(output.schema ? "schema declared" : "no schema declared");
  } else if (output.type === "text") {
    const min = typeof output.min_length === "number" ? output.min_length : null;
    const max = typeof output.max_length === "number" ? output.max_length : null;
    if (min !== null && max !== null) parts.push(`${min}-${max} chars`);
    else if (max !== null) parts.push(`at most ${max} chars`);
    else if (min !== null) parts.push(`at least ${min} chars`);
    else parts.push("no length bound");
  } else {
    parts.push(output.media_type ? "media type required" : "media type unspecified");
  }
  if (typeof output.max_bytes === "number") parts.push(`at most ${output.max_bytes} bytes`);
  const checks = Array.isArray(output.checks) ? output.checks.filter(Boolean) : [];
  if (checks.length) parts.push(`checks: ${checks.join(", ")}`);
  return parts.join(", ");
}

export function contractStatusLabel(status: string): string {
  if (status === "active") return "Active";
  if (status === "revoked") return "Revoked";
  return status || "Unknown";
}

/** A revoked contract still holds its dependents unless the operator policy releases them. */
export function contractStatusNote(status: string): string | null {
  if (status === "revoked") {
    return "Revoked. This holds its dependents unless the operator enabled revocation_releases.";
  }
  return null;
}

/**
 * What a missing capability looks like.
 *
 * The capability is installed disabled by default, so its routes are simply not
 * published: the server answers a bare 404 with no protocol envelope. A coded 404
 * is a real answer about this task, and a 403 is a decision. Collapsing them would
 * report "not available" for something the principal is merely not allowed to see.
 */
export function contractsUnavailable(error: {status?: number; code?: string} | null): boolean {
  return Boolean(error && error.status === 404 && !error.code);
}

export function contractCounts(contracts: ContractView[]): {active: number; revoked: number; other: number} {
  let active = 0;
  let revoked = 0;
  let other = 0;
  for (const contract of contracts) {
    if (contract.status === "active") active += 1;
    else if (contract.status === "revoked") revoked += 1;
    else other += 1;
  }
  return {active, revoked, other};
}

/** The list is capped server-side; say so instead of implying it is everything. */
export function contractListNote(returned: number, cap: number): string | null {
  if (returned < cap) return null;
  return `Showing the newest ${cap} contracts. Older ones are not listed here.`;
}

export function gateSummary(verdict: GateVerdict): string {
  if (verdict.approved) {
    return verdict.reason === "contracts_disabled"
      ? "Allowed: contracts are not enforced here."
      : "Approved.";
  }
  const codes = (verdict.diagnostics ?? [])
    .map(item => item.code ?? item.reason ?? "")
    .filter(Boolean);
  const detail = codes.length ? ` (${[...new Set(codes)].join(", ")})` : "";
  return `Deferred: ${verdict.reason}${detail}`;
}

/** Diagnostics are per-output promises that are not met yet; count them, never list them all. */
export function gateDiagnosticNote(verdict: GateVerdict, limit = 6): string {
  const items = verdict.diagnostics ?? [];
  if (!items.length) return "";
  const shown = items.slice(0, limit)
    .map(item => [item.output, item.code ?? item.reason].filter(Boolean).join(": "))
    .filter(Boolean);
  const rest = items.length - shown.length;
  return rest > 0 ? `${shown.join("; ")} (+${rest} more)` : shown.join("; ");
}
