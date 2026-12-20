/**
 * Pure helpers for the intake triage drawer.
 *
 * Wire truth comes from hivemind/intake.py:
 * - POST /v1/projects/{project}/intake:draft returns {source, draft} where draft
 *   carries title, description, suggested_priority, required_capabilities and note.
 * - POST /v1/projects/{project}/intake:create-task accepts source,
 *   expected_source_revision, title (1..512), description (max 65536), priority,
 *   scope_ids (max 32), required_capabilities (max 32) and optional assigned_agent_id.
 * Drafting writes nothing; create-task is the only mutating call.
 */

export type IntakeSourceKind = "board_post" | "standup_update" | "taskboard_task";

export type IntakeSource = {kind: IntakeSourceKind; id: string; revision: number};

export type IntakePriority = "low" | "medium" | "high" | "urgent";

export type IntakeDraft = {
  source: IntakeSource;
  draft: {
    title: string;
    description: string;
    suggested_priority: IntakePriority;
    required_capabilities: string[];
    note: string;
  };
};

export type IntakeCreateFields = {
  title: string;
  description: string;
  priority: IntakePriority;
  requiredCapabilities: string;
  assignedAgentId: string;
};

export const INTAKE_SOURCE_KINDS: IntakeSourceKind[] = ["board_post", "standup_update", "taskboard_task"];
export const INTAKE_PRIORITIES: IntakePriority[] = ["low", "medium", "high", "urgent"];
export const INTAKE_DEFAULT_NOTE = "Draft only. No task was created.";
export const INTAKE_STALE_SOURCE_MESSAGE =
  "The source changed. Close this drawer, refresh the source, then reopen triage.";

export function isIntakePriority(value: unknown): value is IntakePriority {
  return typeof value === "string" && INTAKE_PRIORITIES.includes(value as IntakePriority);
}

export function asIntakeDraft(raw: unknown): IntakeDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as {source?: Partial<IntakeSource>; draft?: Record<string, unknown>};
  const source = value.source;
  if (!source || typeof source.id !== "string" || typeof source.revision !== "number"
    || !INTAKE_SOURCE_KINDS.includes(source.kind as IntakeSourceKind)) return null;
  const draft = value.draft;
  if (!draft || typeof draft.title !== "string" || typeof draft.description !== "string") return null;
  return {
    source: {kind: source.kind as IntakeSourceKind, id: source.id, revision: source.revision},
    draft: {
      title: draft.title,
      description: draft.description,
      suggested_priority: isIntakePriority(draft.suggested_priority) ? draft.suggested_priority : "medium",
      required_capabilities: Array.isArray(draft.required_capabilities)
        ? draft.required_capabilities.filter((item): item is string => typeof item === "string")
        : [],
      note: typeof draft.note === "string" ? draft.note : INTAKE_DEFAULT_NOTE,
    },
  };
}

export function validateIntakeFields(fields: IntakeCreateFields): string {
  if (!fields.title.trim()) return "Title is required.";
  if (fields.title.trim().length > 512) return "Title is limited to 512 characters.";
  if (fields.description.length > 65536) return "Description is too long.";
  return "";
}

export function buildIntakeCreateBody(
  source: IntakeSource,
  fields: IntakeCreateFields,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    source: {kind: source.kind, id: source.id, revision: source.revision},
    expected_source_revision: source.revision,
    title: fields.title.trim(),
    description: fields.description,
    priority: isIntakePriority(fields.priority) ? fields.priority : "medium",
    scope_ids: [],
    required_capabilities: fields.requiredCapabilities
      .split(",").map(item => item.trim()).filter(Boolean),
  };
  const assigned = fields.assignedAgentId.trim();
  if (assigned) body.assigned_agent_id = assigned;
  return body;
}
