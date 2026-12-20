import {test, expect} from "@playwright/test";
import {
  asPlaybooksPayload, asPlaybookSuggestions, asReflectionsPayload, asReflectionTickReport,
  asSupervisorStatus, asTriggerFirings, asTriggerRulePayload, buildPlaybookApply, buildPlaybookBody,
  buildPlaybookUpdate, buildRuleBody, draftFromPlaybook, emptyPlaybookDraft, emptyRuleDraft,
  items, lines, ruleActionSummary, ruleFromPayloadForEdit, ruleMatchSummary, supervisorSkippedReason,
  validatePlaybookDraft, validateRuleDraft, type Playbook, type RuleDraft,
} from "../src/automation-model";

function playbook(over: Partial<Playbook> = {}): Playbook {
  return {
    id: "pb_1", project_id: "p", title: "Triage", summary: "Sort incoming work.",
    instructions: "Read the report.\nRecord findings.", acceptance_checks: ["Checklist recorded"],
    required_capabilities: ["python"], suggested_runtime: "local", status: "draft", revision: 1, ...over,
  };
}

test("trigger rule drafts build strict request bodies and validate required fields", () => {
  const draft: RuleDraft = {...emptyRuleDraft(), title: "Notify on failure", event: "task.status_changed",
    matchTaskStatus: "failed", actionType: "notify_agent", agentId: "agt_1", message: "A task failed."};
  expect(validateRuleDraft(draft)).toEqual("");
  expect(buildRuleBody(draft)).toEqual({
    title: "Notify on failure", event: "task.status_changed",
    match: {task_status: "failed"},
    action: {type: "notify_agent", agent_id: "agt_1", message: "A task failed."},
    enabled: true,
  });
  const createTask: RuleDraft = {...draft, actionType: "create_task", title: "Follow up rule",
    taskTitle: "Follow up", description: "Do the follow-up.", playbookId: "pb_1",
    assignedAgentId: "agt_1", priority: "high"};
  expect(buildRuleBody(createTask).action).toEqual({type: "create_task", title: "Follow up",
    description: "Do the follow-up.", playbook_id: "pb_1", assigned_agent_id: "agt_1", priority: "high"});
  expect(buildRuleBody(createTask).title).toBe("Follow up rule");
  expect(validateRuleDraft({...createTask, description: ""})).toBe("");
  expect(validateRuleDraft({...createTask, description: "", playbookId: ""})).toContain("Description");
  expect(validateRuleDraft({...draft, message: ""})).toContain("Message");
});

test("verification event keeps only the decision filter and memory disputes carry no match filters", () => {
  const verification: RuleDraft = {...emptyRuleDraft(), title: "Task on verified", event: "verification.decided",
    matchVerificationDecision: "verified", matchAgentId: "agt_2", actionType: "create_task",
    taskTitle: "Follow up", description: "Do the follow-up."};
  expect(validateRuleDraft(verification)).toBe("");
  expect(buildRuleBody(verification).match).toEqual({
    verification_decision: "verified", agent_id: "agt_2"});
  const dispute: RuleDraft = {...verification, event: "memory_dispute.created"};
  expect(buildRuleBody(dispute).match).toEqual({});
  expect(validateRuleDraft({...emptyRuleDraft(), title: "T", actionType: "create_task",
    taskTitle: "Task", description: "Body", playbookId: ""})).toBe("");
});

