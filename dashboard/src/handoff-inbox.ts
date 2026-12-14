/**
 * Structured handoff inbox contracts and pure logic.
 *
 * A handoff is a *recipient-accepted* transfer of a task between agents. `offer`
 * binds the exact source execution snapshot; the recipient must accept it with a
 * live run of its own. This inbox never offers or consumes — it lists what exists,
 * shows why context may be withheld, and lets an authorized recipient/sender
 * decide.
 *
 * The server decides what a viewer may see. Three shapes exist and are rendered
 * distinctly, never merged:
 *
 * - **cleared** (sender, recipient, or admin) with every pinned source still
 *   visible: full context, `context_available: true`;
 * - **cleared but stale/invisible**: identity and state only, `context_note`
 *   explains the suppression — never a guess at what the context said;
 * - **blind** (any other project member): `BLIND_FIELDS` only, `freshness.checked:
 *   false`. It is honest to show that a handoff exists; it is not honest to imply
 *   its contents are merely empty.
 *
 * Deciding is fenced on the exact offer revision and, for accept, the exact live
 * recipient run. A decision the server refuses is surfaced verbatim.
 */

export type HandoffState = "pending" | "accepted" | "rejected" | "revoked";

export type HandoffDecision = {
  state?: string;
  decided_by?: string;
  reason?: string;
  decided_at?: string;
  previous_state?: string;
} | null;

export type HandoffRow = {
  id: string;
  task_id: string;
  task_revision?: number;
  sender_agent_id: string;
  recipient_agent_id: string;
  /** Pinned by an ownership-transfer offer; every other run is refused on accept. */
  recipient_run_id?: string | null;
  transfer: "context" | "ownership";
  state: HandoffState;
  revision: number;
  created_at?: string;
  /** Only present when the viewer is cleared. */
  summary?: string | null;
  checkpoint?: unknown;
  context_refs?: {kind: string; id: string; revision: number}[];
  deliverables?: {kind: string; id: string; revision: number; note?: string}[];
  unresolved_questions?: string[];
  decision?: HandoffDecision;
  context_available?: boolean;
  context_note?: string;
  freshness?: {checked: boolean; stale: boolean | null; reasons?: string[]};
  authority?: string;
};

export const HANDOFF_STATES: HandoffState[] = ["pending", "accepted", "rejected", "revoked"];

export const HANDOFF_STATE_LABEL: Record<HandoffState, string> = {
  pending: "Pending", accepted: "Accepted", rejected: "Rejected", revoked: "Revoked",
};

export type InboxFilter = "attention" | "all" | "decided";
export type InboxScope = "recipient" | "sender" | "everyone";

/**
 * What the viewer can do with this row, from the server's own rules:
 * the recipient may accept/reject a pending offer; the sender may revoke a
 * pending or unconsumed-accepted one. A viewer who is neither gets no controls,
 * which is not an error — it is the blind view.
 */
export function decisionsFor(row: HandoffRow, viewerAgentId: string | null,
  isAdmin: boolean): {accept: boolean; reject: boolean; revoke: boolean} {
  const cleared = isAdmin || viewerAgentId === row.sender_agent_id ||
    viewerAgentId === row.recipient_agent_id;
  if (!cleared) return {accept: false, reject: false, revoke: false};
  const isRecipient = isAdmin || viewerAgentId === row.recipient_agent_id;
  const isSender = isAdmin || viewerAgentId === row.sender_agent_id;
  return {
    accept: isRecipient && row.state === "pending",
    reject: isRecipient && row.state === "pending",
    // Mirrors `StructuredHandoffs.revoke`: accepted offers stay revocable only
    // until their context is consumed; the server holds the authoritative flag,
    // so an accepted row is offered and a refusal is surfaced verbatim.
    revoke: isSender && (row.state === "pending" || row.state === "accepted"),
  };
}

