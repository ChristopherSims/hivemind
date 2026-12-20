/**
 * Pure models for the Automation destination: trigger rules and floor supervisor.
 * Server payloads are untrusted JSON; normalizers return null instead of guessing, and
 * request builders mirror the strict server models (see docs/trigger-rules.md,
 * docs/floor-supervisor.md). No React, no network.
 */
export type RuleEvent = "task.status_changed" | "verification.decided" | "memory_dispute.created";
export type RuleActionType = "create_task" | "notify_agent";
export type RulePriority = "low" | "medium" | "high" | "urgent";

export type TriggerAction = {
  type: RuleActionType; title?: string; description?: string; assigned_agent_id?: string;
  priority?: RulePriority; agent_id?: string; message?: string; playbook_id?: string;
};
export type TriggerRule = {
  id: string; project_id?: string; title: string; event: RuleEvent;
  match: {task_status?: string; verification_decision?: string; agent_id?: string};
  action: TriggerAction; enabled: boolean; revision: number; created_seq?: number;
};
export type TriggerRulePayload = {enabled: boolean; rules: TriggerRule[]};
export type TriggerFiring = {
  id: string; project_id?: string; rule_id: string; event: string; source_kind: string; source_id: string;
  source_revision: number; trigger_seq?: number; action: string;
  outcome: "applied" | "skipped" | "failed";
  result_id: string | null; error_code: string | null; fired_at: string;
};
export type PlannedFiring = {
  rule_id: string; title: string; action: string; source_kind: string;
  source_id: string; source_revision: number; would_fire: boolean; skip_reason?: string;
};
export type TriggerFiredEntry = {
  rule_id: string; firing_id: string; outcome: string; result_id: string | null;
  source_kind: string; source_id: string; source_revision: number; action: string;
};
export type TriggerTickReport = {
  project_id: string; as_of_seq?: number; evaluated: number; fired: TriggerFiredEntry[];
  planned: PlannedFiring[]; duplicates: number; truncated: boolean;
};

export type SupervisorDispatched = {
  task_id: string; run_id: string; agent_id: string; execution_id?: string | null;
};
export type SupervisorSkipped = {task_id?: string; request_id?: string; reason: string};
export type SupervisorEscalated = {request_id: string; escalation_id?: string | null; reason?: string};
export type SupervisorConversationSkipped = {request_id: string; reason: string};
export type SupervisorStandup = {task_id: string; agent_id: string};
export type SupervisorTickReport = {
  project_id: string;
  dispatched: SupervisorDispatched[];
  skipped: SupervisorSkipped[];
  escalated: SupervisorEscalated[];
  conversation_skipped: SupervisorConversationSkipped[];
  standups: SupervisorStandup[];
};
/** The runner records `{project_id, error, status}` for a project whose tick raised. */
export type SupervisorErrorReport = {project_id: string; error: string; status?: number};
export type SupervisorReport = SupervisorTickReport | SupervisorErrorReport;
export type SupervisorStatus = {
  enabled: boolean; project_id: string; dispatch_limit: number;
  escalate_conversations: boolean; standup_reminders: boolean;
  last_report: SupervisorReport | null;
  /** True when the server returned a non-null last_report this view could not parse. */
  last_report_unparsed: boolean;
};

export type RuleDraft = {
  title: string; event: RuleEvent; matchTaskStatus: "completed" | "failed" | "paused";
  matchVerificationDecision: "verified" | "rejected" | "needs_corrections"; matchAgentId: string;
  actionType: RuleActionType; taskTitle: string; description: string; assignedAgentId: string;
  priority: RulePriority; playbookId: string;
  agentId: string; message: string; enabled: boolean;
};

export function emptyRuleDraft(): RuleDraft {
  return {title: "", event: "task.status_changed", matchTaskStatus: "completed",
    matchVerificationDecision: "verified", matchAgentId: "", actionType: "create_task",
    taskTitle: "", description: "", assignedAgentId: "", priority: "medium", playbookId: "",
    agentId: "", message: "", enabled: true};
}

export function validateRuleDraft(draft: RuleDraft): string {
  if (!draft.title.trim()) return "Title is required.";
  if (draft.actionType === "create_task") {
    if (!draft.taskTitle.trim()) return "Task title is required.";
    if (!draft.description.trim() && !draft.playbookId) return "Description is required when no playbook is selected.";
  } else {
    if (!draft.agentId) return "Pick an agent to notify.";
    if (!draft.message.trim()) return "Message is required.";
  }
  return "";
}

