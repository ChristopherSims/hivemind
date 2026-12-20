import {test, expect, type Page, type Route} from "@playwright/test";
import {spawn, type ChildProcess} from "node:child_process";
import {fileURLToPath} from "node:url";
import {
  asReviewerStatsPayload, asReviewPreview, asReviewTick, asVerificationsPayload,
  assignCandidates, assignedReviewers, buildDecideBody, quorumLabel, requiredReviews,
  tickStateLabel, validateDecideForm, verificationStatusLabel, verificationsPath,
  type ReviewerStatsPayload, type VerificationDecision, type VerificationRow,
} from "../src/reviews-model";

const DASHBOARD = fileURLToPath(new URL("..", import.meta.url));
const HARNESS_PORT = 5247;
const HARNESS = `http://127.0.0.1:${HARNESS_PORT}/tests/harness/reviews.html`;
let harness: ChildProcess | null = null;

function row(over: Partial<VerificationRow> = {}): VerificationRow {
  return {
    id: "ver_1", project_id: "proj-1", task_id: "task_1",
    title: "Verification for Ship the intake form", status: "pending",
    effective_status: "pending", agent_id: "agt_1", reviewer_agent_id: null,
    assigned_reviewer_agent_ids: [], required_reviews: 1, review_votes: [],
    quorum_remaining: 1, recused_reviewer_agent_ids: [],
    evidence_available: true, evidence_unavailable: false,
    independently_verified: false, reported_completion: true,
    reported: {summary: "Done."}, test_evidence: [], checks: [],
    review: null, corrections: {cycles: 0, open_ids: [], resolved_ids: []},
    revision: 1, updated_at: "2026-12-20T10:00:00Z", ...over,
  };
}

