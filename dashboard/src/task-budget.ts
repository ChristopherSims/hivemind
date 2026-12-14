/**
 * Task budget burn-down contracts and pure logic.
 *
 * A budget is a *governed cap* the operator set, and spend is what the ledger
 * actually accounted. Three states must stay distinguishable at every step,
 * because conflating them invents authority:
 *
 * - **No budget** — `404 budget_not_configured`. Nothing is measured; the UI says
 *   so rather than rendering 0% of nothing.
 * - **Budgets disabled** — `403 task_budgets_disabled`. The feature is off for this
 *   server, which is different from "this task has none".
 * - **Measured** — a snapshot with a budget and accounted spend.
 *
 * `unknown_holds` and `open_holds` are *unsettled* reservations. They are shown
 * beside spend, never folded into it: a reservation is a claim against the budget,
 * not a receipt.
 *
 * Nothing here infers progress, cost, or completion. Every number comes from the
 * ledger; anything the ledger reports as unknown stays unknown.
 */

export type Budget = {
  task_id: string;
  project_id: string;
  model_id: string;
  counter: string;
  token_budget: number;
  seconds_budget: number;
  cost_budget: number;
  enforce_cost: boolean;
  currency: string;
  output_reserve: number;
  escalation_thresholds: number[];
};

export type Escalation = {threshold: number; kind: string; at: string};

export type BudgetStatus = {
  task_id: string;
  budget: Budget | null;
  spent_tokens: number;
  spent_seconds: number;
  spent_cost: Record<string, number>;
  unknown_holds: number;
  open_holds: number;
  expired_holds: number;
  open_or_unknown_holds?: number;
  escalations: Escalation[];
  vendor_overhead: string;
};

/** What a read of the budget surface yielded, including the honest negatives. */
export type BudgetRead =
  | {state: "measured"; status: BudgetStatus}
  | {state: "none"}
  | {state: "disabled"}
  | {state: "unavailable"; message: string};

export type Burn = {
  /** Accounted spend as a fraction of the cap; `null` when the cap cannot bound it. */
  fraction: number | null;
  /** Same, but with unsettled reservations added — a worst case, labelled as such. */
  worstFraction: number | null;
  spent: number;
  worstCase: number;
  cap: number;
  exhausted: boolean;
};

/**
 * Burn for one dimension. A zero cap means "not governed on this dimension", not
 * "spent everything": cost is often deliberately unbounded, so `null` is returned
 * instead of a division by zero dressed up as 100%.
 */
export function burn(spent: number, cap: number, holds = 0): Burn {
  const finite = Number.isFinite(spent) && Number.isFinite(cap) ? spent : 0;
  const safeCap = Number.isFinite(cap) ? cap : 0;
  const worstCase = finite + Math.max(0, Number.isFinite(holds) ? holds : 0);
  if (safeCap <= 0) {
    return {fraction: null, worstFraction: null, spent: finite, worstCase,
      cap: safeCap, exhausted: false};
  }
  return {
    fraction: finite / safeCap,
    worstFraction: worstCase / safeCap,
    spent: finite, worstCase, cap: safeCap,
    exhausted: finite >= safeCap,
  };
}

/** The three governed dimensions in display order, each with its own honest gaps. */
export function budgetDimensions(status: BudgetStatus): {
  id: "tokens" | "seconds" | "cost";
  label: string;
  unit: string;
  burn: Burn;
}[] {
  const budget = status.budget;
  if (!budget) return [];
  const costSpent = status.spent_cost?.[budget.currency] ?? 0;
  return [
    {id: "tokens", label: "Tokens", unit: "tokens",
      burn: burn(status.spent_tokens, budget.token_budget, status.unknown_holds)},
    {id: "seconds", label: "Clock", unit: "s",
      burn: burn(status.spent_seconds, budget.seconds_budget, 0)},
    {id: "cost", label: "Cost", unit: budget.currency,
      burn: burn(costSpent, budget.cost_budget, 0)},
  ];
}

/**
 * The highest crossing threshold that has actually recorded an escalation. Read
 * from the ledger's own escalation rows; a threshold in the config that never
 * fired is not shown as if it had.
 */
export function firedThreshold(status: BudgetStatus): number | null {
  const fired = status.escalations.map(item => item.threshold);
  return fired.length === 0 ? null : Math.max(...fired);
}

/** Human wording for the settled/unsettled distinction; never merges the two. */
export function holdsNote(status: BudgetStatus): string | null {
  const unknown = Math.max(0, status.unknown_holds);
  const open = Math.max(0, status.open_holds);
  const expired = Math.max(0, status.expired_holds);
  const parts: string[] = [];
  if (unknown) parts.push(`${unknown} unknown-usage hold${unknown === 1 ? "" : "s"}`);
  if (open) parts.push(`${open} open reservation${open === 1 ? "" : "s"}`);
  if (expired) parts.push(`${expired} expired`);
  return parts.length === 0 ? null : parts.join(" · ");
}

/**
 * Classify a failed read. `api()` throws `ApiError` with the server's stable code,
 * so the UI can distinguish "disabled" from "none" from a real fault instead of
 * guessing from the status alone.
 */
export function classifyBudgetFailure(status: number, code?: string, message?: string): BudgetRead {
  // A disabled policy publishes no route at all, so the server answers with a bare
  // FastAPI 404 that carries no protocol error code. That is "the feature is off",
  // not "this task has no budget" — the two demand different operator conclusions.
  if (code === "budget_not_configured") return {state: "none"};
  if (code === "task_budgets_disabled" || status === 403) return {state: "disabled"};
  if (status === 404 && !code) return {state: "disabled"};
  // Any other coded 404 (a task that vanished between listing and read, say) is a
  // failed read. Calling it "no budget" would assert the task is ungoverned — a
  // claim the server never made.
  return {state: "unavailable", message: message || "Budget read failed."};
}

/** Compact number for a budget bar: tokens are large, currencies are small. */
export function amount(value: number, unit: string): string {
  const safe = Number.isFinite(value) ? value : 0;
  if (unit === "tokens") {
    if (safe >= 1_000_000) return `${(safe / 1_000_000).toFixed(2)}M`;
    if (safe >= 1_000) return `${(safe / 1_000).toFixed(1)}k`;
    return String(Math.round(safe));
  }
  if (unit === "s") return `${safe.toFixed(safe < 10 ? 1 : 0)}s`;
  return safe.toFixed(2);
}

/** Percentage text, or an explicit "not governed" instead of a fake 0/100. */
export function percent(b: Burn): string {
  if (b.fraction === null) return "not governed";
  return `${Math.round(b.fraction * 100)}%`;
}