/** Why a cleared viewer sees no context, in the server's own words. */
export function contextState(row: HandoffRow): {kind: "available" | "suppressed" | "blind";
  label: string} {
  if (row.context_available === true) {
    return {kind: "available",
      label: row.freshness?.stale === false
        ? "Context available · sources current"
        : "Context available · freshness unchecked"};
  }
  if (row.context_available === false && row.freshness?.checked === false) {
    return {kind: "blind", label: "Summary withheld — not the sender or recipient"};
  }
  const reason = row.context_note?.replace(/_/g, " ") ?? "context suppressed";
  return {kind: "suppressed", label: reason};
}

/** Pending work first, then decisions, then settled history; stable within each. */
const STATE_ORDER: Record<HandoffState, number> = {
  pending: 0, accepted: 1, rejected: 2, revoked: 3,
};

export function sortHandoffs(rows: readonly HandoffRow[]): HandoffRow[] {
  return [...rows].sort((a, b) => (STATE_ORDER[a.state] - STATE_ORDER[b.state]) ||
    String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
}

/** The only scope a viewer can honestly apply. Without an agent identity there is
 * no "me" to filter by, so the inbox is project-wide and says so. */
export function defaultScope(viewerAgentId: string | null): InboxScope {
  return viewerAgentId ? "recipient" : "everyone";
}

export function scopeHandoffs(rows: readonly HandoffRow[], scope: InboxScope,
  viewerAgentId: string | null): HandoffRow[] {
  if (scope === "everyone" || !viewerAgentId) return [...rows];
  return rows.filter(row => scope === "recipient"
    ? row.recipient_agent_id === viewerAgentId
    : row.sender_agent_id === viewerAgentId);
}

export function filterHandoffs(rows: readonly HandoffRow[], filter: InboxFilter): HandoffRow[] {
  if (filter === "all") return [...rows];
  if (filter === "attention") return rows.filter(row => row.state === "pending");
  return rows.filter(row => row.state !== "pending");
}

/**
 * The canonical list is capped at 200 rows server-side (`StructuredHandoffs.list`)
 * and reports no total. At or above that cap the chips are a floor, not a total, so
 * the view says so instead of presenting an undercount as the real number.
 */
export const HANDOFF_LIST_CAP = 200;

export function listIsCapped(rows: readonly HandoffRow[]): boolean {
  return rows.length >= HANDOFF_LIST_CAP;
}

export function inboxCounts(rows: readonly HandoffRow[]): {id: InboxFilter; label: string;
  count: number}[] {
  return [
    {id: "attention", label: "Awaiting decision",
      count: rows.filter(row => row.state === "pending").length},
    {id: "all", label: "All", count: rows.length},
    {id: "decided", label: "Decided",
      count: rows.filter(row => row.state !== "pending").length},
  ];
}

/** One line of context detail; counts only, never inlined payload. */
export function contextSummary(row: HandoffRow): string {
  const refs = row.context_refs?.length ?? 0;
  const deliverables = row.deliverables?.length ?? 0;
  const questions = row.unresolved_questions?.length ?? 0;
  if (row.context_available !== true) return "Context not shown";
  const parts = [
    refs ? `${refs} context ref${refs === 1 ? "" : "s"}` : null,
    deliverables ? `${deliverables} deliverable${deliverables === 1 ? "" : "s"}` : null,
    questions ? `${questions} open question${questions === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "No references carried";
}

/** A decision is a canonical fact; render who and why, or say it is undecided. */
export function decisionLabel(row: HandoffRow): string {
  if (!row.decision?.state) return "No decision recorded";
  const when = row.decision.decided_at ? ` · ${new Date(row.decision.decided_at).toLocaleString()}` : "";
  const reason = row.decision.reason ? ` — ${row.decision.reason}` : "";
  return `${row.decision.state}${when}${reason}`;
}

/** Ownership transfer changes who owns the work; context transfer does not. */
export function transferLabel(row: HandoffRow): string {
  return row.transfer === "ownership" ? "Ownership transfer" : "Context transfer";
}
