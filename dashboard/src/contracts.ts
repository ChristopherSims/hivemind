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

// ---- writing a contract ----------------------------------------------------

/** Mirrors of the server's own limits; the server stays the authority and will refuse. */
export const CONTRACT_OUTPUT_LIMIT = 16;
export const OUTPUT_NAME_MAX = 64;
export const SCHEMA_BYTES_MAX = 16 * 1024;
export const CHECKS_MAX = 4;
export const TITLE_MAX = 512;
export const TEXT_MEDIA = ["text/plain", "text/markdown"] as const;

/** An output as edited in the form, before it is turned into a wire object. */
export interface OutputDraft {
  name: string;
  type: OutputType;
  media_type: string;
  schemaText: string;
  min_length: string;
  max_length: string;
  max_bytes: string;
  checks: string;
}

export function blankOutput(type: OutputType = "json"): OutputDraft {
  return {name: "", type, media_type: type === "text" ? "text/markdown" : "", schemaText: "",
    min_length: "", max_length: "", max_bytes: "", checks: ""};
}

function numberOrNull(value: string, label: string): number | null | string {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^\d+$/.test(trimmed)) return `${label} must be a whole number.`;
  return Number(trimmed);
}

/**
 * Turn a draft into the exact `ContractOutput` the server accepts, or say why not.
 *
 * The three output types are discriminated on the wire and each forbids the other's
 * fields (a json output carries only a schema; a file output carries only media type,
 * a byte bound and checks). Sending everything and letting the server complain would
 * teach the operator the wrong model, so the shape is decided here and the server is
 * still free to refuse.
 */
export function outputPayload(draft: OutputDraft): {ok: true; value: Record<string, unknown>}
  | {ok: false; message: string} {
  const name = draft.name.trim();
  if (!name) return {ok: false, message: "Every output needs a name."};
  if (name.length > OUTPUT_NAME_MAX) return {ok: false, message: `Output names are at most ${OUTPUT_NAME_MAX} characters.`};
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    return {ok: false, message: `"${name}" is not a valid output name: use letters, digits, dot, dash or underscore.`};
  }
  if (draft.type === "json") {
    const text = draft.schemaText.trim();
    if (!text) return {ok: false, message: `${name}: a json output needs a schema.`};
    if (text.length > SCHEMA_BYTES_MAX) return {ok: false, message: `${name}: the schema is larger than ${SCHEMA_BYTES_MAX} bytes.`};
    let schema: unknown;
    try { schema = JSON.parse(text); } catch {
      return {ok: false, message: `${name}: the schema is not valid JSON.`};
    }
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
      return {ok: false, message: `${name}: the schema must be a JSON object.`};
    }
    return {ok: true, value: {name, type: "json", schema: schema as Record<string, unknown>}};
  }
  if (draft.type === "text") {
    const media = draft.media_type.trim();
    if (!(TEXT_MEDIA as readonly string[]).includes(media)) {
      return {ok: false, message: `${name}: a text output must be text/plain or text/markdown.`};
    }
    const min = numberOrNull(draft.min_length, `${name}: minimum length`);
    if (typeof min === "string") return {ok: false, message: min};
    const max = numberOrNull(draft.max_length, `${name}: maximum length`);
    if (typeof max === "string") return {ok: false, message: max};
    if (min !== null && max !== null && min > max) {
      return {ok: false, message: `${name}: the minimum length is larger than the maximum.`};
    }
    const value: Record<string, unknown> = {name, type: "text", media_type: media};
    if (min !== null) value.min_length = min;
    if (max !== null) value.max_length = max;
    return {ok: true, value};
  }
  const media = draft.media_type.trim();
  if (!media) return {ok: false, message: `${name}: a file output needs a media type.`};
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(media)) {
    return {ok: false, message: `${name}: "${media}" is not a type/subtype media type.`};
  }
  const bytes = numberOrNull(draft.max_bytes, `${name}: maximum bytes`);
  if (typeof bytes === "string") return {ok: false, message: bytes};
  const checks = draft.checks.split(",").map(item => item.trim()).filter(Boolean);
  if (checks.length > CHECKS_MAX) {
    return {ok: false, message: `${name}: at most ${CHECKS_MAX} checks per output.`};
  }
  const value: Record<string, unknown> = {name, type: "file", media_type: media};
  if (bytes !== null) value.max_bytes = bytes;
  if (checks.length) value.checks = checks;
  return {ok: true, value};
}

