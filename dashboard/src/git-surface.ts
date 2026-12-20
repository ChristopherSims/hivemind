/**
 * Git surface: pure views over the repository, audit and merge-request shapes.
 *
 * The endpoints report very little, and that is the point: `GET /projects/{id}/git`
 * returns branch, head oid and transport, and nothing here invents a commit list,
 * a dirty count, a branch owner id, or a "last synced" it was never told.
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
  /** Real rows store the workspace branch as `branch`; older fixtures use source_branch. */
  branch?: string;
  /** Reported by the merge request record when the server includes it. Never inferred. */
  agent_id?: string;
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

export function countsText(counts: {open: number; merged: number; other: number}): string {
  let text = `${counts.open} open, ${counts.merged} merged.`;
  if (counts.other) text += ` ${counts.other} in another state.`;
  return text;
}

// ---- Branch and merge-request resolution -----------------------------------
// A read may omit a field. Missing branch names stay "an unknown branch", missing
// status stays "unknown", and an agent id is only shown when a record reports one.

export const UNKNOWN_BRANCH = "an unknown branch";
export const UNTITLED_CHANGE = "Untitled change";
export const UNKNOWN_STATUS = "unknown";

export interface ResolvedMergeRequest {
  id: string;
  title: string;
  sourceBranch: string;
  sourceKnown: boolean;
  targetBranch: string;
  targetKnown: boolean;
  status: string;
  agentId: string | null;
}

export function mergeRequestSource(request: MergeRequestView): string | null {
  const source = (request.source_branch ?? request.branch ?? "").trim();
  return source || null;
}

export function mergeRequestTarget(request: MergeRequestView, protectedBranch?: string | null): string | null {
  const target = (request.target_branch ?? protectedBranch ?? "").trim();
  return target || null;
}

export function resolveMergeRequest(request: MergeRequestView, protectedBranch?: string | null): ResolvedMergeRequest {
  const source = mergeRequestSource(request);
  const target = mergeRequestTarget(request, protectedBranch);
  const agentId = request.agent_id?.trim() || null;
  return {
    id: request.id,
    title: request.title?.trim() || UNTITLED_CHANGE,
    sourceBranch: source ?? UNKNOWN_BRANCH,
    sourceKnown: Boolean(source),
    targetBranch: target ?? UNKNOWN_BRANCH,
    targetKnown: Boolean(target),
    status: request.status?.trim() || UNKNOWN_STATUS,
    agentId,
  };
}

export function resolveMergeRequests(requests: MergeRequestView[], protectedBranch?: string | null): ResolvedMergeRequest[] {
  return requests.map(request => resolveMergeRequest(request, protectedBranch));
}

export function isOpenStatus(status: string): boolean {
  return status === "open" || status === "submitted";
}

export function primaryMergeRequest(requests: ResolvedMergeRequest[]): ResolvedMergeRequest | null {
  return requests.find(request => isOpenStatus(request.status))
    ?? requests.find(request => request.status === "conflicts")
    ?? requests[0]
    ?? null;
}

/** The branch the agent arc is drawn from: a real merge-request source branch only. */
export function graphBranchRequest(requests: ResolvedMergeRequest[]): ResolvedMergeRequest | null {
  return requests.find(request => isOpenStatus(request.status) && request.sourceKnown)
    ?? requests.find(request => request.sourceKnown)
    ?? null;
}

export interface GitSelection {
  kind: "main" | "head" | "commit" | "agents" | "mr";
  id?: string;
}

export function defaultSelection(requests: ResolvedMergeRequest[]): GitSelection {
  const primary = primaryMergeRequest(requests);
  return primary ? {kind: "mr", id: primary.id} : {kind: "head"};
}

export function selectionKey(selection: GitSelection): string {
  return `${selection.kind}:${selection.id ?? ""}`;
}

export function resolveSelection(
  selection: GitSelection | null,
  audit: AuditEntry[],
  requests: ResolvedMergeRequest[],
): GitSelection {
  if (!selection) return defaultSelection(requests);
  const primary = primaryMergeRequest(requests);
  const branchRequest = graphBranchRequest(requests);
  if (selection.kind === "main" || selection.kind === "head") return {kind: selection.kind};
  if (selection.kind === "commit") {
    if (!audit.length) return defaultSelection(requests);
    const hit = selection.id ? audit.find(entry => entry.id === selection.id) : audit[0];
    return {kind: "commit", id: (hit ?? audit[0]).id};
  }
  if (selection.kind === "agents") {
    if (!branchRequest) return defaultSelection(requests);
    return {kind: "agents", id: branchRequest.id};
  }
  if (!primary) return defaultSelection(requests);
  const hit = selection.id ? requests.find(request => request.id === selection.id) : primary;
  return {kind: "mr", id: (hit ?? primary).id};
}

export interface GraphMarker {
  id: "main" | "head" | "commit" | "agents" | "mr";
  x: number;
  y: number;
}

/** Percent positions inside the rail yard; main line y = 262/380, side line y = 112/380. */
export const MAIN_RAIL_Y = 68.9;
export const SIDE_RAIL_Y = 29.5;

