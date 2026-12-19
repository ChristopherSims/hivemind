/**
 * Runtime binding display contract for the Workfloor.
 *
 * The server roster (`GET /v1/agents`) carries a safe per-run binding summary
 * `{runtime, mode, role, state, model, adapter_version}` and the selected run's
 * binding under `context.runtime_binding`. Legacy runs carry `null` (unbound),
 * a missing key or failed read stays `Unknown`, and only an `active` binding is
 * shown as bound. Nothing here invents a default runtime.
 */
import {api} from "./api";

export type RuntimeBindingSummary = {
  runtime: string;
  mode?: string | null;
  role?: string | null;
  state?: string | null;
  model?: string | null;
  adapter_version?: string | null;
};

export type AgentRunEntry = {
  run_id: string;
  status?: string | null;
  runtime_binding?: RuntimeBindingSummary | null;
  [key: string]: unknown;
};

export type AgentActivityContext = {
  run_id?: string | null;
  runtime_binding?: RuntimeBindingSummary | null;
  runs?: AgentRunEntry[];
  [key: string]: unknown;
};

export type AgentActivityEntry = {
  id: string;
  /** Seeded example data flag from the canonical agent body (`GET /v1/agents`). */
  demo?: boolean;
  context?: AgentActivityContext | null;
  [key: string]: unknown;
};

export type RuntimeBindingKind = "bound" | "unbound" | "unknown";

export type RuntimeBindingInfo = {
  kind: RuntimeBindingKind;
  /** Active binding when kind is `bound`; a released/superseded binding when available. */
  binding: RuntimeBindingSummary | null;
};

export type RuntimeBindingBadge = {
  kind: RuntimeBindingKind;
  label: string;
  detail: string;
};

export const UNKNOWN_BINDING: RuntimeBindingInfo = {kind: "unknown", binding: null};

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Allow only the safe binding summary fields from any server payload. */
export function normalizeRuntimeBinding(value: unknown): RuntimeBindingSummary | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const runtime = text(raw.runtime);
  if (!runtime) return null;
  return {
    runtime,
    mode: text(raw.mode),
    role: text(raw.role),
    state: text(raw.state),
    model: text(raw.model),
    adapter_version: text(raw.adapter_version),
  };
}

const RUNTIME_LABELS: Record<string, string> = {
  hermes: "Hermes",
  codex: "Codex",
  claude_code: "Claude Code",
  droid: "Droid",
  oh_my_pi: "Oh My Pi",
  cursor: "Cursor",
  copilot_cli: "Copilot CLI",
  cline: "Cline",
  pi: "Pi",
  opencode: "OpenCode",
  deepseek_harness: "DeepSeek",
  antigravity: "Antigravity",
  factory: "Factory",
};

/** Display name for a runtime id; unknown ids are title-cased, never guessed as a product. */
export function runtimeLabel(runtime?: string | null): string {
  const value = text(runtime);
  if (!value) return "Unknown";
  if (Object.hasOwn(RUNTIME_LABELS, value)) return RUNTIME_LABELS[value];
  const words = value.split(/[-_\s]+/).filter(Boolean);
  if (words.length === 0) return "Unknown";
  return words.map(word => word[0].toUpperCase() + word.slice(1)).join(" ");
}

export function bindingInfoFromBinding(value: unknown, present = true): RuntimeBindingInfo {
  if (!present) return UNKNOWN_BINDING;
  if (value === null || value === undefined) return {kind: "unbound", binding: null};
  if (typeof value !== "object" || Array.isArray(value)) return UNKNOWN_BINDING;
  const binding = normalizeRuntimeBinding(value);
  if (!binding) return UNKNOWN_BINDING;
  return binding.state === "active"
    ? {kind: "bound", binding}
    : {kind: "unbound", binding};
}

