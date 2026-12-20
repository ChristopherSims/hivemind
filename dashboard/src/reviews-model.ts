/**
 * Pure models for the Reviews destination: verification queue, quorum progress,
 * reviewer workload stats and read-only auto-review preview/tick reports.
 * Server payloads are untrusted JSON; normalizers return null or skip malformed rows
 * instead of inventing values, and request builders mirror the strict server models
 * in hivemind/verification.py and hivemind/review_automation.py. No React, no network.
 */

export type VerificationDecision = "verified" | "needs_corrections" | "rejected";
export type VerificationFilter = "" | "pending" | "needs_corrections" | "verified" | "rejected";

export type VerificationVote = {
  reviewer_agent_id: string;
  decision: VerificationDecision;
  reason: string;
  decided_by_principal_id?: string;
  decided_at?: string;
  trust?: string;
};

export type ReportedTest = {
  name?: string;
  outcome?: string;
  trust?: string;
  objective?: boolean;
};

export type TrustedCheckRow = {
  name?: string;
  ok?: boolean;
  returncode?: number | null;
  // Legacy alias kept for backward compatibility; trusted checks store returncode.
  exit_code?: number | null;
};

export type VerificationRow = {
  id: string;
  project_id: string;
  task_id: string;
  title?: string;
  status: string;
  effective_status?: string;
  agent_id: string;
  reviewer_agent_id: string | null;
  assigned_reviewer_agent_ids?: string[];
  required_reviews?: number;
  review_votes?: VerificationVote[];
  quorum_remaining?: number;
  recused_reviewer_agent_ids?: string[];
  evidence_available?: boolean;
  evidence_unavailable?: boolean;
  independently_verified?: boolean;
  reported_completion?: boolean;
  reported?: {summary?: string; completion_claimed?: boolean};
  test_evidence?: ReportedTest[];
  checks?: TrustedCheckRow[];
  review?: {decision?: string; reviewer_agent_id?: string; reason?: string; decided_at?: string} | null;
  corrections?: {cycles?: number; open_ids?: string[]; resolved_ids?: string[]} | null;
  revision: number;
  updated_at?: string;
};

export type VerificationsPayload = {project_id: string; verifications: VerificationRow[]};

export type ReviewerStatsRow = {
  agent_id: string;
  assigned: number;
  decisions: {verified: number; rejected: number; needs_corrections: number; pending: number};
};

export type ReviewerStatsPayload = {project_id: string; reviewers: ReviewerStatsRow[]; truncated: boolean};

export type ReviewAgent = {id: string; display_name: string};

export type ReviewPreviewReviewer = {principal_id?: string; agent_id: string; display_name?: string};
export type ReviewPreviewTriage = {
  unavailable?: boolean;
  reason?: string;
  recommendation?: string | null;
  confidence?: number | null;
  summary?: string;
};
export type ReviewPreviewItem = {
  verification_id: string;
  task_id?: string;
  title?: string;
  status: string;
  producer_agent_id?: string;
  assigned_reviewer_agent_id?: string | null;
  eligible_reviewers?: ReviewPreviewReviewer[];
  required_checks?: string[];
  triage?: ReviewPreviewTriage | null;
  evidence_available?: boolean;
  test_evidence?: {name?: string; outcome?: string}[];
  note?: string;
  required_reviews?: number;
};
export type ReviewPreviewPolicy = {
  enabled?: boolean;
  required_checks?: string[];
  reviewer_pool_size?: number;
  independent_review_required?: boolean;
  self_review_excluded?: boolean;
};
export type ReviewPreviewPayload = {
  policy?: ReviewPreviewPolicy;
  items: ReviewPreviewItem[];
  note: string;
};

export type ReviewTickResult = {
  id: string;
  state: string;
  correction_ids?: string[];
  eligible?: number;
  required?: number;
  votes?: number;
};
export type ReviewTickPayload = {results: ReviewTickResult[]};

const DECISIONS = new Set<VerificationDecision>(["verified", "needs_corrections", "rejected"]);

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function stringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