function buildAction(draft: RuleDraft): Record<string, unknown> {
  if (draft.actionType !== "create_task") {
    return {type: "notify_agent", agent_id: draft.agentId, message: draft.message.trim()};
  }
  const action: Record<string, unknown> = {type: "create_task", title: draft.taskTitle.trim()};
  if (draft.description.trim()) action.description = draft.description.trim();
  if (draft.assignedAgentId) action.assigned_agent_id = draft.assignedAgentId;
  if (draft.priority) action.priority = draft.priority;
  if (draft.playbookId) action.playbook_id = draft.playbookId;
  return action;
}

export function buildRuleBody(draft: RuleDraft): Record<string, unknown> {
  const match: Record<string, string> = {};
  if (draft.event === "task.status_changed") match.task_status = draft.matchTaskStatus;
  else if (draft.event === "verification.decided") match.verification_decision = draft.matchVerificationDecision;
  if ((draft.event === "task.status_changed" || draft.event === "verification.decided") && draft.matchAgentId) {
    match.agent_id = draft.matchAgentId;
  }
  return {title: draft.title.trim(), event: draft.event, match, action: buildAction(draft),
    enabled: draft.enabled};
}

/** PATCH body: the server keeps `event` and `match` immutable, so only these keys travel. */
export function buildRuleUpdate(rule: TriggerRule, draft: RuleDraft): Record<string, unknown> {
  return {expected_revision: rule.revision, title: draft.title.trim(),
    enabled: draft.enabled, action: buildAction(draft)};
}

export function ruleMatchSummary(rule: TriggerRule): string {
  const parts: string[] = [rule.event];
  if (rule.match.task_status) parts.push(`status ${rule.match.task_status}`);
  if (rule.match.verification_decision) parts.push(`decision ${rule.match.verification_decision}`);
  if (rule.match.agent_id) parts.push(`agent ${rule.match.agent_id}`);
  return parts.join(" / ");
}

export function ruleActionSummary(rule: TriggerRule): string {
  if (rule.action.type === "create_task") {
    const target = rule.action.assigned_agent_id ? ` -> ${rule.action.assigned_agent_id}` : "";
    const playbook = rule.action.playbook_id ? ` (playbook ${rule.action.playbook_id})` : "";
    return `Create task: ${rule.action.title ?? ""}${playbook}${target}`;
  }
  return `Notify ${rule.action.agent_id ?? "agent"}`;
}

export function asTriggerRulePayload(raw: unknown): TriggerRulePayload | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as {enabled?: unknown; rules?: unknown};
  if (typeof value.enabled !== "boolean" || !Array.isArray(value.rules)) return null;
  const rules: TriggerRule[] = [];
  for (const item of value.rules) {
    if (!item || typeof item !== "object") continue;
    const rule = item as Partial<TriggerRule>;
    if (typeof rule.id !== "string" || typeof rule.title !== "string"
        || typeof rule.event !== "string" || typeof rule.enabled !== "boolean"
        || typeof rule.revision !== "number" || !rule.action || typeof rule.action !== "object"
        || typeof rule.action.type !== "string") continue;
    rules.push({...rule as TriggerRule,
      match: (rule.match && typeof rule.match === "object" ? rule.match : {})});
  }
  return {enabled: value.enabled, rules};
}

export function asTriggerFirings(raw: unknown): TriggerFiring[] {
  if (!raw || typeof raw !== "object") return [];
  const value = raw as {firings?: unknown};
  if (!Array.isArray(value.firings)) return [];
  const firings: TriggerFiring[] = [];
  for (const item of value.firings) {
    if (!item || typeof item !== "object") continue;
    const firing = item as Partial<TriggerFiring>;
    if (typeof firing.id !== "string" || typeof firing.rule_id !== "string"
        || typeof firing.outcome !== "string" || typeof firing.fired_at !== "string") continue;
    firings.push({...firing as TriggerFiring,
      source_kind: String(firing.source_kind ?? ""), source_id: String(firing.source_id ?? ""),
      source_revision: typeof firing.source_revision === "number" ? firing.source_revision : 0,
      event: String(firing.event ?? ""), action: String(firing.action ?? ""),
      result_id: typeof firing.result_id === "string" ? firing.result_id : null,
      error_code: typeof firing.error_code === "string" ? firing.error_code : null});
  }
  return firings;
}