export function graphMarkers(input: {
  auditCount: number;
  primary: ResolvedMergeRequest | null;
  branchRequest: ResolvedMergeRequest | null;
}): GraphMarker[] {
  const markers: GraphMarker[] = [
    {id: "main", x: 14, y: MAIN_RAIL_Y},
    {id: "head", x: 30, y: MAIN_RAIL_Y},
  ];
  if (input.auditCount > 0) markers.push({id: "commit", x: 56, y: MAIN_RAIL_Y});
  if (input.branchRequest) markers.push({id: "agents", x: 50, y: SIDE_RAIL_Y});
  if (input.primary) markers.push({id: "mr", x: 80, y: MAIN_RAIL_Y});
  return markers;
}

export interface BranchOwnership {
  branch: string;
  role: "protected" | "agent";
  agentId: string | null;
}

/** Names the protected branch and every real merge-request source branch (deduped). */
export function branchOwnership(requests: ResolvedMergeRequest[], protectedBranch?: string | null): BranchOwnership[] {
  const main = (protectedBranch ?? "").trim() || "unknown";
  const ownerByBranch = new Map<string, string | null>();
  for (const request of requests) {
    if (!request.sourceKnown || request.sourceBranch === main) continue;
    const current = ownerByBranch.get(request.sourceBranch);
    if (current === undefined || (!current && request.agentId)) {
      ownerByBranch.set(request.sourceBranch, request.agentId);
    }
  }
  const ownership: BranchOwnership[] = [{branch: main, role: "protected", agentId: null}];
  for (const [branch, agentId] of ownerByBranch) {
    ownership.push({branch, role: "agent", agentId});
  }
  return ownership;
}

export function ownershipSummary(entry: BranchOwnership): string {
  if (entry.role === "protected") return "Protected branch";
  if (entry.agentId) return `Agent workspace on ${entry.branch} (agent id ${entry.agentId})`;
  return `Agent workspace on ${entry.branch} (agent id not reported by this read)`;
}

export function headCaption(oid: string | null | undefined): string {
  if (!oid) return "not reported";
  if (oid.length > 10) return `short 10 of ${oid.length} characters`;
  return `full ${oid.length}-character oid shown`;
}

export function transportCaption(transport: string | null | undefined): string {
  const value = (transport ?? "").trim();
  if (!value) return "not reported";
  if (value === "local-only") return "local transport, no remote";
  return "as reported by the repository read";
}

export interface GraphCopy {
  sub: string;
  note: string;
}

export function graphCopy(input: {
  resolved: ResolvedMergeRequest[];
  branchRequest: ResolvedMergeRequest | null;
  protectedBranch: string;
  bounded: boolean;
}): GraphCopy {
  const main = (input.protectedBranch ?? "").trim() || "the protected branch";
  if (!input.branchRequest) {
    if (!input.resolved.length) {
      return {
        sub: "Graph view of the known facts only. No agent branch is drawn.",
        note: "Only the protected branch and its head are known from this read. No agent branch is shown without a merge request source branch.",
      };
    }
    return {
      sub: "Graph view of the known facts only. No agent branch is drawn.",
      note: "No merge request source branch is reported in this read, so no agent branch is drawn.",
    };
  }
  const branch = input.branchRequest.sourceBranch;
  const note = `Agent branch ${branch} is drawn from the merge request source branch. Its exact branch point on ${main} is not part of this read.`;
  if (input.bounded) {
    return {
      sub: "Graph view of the newest records inside the bounded window. Select a node to inspect it.",
      note,
    };
  }
  return {
    sub: "Branch and merge-request graph built only from the records this read returned. Select a node to inspect it.",
    note,
  };
}

export interface RecordFilterResult {
  actions: AuditEntry[];
  requests: ResolvedMergeRequest[];
}

export function filterRecords(audit: AuditEntry[], requests: ResolvedMergeRequest[], rawQuery: string): RecordFilterResult {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return {actions: audit, requests};
  const actionHay = (entry: AuditEntry) => [
    auditLabel(entry), entry.action ?? "", auditDetail(entry), entry.at ?? "",
  ].join(" ").toLowerCase();
  const requestHay = (request: ResolvedMergeRequest) => [
    request.title, request.sourceBranch, request.targetBranch, request.status, request.agentId ?? "",
  ].join(" ").toLowerCase();
  return {
    actions: audit.filter(entry => actionHay(entry).includes(query)),
    requests: requests.filter(request => requestHay(request).includes(query)),
  };
}

export function recordsCountText(total: number, shown: number): string {
  if (total === 0) return "No records to filter";
  return `${shown} of ${total} records shown`;
}

export function noResultsText(rawQuery: string): string {
  return `No recorded actions or merge requests match "${rawQuery.trim()}".`;
}

// ---- Detail dock model ------------------------------------------------------

export interface DockRow {
  label: string;
  value: string;
  chip?: boolean;
  breakAll?: boolean;
}

export interface DockModel {
  kind: string;
  title: string;
  sub: string;
  rows: DockRow[];
  note: string;
}