function asVote(raw: unknown): VerificationVote | null {
  const value = asRecord(raw);
  if (!value) return null;
  if (typeof value.reviewer_agent_id !== "string" || !value.reviewer_agent_id) return null;
  if (typeof value.decision !== "string" || !DECISIONS.has(value.decision as VerificationDecision)) return null;
  const vote: VerificationVote = {
    reviewer_agent_id: value.reviewer_agent_id,
    decision: value.decision as VerificationDecision,
    reason: typeof value.reason === "string" ? value.reason : "",
  };
  if (typeof value.decided_by_principal_id === "string") vote.decided_by_principal_id = value.decided_by_principal_id;
  if (typeof value.decided_at === "string") vote.decided_at = value.decided_at;
  if (typeof value.trust === "string") vote.trust = value.trust;
  return vote;
}

function asReportedTest(raw: unknown): ReportedTest | null {
  const value = asRecord(raw);
  if (!value) return null;
  const item: ReportedTest = {};
  if (typeof value.name === "string") item.name = value.name;
  if (typeof value.outcome === "string") item.outcome = value.outcome;
  if (typeof value.trust === "string") item.trust = value.trust;
  if (typeof value.objective === "boolean") item.objective = value.objective;
  return item;
}

function asTrustedCheck(raw: unknown): TrustedCheckRow | null {
  const value = asRecord(raw);
  if (!value) return null;
  const check: TrustedCheckRow = {};
  if (typeof value.name === "string") check.name = value.name;
  if (typeof value.ok === "boolean") check.ok = value.ok;
  if (typeof value.returncode === "number" || value.returncode === null) {
    check.returncode = value.returncode as number | null;
  } else if (typeof value.exit_code === "number" || value.exit_code === null) {
    check.returncode = value.exit_code as number | null;
  }
  return check;
}

export function asVerificationRow(raw: unknown, fallbackProjectId = ""): VerificationRow | null {
  const value = asRecord(raw);
  if (!value) return null;
  if (typeof value.id !== "string" || !value.id) return null;
  if (typeof value.task_id !== "string" || !value.task_id) return null;
  if (typeof value.status !== "string" || !value.status) return null;
  if (typeof value.agent_id !== "string" || !value.agent_id) return null;
  if (typeof value.revision !== "number" || !Number.isFinite(value.revision)) return null;
  const projectId = typeof value.project_id === "string" ? value.project_id : fallbackProjectId;
  const row: VerificationRow = {
    id: value.id,
    project_id: projectId,
    task_id: value.task_id,
    status: value.status,
    agent_id: value.agent_id,
    reviewer_agent_id: typeof value.reviewer_agent_id === "string" ? value.reviewer_agent_id : null,
    revision: value.revision,
    assigned_reviewer_agent_ids: stringArray(value.assigned_reviewer_agent_ids),
    recused_reviewer_agent_ids: stringArray(value.recused_reviewer_agent_ids),
    review_votes: Array.isArray(value.review_votes)
      ? value.review_votes.map(asVote).filter((vote): vote is VerificationVote => vote !== null)
      : [],
    test_evidence: Array.isArray(value.test_evidence)
      ? value.test_evidence.map(asReportedTest).filter((item): item is ReportedTest => item !== null)
      : [],
    checks: Array.isArray(value.checks)
      ? value.checks.map(asTrustedCheck).filter((item): item is TrustedCheckRow => item !== null)
      : [],
  };
  if (typeof value.title === "string") row.title = value.title;
  if (typeof value.effective_status === "string") row.effective_status = value.effective_status;
  if (typeof value.updated_at === "string") row.updated_at = value.updated_at;
  if (typeof value.required_reviews === "number") row.required_reviews = value.required_reviews;
  if (typeof value.quorum_remaining === "number") row.quorum_remaining = value.quorum_remaining;
  if (typeof value.evidence_available === "boolean") row.evidence_available = value.evidence_available;
  if (typeof value.evidence_unavailable === "boolean") row.evidence_unavailable = value.evidence_unavailable;
  if (typeof value.independently_verified === "boolean") row.independently_verified = value.independently_verified;
  if (typeof value.reported_completion === "boolean") row.reported_completion = value.reported_completion;
  const reported = asRecord(value.reported);
  if (reported) {
    const summary: {summary?: string; completion_claimed?: boolean} = {};
    if (typeof reported.summary === "string") summary.summary = reported.summary;
    if (typeof reported.completion_claimed === "boolean") summary.completion_claimed = reported.completion_claimed;
    row.reported = summary;
  }
  if (value.review === null) {
    row.review = null;
  } else {
    const review = asRecord(value.review);
    if (review) {
      const record: {decision?: string; reviewer_agent_id?: string; reason?: string; decided_at?: string} = {};
      if (typeof review.decision === "string") record.decision = review.decision;
      if (typeof review.reviewer_agent_id === "string") record.reviewer_agent_id = review.reviewer_agent_id;
      if (typeof review.reason === "string") record.reason = review.reason;
      if (typeof review.decided_at === "string") record.decided_at = review.decided_at;
      row.review = record;
    } else {
      row.review = null;
    }
  }
  if (value.corrections === null) {
    row.corrections = null;
  } else {
    const corrections = asRecord(value.corrections);
    if (corrections) {
      row.corrections = {
        cycles: typeof corrections.cycles === "number" ? corrections.cycles : 0,
        open_ids: stringArray(corrections.open_ids),
        resolved_ids: stringArray(corrections.resolved_ids),
      };
    } else {
      row.corrections = null;
    }
  }
  return row;
}

