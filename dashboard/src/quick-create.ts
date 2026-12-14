/**
 * Creation contracts for the two canonical create endpoints the dashboard can
 * reach: `POST /v1/tasks` and `POST /v1/goals`.
 *
 * The forms are small; the interesting part is the failure surface. Three
 * outcomes stay distinct, because they permit different next actions:
 *
 * 1. `validation`   - the browser refused to send. Nothing was created and the
 *                     idempotency key is untouched.
 * 2. `refused`      - a definitive 4xx. The server created nothing, so the key
 *                     is released and a corrected form gets a fresh one.
 * 3. `ambiguous`    - a network drop, timeout, or 5xx. The server may or may not
 *                     have committed, so the frozen payload AND its key are
 *                     kept and a retry replays exactly that request: the
 *                     canonical receipt deduplicates it, so a duplicate can
 *                     never be created. A retry is therefore safe to offer.
 *
 * Nothing here decides authorization. The server owns that; the client only
 * reports what it was told.
 */

/** Canonical field bounds (`TaskCreate` / `GoalCreate`). */
export const TITLE_MAX = 512;
export const DESCRIPTION_MAX = 65536;
export const STATEMENT_MAX = 65536;

export type CreateKind = "task" | "goal";

export type CreateFailure =
  | {kind: "validation"; message: string}
  | {kind: "refused"; status: number; code?: string; message: string}
  | {kind: "ambiguous"; message: string};

export type FrozenSubmission = {
  /** Minted once for this exact payload; reused by every retry. */
  key: string;
  payload: Record<string, unknown>;
  /** Stable shape of the payload, so a changed form is a new submission. */
  signature: string;
};

const CODE_COPY: Record<string, string> = {
  forbidden: "You are not allowed to create this in the project.",
  not_found: "A referenced item is not visible to you.",
  idempotency_conflict: "This request key was already used for a different create.",
  idempotency_key_required: "The request was missing its idempotency key.",
  revision_conflict: "The project changed while this was submitted. Reload and try again.",
  snapshot_changed: "The project changed while this was submitted. Reload and try again.",
};

/** Strips `api()`'s `"<status>: "` prefix so copy reads like a sentence. */
export function apiMessage(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  return raw.replace(/^\d{3}:\s*/, "");
}

export function classifyCreateFailure(cause: unknown): CreateFailure {
  const status = (cause as {status?: unknown} | null)?.status;
  if (typeof status === "number" && status >= 400 && status < 500) {
    const code = (cause as {code?: string} | null)?.code;
    return {kind: "refused", status, code, message: apiMessage(cause)};
  }
  // No status (network/abort) or a 5xx: the request may have landed.
  return {kind: "ambiguous", message: status === undefined
    ? "The server could not be reached. Retrying is safe: the same request key is reused."
    : `The server answered ${status} mid-create. Retrying is safe: the same request key is reused.`};
}

export function failureCopy(failure: CreateFailure): string {
  if (failure.kind !== "refused") return failure.message;
  const known = failure.code ? CODE_COPY[failure.code] : undefined;
  if (failure.status === 401) return "Your session ended. Sign in again -- nothing was created.";
  if (known) return known;
  return failure.message || `The server refused the request (${failure.status}).`;
}

/** True when the affordance should survive a failure unchanged (safe retry). */
export function retryable(failure: CreateFailure): boolean {
  return failure.kind === "ambiguous";
}

export function validateTitle(title: string): string | null {
  if (!title.trim()) return "A title is required.";
  if (title.length > TITLE_MAX) return `A title must be at most ${TITLE_MAX} characters.`;
  return null;
}

export function validateTaskInput(title: string, description: string): string | null {
  return validateTitle(title)
    ?? (description.length > DESCRIPTION_MAX
      ? `A description must be at most ${DESCRIPTION_MAX} characters.` : null);
}

export function validateGoalInput(title: string, statement: string, description: string): string | null {
  return validateTitle(title)
    ?? (!statement.trim() ? "A goal statement is required." : null)
    ?? (statement.length > STATEMENT_MAX
      ? `A statement must be at most ${STATEMENT_MAX} characters.` : null)
    ?? (description.length > DESCRIPTION_MAX
      ? `A description must be at most ${DESCRIPTION_MAX} characters.` : null);
}

/** Only the fields the endpoint accepts; empty optionals are omitted, not sent as "". */
export function taskPayload(project: string, title: string, description = ""): Record<string, unknown> {
  const payload: Record<string, unknown> = {project_id: project, title: title.trim()};
  if (description.trim()) payload.description = description.trim();
  return payload;
}

export function goalPayload(project: string, title: string, statement: string,
  description = ""): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    project_id: project, title: title.trim(), statement: statement.trim(),
  };
  if (description.trim()) payload.description = description.trim();
  return payload;
}

/** Order-independent shape of a payload; a changed form is a new submission. */
export function submissionSignature(payload: Record<string, unknown>): string {
  return JSON.stringify(Object.keys(payload).sort().map(key => [key, payload[key]]));
}

/**
 * Reuses the frozen key when the payload is unchanged (a retry of the same
 * intent), and mints a new one when the operator edited the form (a new
 * intent). Reusing a key across different payloads is a canonical conflict,
 * and minting a fresh key for a retry risks a duplicate create.
 */
export function nextSubmission(frozen: FrozenSubmission | null,
  payload: Record<string, unknown>, mintKey: () => string): FrozenSubmission {
  const signature = submissionSignature(payload);
  if (frozen && frozen.signature === signature) return frozen;
  return {key: mintKey(), payload, signature};
}

export function mintKey(): string {
  return globalThis.crypto?.randomUUID?.()
    ?? `quick-create-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** Copy shown under a form once it is submitted and awaiting an answer. */
export function submittingCopy(kind: CreateKind): string {
  return kind === "task" ? "Creating the task…" : "Creating the goal and its initial plan…";
}