export function asTriggerTickReport(raw: unknown): TriggerTickReport | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<TriggerTickReport>;
  if (typeof value.project_id !== "string" || typeof value.evaluated !== "number"
      || !Array.isArray(value.fired) || !Array.isArray(value.planned)
      || typeof value.duplicates !== "number" || typeof value.truncated !== "boolean") return null;
  const fired: TriggerFiredEntry[] = [];
  for (const item of value.fired) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<TriggerFiredEntry>;
    if (typeof entry.rule_id !== "string" || typeof entry.firing_id !== "string"
        || typeof entry.outcome !== "string") continue;
    fired.push({rule_id: entry.rule_id, firing_id: entry.firing_id, outcome: entry.outcome,
      result_id: typeof entry.result_id === "string" ? entry.result_id : null,
      source_kind: String(entry.source_kind ?? ""), source_id: String(entry.source_id ?? ""),
      source_revision: typeof entry.source_revision === "number" ? entry.source_revision : 0,
      action: String(entry.action ?? "")});
  }
  const planned: PlannedFiring[] = [];
  for (const item of value.planned) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<PlannedFiring>;
    if (typeof entry.rule_id !== "string" || typeof entry.title !== "string"
        || typeof entry.would_fire !== "boolean") continue;
    planned.push({rule_id: entry.rule_id, title: entry.title,
      action: String(entry.action ?? ""), source_kind: String(entry.source_kind ?? ""),
      source_id: String(entry.source_id ?? ""),
      source_revision: typeof entry.source_revision === "number" ? entry.source_revision : 0,
      would_fire: entry.would_fire,
      ...(typeof entry.skip_reason === "string" ? {skip_reason: entry.skip_reason} : {})});
  }
  return {project_id: value.project_id, as_of_seq: value.as_of_seq, evaluated: value.evaluated,
    fired, planned, duplicates: value.duplicates, truncated: value.truncated};
}

function asReport(raw: unknown): SupervisorReport | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.project_id !== "string") return null;
  if (typeof value.error === "string") {
    return {project_id: value.project_id, error: value.error,
      ...(typeof value.status === "number" ? {status: value.status} : {})};
  }
  if (!Array.isArray(value.dispatched) || !Array.isArray(value.skipped)
      || !Array.isArray(value.escalated) || !Array.isArray(value.conversation_skipped)
      || !Array.isArray(value.standups)) return null;
  const dispatched: SupervisorDispatched[] = [];
  for (const item of value.dispatched) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<SupervisorDispatched>;
    if (typeof entry.task_id !== "string" || typeof entry.run_id !== "string"
        || typeof entry.agent_id !== "string") continue;
    dispatched.push({task_id: entry.task_id, run_id: entry.run_id, agent_id: entry.agent_id,
      ...(typeof entry.execution_id === "string" || entry.execution_id === null
        ? {execution_id: entry.execution_id} : {})});
  }
  const skipped: SupervisorSkipped[] = [];
  for (const item of value.skipped) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<SupervisorSkipped>;
    if (typeof entry.reason !== "string") continue;
    skipped.push({reason: entry.reason,
      ...(typeof entry.task_id === "string" ? {task_id: entry.task_id} : {}),
      ...(typeof entry.request_id === "string" ? {request_id: entry.request_id} : {})});
  }
  const escalated: SupervisorEscalated[] = [];
  for (const item of value.escalated) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<SupervisorEscalated>;
    if (typeof entry.request_id !== "string") continue;
    escalated.push({request_id: entry.request_id,
      ...(typeof entry.escalation_id === "string" || entry.escalation_id === null
        ? {escalation_id: entry.escalation_id} : {}),
      ...(typeof entry.reason === "string" ? {reason: entry.reason} : {})});
  }
  const conversationSkipped: SupervisorConversationSkipped[] = [];
  for (const item of value.conversation_skipped) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<SupervisorConversationSkipped>;
    if (typeof entry.request_id !== "string" || typeof entry.reason !== "string") continue;
    conversationSkipped.push({request_id: entry.request_id, reason: entry.reason});
  }
  const standups: SupervisorStandup[] = [];
  for (const item of value.standups) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Partial<SupervisorStandup>;
    if (typeof entry.task_id !== "string" || typeof entry.agent_id !== "string") continue;
    standups.push({task_id: entry.task_id, agent_id: entry.agent_id});
  }
  return {project_id: value.project_id, dispatched, skipped, escalated,
    conversation_skipped: conversationSkipped, standups};
}