export function asVerificationsPayload(raw: unknown): VerificationsPayload | null {
  const value = asRecord(raw);
  if (!value || typeof value.project_id !== "string" || !Array.isArray(value.verifications)) return null;
  const verifications: VerificationRow[] = [];
  for (const item of value.verifications) {
    const row = asVerificationRow(item, value.project_id);
    if (row) verifications.push(row);
  }
  return {project_id: value.project_id, verifications};
}

export function asReviewerStatsPayload(raw: unknown): ReviewerStatsPayload | null {
  const value = asRecord(raw);
  if (!value || typeof value.project_id !== "string" || !Array.isArray(value.reviewers)) return null;
  if (typeof value.truncated !== "boolean") return null;
  const reviewers: ReviewerStatsRow[] = [];
  for (const item of value.reviewers) {
    const entry = asRecord(item);
    if (!entry || typeof entry.agent_id !== "string" || typeof entry.assigned !== "number") continue;
    const decisions = asRecord(entry.decisions);
    if (!decisions) continue;
    const buckets = ["verified", "rejected", "needs_corrections", "pending"] as const;
    if (buckets.some(bucket => typeof decisions[bucket] !== "number")) continue;
    reviewers.push({
      agent_id: entry.agent_id,
      assigned: entry.assigned,
      decisions: {
        verified: decisions.verified as number,
        rejected: decisions.rejected as number,
        needs_corrections: decisions.needs_corrections as number,
        pending: decisions.pending as number,
      },
    });
  }
  return {project_id: value.project_id, reviewers, truncated: value.truncated};
}

export function assignedReviewers(row: VerificationRow): string[] {
  if (Array.isArray(row.assigned_reviewer_agent_ids)) return row.assigned_reviewer_agent_ids;
  return row.reviewer_agent_id ? [row.reviewer_agent_id] : [];
}

export function requiredReviews(row: VerificationRow): number | null {
  const value = row.required_reviews;
  return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : null;
}

export function verifiedVotes(row: VerificationRow): number {
  const votes = Array.isArray(row.review_votes) ? row.review_votes : [];
  return new Set(votes.filter(vote => vote.decision === "verified").map(vote => vote.reviewer_agent_id)).size;
}

export function quorumLabel(row: VerificationRow): string {
  const required = requiredReviews(row);
  if (required == null) return "Quorum unknown";
  if (required <= 1) return "Single reviewer";
  const count = verifiedVotes(row);
  const effective = row.effective_status || row.status;
  if (effective === "verified") return `${count} of ${required} verified votes`;
  if (effective === "rejected") return `${count} of ${required} verified votes (rejected)`;
  if (effective === "needs_corrections") return `${count} of ${required} verified votes (needs corrections)`;
  if (row.evidence_unavailable === true || row.evidence_available === false) {
    return `${count} of ${required} verified votes (evidence unavailable)`;
  }
  const remaining = Math.max(0, required - count);
  if (remaining === 0) return `${count} of ${required} verified votes (pending review)`;
  return `${count} of ${required} verified votes (${remaining} remaining)`;
}

