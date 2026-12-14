/**
 * Delivery-queue inspector contracts and pure logic.
 *
 * A message's delivery state is derived by the server from its canonical body
 * (`Service.delivery_state`): lease expiry, attempt count against the retry policy,
 * `available_after`, and `expires_at`. The inspector never recomputes those — it
 * groups what the server reported and explains it in operator terms.
 *
 * The one action available is requeueing a **dead-letter** message, which the server
 * gates to an administrator or the message's sender/recipient. Everything else
 * (renew a lease, force an attempt) is a runtime behaviour, not an operator knob, so
 * no control is offered for it.
 *
 * Access: `GET /v1/conversations` requires an admin/observer grant (or an agent
 * reading its own conversation). A plain human principal is refused, so the panel
 * says so rather than rendering an empty queue that looks healthy.
 */

export type DeliveryStatus =
  "available" | "leased" | "retry_wait" | "dead_letter" | "expired" | "acked";

export type DeliveryHistoryEntry = {
  action?: string;
  at?: string;
  delivery_id?: string | null;
  run_id?: string | null;
  [key: string]: unknown;
};

export type DeliveryItem = {
  id: string;
  revision?: number;
  from: string;
  to: string;
  thread_id?: string;
  state?: string;
  delivery_status: DeliveryStatus;
  attempt_count?: number;
  total_attempts?: number;
  next_attempt_at?: number | null;
  available_after?: number;
  expires_at?: number;
  claim_run_id?: string | null;
  claim_until?: number;
  delivery_id?: string | null;
  delivery_history?: DeliveryHistoryEntry[];
  is_read?: boolean;
  created_at?: string;
};

/** Display order: work in flight, then waits, then terminal outcomes. */
export const DELIVERY_ORDER: DeliveryStatus[] = [
  "leased", "available", "retry_wait", "dead_letter", "expired", "acked",
];

export const DELIVERY_LABEL: Record<DeliveryStatus, string> = {
  leased: "Leased", available: "Available", retry_wait: "Waiting to retry",
  dead_letter: "Dead letter", expired: "Expired", acked: "Acknowledged",
};

/** A state that needs an operator. Retry-wait and leased are normal operation. */
export function needsAttention(item: DeliveryItem): boolean {
  return item.delivery_status === "dead_letter" || item.delivery_status === "expired";
}

export function filterDelivery(items: readonly DeliveryItem[],
  statuses: readonly DeliveryStatus[] | null): DeliveryItem[] {
  if (!statuses) return [...items];
  return items.filter(item => statuses.includes(item.delivery_status));
}

export function deliveryCounts(items: readonly DeliveryItem[]): {
  status: DeliveryStatus; label: string; count: number; attention: boolean;
}[] {
  return DELIVERY_ORDER.map(status => ({
    status,
    label: DELIVERY_LABEL[status],
    count: items.filter(item => item.delivery_status === status).length,
    attention: status === "dead_letter" || status === "expired",
  }));
}

/** Attempt wording that never implies a pending attempt exists on its own. */
export function attemptLabel(item: DeliveryItem): string {
  const attempts = item.attempt_count;
  if (typeof attempts !== "number") return "attempts unknown";
  return `${attempts} attempt${attempts === 1 ? "" : "s"}`;
}

/**
 * When the next attempt is due, in the operator's clock, or an explicit unknown.
 * A `retry_wait` row with no timestamp is a server inconsistency and is reported as
 * such rather than "due now".
 */
export function nextAttemptLabel(item: DeliveryItem): string {
  if (item.delivery_status !== "retry_wait") return "—";
  if (typeof item.next_attempt_at !== "number") return "next attempt time unknown";
  const seconds = Math.max(0, Math.round(item.next_attempt_at - Date.now() / 1000));
  return seconds === 0 ? "due now" : `due in ${seconds}s`;
}

/** Lease expiry for a leased message; `—` for every other state. */
export function leaseLabel(item: DeliveryItem): string {
  if (item.delivery_status !== "leased") return "—";
  if (typeof item.claim_until !== "number") return "lease expiry unknown";
  const seconds = Math.round(item.claim_until - Date.now() / 1000);
  return seconds <= 0 ? "lease expired" : `lease ${seconds}s`;
}

/** The most recent structured receipt, newest first, bounded. */
export function recentHistory(item: DeliveryItem, limit = 6): DeliveryHistoryEntry[] {
  const history = item.delivery_history ?? [];
  return history.slice(-limit).reverse();
}

/**
 * Requeue is offered only where the server would accept it: the message is a
 * dead-letter, and the caller is an administrator or a party to the message.
 * The server holds the authoritative check; this is the affordance, not the gate.
 */
export function canRequeue(item: DeliveryItem, role: string, viewerAgentId: string | null): boolean {
  if (item.delivery_status !== "dead_letter") return false;
  if (role === "admin") return true;
  return Boolean(viewerAgentId) && (item.from === viewerAgentId || item.to === viewerAgentId);
}

/**
 * Whether the operator may read the queue at all.
 *
 * `GET /v1/conversations` needs an administrator/observer grant. An agent principal
 * may not read it in any form: the per-agent route (`/v1/agents/{id}/conversation`)
 * applies the same observer gate, so an agent identity is not a substitute. The
 * panel therefore states the refusal instead of fetching an endpoint that will 403.
 */
export function canInspect(role: string): boolean {
  return role === "admin" || role === "observer";
}

/**
 * A page of readable messages plus the cursor for older ones.
 *
 * `next_before` is the `created_seq` of the oldest row returned. A non-null cursor
 * means older readable messages exist; the inspector follows it up to a cap and then
 * says so, because a "dead letters: 2" count over a silently truncated window is the
 * one thing a delivery inspector must never do.
 */
export type DeliveryPage = {
  items: DeliveryItem[];
  next_before: number | null;
  snapshot_cursor?: string;
};

/** Bounded follow-up read. Each page is 100 rows, so at most 500 are examined. */
export const PAGE_LIMIT = 100;
export const MAX_PAGES = 5;

export function pageQuery(before: number | null): string {
  const limit = `limit=${PAGE_LIMIT}`;
  return before === null ? `?${limit}` : `?${limit}&before=${encodeURIComponent(String(before))}`;
}

/** Whether another page must be read, given the current cursor and page count. */
export function shouldPage(cursor: number | null, pagesRead: number): boolean {
  return cursor !== null && pagesRead < MAX_PAGES;
}

/** The truthful window description for a bounded multi-page read. */
export function windowLabel(scanned: number, capped: boolean): string {
  if (capped) {
    // State filtering is client-side over the rows already read, so it cannot reach
    // an unexamined message. Only a smaller page or a known id can.
    return `Showing the newest ${scanned} readable messages; older messages exist and are ` +
      `not shown here. Counts cover this window only. Unexamined messages can only be ` +
      `reached by message id, not by filtering this list.`;
  }
  return `All ${scanned} readable messages in this window are shown.`;
}

/** One line of routing, with agent ids kept intact (they are the canonical identity). */
export function routeLabel(item: DeliveryItem): string {
  return `${item.from} → ${item.to}`;
}
