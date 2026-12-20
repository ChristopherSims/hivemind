import {test, expect} from "@playwright/test";
import {
  asTriggerFirings, asTriggerRulePayload, asSupervisorStatus, buildRuleBody, ruleActionSummary,
  ruleMatchSummary, supervisorSkippedReason, emptyRuleDraft, validateRuleDraft,
  ruleFromPayloadForEdit, type RuleDraft,
} from "../src/automation-model";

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
  // The server returns one report object for this project, not an array of reports.
  const report = {project_id: "p", dispatched: [], skipped: [{task_id: "t1", reason: "no_live_run"}],
    escalated: [], conversation_skipped: [], standups: []};
  expect(asSupervisorStatus({...sup, last_report: report})?.last_report).toEqual(report);
  expect(asSupervisorStatus({...sup, last_report: [report]})?.last_report).toBeNull();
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
