/*
 * TaskBoardDecisionAdvice -- admin-only advisory tools for one selected card.
 *
 * Advisory only: the local model never mutates the card. Strategy suggestions
 * route through the shared DecisionAdvice component and duplicate candidates
 * route through DuplicateFinder, which associates records only through the
 * authorized relation command. Non-admin roles render nothing.
 */
import React, {useEffect, useState} from "react";
import {DecisionAdvice} from "./DecisionAdvice";
import {DuplicateFinder} from "./DuplicateFinder";
import type {TaskboardTask} from "./taskboard-model";
import "./decision-advice.css";

/** Strategies that accept a `taskboard_task` source. */
export const CARD_DECISION_STRATEGIES = ["complexity", "priority", "decomposition"] as const;
export type CardDecisionStrategy = typeof CARD_DECISION_STRATEGIES[number];

export function TaskBoardDecisionAdvice({project, task, admin, onChanged}: {
  project: string;
  task: TaskboardTask;
  admin: boolean;
  onChanged?: () => void;
}) {
  const [strategy, setStrategy] = useState<CardDecisionStrategy>("complexity");
  const scopeKey = task.id + ":" + task.revision;

  // A different card (or a new revision) starts from the default strategy;
  // DecisionAdvice and DuplicateFinder key off the same source scope.
  useEffect(() => { setStrategy("complexity"); }, [scopeKey]);

  if (!admin) return null;
  const source = {kind: "taskboard_task", id: task.id, revision: task.revision};
  return <section className="da-advice tb-advice" data-testid="taskboard-decision-advice"
    data-task={task.id} data-revision={task.revision} aria-label="Card decision advice">
    <p className="da-line"><strong>Card advice</strong></p>
    <label className="da-line">Strategy{" "}
      <select aria-label="Card decision strategy" value={strategy}
        onChange={event => setStrategy(event.target.value as CardDecisionStrategy)}>
        {CARD_DECISION_STRATEGIES.map(option =>
          <option key={option} value={option}>{option}</option>)}
      </select>
    </label>
    <DecisionAdvice key={scopeKey + ":" + strategy} project={project} strategy={strategy}
      source={source} label="Suggest for card" />
    <p className="da-note">Advisory only; card not changed.</p>
    <DuplicateFinder key={scopeKey} project={project} source={source}
      label="Find duplicate cards" onAssociated={() => onChanged?.()} />
  </section>;
}

export default TaskBoardDecisionAdvice;