export function asSupervisorTickReport(raw: unknown): SupervisorTickReport | null {
  const report = asReport(raw);
  return report && "dispatched" in report ? report : null;
}

export function asSupervisorStatus(raw: unknown): SupervisorStatus | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<SupervisorStatus>;
  if (typeof value.enabled !== "boolean" || typeof value.project_id !== "string") return null;
  if (typeof value.dispatch_limit !== "number" || typeof value.escalate_conversations !== "boolean"
      || typeof value.standup_reminders !== "boolean") return null;
  // The server returns the runner's single report object for this project, or null.
  const rawReport = value.last_report;
  const absent = rawReport === null || rawReport === undefined;
  const report = absent ? null : asReport(rawReport);
  const unparsed = !absent && report === null;
  return {...value as SupervisorStatus, last_report: report, last_report_unparsed: unparsed};
}

const SKIP_LABELS: Record<string, string> = {
  no_live_run: "No live idle run for the assigned agent",
  claim_conflict: "A work claim blocked dispatch",
  deferred: "Dispatch deferred by a canonical gate",
  not_dispatched: "The canonical scheduler did not dispatch it",
  forbidden: "The configured operator may not act for the target",
  revision_conflict: "A concurrent edit changed the workflow",
  target_unavailable: "The target agent or approved playbook is unavailable",
};

export function supervisorSkippedReason(code: string): string {
  return SKIP_LABELS[code] ?? code;
}

export function ruleFromPayloadForEdit(rule: TriggerRule): {id: string; revision: number; draft: RuleDraft} {
  const base = emptyRuleDraft();
  const draft: RuleDraft = {
    ...base,
    title: rule.title,
    event: rule.event,
    matchTaskStatus: (["completed", "failed", "paused"].includes(rule.match.task_status ?? "")
      ? rule.match.task_status : base.matchTaskStatus) as RuleDraft["matchTaskStatus"],
    matchVerificationDecision: (["verified", "rejected", "needs_corrections"]
      .includes(rule.match.verification_decision ?? "")
      ? rule.match.verification_decision : base.matchVerificationDecision) as RuleDraft["matchVerificationDecision"],
    matchAgentId: rule.match.agent_id ?? "",
    actionType: rule.action.type,
    enabled: rule.enabled,
  };
  if (rule.action.type === "create_task") {
    draft.taskTitle = rule.action.title ?? "";
    draft.description = rule.action.description ?? "";
    draft.assignedAgentId = rule.action.assigned_agent_id ?? "";
    draft.priority = rule.action.priority ?? base.priority;
    draft.playbookId = rule.action.playbook_id ?? "";
  } else {
    draft.agentId = rule.action.agent_id ?? "";
    draft.message = rule.action.message ?? "";
  }
  return {id: rule.id, revision: rule.revision, draft};
}

// Playbooks: approved templates applied to canonical tasks (see hivemind/playbooks.py).
export type PlaybookStatus = "draft" | "approved" | "archived";
export type PlaybookProposal = {
  task_id?: string; task_revision?: number; verification_id?: string | null;
};
export type Playbook = {
  id: string; project_id: string; title: string; summary: string | null; instructions: string;
  acceptance_checks: string[]; required_capabilities: string[]; suggested_runtime: string | null;
  status: PlaybookStatus; revision: number; created_at?: string; updated_at?: string;
  proposal?: PlaybookProposal | null;
};
export type PlaybooksPayload = {enabled: boolean; playbooks: Playbook[]};
export type PlaybookSuggestionsPayload = {enabled: boolean; suggestions: Playbook[]};
export type PlaybookDraft = {
  title: string; summary: string; instructions: string;
  acceptanceChecks: string; requiredCapabilities: string; suggestedRuntime: string;
};

export function emptyPlaybookDraft(): PlaybookDraft {
  return {title: "", summary: "", instructions: "", acceptanceChecks: "",
    requiredCapabilities: "", suggestedRuntime: ""};
}

export function lines(value: string): string[] {
  return value.split(/\r?\n/).map(item => item.trim()).filter(Boolean);
}

export function items(value: string): string[] {
  return value.split(",").map(item => item.trim()).filter(Boolean);
}

