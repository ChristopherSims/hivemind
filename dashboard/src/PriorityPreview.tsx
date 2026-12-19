import React, {useEffect, useRef, useState} from "react";
import {api} from "./api";
import {adviceErrorMessage} from "./DecisionAdvice";
import "./task-decision-tools.css";

type PriorityTask = {
  task_id: string;
  title?: string;
  revision?: number;
  operator_priority?: number | null;
  model_recommendation?: string | null;
  model_status?: string | null;
  group?: string;
  confidence?: number | null;
  decision_id?: string | null;
};

type PriorityGroup = {group: string; tasks: PriorityTask[]};

type PriorityEvaluation = {
  decision_id?: string;
  status?: string;
  recommendation?: string | null;
  confidence?: number | null;
  reason?: string | null;
};

type PriorityResponse = {
  advisory_only?: boolean;
  baseline?: string[];
  groups?: PriorityGroup[];
  evaluations?: Record<string, PriorityEvaluation>;
  note?: string | null;
};

function readable(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.replaceAll("_", " ");
}

function confidenceLabel(confidence?: number | null): string {
  if (confidence == null || !Number.isFinite(confidence)) return "unknown";
  return Math.round(confidence * 100) + "%";
}

/**
 * Admin-only, advisory queue ordering preview. Each click asks the server for
 * a bounded model suggestion and renders it; nothing here writes a task
 * priority or reorders the queue. The model recommendation is evidence only.
 */
export function PriorityPreview({project, disabled = false}: {
  project: string;
  disabled?: boolean;
}) {
  const [data, setData] = useState<PriorityResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const live = useRef(true);
  const ticket = useRef(0);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; ticket.current += 1; };
  }, []);
  useEffect(() => {
    ticket.current += 1;
    setData(null);
    setError("");
    setBusy(false);
  }, [project]);

  async function preview() {
    if (busy || disabled) return;
    const current = ++ticket.current;
    setBusy(true);
    setError("");
    try {
      const result = await api<PriorityResponse>(
        "projects/" + encodeURIComponent(project) + "/decisions:priority", "POST", {limit: 6});
      if (!live.current || current !== ticket.current) return;
      setData(result ?? {});
    } catch (cause) {
      if (!live.current || current !== ticket.current) return;
      setError(adviceErrorMessage(cause));
    } finally {
      if (live.current && current === ticket.current) setBusy(false);
    }
  }

  const groups = (data?.groups ?? []).filter(group => (group.tasks ?? []).length > 0);
  const titleById = new Map<string, string>();
  for (const group of data?.groups ?? []) {
    for (const task of group.tasks ?? []) {
      if (task.title) titleById.set(task.task_id, task.title);
    }
  }
  const baseline = data?.baseline ?? [];

  return <section className="tp" data-testid="priority-preview" aria-label="Queue priority preview">
    <div className="tp-head">
      <h4>Queue priority preview</h4>
      <button type="button" className="tp-run" disabled={busy || disabled}
        data-testid="priority-preview-run" onClick={() => void preview()}>
        {busy ? "Asking local model..." : "Preview queue priority"}
      </button>
    </div>
    <p className="tp-note">
      Advisory preview only. Queue order and task priorities are not changed by this preview.
    </p>
    {error && <p className="tp-error" role="alert">{error}</p>}
    {data && <div className="tp-result" data-testid="priority-result">
      {data.note && <p className="tp-advisory" data-testid="priority-note">{data.note}</p>}
      <div className="tp-block" data-testid="tp-baseline-block">
        <h5>Baseline order</h5>
        {baseline.length === 0
          ? <p className="tp-note">No baseline order was returned.</p>
          : <ol className="tp-baseline" data-testid="tp-baseline">
              {baseline.map(taskId => <li key={taskId} data-testid="tp-baseline-task"
                data-task-id={taskId}>{titleById.get(taskId) ?? taskId}</li>)}
            </ol>}
      </div>
      {groups.length === 0
        ? <p className="tp-note" data-testid="tp-empty">No tasks were grouped in this preview.</p>
        : <div className="tp-block" data-testid="priority-groups">
            {groups.map((group, index) => {
              const name = readable(group.group) ?? "unranked";
              return <section className="tp-group" key={group.group ?? ("group-" + index)}
                data-testid="priority-group" data-group={group.group ?? ""}>
                <h5>{name} ({group.tasks.length})</h5>
                <ol className="tp-tasks">
                  {group.tasks.map(task => {
                    const evaluation = data.evaluations?.[task.task_id];
                    const recommendation = readable(task.model_recommendation)
                      ?? readable(evaluation?.recommendation)
                      ?? "none";
                    const status = readable(task.model_status)
                      ?? readable(evaluation?.status)
                      ?? "not recorded";
                    const confidence = task.confidence ?? evaluation?.confidence ?? null;
                    const decisionId = task.decision_id ?? evaluation?.decision_id ?? null;
                    return <li className="tp-task" key={task.task_id}
                      data-testid="priority-task" data-task-id={task.task_id}>
                      <p className="tp-task-line"><span className="tp-task-title">
                        {task.title ?? task.task_id}</span></p>
                      <p className="tp-task-line">Model recommendation: {recommendation} ({status})</p>
                      <p className="tp-task-line">Operator priority: {
                        task.operator_priority == null ? "not set" : task.operator_priority}</p>
                      <p className="tp-task-line">Confidence: {confidenceLabel(confidence)}</p>
                      <p className="tp-task-line">Decision id: <code>{decisionId ?? "not recorded"}</code></p>
                    </li>;
                  })}
                </ol>
              </section>;
            })}
          </div>}
    </div>}
  </section>;
}