test.describe("reviews model", () => {
  test("asVerificationsPayload keeps valid rows and normalizes optional arrays", () => {
    const parsed = asVerificationsPayload({
      project_id: "proj-1",
      verifications: [
        {
          id: "ver_1", task_id: "task_1", title: "Verification for Ship", status: "pending",
          agent_id: "agt_1", reviewer_agent_id: "agt_2", revision: 3,
          assigned_reviewer_agent_ids: ["agt_2", 7, "agt_3"],
          recused_reviewer_agent_ids: ["agt_4", null],
          review_votes: [
            {reviewer_agent_id: "agt_2", decision: "verified", reason: "Checked", trust: "independent_review"},
            {reviewer_agent_id: 9, decision: "verified", reason: "bad"},
            {reviewer_agent_id: "agt_3", decision: "bogus", reason: "bad"},
          ],
          test_evidence: [{name: "pytest", outcome: "pass", trust: "self_reported", objective: false}],
          checks: [{name: "unit", ok: true, returncode: 0}],
          reported: {summary: "Producer says done", completion_claimed: true},
          corrections: {cycles: 1, open_ids: ["cor_1"], resolved_ids: []},
        },
        {id: "ver_bad", task_id: "task_2", status: "pending", agent_id: "agt_1", revision: "3"},
        {id: 4, task_id: "task_3", status: "pending", agent_id: "agt_1", revision: 1},
      ],
    });
    expect(parsed).not.toBeNull();
    const rows = parsed!.verifications;
    expect(rows).toHaveLength(1);
    expect(rows[0].project_id).toBe("proj-1");
    expect(rows[0].assigned_reviewer_agent_ids).toEqual(["agt_2", "agt_3"]);
    expect(rows[0].recused_reviewer_agent_ids).toEqual(["agt_4"]);
    expect(rows[0].review_votes).toEqual([
      {reviewer_agent_id: "agt_2", decision: "verified", reason: "Checked", trust: "independent_review"},
    ]);
    expect(rows[0].test_evidence).toEqual([
      {name: "pytest", outcome: "pass", trust: "self_reported", objective: false},
    ]);
    expect(rows[0].checks).toEqual([{name: "unit", ok: true, returncode: 0}]);
    expect(rows[0].corrections).toEqual({cycles: 1, open_ids: ["cor_1"], resolved_ids: []});
    expect(asVerificationsPayload(null)).toBeNull();
    expect(asVerificationsPayload({project_id: "proj-1", verifications: "nope"})).toBeNull();
    expect(asVerificationsPayload({verifications: []})).toBeNull();
  });

  test("asTrustedCheck reads returncode and falls back to legacy exit_code", () => {
    const parsed = asVerificationsPayload({
      project_id: "proj-1",
      verifications: [{
        id: "ver_1", task_id: "task_1", status: "pending", agent_id: "agt_1", revision: 1,
        checks: [
          {name: "real", ok: false, returncode: 2},
          {name: "legacy", ok: true, exit_code: 0},
          {name: "missing", ok: false},
          {name: "null-code", ok: false, returncode: null},
        ],
      }],
    });
    expect(parsed!.verifications[0].checks).toEqual([
      {name: "real", ok: false, returncode: 2},
      {name: "legacy", ok: true, returncode: 0},
      {name: "missing", ok: false},
      {name: "null-code", ok: false, returncode: null},
    ]);
  });

  test("asReviewerStatsPayload validates the stats shape and keeps truncation", () => {
    const payload: ReviewerStatsPayload = {
      project_id: "proj-1",
      reviewers: [
        {agent_id: "agt_2", assigned: 3, decisions: {verified: 1, rejected: 1, needs_corrections: 0, pending: 1}},
      ],
      truncated: true,
    };
    expect(asReviewerStatsPayload(payload)).toEqual(payload);
    expect(asReviewerStatsPayload({...payload, truncated: "yes"})).toBeNull();
    expect(asReviewerStatsPayload({...payload, reviewers: "nope"})).toBeNull();
    expect(asReviewerStatsPayload({...payload, project_id: 4})).toBeNull();
    expect(asReviewerStatsPayload(null)).toBeNull();
  });

  test("assignedReviewers prefers the assigned array and falls back to the legacy primary reviewer", () => {
    expect(assignedReviewers(row({assigned_reviewer_agent_ids: ["agt_2", "agt_3"], reviewer_agent_id: "agt_2"})))
      .toEqual(["agt_2", "agt_3"]);
    expect(assignedReviewers(row({assigned_reviewer_agent_ids: undefined, reviewer_agent_id: "agt_2"})))
      .toEqual(["agt_2"]);
    expect(assignedReviewers(row({assigned_reviewer_agent_ids: [], reviewer_agent_id: null}))).toEqual([]);
  });

  test("requiredReviews accepts only positive integers", () => {
    expect(requiredReviews(row({required_reviews: 1}))).toBe(1);
    expect(requiredReviews(row({required_reviews: 3}))).toBe(3);
    expect(requiredReviews(row({required_reviews: 0}))).toBeNull();
    expect(requiredReviews(row({required_reviews: 1.5}))).toBeNull();
    expect(requiredReviews(row({required_reviews: undefined}))).toBeNull();
  });

  test("quorumLabel covers single reviewer, quorum progress and legacy missing required_reviews", () => {
    expect(quorumLabel(row({required_reviews: undefined}))).toBe("Quorum unknown");
    expect(quorumLabel(row({required_reviews: 1}))).toBe("Single reviewer");
    expect(quorumLabel(row({required_reviews: 2}))).toBe("0 of 2 verified votes (2 remaining)");
    expect(quorumLabel(row({
      required_reviews: 2,
      review_votes: [
        {reviewer_agent_id: "agt_2", decision: "verified", reason: "ok"},
        {reviewer_agent_id: "agt_2", decision: "verified", reason: "duplicate"},
        {reviewer_agent_id: "agt_3", decision: "rejected", reason: "no"},
      ],
    }))).toBe("1 of 2 verified votes (1 remaining)");
    expect(quorumLabel(row({required_reviews: 3}))).toBe("0 of 3 verified votes (3 remaining)");
    expect(quorumLabel(row({
      status: "verified", effective_status: "verified", required_reviews: 2,
      review_votes: [
        {reviewer_agent_id: "agt_2", decision: "verified", reason: "ok"},
        {reviewer_agent_id: "agt_3", decision: "verified", reason: "ok"},
      ],
    }))).toBe("2 of 2 verified votes");
  });

  test("quorumLabel is honest for terminal decisions and evidence-downgraded pending rows", () => {
    expect(quorumLabel(row({
      status: "rejected", effective_status: "rejected", required_reviews: 2,
      review_votes: [{reviewer_agent_id: "agt_3", decision: "rejected", reason: "no"}],
    }))).toBe("0 of 2 verified votes (rejected)");
    expect(quorumLabel(row({
      status: "needs_corrections", effective_status: "needs_corrections", required_reviews: 2,
      review_votes: [
        {reviewer_agent_id: "agt_2", decision: "verified", reason: "first ok"},
        {reviewer_agent_id: "agt_3", decision: "needs_corrections", reason: "fix"},
      ],
    }))).toBe("1 of 2 verified votes (needs corrections)");
    expect(quorumLabel(row({
      status: "verified", effective_status: "pending", required_reviews: 2,
      evidence_available: false, evidence_unavailable: true,
      review_votes: [
        {reviewer_agent_id: "agt_2", decision: "verified", reason: "ok"},
        {reviewer_agent_id: "agt_3", decision: "verified", reason: "ok"},
      ],
    }))).toBe("2 of 2 verified votes (evidence unavailable)");
    expect(quorumLabel(row({
      status: "verified", effective_status: "pending", required_reviews: 2,
      review_votes: [
        {reviewer_agent_id: "agt_2", decision: "verified", reason: "ok"},
        {reviewer_agent_id: "agt_3", decision: "verified", reason: "ok"},
      ],
    }))).toBe("2 of 2 verified votes (pending review)");
  });

  test("verificationStatusLabel never upgrades a self-report to independent verification", () => {
    expect(verificationStatusLabel(row({status: "pending", effective_status: "pending"})))
      .toBe("Pending review");
    expect(verificationStatusLabel(row({status: "needs_corrections", effective_status: "needs_corrections"})))
      .toBe("Needs corrections");
    expect(verificationStatusLabel(row({status: "verified", effective_status: "verified", independently_verified: true})))
      .toBe("Verified (independent review)");
    expect(verificationStatusLabel(row({status: "verified", effective_status: "verified", independently_verified: false})))
      .toBe("Reported complete (self-report)");
    expect(verificationStatusLabel(row({status: "verified", effective_status: "pending", independently_verified: false})))
      .toBe("Pending review");
    expect(verificationStatusLabel(row({status: "rejected", effective_status: "rejected"}))).toBe("Rejected");
    expect(verificationStatusLabel(row({status: "custom", effective_status: "custom"}))).toBe("custom");
    expect(verificationStatusLabel(row({status: "", effective_status: ""}))).toBe("Unknown");
  });

  test("buildDecideBody mirrors the strict server model", () => {
    const single = buildDecideBody({
      decision: "verified", reason: "  Checked the checks  ", correctionItems: "", expectedRevision: 4,
    });
    expect(single).toEqual({
      expected_revision: 4, decision: "verified", reason: "Checked the checks", correction_items: [],
    });
    expect(Object.keys(single).sort()).toEqual(["correction_items", "decision", "expected_revision", "reason"]);

    const corrections = buildDecideBody({
      decision: "needs_corrections", reason: "Fix two things",
      correctionItems: "  Add a regression test \n\n Fix the label \r\n  ",
      reviewerAgentId: "agt_2", expectedRevision: 7,
    });
    expect(corrections).toEqual({
      expected_revision: 7, decision: "needs_corrections", reason: "Fix two things",
      correction_items: ["Add a regression test", "Fix the label"], reviewer_agent_id: "agt_2",
    });

    const rejected = buildDecideBody({
      decision: "rejected", reason: "Not reproducible", correctionItems: "", reviewerAgentId: "",
      expectedRevision: 2,
    });
    expect(rejected).toEqual({
      expected_revision: 2, decision: "rejected", reason: "Not reproducible", correction_items: [],
    });
  });

  test("validateDecideForm enforces reason, correction items and reviewer choice", () => {
    const base = {decision: "verified", reason: "Checked", correctionItems: "",
      reviewerAgentId: "", assignedCount: 1, required: 1};
    expect(validateDecideForm({...base, reason: "   "})).toBe("A review reason is required.");
    expect(validateDecideForm({...base, decision: "needs_corrections", correctionItems: " \n \n" }))
      .toBe("List at least one correction item.");
    expect(validateDecideForm({...base, assignedCount: 2})).toBe("Choose which assigned reviewer is deciding.");
    expect(validateDecideForm({...base, assignedCount: 2, reviewerAgentId: "agt_2"})).toBe("");
    expect(validateDecideForm({...base, decision: "needs_corrections", correctionItems: "Add a test\nFix label"}))
      .toBe("");
    expect(validateDecideForm({...base, required: 2, assignedCount: 2, reviewerAgentId: "agt_3"})).toBe("");
  });

  test("verificationsPath sends project_id and only the chosen status filter", () => {
    expect(verificationsPath("proj-1", "")).toBe("verifications?project_id=proj-1");
    expect(verificationsPath("proj/1", "needs_corrections"))
      .toBe("verifications?project_id=proj%2F1&status=needs_corrections");
    expect(verificationsPath("proj-1", "verified")).toBe("verifications?project_id=proj-1&status=verified");
  });

  test("assignCandidates excludes producer, assigned and recused agents", () => {
    const agents = [
      {id: "agt_1", display_name: "Ada"},
      {id: "agt_2", display_name: "Bram"},
      {id: "agt_3", display_name: "Cora"},
      {id: "agt_4", display_name: "Dax"},
    ];
    expect(assignCandidates(row({
      agent_id: "agt_1", assigned_reviewer_agent_ids: ["agt_2"], recused_reviewer_agent_ids: ["agt_3"],
    }), agents).map(agent => agent.id)).toEqual(["agt_4"]);
    expect(assignCandidates(row({agent_id: "agt_1"}), agents).map(agent => agent.id))
      .toEqual(["agt_2", "agt_3", "agt_4"]);
  });

  test("preview and tick parsers preserve advisory notes and result states", () => {
    const preview = asReviewPreview({
      policy: {enabled: false, required_checks: ["unit"], reviewer_pool_size: 2,
        independent_review_required: true, self_review_excluded: true},
      note: "Preview only: reviewers, checks and triage suggestions were not applied.",
      items: [
        {verification_id: "ver_1", task_id: "task_1", title: "Verification for Ship", status: "pending",
          producer_agent_id: "agt_1", eligible_reviewers: [{principal_id: "p2", agent_id: "agt_2", display_name: "Bram"}],
          required_checks: ["unit"], evidence_available: true, note: "Advisory preview only."},
        {verification_id: 9, status: "pending"},
      ],
    });
    expect(preview).not.toBeNull();
    expect(preview!.note).toContain("Preview only");
    expect(preview!.policy?.enabled).toBe(false);
    expect(preview!.items).toHaveLength(1);
    expect(preview!.items[0].eligible_reviewers?.[0].agent_id).toBe("agt_2");
    expect(asReviewPreview({items: "nope"})).toBeNull();

    const tick = asReviewTick({results: [
      {id: "ver_1", state: "waiting_review_quorum", eligible: 1, required: 2},
      {id: "ver_2", state: "verified", votes: 2, required: 2, correction_ids: []},
      {id: "ver_3", state: "needs_corrections", correction_ids: ["cor_1"]},
      {id: 4, state: "verified"},
    ]});
    expect(tick).not.toBeNull();
    expect(tick!.results).toHaveLength(3);
    expect(tick!.results[0]).toEqual({id: "ver_1", state: "waiting_review_quorum", eligible: 1, required: 2});
    expect(tick!.results[2].correction_ids).toEqual(["cor_1"]);
    expect(asReviewTick({results: "nope"})).toBeNull();
    expect(tickStateLabel("waiting_review_quorum")).toBe("Waiting for review quorum");
    expect(tickStateLabel("waiting_independent_reviewer")).toBe("Waiting for an independent reviewer");
    expect(tickStateLabel("evidence_unavailable")).toBe("Evidence unavailable");
    expect(tickStateLabel("verified")).toBe("Verified");
  });
});

