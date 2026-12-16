import {api} from "./api";
import type {WorkfloorHistoryRow} from "./workfloor-model";

export type WorkfloorHistory = {
  project_id: string;
  generated_at: number;
  states: WorkfloorHistoryRow[];
};

export async function fetchWorkfloorHistory(
  project: string,
  signal?: AbortSignal,
): Promise<WorkfloorHistory> {
  return api<WorkfloorHistory>(
    `projects/${encodeURIComponent(project)}/workfloor-state-history?limit=500`,
    "GET", undefined, undefined, undefined, {signal});
}