export function buildPlaybookBody(draft: PlaybookDraft): Record<string, unknown> {
  const body: Record<string, unknown> = {
    title: draft.title.trim(), instructions: draft.instructions.trim(),
    acceptance_checks: lines(draft.acceptanceChecks),
    required_capabilities: items(draft.requiredCapabilities),
  };
  if (draft.summary.trim()) body.summary = draft.summary.trim();
  if (draft.suggestedRuntime.trim()) body.suggested_runtime = draft.suggestedRuntime.trim();
  return body;
}

export function validatePlaybookDraft(draft: PlaybookDraft): string {
  if (!draft.title.trim()) return "Title is required.";
  if (!draft.instructions.trim()) return "Instructions are required.";
  const checks = lines(draft.acceptanceChecks);
  if (checks.length > 16) return "At most 16 acceptance checks.";
  if (checks.some(item => item.length > 512)) return "Acceptance checks are limited to 512 characters.";
  const capabilities = items(draft.requiredCapabilities);
  if (capabilities.length > 32) return "At most 32 required capabilities.";
  if (new Set(capabilities).size !== capabilities.length) return "Required capabilities must be unique.";
  return "";
}

export function draftFromPlaybook(book: Playbook): PlaybookDraft {
  return {
    title: book.title, summary: book.summary ?? "", instructions: book.instructions,
    acceptanceChecks: book.acceptance_checks.join("\n"),
    requiredCapabilities: book.required_capabilities.join(", "),
    suggestedRuntime: book.suggested_runtime ?? "",
  };
}

/** PATCH body: the server resets an approved playbook back to draft on any edit. */
export function buildPlaybookUpdate(book: Playbook, draft: PlaybookDraft): Record<string, unknown> {
  return {expected_revision: book.revision, ...buildPlaybookBody(draft)};
}

/** Apply body: optional title override and assignee are omitted when blank. */
export function buildPlaybookApply(book: Playbook, title: string, assignedAgentId: string): Record<string, unknown> {
  const body: Record<string, unknown> = {expected_revision: book.revision};
  if (title.trim()) body.title = title.trim();
  if (assignedAgentId) body.assigned_agent_id = assignedAgentId;
  return body;
}

const PLAYBOOK_STATUSES = new Set<PlaybookStatus>(["draft", "approved", "archived"]);

function asPlaybookRow(item: unknown): Playbook | null {
  if (!item || typeof item !== "object") return null;
  const row = item as Partial<Playbook> & {acceptance_checks?: unknown;
    required_capabilities?: unknown; proposal?: unknown};
  if (typeof row.id !== "string" || typeof row.title !== "string"
      || typeof row.instructions !== "string"
      || typeof row.status !== "string" || !PLAYBOOK_STATUSES.has(row.status as PlaybookStatus)
      || typeof row.revision !== "number") return null;
  const checks = Array.isArray(row.acceptance_checks)
    ? row.acceptance_checks.filter((entry): entry is string => typeof entry === "string") : [];
  const capabilities = Array.isArray(row.required_capabilities)
    ? row.required_capabilities.filter((entry): entry is string => typeof entry === "string") : [];
  let proposal: PlaybookProposal | null = null;
  if (row.proposal && typeof row.proposal === "object") {
    const raw = row.proposal as Record<string, unknown>;
    proposal = {
      ...(typeof raw.task_id === "string" ? {task_id: raw.task_id} : {}),
      ...(typeof raw.task_revision === "number" ? {task_revision: raw.task_revision} : {}),
      ...(typeof raw.verification_id === "string" || raw.verification_id === null
        ? {verification_id: raw.verification_id} : {}),
    };
  }
  return {
    id: row.id, project_id: typeof row.project_id === "string" ? row.project_id : "",
    title: row.title, summary: typeof row.summary === "string" ? row.summary : null,
    instructions: row.instructions, acceptance_checks: checks,
    required_capabilities: capabilities,
    suggested_runtime: typeof row.suggested_runtime === "string" ? row.suggested_runtime : null,
    status: row.status as PlaybookStatus, revision: row.revision,
    ...(typeof row.created_at === "string" ? {created_at: row.created_at} : {}),
    ...(typeof row.updated_at === "string" ? {updated_at: row.updated_at} : {}),
    proposal,
  };
}