test("trigger rule and supervisor payloads normalize and summarize honestly", () => {
  const payload = asTriggerRulePayload({enabled: true, rules: [{id: "rule_1", project_id: "p",
    title: "R", event: "task.status_changed", match: {task_status: "completed"},
    action: {type: "create_task", title: "T", description: "D"}, enabled: true, revision: 1}]});
  expect(payload?.rules[0].id).toBe("rule_1");
  expect(ruleMatchSummary(payload!.rules[0])).toContain("completed");
  expect(ruleActionSummary(payload!.rules[0])).toContain("Create task");
  expect(asTriggerRulePayload({enabled: false, rules: []})).toEqual({enabled: false, rules: []});
  expect(asTriggerRulePayload({nope: 1})).toBeNull();
  expect(asTriggerRulePayload({enabled: true, rules: [{id: "broken"}]})).toEqual({enabled: true, rules: []});
  const sup = asSupervisorStatus({enabled: true, project_id: "p", dispatch_limit: 8,
    escalate_conversations: true, standup_reminders: false, last_report: null});
  expect(sup?.last_report).toBeNull();
  expect(sup?.last_report_unparsed).toBe(false);
  // The server returns one report object for this project, not an array of reports.
  const report = {project_id: "p", dispatched: [], skipped: [{task_id: "t1", reason: "no_live_run"}],
    escalated: [], conversation_skipped: [], standups: []};
  const parsed = asSupervisorStatus({...sup, last_report: report});
  expect(parsed?.last_report).toEqual(report);
  expect(parsed?.last_report_unparsed).toBe(false);
  // A non-null report with an unknown shape stays distinct from a real null.
  for (const lastReport of [[report], {project_id: "p", weird: true}, "nope", 5]) {
    const unparsed = asSupervisorStatus({...sup, last_report: lastReport});
    expect(unparsed?.last_report).toBeNull();
    expect(unparsed?.last_report_unparsed).toBe(true);
  }
  expect(asSupervisorStatus({enabled: true, project_id: "p"})).toBeNull();
  expect(supervisorSkippedReason("no_live_run")).toBe("No live idle run for the assigned agent");
  expect(supervisorSkippedReason("claim_conflict")).toBe("A work claim blocked dispatch");
  expect(supervisorSkippedReason("target_unavailable"))
    .toBe("The target agent or approved playbook is unavailable");
  expect(supervisorSkippedReason("weird_code")).toBe("weird_code");
});

test("firing ledger normalization drops malformed rows and keeps outcome codes", () => {
  const firings = asTriggerFirings({firings: [
    {id: "f1", project_id: "p", rule_id: "r1", event: "task.status_changed", source_kind: "task",
      source_id: "t1", source_revision: 2, trigger_seq: 9, action: "create_task",
      outcome: "applied", result_id: "task_2", error_code: null, fired_at: "2026-01-01T00:00:00Z"},
    {id: 3},
  ]});
  expect(firings.map(item => item.id)).toEqual(["f1"]);
  expect(firings[0].result_id).toBe("task_2");
  expect(asTriggerFirings(null)).toEqual([]);
  expect(asTriggerFirings({firings: "nope"})).toEqual([]);
});

test("rule payloads round-trip into editable drafts", () => {
  const payload = asTriggerRulePayload({enabled: true, rules: [{
    id: "rule_1", project_id: "p", title: "On reject", event: "verification.decided",
    match: {verification_decision: "rejected", agent_id: "agt_9"},
    action: {type: "notify_agent", agent_id: "agt_3", message: "Fix it."},
    enabled: false, revision: 4}]});
  const draft = ruleFromPayloadForEdit(payload!.rules[0]);
  expect(draft.id).toBe("rule_1");
  expect(draft.revision).toBe(4);
  expect(draft.draft).toMatchObject({title: "On reject", event: "verification.decided",
    matchVerificationDecision: "rejected", matchAgentId: "agt_9", actionType: "notify_agent",
    agentId: "agt_3", message: "Fix it.", enabled: false});
  expect(emptyRuleDraft().event).toBe("task.status_changed");
  expect(emptyRuleDraft().enabled).toBe(true);
});

test("playbook drafts trim line and comma lists and build strict request bodies", () => {
  expect(lines("  first \r\n\n second  \n")).toEqual(["first", "second"]);
  expect(items(" python, ,git , ")).toEqual(["python", "git"]);
  const draft = {...emptyPlaybookDraft(), title: "  Deploy checklist ", summary: " Steps before deploy. ",
    instructions: " Run tests.\nUpdate docs. ", acceptanceChecks: " Tests pass \n\n Docs updated ",
    requiredCapabilities: "python, git", suggestedRuntime: " docker "};
  expect(validatePlaybookDraft(draft)).toBe("");
  expect(buildPlaybookBody(draft)).toEqual({
    title: "Deploy checklist", instructions: "Run tests.\nUpdate docs.",
    acceptance_checks: ["Tests pass", "Docs updated"],
    required_capabilities: ["python", "git"],
    summary: "Steps before deploy.", suggested_runtime: "docker",
  });
  const minimal = {...emptyPlaybookDraft(), title: "Minimal", instructions: "Do it."};
  expect(validatePlaybookDraft(minimal)).toBe("");
  expect(buildPlaybookBody(minimal)).toEqual({
    title: "Minimal", instructions: "Do it.", acceptance_checks: [], required_capabilities: [],
  });
  expect("summary" in buildPlaybookBody(minimal)).toBe(false);
  expect("suggested_runtime" in buildPlaybookBody(minimal)).toBe(false);
  expect(validatePlaybookDraft({...minimal, title: "  "})).toBe("Title is required.");
  expect(validatePlaybookDraft({...minimal, instructions: ""})).toBe("Instructions are required.");
});