export function verificationStatusLabel(row: VerificationRow): string {
  const status = row.effective_status || row.status;
  if (status === "pending") return "Pending review";
  if (status === "needs_corrections") return "Needs corrections";
  if (status === "verified") {
    return row.independently_verified ? "Verified (independent review)" : "Reported complete (self-report)";
  }
  if (status === "rejected") return "Rejected";
  return status || "Unknown";
}

export function tickStateLabel(state: string): string {
  if (state === "waiting_review_quorum") return "Waiting for review quorum";
  if (state === "waiting_independent_reviewer") return "Waiting for an independent reviewer";
  if (state === "evidence_unavailable") return "Evidence unavailable";
  if (state === "pending") return "Pending review";
  if (state === "verified") return "Verified";
  if (state === "needs_corrections") return "Needs corrections";
  if (state === "rejected") return "Rejected";
  return state || "Unknown";
}

export function verificationsPath(project: string, filter: VerificationFilter): string {
  const params = new URLSearchParams({project_id: project});
  if (filter) params.set("status", filter);
  return `verifications?${params.toString()}`;
}

export function assignCandidates(row: VerificationRow, agents: ReviewAgent[]): ReviewAgent[] {
  const excluded = new Set<string>([
    row.agent_id,
    ...assignedReviewers(row),
    ...(Array.isArray(row.recused_reviewer_agent_ids) ? row.recused_reviewer_agent_ids : []),
  ]);
  return agents.filter(agent => !excluded.has(agent.id));
}

export function buildDecideBody(input: {
  decision: VerificationDecision;
  reason: string;
  correctionItems: string;
  reviewerAgentId?: string;
  expectedRevision: number;
}): Record<string, unknown> {
  return {
    expected_revision: input.expectedRevision,
    decision: input.decision,
    reason: input.reason.trim(),
    correction_items: input.correctionItems.split(/\r?\n/).map(item => item.trim()).filter(Boolean),
    ...(input.reviewerAgentId ? {reviewer_agent_id: input.reviewerAgentId} : {}),
  };
}

export function validateDecideForm(input: {
  decision: string;
  reason: string;
  correctionItems: string;
  reviewerAgentId: string;
  assignedCount: number;
  required: number | null;
}): string {
  if (!input.reason.trim()) return "A review reason is required.";
  if (input.decision === "needs_corrections"
      && input.correctionItems.split(/\r?\n/).map(item => item.trim()).filter(Boolean).length === 0) {
    return "List at least one correction item.";
  }
  if (input.assignedCount > 1 && !input.reviewerAgentId) return "Choose which assigned reviewer is deciding.";
  return "";
}

function asPreviewReviewer(raw: unknown): ReviewPreviewReviewer | null {
  const value = asRecord(raw);
  if (!value || typeof value.agent_id !== "string" || !value.agent_id) return null;
  const reviewer: ReviewPreviewReviewer = {agent_id: value.agent_id};
  if (typeof value.principal_id === "string") reviewer.principal_id = value.principal_id;
  if (typeof value.display_name === "string") reviewer.display_name = value.display_name;
  return reviewer;
}

function asPreviewTriage(raw: unknown): ReviewPreviewTriage | null {
  const value = asRecord(raw);
  if (!value) return null;
  const triage: ReviewPreviewTriage = {};
  if (typeof value.unavailable === "boolean") triage.unavailable = value.unavailable;
  if (typeof value.reason === "string") triage.reason = value.reason;
  if (typeof value.recommendation === "string" || value.recommendation === null) {
    triage.recommendation = value.recommendation as string | null;
  }
  if (typeof value.confidence === "number" || value.confidence === null) {
    triage.confidence = value.confidence as number | null;
  }
  if (typeof value.summary === "string") triage.summary = value.summary;
  return triage;
}