/** Resolve the selected run's binding from an activity context. */
export function bindingInfoFromContext(context?: AgentActivityContext | null): RuntimeBindingInfo {
  if (!context || typeof context !== "object") return UNKNOWN_BINDING;
  const direct = Object.hasOwn(context, "runtime_binding")
    ? bindingInfoFromBinding(context.runtime_binding, true)
    : UNKNOWN_BINDING;
  if (direct.kind === "bound") return direct;
  // The selected run may be an unbound legacy run while another live run holds
  // the agent's active binding; surface that active binding rather than hiding it.
  const active = activeBindingFromRuns(context.runs);
  if (active) return {kind: "bound", binding: active};
  return direct;
}

const TERMINAL_RUN = new Set(["completed", "failed", "cancelled"]);

function activeBindingFromRuns(runs: unknown): RuntimeBindingSummary | null {
  if (!Array.isArray(runs)) return null;
  for (const value of runs) {
    if (!value || typeof value !== "object") continue;
    const run = value as AgentRunEntry;
    if (typeof run.status === "string" && TERMINAL_RUN.has(run.status)) continue;
    const binding = normalizeRuntimeBinding(run.runtime_binding);
    if (binding && binding.state === "active") return binding;
  }
  return null;
}

export function bindingInfoFromEntry(entry?: AgentActivityEntry | null): RuntimeBindingInfo {
  if (!entry || typeof entry !== "object") return UNKNOWN_BINDING;
  return bindingInfoFromContext(entry.context);
}

/** Fallback binding info when a payload itself carries an optional safe summary. */
export function bindingInfoFromAgent(agent: {runtime_binding?: unknown} | null | undefined): RuntimeBindingInfo {
  if (!agent || typeof agent !== "object") return UNKNOWN_BINDING;
  if (!Object.hasOwn(agent, "runtime_binding")) return UNKNOWN_BINDING;
  return bindingInfoFromBinding(agent.runtime_binding, true);
}

export function bindingDetail(binding: RuntimeBindingSummary): string {
  const parts = [runtimeLabel(binding.runtime)];
  if (binding.mode) parts.push(binding.mode);
  if (binding.role) parts.push(binding.role);
  if (binding.state) parts.push(binding.state);
  if (binding.model) parts.push(binding.model);
  if (binding.adapter_version) parts.push(`adapter ${binding.adapter_version}`);
  return parts.join(" · ");
}

export function bindingBadge(info: RuntimeBindingInfo): RuntimeBindingBadge {
  if (info.kind === "bound" && info.binding) {
    return {kind: "bound", label: runtimeLabel(info.binding.runtime),
      detail: `Runtime binding active · ${bindingDetail(info.binding)}`};
  }
  if (info.kind === "unbound") {
    if (info.binding) {
      const state = info.binding.state ?? "state unknown";
      return {kind: "unbound", label: "Unbound",
        detail: `Runtime binding ${state} · ${bindingDetail(info.binding)}`};
    }
    return {kind: "unbound", label: "Unbound", detail: "No active runtime binding"};
  }
  return {kind: "unknown", label: "Unknown", detail: "Runtime binding unknown"};
}

/** Recent runs that recorded a binding, newest first as the roster returns them. */
export function bindingHistory(entry?: AgentActivityEntry | null):
  {run_id: string; binding: RuntimeBindingSummary}[] {
  const runs = entry?.context?.runs;
  if (!Array.isArray(runs)) return [];
  const result: {run_id: string; binding: RuntimeBindingSummary}[] = [];
  for (const run of runs) {
    if (!run || typeof run !== "object") continue;
    const binding = normalizeRuntimeBinding(run.runtime_binding);
    if (binding) result.push({run_id: typeof run.run_id === "string" ? run.run_id : "", binding});
  }
  return result;
}

export async function fetchAgentActivity(
  project: string,
  signal?: AbortSignal,
): Promise<AgentActivityEntry[]> {
  return api<AgentActivityEntry[]>(
    `agents?project_id=${encodeURIComponent(project)}`,
    "GET", undefined, undefined, undefined, {signal});
}