test("playbook validation mirrors the server bounds", () => {
  const base = {...emptyPlaybookDraft(), title: "T", instructions: "I"};
  expect(validatePlaybookDraft({...base, acceptanceChecks: Array.from({length: 17}, (_, i) => `c${i}`).join("\n")}))
    .toBe("At most 16 acceptance checks.");
  expect(validatePlaybookDraft({...base, acceptanceChecks: "x".repeat(513) + "\nok"}))
    .toBe("Acceptance checks are limited to 512 characters.");
  expect(validatePlaybookDraft({...base, acceptanceChecks: "x".repeat(512)})).toBe("");
  expect(validatePlaybookDraft({...base,
    requiredCapabilities: Array.from({length: 33}, (_, i) => `cap${i}`).join(",")}))
    .toBe("At most 32 required capabilities.");
  expect(validatePlaybookDraft({...base, requiredCapabilities: "python, python"}))
    .toBe("Required capabilities must be unique.");
});

test("playbook update and apply bodies keep expected_revision and omit blank optionals", () => {
  const book = playbook({status: "approved", revision: 4});
  const draft = draftFromPlaybook(book);
  expect(draft).toEqual({title: "Triage", summary: "Sort incoming work.",
    instructions: "Read the report.\nRecord findings.", acceptanceChecks: "Checklist recorded",
    requiredCapabilities: "python", suggestedRuntime: "local"});
  expect(buildPlaybookUpdate(book, {...draft, title: " Updated "})).toEqual({
    expected_revision: 4, title: "Updated", instructions: "Read the report.\nRecord findings.",
    acceptance_checks: ["Checklist recorded"], required_capabilities: ["python"],
    summary: "Sort incoming work.", suggested_runtime: "local",
  });
  expect(buildPlaybookApply(book, "  Custom title ", "agt_1")).toEqual({
    expected_revision: 4, title: "Custom title", assigned_agent_id: "agt_1",
  });
  expect(buildPlaybookApply(book, "  ", "")).toEqual({expected_revision: 4});
  const bare = playbook({summary: null, suggested_runtime: null, acceptance_checks: [],
    required_capabilities: []});
  expect(draftFromPlaybook(bare)).toMatchObject({summary: "", suggestedRuntime: "",
    acceptanceChecks: "", requiredCapabilities: ""});
});

test("playbook payloads normalize rows and reject malformed shapes", () => {
  const parsed = asPlaybooksPayload({enabled: true, playbooks: [
    {id: "pb_1", project_id: "p", title: "Triage", summary: null, instructions: "Do it.",
      acceptance_checks: ["check", 5], required_capabilities: ["python"], suggested_runtime: null,
      status: "approved", revision: 2, created_at: "2026-01-01T00:00:00Z",
      proposal: {task_id: "task_1", task_revision: 3, verification_id: "ver_1"}},
    {id: "broken"},
    {id: "pb_bad_status", project_id: "p", title: "Bad", instructions: "Do it.",
      status: "bogus", revision: 1},
  ]});
  expect(parsed?.enabled).toBe(true);
  expect(parsed?.playbooks).toHaveLength(1);
  expect(parsed?.playbooks[0]).toMatchObject({id: "pb_1", summary: null,
    suggested_runtime: null, acceptance_checks: ["check"], required_capabilities: ["python"],
    proposal: {task_id: "task_1", task_revision: 3, verification_id: "ver_1"}});
  expect(asPlaybooksPayload({enabled: false, playbooks: []})).toEqual({enabled: false, playbooks: []});
  expect(asPlaybooksPayload({enabled: "yes", playbooks: []})).toBeNull();
  expect(asPlaybooksPayload({enabled: true})).toBeNull();
  expect(asPlaybooksPayload({enabled: true, playbooks: "nope"})).toBeNull();
  expect(asPlaybooksPayload(null)).toBeNull();
  const suggestions = asPlaybookSuggestions({enabled: true, suggestions: [
    playbook({status: "approved"}),
    {id: "pb_bad_status", project_id: "p", title: "Bad", instructions: "Do it.",
      status: "bogus", revision: 1},
  ]});
  expect(suggestions?.suggestions.map(book => book.id)).toEqual(["pb_1"]);
  expect(asPlaybookSuggestions({enabled: true})).toBeNull();
  expect(asPlaybookSuggestions({enabled: false, suggestions: []})).toEqual({enabled: false, suggestions: []});
});