function branchNameOf(repository: RepositoryView): string {
  return (repository.protected_branch ?? "").trim() || "unknown";
}

function transportOf(repository: RepositoryView): string {
  return (repository.transport ?? "").trim() || "unknown";
}

function overviewDock(repository: RepositoryView): DockModel {
  return {
    kind: "Overview",
    title: "Repository",
    sub: "Read-only facts",
    rows: [
      {label: "Protected branch", value: branchNameOf(repository)},
      {label: "Head", value: shortOid(repository.main_oid)},
      {label: "Transport", value: transportOf(repository)},
    ],
    note: "Select a node on the branch graph to inspect it.",
  };
}

function statusHeading(status: string): string {
  if (!status || status === UNKNOWN_STATUS) return "Merge request";
  return `${status.charAt(0).toUpperCase()}${status.slice(1)} merge request`;
}

export function buildDockModel(input: {
  repository: RepositoryView;
  audit: AuditEntry[];
  resolved: ResolvedMergeRequest[];
  counts: {open: number; merged: number; other: number};
  selection: GitSelection;
}): DockModel {
  const {repository, audit, resolved, counts, selection} = input;
  const main = branchNameOf(repository);
  const mainKnown = Boolean((repository.protected_branch ?? "").trim());
  if (selection.kind === "main") {
    return {
      kind: "Branch",
      title: main,
      sub: "Protected branch · main line",
      rows: [
        {label: "Role", value: "Protected branch"},
        {label: "Branch", value: main},
        {label: "Ref", value: mainKnown ? `refs/heads/${main}` : "not reported"},
        {label: "Transport", value: transportOf(repository)},
      ],
      note: "Main line of the graph. Read-only: this panel never initializes, commits, merges, deletes or pushes.",
    };
  }
  if (selection.kind === "head") {
    const full = (repository.main_oid ?? "").trim();
    return {
      kind: "Head node",
      title: shortOid(repository.main_oid),
      sub: "Node on the main line",
      rows: [
        {label: "Node", value: "Head"},
        {label: "Branch", value: main},
        {label: "Short oid", value: shortOid(repository.main_oid)},
        {label: "Full oid", value: full || "not reported", breakAll: true},
      ],
      note: "Head node on the main line. The full oid is also on the node title tooltip.",
    };
  }
  if (selection.kind === "commit") {
    const entry = (selection.id ? audit.find(row => row.id === selection.id) : audit[0]) ?? audit[0];
    if (!entry) return overviewDock(repository);
    const detail = auditDetail(entry);
    return {
      kind: "Recorded action",
      title: auditLabel(entry),
      sub: "Recorded action node on the main line",
      rows: [
        {label: "Operation", value: (entry.action ?? "").trim() || "not reported"},
        {label: "Detail", value: detail || "not reported"},
        {label: "Recorded at", value: (entry.at ?? "").trim() || "not reported"},
        {label: "Source", value: "Operator audit entry"},
      ],
      note: "From the recorded actions list for this project. Timestamps render as recorded, and no commit history is inferred.",
    };
  }
  if (selection.kind === "agents") {
    const request = resolved.find(row => row.id === selection.id && row.sourceKnown)
      ?? graphBranchRequest(resolved);
    if (!request) return overviewDock(repository);
    return {
      kind: "Agent branch",
      title: request.sourceBranch,
      sub: "Agent branch · source of the merge request",
      rows: [
        {label: "Role", value: "Agent branch (merge request source)"},
        {label: "Used by", value: ownershipSummary({branch: request.sourceBranch, role: "agent", agentId: request.agentId})},
        {label: "Agent id", value: request.agentId ?? "Not reported by this read"},
        {label: "Target branch", value: request.targetKnown ? request.targetBranch : UNKNOWN_BRANCH},
        {label: "Status", value: request.status, chip: true},
      ],
      note: request.agentId
        ? `Shown because a merge request names it as its source branch. The merge request record reports agent id ${request.agentId}. Its exact branch point on ${main} is not part of this read.`
        : `Shown because a merge request names it as its source branch. The read does not report an agent id for this branch. Its exact branch point on ${main} is not part of this read.`,
    };
  }
  if (selection.kind === "mr") {
    const primary = primaryMergeRequest(resolved);
    const request = (selection.id ? resolved.find(row => row.id === selection.id) : primary) ?? primary;
    if (!request) return overviewDock(repository);
    return {
      kind: "Merge request",
      title: request.title,
      sub: `${statusHeading(request.status)} · ${request.sourceBranch} into ${request.targetBranch}`,
      rows: [
        {label: "Title", value: request.title},
        {label: "Source branch", value: request.sourceBranch},
        {label: "Target branch", value: request.targetBranch},
        {label: "Status", value: request.status, chip: true},
        {label: "Counts", value: countsText(counts)},
      ],
      note: request.sourceKnown
        ? `Branch line drawn from the merge request source branch. Where ${request.sourceBranch} left ${request.targetBranch} is not part of this read.`
        : "No source branch is reported for this merge request, so no agent branch is drawn.",
    };
  }
  return overviewDock(repository);
}