export function asPlaybooksPayload(raw: unknown): PlaybooksPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as {enabled?: unknown; playbooks?: unknown};
  if (typeof value.enabled !== "boolean" || !Array.isArray(value.playbooks)) return null;
  const playbooks: Playbook[] = [];
  for (const item of value.playbooks) {
    const row = asPlaybookRow(item);
    if (row) playbooks.push(row);
  }
  return {enabled: value.enabled, playbooks};
}

export function asPlaybookSuggestions(raw: unknown): PlaybookSuggestionsPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as {enabled?: unknown; suggestions?: unknown};
  if (typeof value.enabled !== "boolean" || !Array.isArray(value.suggestions)) return null;
  const suggestions: Playbook[] = [];
  for (const item of value.suggestions) {
    const row = asPlaybookRow(item);
    if (row) suggestions.push(row);
  }
  return {enabled: value.enabled, suggestions};
}

// Reflection: decided verifications become proposed memories (see hivemind/reflection.py).
export type ReflectionRecord = {
  id: string; project_id: string; verification_id: string; verification_revision: number;
  task_id: string; producer_agent_id: string;
  decision: "verified" | "needs_corrections" | "rejected";
  memory_id: string; playbook_id: string | null; created_at: string;
};
export type ReflectionsPayload = {
  enabled: boolean; playbook_proposals?: boolean; records: ReflectionRecord[];
};
export type ReflectionTickCreated = {
  verification_id: string; memory_id: string; playbook_id: string | null; record_id: string;
};
export type ReflectionTickSkipped = {verification_id: string | null; reason: string};
export type ReflectionTickReport = {
  project_id: string; created: ReflectionTickCreated[]; skipped: ReflectionTickSkipped[];
};

const REFLECTION_DECISIONS = new Set<string>(["verified", "needs_corrections", "rejected"]);

export function asReflectionsPayload(raw: unknown): ReflectionsPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as {enabled?: unknown; records?: unknown; playbook_proposals?: unknown};
  if (typeof value.enabled !== "boolean" || !Array.isArray(value.records)) return null;
  const records: ReflectionRecord[] = [];
  for (const item of value.records) {
    if (!item || typeof item !== "object") continue;
    const row = item as Partial<ReflectionRecord>;
    if (typeof row.id !== "string" || typeof row.verification_id !== "string"
        || typeof row.verification_revision !== "number" || typeof row.task_id !== "string"
        || typeof row.producer_agent_id !== "string" || typeof row.decision !== "string"
        || !REFLECTION_DECISIONS.has(row.decision)
        || typeof row.memory_id !== "string" || typeof row.created_at !== "string") continue;
    records.push({
      id: row.id, project_id: typeof row.project_id === "string" ? row.project_id : "",
      verification_id: row.verification_id, verification_revision: row.verification_revision,
      task_id: row.task_id, producer_agent_id: row.producer_agent_id,
      decision: row.decision as ReflectionRecord["decision"], memory_id: row.memory_id,
      playbook_id: typeof row.playbook_id === "string" ? row.playbook_id : null,
      created_at: row.created_at,
    });
  }
  const payload: ReflectionsPayload = {enabled: value.enabled, records};
  if (typeof value.playbook_proposals === "boolean") payload.playbook_proposals = value.playbook_proposals;
  return payload;
}

export function asReflectionTickReport(raw: unknown): ReflectionTickReport | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as {project_id?: unknown; created?: unknown; skipped?: unknown};
  if (typeof value.project_id !== "string" || !Array.isArray(value.created)
      || !Array.isArray(value.skipped)) return null;
  const created: ReflectionTickCreated[] = [];
  for (const item of value.created) {
    if (!item || typeof item !== "object") continue;
    const row = item as Partial<ReflectionTickCreated>;
    if (typeof row.verification_id !== "string" || typeof row.memory_id !== "string"
        || typeof row.record_id !== "string") continue;
    created.push({verification_id: row.verification_id, memory_id: row.memory_id,
      playbook_id: typeof row.playbook_id === "string" ? row.playbook_id : null,
      record_id: row.record_id});
  }
  const skipped: ReflectionTickSkipped[] = [];
  for (const item of value.skipped) {
    if (!item || typeof item !== "object") continue;
    const row = item as Partial<ReflectionTickSkipped>;
    if (typeof row.reason !== "string") continue;
    skipped.push({verification_id: typeof row.verification_id === "string" ? row.verification_id : null,
      reason: row.reason});
  }
  return {project_id: value.project_id, created, skipped};
}