type RequestRecord = {method: string; path: string; body: unknown};
type Failure = {status: number; code: string; message: string};
type Failures = {
  assign?: Failure; recuse?: Failure; decide?: Failure; preview?: Failure;
  tick?: Failure; stats?: Failure; list?: Failure; detail?: Failure;
};
type StubState = {
  rows: VerificationRow[];
  stats: ReviewerStatsPayload;
  preview: unknown;
  tick: unknown;
  failures: Failures;
};
type Stubbed = StubState & {requests: RequestRecord[]; unexpected: string[]};

const DEFAULT_PREVIEW = {
  policy: {enabled: false, required_checks: ["unit"], reviewer_pool_size: 2,
    independent_review_required: true, self_review_excluded: true},
  note: "Preview only: reviewers, checks and triage suggestions were not applied.",
  items: [{
    verification_id: "ver_p", task_id: "task_p", title: "Verification for Preview this task",
    status: "pending", producer_agent_id: "agt_1", assigned_reviewer_agent_id: null,
    eligible_reviewers: [{principal_id: "p2", agent_id: "agt_2", display_name: "Bram"}],
    required_checks: ["unit"], evidence_available: true,
    triage: {recommendation: "independent_review", confidence: 0.82},
    note: "Advisory preview only. No reviewer was assigned, no check run, no decision recorded.",
  }],
};

const DEFAULT_TICK = {
  results: [
    {id: "ver_q", state: "waiting_review_quorum", eligible: 1, required: 2},
    {id: "ver_v", state: "verified", votes: 2, required: 2, correction_ids: []},
    {id: "ver_c", state: "needs_corrections", correction_ids: ["cor_1"]},
  ],
};

function baseState(over: Partial<StubState> = {}): StubState {
  return {
    rows: [row({id: "ver_1", title: "Verification for Ship the intake form", revision: 2})],
    stats: {
      project_id: "proj-1",
      reviewers: [{agent_id: "agt_2", assigned: 2,
        decisions: {verified: 1, rejected: 1, needs_corrections: 0, pending: 0}}],
      truncated: false,
    },
    preview: DEFAULT_PREVIEW,
    tick: DEFAULT_TICK,
    failures: {},
    ...over,
  };
}

async function ok(route: Route, data: unknown) {
  await route.fulfill({status: 200, contentType: "application/json", body: JSON.stringify({data})});
}

async function fail(route: Route, status: number, message: string, code = "failed") {
  await route.fulfill({status, contentType: "application/json",
    body: JSON.stringify({error: {code, message, retryable: false}})});
}

