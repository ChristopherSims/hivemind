/**
 * Workfloor messaging data layer: the operator <-> agent and agent <-> agent chat feed
 * returned by `GET /v1/projects/{id}/workfloor-messages` and the operator send route
 * `POST /v1/projects/{id}/workfloor-messages`.
 *
 * Ground truth (mirrors `hivemind/workfloor_chat.py`):
 * - Feed items are `{id, seq, kind, from, to, text, created_at, demo?}` with
 *   `kind: "operator" | "agent_chat" | "agent_message"`.
 * - With no `after` the server returns the newest `limit` items ordered oldest to newest;
 *   with `after` it returns items with `seq > after` ascending. `cursor` is the highest seq
 *   returned (or `after` when nothing new, `null` on an empty initial page).
 * - Message text is a single line: CR/LF/tab become spaces, whitespace runs collapse.
 *
 * The presentational components and the operator composer live in WorkfloorChat.tsx; this
 * module holds pure helpers plus the polling hook so the feed rules stay unit-testable.
 */
import {useCallback, useEffect, useRef, useState} from "react";
import {api} from "./api";

export type WorkfloorChatKind = "operator" | "agent_chat" | "agent_message";

export type WorkfloorChatItem = {
  id: string;
  seq: number;
  kind: WorkfloorChatKind;
  /** "operator" or an agent id. */
  from: string;
  /** Target agent id, or null for agent chat. */
  to: string | null;
  text: string;
  created_at: string;
  demo?: boolean;
};

export type WorkfloorChatPage = {
  items: WorkfloorChatItem[];
  cursor: number | null;
};

/** The comms bar keeps the newest 120 lines in arrival order. */
export const CHAT_HISTORY_MAX = 120;