test("reflection payloads keep playbook_proposals honest and normalize records and ticks", () => {
  const absent = asReflectionsPayload({enabled: true, records: []});
  expect(absent).toEqual({enabled: true, records: []});
  expect("playbook_proposals" in (absent ?? {})).toBe(false);
  const disabledProposals = asReflectionsPayload({enabled: true, playbook_proposals: false, records: []});
  expect(disabledProposals?.playbook_proposals).toBe(false);
  const enabledProposals = asReflectionsPayload({enabled: true, playbook_proposals: true, records: [
    {id: "rec_1", project_id: "p", verification_id: "ver_1", verification_revision: 2,
      task_id: "task_1", producer_agent_id: "agt_1", decision: "verified", memory_id: "mem_1",
      playbook_id: "pb_1", text_sha256: "abc", created_at: "2026-01-01T00:00:00Z"},
    {id: "broken"},
    {id: "rec_bad_decision", project_id: "p", verification_id: "ver_bad",
      verification_revision: 1, task_id: "task_bad", producer_agent_id: "agt_1",
      decision: "bogus", memory_id: "mem_bad", playbook_id: null,
      created_at: "2026-01-01T00:00:00Z"},
  ]});
  expect(enabledProposals?.playbook_proposals).toBe(true);
  expect(enabledProposals?.records).toHaveLength(1);
  expect(enabledProposals?.records[0]).toMatchObject({id: "rec_1", memory_id: "mem_1",
    playbook_id: "pb_1", decision: "verified"});
  for (const decision of ["verified", "needs_corrections", "rejected"]) {
    const parsedDecision = asReflectionsPayload({enabled: true, records: [
      {id: "rec_d", project_id: "p", verification_id: "ver_d", verification_revision: 1,
        task_id: "task_d", producer_agent_id: "agt_1", decision, memory_id: "mem_d",
        playbook_id: null, created_at: "2026-01-01T00:00:00Z"},
    ]});
    expect(parsedDecision?.records).toHaveLength(1);
  }
  expect(asReflectionsPayload({enabled: false, records: []})).toEqual({enabled: false, records: []});
  expect(asReflectionsPayload({enabled: "yes", records: []})).toBeNull();
  expect(asReflectionsPayload({enabled: true})).toBeNull();
  expect(asReflectionsPayload({enabled: true, records: {}})).toBeNull();

  const tick = asReflectionTickReport({project_id: "p",
    created: [{verification_id: "ver_1", memory_id: "mem_1", playbook_id: "pb_1", record_id: "rec_1"},
      {verification_id: "ver_2", memory_id: "mem_2", playbook_id: null, record_id: "rec_2"}],
    skipped: [{verification_id: "ver_3", reason: "no_producer"},
      {verification_id: null, reason: "malformed_verification"}]});
  expect(tick?.created).toHaveLength(2);
  expect(tick?.created[1].playbook_id).toBeNull();
  expect(tick?.skipped).toEqual([{verification_id: "ver_3", reason: "no_producer"},
    {verification_id: null, reason: "malformed_verification"}]);
  expect(asReflectionTickReport({project_id: "p", created: []})).toBeNull();
  expect(asReflectionTickReport({project_id: "p", created: {}, skipped: []})).toBeNull();
});