async function stub(page: Page, state: StubState): Promise<Stubbed> {
  const self: Stubbed = {...state, requests: [], unexpected: []};
  await page.route("**/v1/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const bare = url.pathname.replace(/^\/v1\//, "");
    const path = bare + url.search;
    const method = request.method();
    let body: unknown = null;
    try { body = request.postDataJSON(); } catch { body = null; }
    self.requests.push({method, path, body});

    if (method === "GET" && bare === "verifications") {
      if (self.failures.list) {
        return fail(route, self.failures.list.status, self.failures.list.message, self.failures.list.code);
      }
      const projectId = url.searchParams.get("project_id") ?? "";
      const status = url.searchParams.get("status");
      const rows = self.rows
        .filter(item => !status || item.status === status)
        .map(item => ({...item, project_id: projectId}));
      return ok(route, {project_id: projectId, verifications: rows});
    }
    const detailMatch = bare.match(/^verifications\/([^/]+)$/);
    if (method === "GET" && detailMatch) {
      if (self.failures.detail) {
        return fail(route, self.failures.detail.status, self.failures.detail.message, self.failures.detail.code);
      }
      const id = decodeURIComponent(detailMatch[1]);
      const found = self.rows.find(item => item.id === id);
      if (!found) return fail(route, 404, "not found", "not_found");
      return ok(route, found);
    }
    const assignMatch = bare.match(/^verifications\/([^/]+):assign-reviewer$/);
    if (method === "POST" && assignMatch) {
      const found = self.rows.find(item => item.id === decodeURIComponent(assignMatch[1]));
      if (!found) return fail(route, 404, "not found", "not_found");
      if (self.failures.assign) {
        return fail(route, self.failures.assign.status, self.failures.assign.message, self.failures.assign.code);
      }
      const input = (body ?? {}) as Record<string, unknown>;
      if (Number(input.expected_revision) !== found.revision) {
        return fail(route, 412, "revision conflict", "revision_conflict");
      }
      const reviewer = typeof input.reviewer_agent_id === "string" ? input.reviewer_agent_id : "";
      if (!reviewer) return fail(route, 422, "reviewer is required", "validation_error");
      if (reviewer === found.agent_id) {
        return fail(route, 422, "reviewer must differ from producer", "reviewer_must_differ_from_producer");
      }
      if ((found.recused_reviewer_agent_ids ?? []).includes(reviewer)) {
        return fail(route, 409, "reviewer was recused", "reviewer_recused");
      }
      const assigned = found.assigned_reviewer_agent_ids
        ?? (found.reviewer_agent_id ? [found.reviewer_agent_id] : []);
      const required = found.required_reviews ?? 1;
      let nextAssigned: string[];
      if (assigned.includes(reviewer)) nextAssigned = assigned;
      else if (required <= 1) nextAssigned = [reviewer];
      else if (assigned.length >= required) {
        return fail(route, 409, "reviewer assignments already meet the quorum", "reviewer_quorum_full");
      } else nextAssigned = [...assigned, reviewer];
      found.assigned_reviewer_agent_ids = nextAssigned;
      found.reviewer_agent_id = nextAssigned[0] ?? null;
      found.revision += 1;
      found.updated_at = "2026-12-20T12:00:00Z";
      return ok(route, found);
    }
    const recuseMatch = bare.match(/^verifications\/([^/]+):recuse$/);
    if (method === "POST" && recuseMatch) {
      const found = self.rows.find(item => item.id === decodeURIComponent(recuseMatch[1]));
      if (!found) return fail(route, 404, "not found", "not_found");
      if (self.failures.recuse) {
        return fail(route, self.failures.recuse.status, self.failures.recuse.message, self.failures.recuse.code);
      }
      const input = (body ?? {}) as Record<string, unknown>;
      if (Number(input.expected_revision) !== found.revision) {
        return fail(route, 412, "revision conflict", "revision_conflict");
      }
      const assigned = found.assigned_reviewer_agent_ids
        ?? (found.reviewer_agent_id ? [found.reviewer_agent_id] : []);
      const requested = typeof input.reviewer_agent_id === "string" && input.reviewer_agent_id
        ? input.reviewer_agent_id : (assigned.length === 1 ? assigned[0] : null);
      if (!requested) return fail(route, 422, "reviewer agent id required", "reviewer_agent_id_required");
      if (!assigned.includes(requested)) {
        return fail(route, 409, "reviewer is not assigned", "reviewer_not_assigned");
      }
      const recused = [...(found.recused_reviewer_agent_ids ?? [])];
      if (!recused.includes(requested)) recused.push(requested);
      const remaining = assigned.filter(item => item !== requested);
      found.recused_reviewer_agent_ids = recused;
      found.assigned_reviewer_agent_ids = remaining;
      found.reviewer_agent_id = remaining[0] ?? null;
      found.review_votes = (found.review_votes ?? []).filter(vote => vote.reviewer_agent_id !== requested);
      found.revision += 1;
      found.updated_at = "2026-12-20T12:05:00Z";
      return ok(route, found);
    }
    const decideMatch = bare.match(/^verifications\/([^/]+):decide$/);
    if (method === "POST" && decideMatch) {
      const found = self.rows.find(item => item.id === decodeURIComponent(decideMatch[1]));
      if (!found) return fail(route, 404, "not found", "not_found");
      if (self.failures.decide) {
        return fail(route, self.failures.decide.status, self.failures.decide.message, self.failures.decide.code);
      }
      const input = (body ?? {}) as Record<string, unknown>;
      if (Number(input.expected_revision) !== found.revision) {
        return fail(route, 412, "revision conflict", "revision_conflict");
      }
      const assigned = found.assigned_reviewer_agent_ids
        ?? (found.reviewer_agent_id ? [found.reviewer_agent_id] : []);
      if (!assigned.length) return fail(route, 409, "reviewer assignment required", "reviewer_assignment_required");
      const reviewer = typeof input.reviewer_agent_id === "string" && input.reviewer_agent_id
        ? input.reviewer_agent_id : (assigned.length === 1 ? assigned[0] : null);
      if (!reviewer) return fail(route, 422, "reviewer agent id required", "reviewer_agent_id_required");
      if (!assigned.includes(reviewer)) {
        return fail(route, 409, "reviewer is not assigned", "reviewer_not_assigned");
      }
      const decision = typeof input.decision === "string" ? input.decision : "";
      if (!["verified", "needs_corrections", "rejected"].includes(decision)) {
        return fail(route, 422, "invalid decision", "validation_error");
      }
      const reason = typeof input.reason === "string" ? input.reason.trim() : "";
      if (!reason) return fail(route, 422, "reason is required", "validation_error");
      const correctionItems = Array.isArray(input.correction_items)
        ? input.correction_items.filter((item): item is string => typeof item === "string") : [];
      if (decision === "needs_corrections" && correctionItems.length === 0) {
        return fail(route, 422, "correction items required", "correction_items_required");
      }
      const votes = (found.review_votes ?? []).filter(vote => vote.reviewer_agent_id !== reviewer);
      votes.push({reviewer_agent_id: reviewer, decision: decision as VerificationDecision,
        reason, decided_at: "2026-12-20T12:30:00Z", trust: "independent_review"});
      found.review_votes = votes;
      found.revision += 1;
      found.updated_at = "2026-12-20T12:30:00Z";
      const required = found.required_reviews ?? 1;
      if (decision === "verified" && required > 1) {
        const distinct = new Set(votes
          .filter(vote => vote.decision === "verified" && vote.reviewer_agent_id)
          .map(vote => vote.reviewer_agent_id));
        if (distinct.size < required) {
          found.quorum_remaining = required - distinct.size;
          return ok(route, found);
        }
      }
      found.status = decision;
      found.effective_status = decision;
      found.quorum_remaining = 0;
      found.review = {decision, reviewer_agent_id: reviewer, reason, decided_at: "2026-12-20T12:30:00Z"};
      if (decision === "verified") found.independently_verified = true;
      if (decision === "needs_corrections") {
        const corrections = found.corrections ?? {cycles: 0, open_ids: [], resolved_ids: []};
        const nextCycle = (corrections.cycles ?? 0) + 1;
        found.corrections = {
          cycles: nextCycle,
          open_ids: [...(corrections.open_ids ?? []), `cor_${nextCycle}`],
          resolved_ids: corrections.resolved_ids ?? [],
        };
      }
      return ok(route, found);
    }
    if (method === "GET" && /^projects\/[^/]+\/reviewer-stats$/.test(bare)) {
      if (self.failures.stats) {
        return fail(route, self.failures.stats.status, self.failures.stats.message, self.failures.stats.code);
      }
      return ok(route, self.stats);
    }
    if (method === "POST" && bare === "review-automation:preview") {
      if (self.failures.preview) {
        return fail(route, self.failures.preview.status, self.failures.preview.message, self.failures.preview.code);
      }
      return ok(route, self.preview);
    }
    if (method === "POST" && bare === "review-automation:tick") {
      if (self.failures.tick) {
        return fail(route, self.failures.tick.status, self.failures.tick.message, self.failures.tick.code);
      }
      return ok(route, self.tick);
    }
    self.unexpected.push(`${method} ${path}`);
    return fail(route, 599, "unexpected call");
  });
  return self;
}