/** Single-line message text: trim, fold CR/LF/tabs to spaces, collapse whitespace runs. */
export function normalizeChatText(text: string): string {
  const value = typeof text === "string" ? text : "";
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Local HH:MM:SS for a timestamp; empty string when absent or unparseable. */
export function chatStamp(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Dedupe by id, order ascending by seq and keep the newest CHAT_HISTORY_MAX items.
 * Incoming rows win over current rows with the same id (the poll repeats the last item
 * the operator just sent until the cursor confirms it).
 */
export function mergeChatHistory(
  current: readonly WorkfloorChatItem[],
  incoming: readonly WorkfloorChatItem[],
): WorkfloorChatItem[] {
  const byId = new Map<string, WorkfloorChatItem>();
  for (const item of current) byId.set(item.id, item);
  for (const item of incoming) byId.set(item.id, item);
  const merged = Array.from(byId.values()).sort((left, right) => left.seq - right.seq);
  return merged.length > CHAT_HISTORY_MAX ? merged.slice(merged.length - CHAT_HISTORY_MAX) : merged;
}

/**
 * Sender/target labels for one comms line. The caller (CommsBar) styles the arrow and
 * uppercases the labels; agent chat is labelled with the CHAT tag instead of a target.
 */
export function chatLineParts(
  item: WorkfloorChatItem,
  nameOf: (agentId: string) => string,
): {fromLabel: string; toLabel: string; text: string} {
  if (item.kind === "operator") {
    return {fromLabel: "YOU", toLabel: nameOf(item.to ?? ""), text: item.text};
  }
  if (item.kind === "agent_chat") {
    return {fromLabel: nameOf(item.from), toLabel: "CHAT", text: item.text};
  }
  return {fromLabel: nameOf(item.from), toLabel: nameOf(item.to ?? ""), text: item.text};
}

/** Fetch one page of the workfloor message feed. */
export async function fetchWorkfloorMessages(
  project: string,
  after?: number | null,
  options: {signal?: AbortSignal; limit?: number} = {},
): Promise<WorkfloorChatPage> {
  const incremental = typeof after === "number" && Number.isFinite(after);
  const limit = options.limit ?? (incremental ? 200 : 100);
  const params = new URLSearchParams({limit: String(limit)});
  if (incremental) params.set("after", String(after));
  const path = `projects/${encodeURIComponent(project)}/workfloor-messages?${params.toString()}`;
  const page = await api<WorkfloorChatPage>(
    path, "GET", undefined, undefined, undefined,
    options.signal ? {signal: options.signal} : undefined,
  );
  const items = Array.isArray(page?.items) ? page.items : [];
  const cursor = typeof page?.cursor === "number" && Number.isFinite(page.cursor)
    ? page.cursor : null;
  return {items, cursor};
}

/** Send an operator message to one agent. Returns the created operator feed item. */
export async function sendWorkfloorOperatorMessage(
  project: string,
  to: string,
  text: string,
  idempotencyKey?: string,
): Promise<WorkfloorChatItem> {
  const path = `projects/${encodeURIComponent(project)}/workfloor-messages`;
  return api<WorkfloorChatItem>(
    path, "POST", {to, text: normalizeChatText(text)}, undefined, idempotencyKey,
  );
}

/**
 * Polls the workfloor message feed while the view is enabled.
 *
 * The hook owns only the cursor and the `ready` flag; it never stores the history array
 * (the caller merges each batch with mergeChatHistory so lines survive polls and clears).
 * Initial load fetches the newest page (no `after`); polling then asks for `after=cursor`
 * (or `after=0` when the feed started empty) every `pollMs` (default 3000). Initial
 * failures call onError; poll failures are silent and keep polling. Cleanup aborts the
 * in-flight fetch so no state is touched after unmount.
 */
export function useWorkfloorChatFeed(options: {
  project: string;
  enabled: boolean;
  pollMs?: number;
  onBatch: (items: WorkfloorChatItem[], initial: boolean) => void;
  onError?: (message: string) => void;
}): {ready: boolean; refresh: () => void} {
  const {project, enabled, pollMs = 3000, onBatch, onError} = options;
  const onBatchRef = useRef(onBatch);
  onBatchRef.current = onBatch;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const pollMsRef = useRef(pollMs);
  pollMsRef.current = pollMs;
  const [ready, setReady] = useState(false);
  const [ticket, setTicket] = useState(0);

  useEffect(() => {
    if (!enabled || !project) {
      setReady(false);
      return;
    }
    setReady(false);
    const controller = new AbortController();
    let cancelled = false;
    let cursor: number | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let polling = false;
    const alive = () => !cancelled && !controller.signal.aborted;
    const schedule = () => {
      if (!alive() || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        void poll();
      }, Math.max(250, pollMsRef.current));
    };
    const poll = async () => {
      if (!alive()) return;
      if (polling) return;
      polling = true;
      try {
        const page = await fetchWorkfloorMessages(project, cursor ?? 0, {signal: controller.signal});
        if (!alive()) return;
        if (typeof page.cursor === "number") {
          cursor = cursor === null ? page.cursor : Math.max(cursor, page.cursor);
        }
        if (page.items.length > 0) onBatchRef.current(page.items, false);
      } catch {
        // Poll failures are silent; keep polling until the feed is disabled or unmounted.
      } finally {
        polling = false;
        schedule();
      }
    };
    const start = async () => {
      try {
        const page = await fetchWorkfloorMessages(project, null, {signal: controller.signal});
        if (!alive()) return;
        cursor = typeof page.cursor === "number" ? page.cursor : null;
        setReady(true);
        onBatchRef.current(page.items, true);
        schedule();
      } catch (error) {
        if (!alive()) return;
        const message = error instanceof Error ? error.message : String(error);
        setReady(false);
        onErrorRef.current?.(message);
      }
    };
    void start();
    return () => {
      cancelled = true;
      controller.abort();
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
  }, [project, enabled, ticket]);

  const refresh = useCallback(() => setTicket(value => value + 1), []);
  return {ready, refresh};
}
