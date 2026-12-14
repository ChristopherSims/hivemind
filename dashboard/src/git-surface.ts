/**
 * Git surface: pure views over the repository, audit and merge-request shapes.
 *
 * The endpoints report very little, and that is the point: `GET /projects/{id}/git`
 * returns branch, head oid and transport, and nothing here invents a commit list,
 * a dirty count, or a "last synced" it was never told.
 */

export interface RepositoryView {
  project_id: string;
  protected_branch: string;
  main_oid: string;
  transport: string;
}

export interface AuditEntry {
  id: string;
  action: string;
  at: string;
  data?: Record<string, unknown> | null;
}

export interface MergeRequestView {
  id: string;
  status?: string;
  source_branch?: string;
  target_branch?: string;
  title?: string;
  number?: number;
}

/** A full oid is noise in a row; the short form is what reviewers quote. */
export function shortOid(oid: string | null | undefined, length = 10): string {
  if (!oid) return "unknown";
  return oid.length <= length ? oid : oid.slice(0, length);
}

/**
 * Three states, kept apart on purpose.
 *
 * - `disabled`: the capability publishes no routes at all, so the server answers a
 *   bare 404 with no protocol envelope.
 * - `uninitialized`: the capability is installed but this project has no repository
 *   yet (409 `git_repository_not_initialized`). That is a decision point, not an error.
 * - `failed`: anything else, including coded 404s and 403s.
 */
export type GitAvailability = "disabled" | "uninitialized" | "failed" | "ready";

export function gitAvailability(error: {status?: number; code?: string} | null): GitAvailability {
  if (!error) return "ready";
  if (error.status === 404 && !error.code) return "disabled";
  if (error.status === 409 && error.code === "git_repository_not_initialized") return "uninitialized";
  return "failed";
}

/** Audit rows are operator actions, not agent self-reports; label them as recorded. */
export function auditLabel(entry: AuditEntry): string {
  const action = (entry.action ?? "").trim();
  if (!action) return "Recorded action";
  return action.replace(/[:_]/g, " ");
}

export function auditDetail(entry: AuditEntry): string {
  const data = entry.data ?? {};
  const parts: string[] = [];
  for (const key of ["path", "ref", "oid", "reason", "agent_id"]) {
    const value = data[key];
    if (value == null) continue;
    const text = String(value);
    // Only oids are shortened. A ref is a name, and cutting one to ten characters
    // would quietly rewrite it into a different branch.
    parts.push(`${key}=${key === "oid" ? shortOid(text, 12) : text.slice(0, 120)}`);
  }
  return parts.join(" ");
}

export function mergeRequestLabel(request: MergeRequestView): string {
  const title = request.title?.trim() || "Untitled change";
  const source = request.source_branch ?? "an unknown branch";
  const target = request.target_branch ?? "an unknown branch";
  return `${title} (${source} → ${target})`;
}

/** The audit read is capped by the caller; when it comes back full, say it may be cut. */
export function auditBoundNote(returned: number, limit: number): string | null {
  if (returned < limit) return null;
  return `Showing the newest ${limit} recorded actions; older ones are not shown.`;
}

export function mergeRequestBoundNote(returned: number, cap = 1000): string | null {
  if (returned < cap) return null;
  return `Showing the newest ${cap} merge requests; older ones are not shown.`;
}

export function mergeRequestCounts(requests: MergeRequestView[]): {open: number; merged: number; other: number} {
  let open = 0;
  let merged = 0;
  let other = 0;
  for (const request of requests) {
    if (request.status === "open" || request.status === "submitted") open += 1;
    else if (request.status === "merged") merged += 1;
    else other += 1;
  }
  return {open, merged, other};
}