function track(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  page.on("pageerror", error => errors.push(String(error)));
  return errors;
}

function unexpected(errors: string[], allowed: RegExp[] = []): string[] {
  return errors.filter(message => !allowed.some(pattern => pattern.test(message)));
}

async function waitForHarness() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(HARNESS);
      if (response.ok) return;
    } catch { /* not ready */ }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("reviews harness did not start");
}

async function overflow(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

test.describe("reviews (isolated harness)", () => {
  test.beforeAll(async () => {
    harness = spawn(process.execPath,
      ["node_modules/vite/bin/vite.js", "--port", String(HARNESS_PORT), "--strictPort",
        "--host", "127.0.0.1"], {cwd: DASHBOARD, stdio: "ignore"});
    await waitForHarness();
  });

  test.afterAll(() => {
    harness?.kill();
    harness = null;
  });

  test("(a) observer is strictly read-only and detail labels self-reports honestly", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rows: [
        row({
          id: "ver_self", title: "Verification for Self reported task", status: "verified",
          effective_status: "verified", independently_verified: false, reviewer_agent_id: "agt_2",
          assigned_reviewer_agent_ids: ["agt_2"], required_reviews: 1, revision: 3,
          reported: {summary: "Producer says tests pass", completion_claimed: true},
          test_evidence: [{name: "pytest", outcome: "pass", trust: "self_reported", objective: false}],
          checks: [{name: "unit", ok: true, returncode: 0}],
          review: {decision: "verified", reviewer_agent_id: "agt_2", reason: "Legacy record",
            decided_at: "2026-12-20T11:00:00Z"},
        }),
        row({
          id: "ver_independent", title: "Verification for Independent task", status: "verified",
          effective_status: "verified", independently_verified: true, reviewer_agent_id: "agt_3",
          assigned_reviewer_agent_ids: ["agt_3"], required_reviews: 1, revision: 4,
          reported: {summary: "Producer summary for an independently checked task", completion_claimed: true},
          checks: [{name: "unit", ok: true, returncode: 0}],
          review_votes: [{reviewer_agent_id: "agt_3", decision: "verified", reason: "Checks passed",
            decided_at: "2026-12-20T11:10:00Z", trust: "independent_review"}],
        }),
        row({
          id: "ver_missing", title: "Verification for Missing evidence task", status: "verified",
          effective_status: "pending", independently_verified: false, reviewer_agent_id: "agt_2",
          assigned_reviewer_agent_ids: ["agt_2"], required_reviews: 1, revision: 5,
          evidence_available: false, evidence_unavailable: true,
          reported: {summary: "Should not be shown", completion_claimed: true},
          test_evidence: [{name: "pytest", outcome: "pass", trust: "self_reported", objective: false}],
        }),
      ],
    }));
    const requested = `${HARNESS}?role=observer`;
    await page.goto(requested);
    await expect(page.getByTestId("reviews-view")).toBeVisible();
    await expect(page.getByTestId("review-readonly")).toHaveText("Observer: read-only.");
    await expect(page.getByTestId("review-row")).toHaveCount(3);
    for (const id of ["review-assign-select", "review-assign", "review-recuse-select", "review-recuse",
      "review-decide-form", "review-decide", "review-preview", "review-tick", "reviewer-stats",
      "review-human-limits"]) {
      await expect(page.getByTestId(id)).toHaveCount(0);
    }

    await page.locator('[data-testid="review-row"][data-verification="ver_self"] [data-testid="review-open"]').click();
    const detail = page.getByTestId("review-detail");
    await expect(detail).toBeVisible();
    await expect(page.getByTestId("review-status")).toHaveText("Reported complete (self-report)");
    await expect(detail).toContainText("Producer-reported summary (self-report)");
    await expect(detail).toContainText("Producer says tests pass");
    await expect(detail).toContainText("Producer-reported test evidence (self-report)");
    await expect(detail).toContainText("Self-reported");
    await expect(detail).toContainText("Passed");
    await expect(page.getByTestId("review-check-returncode")).toHaveText("0");
    await expect(page.getByTestId("review-votes")).toBeVisible();

    await page.locator('[data-testid="review-row"][data-verification="ver_independent"] [data-testid="review-open"]').click();
    await expect(page.getByTestId("review-detail")).toHaveAttribute("data-verification", "ver_independent");
    await expect(page.getByTestId("review-status")).toHaveText("Verified (independent review)");
    await expect(page.getByTestId("review-detail")).toContainText("Producer-reported summary (independently reviewed)");
    await expect(page.getByTestId("review-votes")).toContainText("Independent review");

    await page.locator('[data-testid="review-row"][data-verification="ver_missing"] [data-testid="review-open"]').click();
    await expect(page.getByTestId("review-detail")).toHaveAttribute("data-verification", "ver_missing");
    await expect(page.getByTestId("review-evidence-warning")).toContainText("Evidence unavailable");
    await expect(page.getByTestId("review-status")).toHaveText("Pending review");
    await expect(page.getByTestId("review-detail")).toContainText("withheld while evidence is unavailable");
    await expect(page.getByTestId("review-detail")).not.toContainText("Should not be shown");

    expect(api.requests.every(request => request.method === "GET")).toBe(true);
    expect(api.requests.some(request => request.path.includes("reviewer-stats"))).toBe(false);
    expect(api.requests.some(request => request.path.startsWith("projects/"))).toBe(false);

    // Agent role cannot reach the destination from the harness either.
    await page.getByTestId("harness-agent-role").click();
    await expect(page.getByTestId("reviews-unavailable")).toContainText("admin, human and observer roles only");
    await expect(page.getByTestId("reviews-error")).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("(k) evidence-unavailable stored-verified row shows effective-pending wording with closed actions", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rows: [row({
        id: "ver_ev_missing", title: "Verification for Missing evidence task",
        status: "verified", effective_status: "pending", independently_verified: false,
        reviewer_agent_id: "agt_2", assigned_reviewer_agent_ids: ["agt_2"], required_reviews: 1,
        revision: 5, evidence_available: false, evidence_unavailable: true,
        reported: {summary: "Should not be shown", completion_claimed: true},
        test_evidence: [{name: "pytest", outcome: "pass", trust: "self_reported", objective: false}],
        review: {decision: "verified", reviewer_agent_id: "agt_2", reason: "Legacy record",
          decided_at: "2026-12-20T11:00:00Z"},
      })],
    }));
    await page.goto(`${HARNESS}?role=admin`);
    await page.locator('[data-testid="review-row"][data-verification="ver_ev_missing"] [data-testid="review-open"]').click();
    await expect(page.getByTestId("review-detail")).toBeVisible();
    await expect(page.getByTestId("review-status")).toHaveText("Pending review");
    await expect(page.getByTestId("review-evidence-warning")).toContainText("Evidence unavailable");
    const note = page.getByTestId("review-decided-note");
    await expect(note).toHaveText(
      "Stored decision is closed; evidence is unavailable, so the effective status is pending.");
    await expect(note).not.toContainText("This verification is decided. Reviewer actions are closed.");
    await expect(page.getByTestId("review-decide-form")).toHaveCount(0);
    await expect(page.getByTestId("review-recuse")).toHaveCount(0);
    await expect(page.getByTestId("review-assign")).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("(b) admin status filter sends status=needs_corrections", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rows: [
        row({id: "ver_pending", title: "Verification for Pending task", status: "pending"}),
        row({id: "ver_fix", title: "Verification for Corrections task", status: "needs_corrections",
          effective_status: "needs_corrections", assigned_reviewer_agent_ids: ["agt_2"], reviewer_agent_id: "agt_2"}),
      ],
    }));
    await page.goto(`${HARNESS}?role=admin`);
    await expect(page.getByTestId("review-row")).toHaveCount(2);
    await expect.poll(() => api.requests.some(request => request.path === "verifications?project_id=proj-1")).toBe(true);
    await page.getByTestId("reviews-filter-needs_corrections").click();
    await expect.poll(() => api.requests.some(request =>
      request.path === "verifications?project_id=proj-1&status=needs_corrections")).toBe(true);
    await expect(page.getByTestId("review-row")).toHaveCount(1);
    await expect(page.getByTestId("review-row")).toContainText("Verification for Corrections task");
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("(c) assign posts the exact body and renders reviewer_quorum_full inline", async ({page}) => {
    const errors = track(page);
    const state = baseState({
      rows: [row({id: "ver_1", title: "Verification for Assign task", status: "pending",
        revision: 2, assigned_reviewer_agent_ids: [], reviewer_agent_id: null})],
    });
    state.failures.assign = {status: 409, code: "reviewer_quorum_full",
      message: "reviewer assignments already meet the quorum"};
    const api = await stub(page, state);
    await page.goto(`${HARNESS}?role=admin`);
    const rowLocator = page.locator('[data-testid="review-row"][data-verification="ver_1"]');
    await rowLocator.getByTestId("review-open").click();
    await expect(page.getByTestId("review-detail")).toBeVisible();
    const select = page.getByTestId("review-assign-select");
    await expect(select.locator("option")).toHaveCount(4);
    await expect(select.locator("option").first()).toHaveText("Choose reviewer");
    await expect(select).not.toContainText("Ada");
    await select.selectOption("agt_2");
    await page.getByTestId("review-assign").click();
    await expect(page.getByTestId("review-action-error")).toBeVisible();
    await expect(page.getByTestId("review-action-error")).toContainText("reviewer_quorum_full");
    await expect(page.getByTestId("review-action-error")).toContainText("already meet the quorum");
    let posts = api.requests.filter(request => request.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].path).toBe("verifications/ver_1:assign-reviewer");
    expect(posts[0].body).toEqual({expected_revision: 2, reviewer_agent_id: "agt_2"});

    state.failures.assign = undefined;
    await page.getByTestId("review-assign").click();
    await expect(page.getByTestId("reviews-notice")).toHaveText("Reviewer assigned.");
    await expect.poll(() => api.requests.filter(request => request.method === "POST").length).toBe(2);
    posts = api.requests.filter(request => request.method === "POST");
    expect(posts[1].body).toEqual({expected_revision: 2, reviewer_agent_id: "agt_2"});
    await expect(page.getByTestId("review-detail")).toContainText("Bram");
    await expect(page.getByTestId("review-assign-full")).toHaveText("Quorum assignments full");
    await expect(page.getByTestId("review-assign")).toBeDisabled();
    expect(api.requests.some(request => request.path === "projects/proj-1/reviewer-stats")).toBe(true);
    expect(api.unexpected).toEqual([]);
    expect(unexpected(errors, [/status of 409/i])).toEqual([]);
  });

  test("(d) recuse includes reviewer_agent_id only when several reviewers are assigned", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rows: [row({id: "ver_1", title: "Verification for Recuse task", status: "pending",
        revision: 4, required_reviews: 2, assigned_reviewer_agent_ids: ["agt_2", "agt_3"],
        reviewer_agent_id: "agt_2", quorum_remaining: 2})],
    }));
    await page.goto(`${HARNESS}?role=admin`);
    await page.locator('[data-testid="review-row"][data-verification="ver_1"] [data-testid="review-open"]').click();
    await expect(page.getByTestId("review-detail")).toBeVisible();
    const select = page.getByTestId("review-recuse-select");
    await expect(select).toBeVisible();
    await expect(select.locator("option")).toHaveCount(3);
    await expect(page.getByTestId("review-recuse")).toBeDisabled();
    await select.selectOption("agt_2");
    await page.getByTestId("review-recuse").click();
    await expect(page.getByTestId("reviews-notice")).toHaveText("Reviewer recused.");
    let posts = api.requests.filter(request => request.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].path).toBe("verifications/ver_1:recuse");
    expect(posts[0].body).toEqual({expected_revision: 4, reviewer_agent_id: "agt_2"});
    await expect(page.getByTestId("review-recused")).toContainText("Bram");
    await expect(page.getByTestId("review-recused")).not.toContainText("Cora");
    await expect(page.getByTestId("review-recuse-select")).toHaveCount(0);

    await expect(page.getByTestId("review-recuse")).toBeEnabled();
    await page.getByTestId("review-recuse").click();
    await expect.poll(() => api.requests.filter(request => request.method === "POST").length).toBe(2);
    posts = api.requests.filter(request => request.method === "POST");
    expect(posts[1].path).toBe("verifications/ver_1:recuse");
    expect(posts[1].body).toEqual({expected_revision: 5});
    expect(posts[1].body).not.toHaveProperty("reviewer_agent_id");
    await expect(page.getByTestId("review-recused").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("review-detail")).toContainText("No reviewer is assigned to recuse.");
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("(e) quorum decide sends reviewer_agent_id, shows pending vote notice and validates corrections", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rows: [row({
        id: "ver_q", title: "Verification for Quorum task", status: "pending",
        effective_status: "pending", revision: 5, required_reviews: 2,
        assigned_reviewer_agent_ids: ["agt_2", "agt_3"], reviewer_agent_id: "agt_2",
        quorum_remaining: 1, evidence_available: true,
        checks: [{name: "unit", ok: true, returncode: 0}],
        review_votes: [{reviewer_agent_id: "agt_2", decision: "verified", reason: "First check",
          decided_at: "2026-12-20T10:30:00Z", trust: "independent_review"}],
      })],
    }));
    await page.goto(`${HARNESS}?role=admin`);
    await page.locator('[data-testid="review-row"][data-verification="ver_q"] [data-testid="review-open"]').click();
    await expect(page.getByTestId("review-detail")).toBeVisible();
    await expect(page.getByTestId("review-quorum")).toHaveText("1 of 2 verified votes (1 remaining)");
    await expect(page.getByTestId("review-votes")).toContainText("First check");
    await expect(page.getByTestId("review-votes")).toContainText("Independent review");
    await expect(page.getByTestId("review-reviewer")).toBeVisible();
    await expect(page.getByTestId("review-reviewer").locator("option")).toHaveCount(3);
    await page.getByTestId("review-reviewer").selectOption("agt_2");
    await page.getByTestId("review-reason").fill("  Confirmed checks  ");
    await page.getByTestId("review-decide").click();
    await expect(page.getByTestId("reviews-notice")).toContainText("Vote recorded.");
    await expect(page.getByTestId("reviews-notice")).toContainText("1 of 2 verified votes (1 remaining)");
    await expect(page.getByTestId("review-quorum")).toHaveText("1 of 2 verified votes (1 remaining)");
    let posts = api.requests.filter(request => request.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].path).toBe("verifications/ver_q:decide");
    expect(posts[0].body).toEqual({
      expected_revision: 5, decision: "verified", reason: "Confirmed checks",
      correction_items: [], reviewer_agent_id: "agt_2",
    });

    await page.getByTestId("review-decision").selectOption("needs_corrections");
    await expect(page.getByTestId("review-corrections")).toBeVisible();
    await page.getByTestId("review-reviewer").selectOption("agt_3");
    await page.getByTestId("review-reason").fill("Needs another pass");
    await page.getByTestId("review-decide").click();
    await expect(page.getByTestId("review-action-error")).toHaveText("List at least one correction item.");
    expect(api.requests.filter(request => request.method === "POST")).toHaveLength(1);

    await page.getByTestId("review-corrections").fill("Add a regression test\nUpdate the docs");
    await page.getByTestId("review-decide").click();
    await expect(page.getByTestId("reviews-notice")).toContainText("Decision recorded: Needs corrections.");
    await expect.poll(() => api.requests.filter(request => request.method === "POST").length).toBe(2);
    posts = api.requests.filter(request => request.method === "POST");
    expect(posts[1].path).toBe("verifications/ver_q:decide");
    expect(posts[1].body).toEqual({
      expected_revision: 6, decision: "needs_corrections", reason: "Needs another pass",
      correction_items: ["Add a regression test", "Update the docs"], reviewer_agent_id: "agt_3",
    });
    await expect(page.getByTestId("review-status")).toHaveText("Needs corrections");
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("(f) preview renders the advisory note and tick renders quorum and terminal results", async ({page}) => {
    const errors = track(page);
    const state = baseState({
      preview: {
        policy: {enabled: false, required_checks: ["unit", "lint"], reviewer_pool_size: 2,
          independent_review_required: true, self_review_excluded: true},
        note: "Preview only: reviewers, checks and triage suggestions were not applied.",
        items: [
          {verification_id: "ver_p", task_id: "task_p", title: "Verification for Preview this task",
            status: "pending", producer_agent_id: "agt_1", assigned_reviewer_agent_id: null,
            eligible_reviewers: [{principal_id: "p2", agent_id: "agt_2", display_name: "Bram"}],
            required_checks: ["unit", "lint"], evidence_available: true,
            triage: {recommendation: "independent_review", confidence: 0.82},
            note: "Advisory preview only. No reviewer was assigned, no check run, no decision recorded."},
          {verification_id: "ver_p2", task_id: "task_p2", title: "Verification for Second preview",
            status: "pending", producer_agent_id: "agt_1", eligible_reviewers: [],
            triage: {unavailable: true, reason: "preview_deadline"}, evidence_available: false},
        ],
      },
      tick: DEFAULT_TICK,
    });
    const api = await stub(page, state);
    await page.goto(`${HARNESS}?role=admin`);
    await expect(page.getByTestId("review-preview")).toBeVisible();
    await page.getByTestId("review-preview").click();
    await expect(page.getByTestId("review-preview-results")).toBeVisible();
    await expect(page.getByTestId("review-preview")).toHaveCount(1);
    await expect(page.getByTestId("review-preview")).toHaveText("Preview pending reviews");
    await expect(page.getByTestId("review-preview-note"))
      .toContainText("Preview only: reviewers, checks and triage suggestions were not applied.");
    await expect(page.getByTestId("review-preview-note")).toContainText("Advisory preview.");
    const items = page.getByTestId("review-preview-item");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toHaveAttribute("data-state", "pending");
    await expect(items.nth(0)).toContainText("Pending review");
    await expect(items.nth(0)).toContainText("pending");
    await expect(items.nth(0)).toContainText("Bram");
    await expect(items.nth(0)).toContainText("Advisory preview only.");
    await expect(items.nth(0)).toContainText("Advisory triage suggestion");
    await expect(items.nth(0)).toContainText("82%");
    await expect(items.nth(1)).toContainText("Triage suggestion unavailable: preview_deadline");
    await expect(items.nth(1)).toContainText("evidence unavailable");
    const previewPosts = api.requests.filter(request => request.path === "review-automation:preview");
    expect(previewPosts).toHaveLength(1);
    expect(previewPosts[0].method).toBe("POST");
    expect(previewPosts[0].body).toEqual({project_id: "proj-1", limit: 8});
    // Preview is read-only: it does not trigger a list refetch.
    const listGetsBeforeTick = api.requests.filter(request =>
      request.method === "GET" && request.path.startsWith("verifications?")).length;

    await page.getByTestId("review-tick").click();
    const tickResults = page.getByTestId("review-tick-results");
    await expect(tickResults).toBeVisible();
    await expect(tickResults).toContainText("waiting_review_quorum");
    await expect(tickResults).toContainText("Waiting for review quorum");
    await expect(tickResults).toContainText("eligible 1 of 2 required");
    await expect(tickResults).toContainText("Verified");
    await expect(tickResults).toContainText("votes 2 of 2");
    await expect(tickResults).toContainText("correction ids: cor_1");
    const tickPosts = api.requests.filter(request => request.path === "review-automation:tick");
    expect(tickPosts).toHaveLength(1);
    expect(tickPosts[0].body).toEqual({project_id: "proj-1", limit: 4});
    await expect.poll(() => api.requests.filter(request =>
      request.method === "GET" && request.path.startsWith("verifications?")).length)
      .toBeGreaterThan(listGetsBeforeTick);

    state.failures.tick = {status: 409, code: "review_automation_disabled",
      message: "review automation is disabled"};
    await page.getByTestId("review-tick").click();
    await expect(page.getByTestId("review-action-error")).toContainText("review_automation_disabled");
    await expect(page.getByTestId("review-tick-results")).toHaveCount(0);
    expect(api.unexpected).toEqual([]);
    expect(unexpected(errors, [/status of 409/i])).toEqual([]);
  });

  test("(g) reviewer stats table shows counts and the truncated notice", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      stats: {
        project_id: "proj-1",
        reviewers: [
          {agent_id: "agt_2", assigned: 3,
            decisions: {verified: 1, rejected: 1, needs_corrections: 0, pending: 1}},
          {agent_id: "agt_4", assigned: 1,
            decisions: {verified: 0, rejected: 0, needs_corrections: 1, pending: 0}},
        ],
        truncated: true,
      },
    }));
    await page.goto(`${HARNESS}?role=admin`);
    const stats = page.getByTestId("reviewer-stats");
    await expect(stats).toBeVisible();
    await expect(stats.getByTestId("reviewer-stats-row")).toHaveCount(2);
    const first = stats.getByTestId("reviewer-stats-row").nth(0);
    await expect(first.locator("td")).toHaveText(["Bram", "3", "1", "1", "0", "1"]);
    const second = stats.getByTestId("reviewer-stats-row").nth(1);
    await expect(second.locator("td")).toHaveText(["Dax", "1", "0", "0", "1", "0"]);
    await expect(stats.getByTestId("reviewer-stats-truncated")).toContainText("truncated");
    expect(api.requests.some(request => request.path === "projects/proj-1/reviewer-stats")).toBe(true);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("(i) human keeps assign, preview, tick and stats but has no recuse or decide controls", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rows: [row({
        id: "ver_1", title: "Verification for Human task", status: "pending", revision: 2,
        required_reviews: 2, assigned_reviewer_agent_ids: ["agt_2"], reviewer_agent_id: "agt_2",
        quorum_remaining: 1,
      })],
    }));
    await page.goto(`${HARNESS}?role=human`);
    await expect(page.getByTestId("review-row")).toHaveCount(1);
    await expect(page.getByTestId("reviewer-stats")).toBeVisible();
    await expect(page.getByTestId("review-preview")).toBeVisible();
    await expect(page.getByTestId("review-tick")).toBeVisible();
    expect(api.requests.some(request => request.path === "projects/proj-1/reviewer-stats")).toBe(true);

    await page.locator('[data-testid="review-row"][data-verification="ver_1"] [data-testid="review-open"]').click();
    await expect(page.getByTestId("review-detail")).toBeVisible();
    await expect(page.getByTestId("review-human-limits")).toHaveText(
      "Recusal and review decisions require an admin operator or the assigned reviewer's own credentials.");
    for (const id of ["review-recuse-select", "review-recuse", "review-decide-form", "review-decide"]) {
      await expect(page.getByTestId(id)).toHaveCount(0);
    }

    await page.getByTestId("review-assign-select").selectOption("agt_3");
    await page.getByTestId("review-assign").click();
    await expect(page.getByTestId("reviews-notice")).toHaveText("Reviewer assigned.");
    let posts = api.requests.filter(request => request.method === "POST");
    expect(posts[posts.length - 1].path).toBe("verifications/ver_1:assign-reviewer");
    expect(posts[posts.length - 1].body).toEqual({expected_revision: 2, reviewer_agent_id: "agt_3"});

    await page.getByTestId("review-preview").click();
    await expect(page.getByTestId("review-preview-results")).toBeVisible();
    await page.getByTestId("review-tick").click();
    await expect(page.getByTestId("review-tick-results")).toBeVisible();

    await page.getByTestId("harness-admin-role").click();
    await expect(page.getByTestId("review-row")).toHaveCount(1);
    await page.locator('[data-testid="review-row"][data-verification="ver_1"] [data-testid="review-open"]').click();
    await expect(page.getByTestId("review-detail")).toBeVisible();
    await expect(page.getByTestId("review-human-limits")).toHaveCount(0);
    await expect(page.getByTestId("review-recuse")).toBeVisible();
    await expect(page.getByTestId("review-decide-form")).toBeVisible();
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("(j) a Reviews action 403 renders inline without revoking the session", async ({page}) => {
    const errors = track(page);
    const state = baseState({
      rows: [row({id: "ver_1", title: "Verification for Forbidden task", status: "pending", revision: 2})],
    });
    state.failures.assign = {status: 403, code: "forbidden", message: "forbidden"};
    const api = await stub(page, state);
    await page.route("**/v1/forbidden-probe", route => fail(route, 403, "forbidden", "forbidden"));
    await page.goto(`${HARNESS}?role=human`);
    await expect(page.getByTestId("review-row")).toHaveCount(1);
    await page.evaluate(async () => {
      const apiPath = "/src/api.ts";
      const mod = await import(apiPath);
      (window as unknown as {__authCalls: number}).__authCalls = 0;
      mod.setAuthorizationHandler(() => {
        (window as unknown as {__authCalls: number}).__authCalls += 1;
      });
    });

    await page.locator('[data-testid="review-row"][data-verification="ver_1"] [data-testid="review-open"]').click();
    await expect(page.getByTestId("review-detail")).toBeVisible();
    await page.getByTestId("review-assign-select").selectOption("agt_2");
    await page.getByTestId("review-assign").click();
    const alert = page.getByTestId("review-action-error");
    await expect(alert).toBeVisible();
    await expect(alert).toHaveAttribute("role", "alert");
    await expect(alert).toContainText("forbidden");
    expect(await page.evaluate(() => (window as unknown as {__authCalls: number}).__authCalls)).toBe(0);

    await page.evaluate(async () => {
      const apiPath = "/src/api.ts";
      const mod = await import(apiPath);
      try {
        await mod.api("forbidden-probe", "GET");
      } catch { /* expected 403 */ }
    });
    expect(await page.evaluate(() => (window as unknown as {__authCalls: number}).__authCalls)).toBe(1);
    expect(api.unexpected).toEqual([]);
    expect(unexpected(errors, [/status of 403/i])).toEqual([]);
  });

  test("(h) renders at 390x844 and 1280x900 without horizontal overflow or console errors", async ({page}) => {
    const errors = track(page);
    const api = await stub(page, baseState({
      rows: [row({
        id: "ver_long", title: "Verification for a very long task title that should wrap without overflowing the viewport on narrow screens",
        status: "pending", revision: 3, required_reviews: 2,
        assigned_reviewer_agent_ids: ["agt_2"], reviewer_agent_id: "agt_2",
        checks: [{name: "very_long_trusted_check_name_without_spaces_that_must_wrap", ok: true, returncode: 0}],
        test_evidence: [{name: "pytest", outcome: "pass", trust: "self_reported", objective: false}],
      })],
      stats: {
        project_id: "proj-1",
        reviewers: [{agent_id: "agt_2", assigned: 12,
          decisions: {verified: 4, rejected: 2, needs_corrections: 3, pending: 3}}],
        truncated: true,
      },
    }));
    await page.setViewportSize({width: 390, height: 844});
    await page.goto(`${HARNESS}?role=admin`);
    await expect(page.getByTestId("review-row")).toHaveCount(1);
    await page.locator('[data-testid="review-row"][data-verification="ver_long"] [data-testid="review-open"]').click();
    await expect(page.getByTestId("review-detail")).toBeVisible();
    await page.getByTestId("review-preview").click();
    await expect(page.getByTestId("review-preview-note")).toBeVisible();
    await page.getByTestId("review-tick").click();
    await expect(page.getByTestId("review-tick-results")).toBeVisible();
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.setViewportSize({width: 1280, height: 900});
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await expect(page.getByTestId("reviewer-stats")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });
});