function buildOutputs(drafts: OutputDraft[]):
  {ok: true; value: Record<string, unknown>[]} | {ok: false; message: string} {
  if (drafts.length === 0) return {ok: false, message: "A contract needs at least one output."};
  if (drafts.length > CONTRACT_OUTPUT_LIMIT) {
    return {ok: false, message: `A contract declares at most ${CONTRACT_OUTPUT_LIMIT} outputs.`};
  }
  const outputs: Record<string, unknown>[] = [];
  for (const draft of drafts) {
    const built = outputPayload(draft);
    if (!built.ok) return built;
    outputs.push(built.value);
  }
  const names = outputs.map(output => output.name);
  if (new Set(names).size !== names.length) {
    return {ok: false, message: "Output names must be unique within a contract."};
  }
  return {ok: true, value: outputs};
}

/** The exact `ContractCreate` body, or the first reason it cannot be built. */
export function contractPayload(project: string, taskId: string, title: string,
  drafts: OutputDraft[]): {ok: true; value: Record<string, unknown>} | {ok: false; message: string} {
  const trimmed = title.trim();
  if (!trimmed) return {ok: false, message: "A contract needs a title."};
  if (trimmed.length > TITLE_MAX) return {ok: false, message: `Titles are at most ${TITLE_MAX} characters.`};
  const built = buildOutputs(drafts);
  if (!built.ok) return built;
  return {ok: true, value: {project_id: project, task_id: taskId, title: trimmed,
    outputs: built.value}};
}

/** Seed the editor from a contract the operator is about to revise. */
export function draftsFromContract(contract: ContractView): OutputDraft[] {
  const outputs = Array.isArray(contract.outputs) ? contract.outputs : [];
  if (!outputs.length) return [blankOutput()];
  return outputs.map(output => {
    const draft = blankOutput(output.type ?? "json");
    draft.name = output.name ?? "";
    draft.media_type = output.media_type ?? (output.type === "text" ? "text/markdown" : "");
    if (output.type === "json" && output.schema != null) {
      draft.schemaText = JSON.stringify(output.schema, null, 2);
    }
    const min = typeof output.min_length === "number" ? String(output.min_length) : "";
    const max = typeof output.max_length === "number" ? String(output.max_length) : "";
    const bytes = typeof output.max_bytes === "number" ? String(output.max_bytes) : "";
    const checks = Array.isArray(output.checks) ? output.checks.join(", ") : "";
    draft.min_length = min; draft.max_length = max;
    draft.max_bytes = bytes; draft.checks = checks;
    return draft;
  });
}

/**
 * The exact `ContractRevise` body.
 *
 * The revision carries the revision it was written against, so a stale editor is refused
 * rather than silently overwriting somebody else's change. The title is only sent when it
 * actually changed: the model requires a revision to change something, and re-sending an
 * identical title would look like an edit that is not one.
 */
export function revisePayload(contract: ContractView, title: string, drafts: OutputDraft[]):
  {ok: true; value: Record<string, unknown>} | {ok: false; message: string} {
  const trimmed = title.trim();
  if (!trimmed) return {ok: false, message: "A contract needs a title."};
  if (trimmed.length > TITLE_MAX) return {ok: false, message: `Titles are at most ${TITLE_MAX} characters.`};
  const built = buildOutputs(drafts);
  if (!built.ok) return built;
  const value: Record<string, unknown> = {
    expected_revision: contract.revision,
    outputs: built.value,
  };
  if (trimmed !== (contract.title ?? "").trim()) value.title = trimmed;
  return {ok: true, value};
}

// ---- submitting exact evidence ---------------------------------------------