function asPreviewPolicy(raw: unknown): ReviewPreviewPolicy | undefined {
  const value = asRecord(raw);
  if (!value) return undefined;
  const policy: ReviewPreviewPolicy = {};
  if (typeof value.enabled === "boolean") policy.enabled = value.enabled;
  if (Array.isArray(value.required_checks)) {
    policy.required_checks = value.required_checks.filter((item): item is string => typeof item === "string");
  }
  if (typeof value.reviewer_pool_size === "number") policy.reviewer_pool_size = value.reviewer_pool_size;
  if (typeof value.independent_review_required === "boolean") {
    policy.independent_review_required = value.independent_review_required;
  }
  if (typeof value.self_review_excluded === "boolean") policy.self_review_excluded = value.self_review_excluded;
  return policy;
}

export function asReviewPreview(raw: unknown): ReviewPreviewPayload | null {
  const value = asRecord(raw);
  if (!value || !Array.isArray(value.items)) return null;
  const items: ReviewPreviewItem[] = [];
  for (const rawItem of value.items) {
    const entry = asRecord(rawItem);
    if (!entry || typeof entry.verification_id !== "string" || !entry.verification_id) continue;
    if (typeof entry.status !== "string" || !entry.status) continue;
    const item: ReviewPreviewItem = {
      verification_id: entry.verification_id,
      status: entry.status,
    };
    if (typeof entry.task_id === "string") item.task_id = entry.task_id;
    if (typeof entry.title === "string") item.title = entry.title;
    if (typeof entry.producer_agent_id === "string") item.producer_agent_id = entry.producer_agent_id;
    if (typeof entry.assigned_reviewer_agent_id === "string" || entry.assigned_reviewer_agent_id === null) {
      item.assigned_reviewer_agent_id = entry.assigned_reviewer_agent_id as string | null;
    }
    if (Array.isArray(entry.eligible_reviewers)) {
      item.eligible_reviewers = entry.eligible_reviewers
        .map(asPreviewReviewer).filter((reviewer): reviewer is ReviewPreviewReviewer => reviewer !== null);
    }
    if (Array.isArray(entry.required_checks)) {
      item.required_checks = entry.required_checks.filter((check): check is string => typeof check === "string");
    }
    if (entry.triage !== undefined) item.triage = asPreviewTriage(entry.triage);
    if (typeof entry.evidence_available === "boolean") item.evidence_available = entry.evidence_available;
    if (Array.isArray(entry.test_evidence)) {
      item.test_evidence = entry.test_evidence.flatMap(rawTest => {
        const test = asRecord(rawTest);
        if (!test) return [];
        const record: {name?: string; outcome?: string} = {};
        if (typeof test.name === "string") record.name = test.name;
        if (typeof test.outcome === "string") record.outcome = test.outcome;
        return [record];
      });
    }
    if (typeof entry.note === "string") item.note = entry.note;
    if (typeof entry.required_reviews === "number") item.required_reviews = entry.required_reviews;
    items.push(item);
  }
  return {
    policy: asPreviewPolicy(value.policy),
    items,
    note: typeof value.note === "string" ? value.note : "",
  };
}

export function asReviewTick(raw: unknown): ReviewTickPayload | null {
  const value = asRecord(raw);
  if (!value || !Array.isArray(value.results)) return null;
  const results: ReviewTickResult[] = [];
  for (const rawResult of value.results) {
    const entry = asRecord(rawResult);
    if (!entry || typeof entry.id !== "string" || !entry.id) continue;
    if (typeof entry.state !== "string" || !entry.state) continue;
    const result: ReviewTickResult = {id: entry.id, state: entry.state};
    if (Array.isArray(entry.correction_ids)) result.correction_ids = stringArray(entry.correction_ids);
    if (typeof entry.eligible === "number") result.eligible = entry.eligible;
    if (typeof entry.required === "number") result.required = entry.required;
    if (typeof entry.votes === "number") result.votes = entry.votes;
    results.push(result);
  }
  return {results};
}