/** One artifact as `GET /v1/runs/{id}/artifacts` reports it. */
export interface ProducedArtifact {
  id: string;
  revision: number | null;
  title: string | null;
  media_type: string | null;
  sha256: string;
}

export interface ExecutionBinding {
  id: string | null;
  run_id: string | null;
}

/**
 * The exact `SubmissionCreate` body, or the first reason it cannot be built.
 *
 * A submission is exact evidence: per declared output, one artifact at one revision with
 * the checksum of its canonical content. The digest comes from the server's own
 * `content_checksum`; nothing here recomputes it, because a client-side canonical
 * encoding that differs by a byte would produce a checksum the verifier refuses.
 */
export function submissionPayload(contract: ContractView, execution: ExecutionBinding | null,
  picks: Record<string, ProducedArtifact>):
  {ok: true; value: Record<string, unknown>} | {ok: false; message: string} {
  if (!execution?.id || !execution.run_id) {
    return {ok: false, message:
      "This task has no current execution. A submission binds the execution that produced the work, so there is nothing to submit against."};
  }
  const outputs = Array.isArray(contract.outputs) ? contract.outputs : [];
  if (!outputs.length) return {ok: false, message: "This contract declares no outputs."};
  const artifacts: Record<string, unknown>[] = [];
  for (const output of outputs) {
    const artifact = picks[output.name];
    if (!artifact) return {ok: false, message: `Choose an artifact for "${output.name}".`};
    if (artifact.revision == null) {
      return {ok: false, message: `"${artifact.title ?? artifact.id}" has no revision to pin.`};
    }
    artifacts.push({name: output.name, artifact_id: artifact.id,
      revision: artifact.revision, sha256: artifact.sha256});
  }
  return {ok: true, value: {
    contract_revision: contract.revision,
    task_id: contract.task_id,
    run_id: execution.run_id,
    execution_id: execution.id,
    artifacts,
  }};
}

/** Artifacts whose media type is what the output declared -- a hint, not a filter. */
export function likelyArtifacts(artifacts: ProducedArtifact[], output: ContractOutputView): ProducedArtifact[] {
  if (!output.media_type) return artifacts;
  return artifacts.filter(artifact => artifact.media_type === output.media_type);
}

export function artifactChoiceLabel(artifact: ProducedArtifact): string {
  const title = artifact.title?.trim() || artifact.id;
  const media = artifact.media_type ? ` (${artifact.media_type})` : "";
  return `${title}${media} rev ${artifact.revision ?? "?"}`;
}

/**
 * A submission is a computed verdict, not a claim: `satisfied`, or `rejected` with bounded
 * diagnostics. Never render the verdict as the agent's own word for it.
 */
export function submissionOutcome(result: Record<string, unknown> | null | undefined): {
  ok: boolean;
  label: string;
  detail: string;
} {
  const verdict = typeof result?.verdict === "string" ? result.verdict : "";
  const raw = Array.isArray(result?.diagnostics) ? result.diagnostics : [];
  const diagnostics = raw.filter((item): item is string => typeof item === "string");
  if (verdict === "satisfied") {
    return {ok: true, label: "Satisfied", detail: "Every output was checked and matched."};
  }
  if (verdict === "rejected") {
    return {ok: false, label: "Rejected",
      detail: diagnostics.slice(0, 4).join("; ") + (diagnostics.length > 4
        ? ` (+${diagnostics.length - 4} more)` : "")};
  }
  return {ok: false, label: "Recorded without a verdict",
    detail: "The response carried no verdict, so treat this as unproven."};
}

/** "3 submitted, 1 satisfied." -- counts, never an inferred percentage. */
export function submissionCounts(submissions: Record<string, unknown>[]): string {
  const satisfied = submissions.filter(item => item.verdict === "satisfied").length;
  const rejected = submissions.filter(item => item.verdict === "rejected").length;
  if (!submissions.length) return "No submissions recorded.";
  const parts = [`${submissions.length} submitted`, `${satisfied} satisfied`];
  if (rejected) parts.push(`${rejected} rejected`);
  return `${parts.join(", ")}.`;
}
