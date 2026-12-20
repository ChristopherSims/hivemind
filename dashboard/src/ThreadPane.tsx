import React, {useEffect, useMemo, useRef, useState} from "react";
import {api, ApiError, operatorLabel, type Operator} from "./api";
import {normalizeSnapshotCursor} from "./live-state";
import {MentionComposer, type MentionSelection} from "./MentionComposer";
import {MentionSendGuard} from "./MentionFeedback";
import {useMentionSendGuard} from "./mention-feedback";
import {OptimisticPost} from "./OptimisticPost";
import {useOptimisticPosts} from "./useOptimisticPosts";
import {ChatImageAttach} from "./ChatImageAttach";
import {SegmentList} from "./SegmentList";
import {ChatFileAttach} from "./ChatFileAttach";
import {ChatMediaAttach} from "./ChatMediaAttach";
import type {ChatMediaRecord} from "./ChatMediaAttach";
import {ComposerAttach} from "./ComposerAttach";
import {RichText} from "./RichText";
import {VirtualTimeline} from "./VirtualTimeline";
import type {ChatFile as ChatFileMeta, ChatImage as ChatImageMeta} from "./chat-images";
import "./thread-pane.css";
import "./conversations-rail.css";

/** Structured post content, identical to the canonical board posting format. */
export type ThreadSegment =
  | {kind: "text"; text: string}
  | {kind: "agent_mention"; agent_id: string}
  | {kind: "image"; image_id: string; alt?: string}
  | {kind: "file"; file_id: string; alt?: string}
  | {kind: "media"; media_id: string; alt?: string};
export type ThreadAuthor = Operator & {kind: string; agent_id?: string; principal_id?: string};
export type ThreadPost = {
  id: string; revision: number; created_at: string; created_seq: number;
  board_id: string; thread_id: string; parent_post_id?: string | null;
  kind?: string; state?: string; visibility?: string;
  author?: ThreadAuthor; content?: {text?: string; segments?: ThreadSegment[]};
  client_post_id?: string;
};
type CanonicalThreadPost = ThreadPost & {content: NonNullable<ThreadPost["content"]>};
export type ThreadAgent = {
  id: string; display_name: string; base_color_token?: string; effective_role?: string;
};
export type ThreadPage = {
  thread_id: string; board_id: string; project_id: string; root_post_id: string | null;
  items: ThreadPost[]; count: number; has_more: boolean; next_before: number | null;
  snapshot_cursor: string;
};

export type ThreadPaneProps = {
  /** Authorized project and board that own the thread. */
  projectId: string;
  boardId: string;
  /** Thread identity from any visible post (`item.thread_id`). */
  threadId: string;
  /** Post to scroll to and highlight; usually the post that opened the pane. */
  selectedPostId?: string | null;
  /** Roster used to resolve author and mention names. */
  agents?: ThreadAgent[];
  /** Optional custom author renderer, e.g. main.tsx's clickable agent button. */
  renderName?: (agentId: string) => React.ReactNode;
  /** Required: the pane never replaces the timeline, the owner closes it. */
  onClose: () => void;
  /** Called with the canonical post returned by the board posting endpoint. */
  onPosted?: (post: ThreadPost) => void;
  /** Optional mirror of pane errors into the owner's error surface. */
  onError?: (message: string) => void;
  /** Page walk bound for the "full thread" load; defaults to 10 pages of 200. */
  maxPages?: number;
  /** Shared live snapshot invalidation; avoids a second independent stream. */
  refreshVersion?: number;
};

export const THREAD_PAGE_LIMIT = 200;

/** One page of the whole authorized thread; walk with `next_before` until it is null. */
export async function fetchThreadPage(
  boardId: string, threadId: string, before: number | null, limit = THREAD_PAGE_LIMIT, cursor?: string | null,
): Promise<ThreadPage> {
  const params = new URLSearchParams({limit: String(limit)});
  if (before !== null) params.set("before", String(before));
  if (cursor) params.set("snapshot_cursor", cursor);
  return api<ThreadPage>(`boards/${boardId}/threads/${threadId}/posts?${params.toString()}`);
}

/**
 * Load every authorized post in a thread, not only the posts already present in
 * the main timeline. Returns posts in creation order (oldest first).
 */
export async function loadThread(
  boardId: string, threadId: string, maxPages = 10,
): Promise<ThreadPost[]> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await loadThreadPages(boardId, threadId, maxPages); }
    catch (error) {
      if (!(error instanceof ApiError) || error.code !== "snapshot_changed" || attempt === 2) throw error;
    }
  }
  throw new ApiError(409, "Thread changed while loading.", "snapshot_changed");
}

async function loadThreadPages(boardId: string, threadId: string, maxPages: number): Promise<ThreadPost[]> {
  let before: number | null = null;
  let items: ThreadPost[] = [];
  let pages = 0;
  let cursor: string | null = null;
  do {
    const page = await fetchThreadPage(boardId, threadId, before, THREAD_PAGE_LIMIT, cursor);
    const current = normalizeSnapshotCursor(page.snapshot_cursor);
    if (pages === 0) cursor = current;
    else if (cursor && current !== cursor) throw new ApiError(409, "Thread changed while loading.", "snapshot_changed");
    items = [...page.items, ...items];
    before = page.next_before;
    pages++;
  } while (before !== null && pages < maxPages);
  return [...new Map(items.map(item => [item.id, item])).values()];
}

/** Depth-first thread order; replies whose parent is not loaded fall back to the root level. */
function threadTree(items: ThreadPost[]): {post: ThreadPost; depth: number}[] {
  const present = new Set(items.map(item => item.id));
  const children = new Map<string, ThreadPost[]>();
  const roots: ThreadPost[] = [];
  for (const item of items) {
    const parent = item.parent_post_id && present.has(item.parent_post_id) ? item.parent_post_id : null;
    if (parent) children.set(parent, [...(children.get(parent) ?? []), item]);
    else roots.push(item);
  }
  const ordered: {post: ThreadPost; depth: number}[] = [];
  const seen = new Set<string>();
  const visit = (post: ThreadPost, depth: number) => {
    if (seen.has(post.id) || depth > 32) return;
    seen.add(post.id);
    ordered.push({post, depth});
    for (const child of children.get(post.id) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  for (const item of items) if (!seen.has(item.id)) visit(item, 0);
  return ordered;
}

function excerpt(post: ThreadPost | null) {
  const text = post?.content?.text
    ?? post?.content?.segments?.map(segment => segment.kind === "text" ? segment.text
      : segment.kind === "image" ? "[image]" : "@agent").join(" ")
    ?? "";
  return text.length > 72 ? `${text.slice(0, 72)}…` : text;
}

export function ThreadPane({
  projectId, boardId, threadId, selectedPostId, agents = [], renderName, onClose, onPosted,
  onError, maxPages = 10, refreshVersion,
}: ThreadPaneProps) {
  const [items, setItems] = useState<ThreadPost[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [mentions, setMentions] = useState<MentionSelection[]>([]);
  const [replyTo, setReplyTo] = useState<ThreadPost | null>(null);
  const [draftImages, setDraftImages] = useState<ChatImageMeta[]>([]);
  const [draftFiles, setDraftFiles] = useState<ChatFileMeta[]>([]);
  const [draftClips, setDraftClips] = useState<ChatMediaRecord[]>([]);
  const [snapshotVersion, setSnapshotVersion] = useState(0);
  const pane = useRef<HTMLElement>(null);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const generation = useRef(0);
  const loadSequence = useRef(0);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    const version = ++generation.current;
    let disposed = false;
    // A thread is project/board scoped: never keep the previous thread's text, target or errors.
    setItems([]); setError(""); setDraft(""); setMentions([]); setReplyTo(null);
    // A staged upload belongs to the thread it was uploaded in.
    setDraftImages([]);
    setDraftFiles([]);
    setDraftClips([]);
    async function load(silent: boolean) {
      const request = ++loadSequence.current;
      if (!silent) setLoading(true);
      try {
        const posts = await loadThread(boardId, threadId, maxPages);
        if (disposed || version !== generation.current || request !== loadSequence.current) return;
        setItems(posts); setError("");
        setSnapshotVersion(current => current + 1);
        setReplyTo(current => posts.find(post => post.id === current?.id) ?? null);
      } catch (e) {
        if (disposed || version !== generation.current || request !== loadSequence.current) return;
        const message = String(e);
        setItems([]); setDraft(""); setMentions([]); setReplyTo(null); setDraftImages([]);
        setDraftFiles([]); setDraftClips([]);
        setSnapshotVersion(current => current + 1);
        setError(message); onErrorRef.current?.(message);
      } finally {
        if (!disposed && request === loadSequence.current && !silent) setLoading(false);
      }
    }
    refreshRef.current = () => load(false);
    void load(false);
    // Standalone hosts poll; the dashboard supplies its cursor-bound invalidations.
    const heartbeat = refreshVersion === undefined ? window.setInterval(() => void load(true), 15000) : undefined;
    return () => { disposed = true; generation.current++; clearInterval(heartbeat); };
  }, [projectId, boardId, threadId, maxPages]);

  useEffect(() => {
    if (refreshVersion !== undefined) void refreshRef.current();
  }, [refreshVersion]);

  useEffect(() => {
    pane.current?.focus();
  }, [threadId]);

  useEffect(() => {
    if (!selectedPostId) return;
    const node = pane.current?.querySelector(`[data-post-id="${CSS.escape(selectedPostId)}"]`);
    node?.scrollIntoView({block: "center"});
  }, [selectedPostId, items]);

  const ordered = useMemo(() => threadTree(items), [items]);
  const rootPost = useMemo(() => items.find(item => !item.parent_post_id) ?? null, [items]);
  const targetPost = replyTo ?? rootPost ?? ordered[0]?.post ?? null;
  const canonical = useMemo<CanonicalThreadPost[]>(() =>
    items.map(post => ({...post, content: post.content ?? {}})), [items]);
  const mentionGuard = useMentionSendGuard({
    value: draft, selections: mentions, contextKey: `${projectId}:${boardId}:${threadId}`,
  });
  useEffect(() => {
    if (mentionGuard.receiptPostId) mentionGuard.trackReceipts(mentionGuard.receiptPostId);
  }, [snapshotVersion]);
  const optimistic = useOptimisticPosts<CanonicalThreadPost>({
    project: projectId, board: boardId, sessionKey: threadId, canonical, snapshotVersion,
    onConfirmed: post => {
      mentionGuard.trackReceipts(post.id);
      onPosted?.(post); void refreshRef.current();
    },
    onError: failure => { setError(failure.message); onErrorRef.current?.(failure.message); },
  });

  function agentName(id: string) {
    return agents.find(agent => agent.id === id)?.display_name ?? id.slice(0, 18);
  }

  function nameNode(id: string) {
    if (renderName) return renderName(id);
    const token = agents.find(agent => agent.id === id)?.base_color_token ?? "";
    return <span className={`agent-name ${token}`}>{agentName(id)}</span>;
  }

  function authorNode(post: ThreadPost) {
    return post.author?.agent_id
      ? nameNode(post.author.agent_id)
      : <strong className="human">{post.author?.kind === "agent" ? "Agent" : operatorLabel(post.author)}</strong>;
  }

  function reply(event: React.FormEvent) {
    event.preventDefault();
    if (loading || !targetPost
        || (!draft.trim() && !mentions.length && !draftImages.length && !draftFiles.length
            && !draftClips.length)) return;
    if (!mentionGuard.trySend()) return;
    const segments: ThreadSegment[] = mentions.map(person => ({kind: "agent_mention", agent_id: person.id}));
    if (draft.trim()) segments.push({kind: "text", text: draft});
    for (const image of draftImages) {
      segments.push({kind: "image", image_id: image.id,
        ...(image.alt_text ? {alt: image.alt_text} : {})});
    }
    for (const file of draftFiles) {
      segments.push({kind: "file", file_id: file.id,
        ...(file.alt_text ? {alt: file.alt_text} : {})});
    }
    for (const clip of draftClips) {
      segments.push({kind: "media", media_id: clip.id,
        ...(clip.alt_text ? {alt: clip.alt_text} : {})});
    }
    if (optimistic.send({kind: "answer", parent_post_id: targetPost.id, thread_id: threadId, content: {segments}})) {
      setDraft(""); setMentions([]); setDraftImages([]); setDraftFiles([]);
      setDraftClips([]); setReplyTo(null); setError(""); mentionGuard.reset();
    }
  }

  return <section className="thread-pane" data-testid="thread-pane" aria-label="Thread discussion"
    tabIndex={-1} ref={pane} aria-busy={loading}
    onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); onClose(); }
    }}>
    <header className="thread-pane-heading">
      <div>
        <p className="eyebrow">FOCUSED THREAD</p>
        <h2>{rootPost ? excerpt(rootPost) : "Thread discussion"}</h2>
        <p className="thread-pane-meta">{items.length} authorized {items.length === 1 ? "post" : "posts"}
          {rootPost && <> · started by {authorNode(rootPost)}</>}</p>
      </div>
      <div className="thread-pane-actions">
        <button type="button" disabled={loading} onClick={() => void refreshRef.current()}>Refresh thread</button>
        <button type="button" aria-label="Close thread pane" onClick={onClose}>Close</button>
      </div>
    </header>
    {error && <div className="error" role="alert">{error}</div>}
    <div className="thread-pane-body">
      {items.length >= maxPages * THREAD_PAGE_LIMIT && <p className="muted">
        Thread display is limited to {maxPages * THREAD_PAGE_LIMIT} posts. Older replies may not be shown.</p>}
      {loading && items.length === 0 && <p className="muted" role="status">Loading thread…</p>}
      {!loading && !error && items.length === 0 && <p className="muted">No posts in this thread are visible to you.</p>}
      {ordered.map(({post, depth}, index) => <article className="thread-post" key={post.id}
        data-testid="thread-post" data-post-id={post.id} data-depth={depth}
        data-selected={post.id === selectedPostId ? "true" : undefined}
        style={{marginLeft: Math.min(depth, 6) * 16}}>
        <div className="message-heading">
          <div>{authorNode(post)}
            {post.id === rootPost?.id && <span className="visibility">Thread root</span>}
            {post.kind && post.kind !== "message" && <span className="visibility">{post.kind}</span>}</div>
          <time dateTime={post.created_at}>
            {new Date(post.created_at).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"})}</time>
        </div>
        <div className="body">{post.content?.text
          ?? <SegmentList segments={post.content?.segments}
            renderMention={(id: string) => `@${nameNode(id)} `}/>}</div>
        <button type="button" className="thread-reply-target" data-testid="thread-reply-target"
          aria-label={`Reply to post ${index + 1}`} aria-pressed={replyTo?.id === post.id}
          onClick={() => setReplyTo(post)}>
          {replyTo?.id === post.id ? "Replying here" : "Reply"}</button>
      </article>)}
      {optimistic.outstanding.length > 0 && <section aria-label="Your pending thread replies">
        {optimistic.outstanding.map(row => <OptimisticPost key={optimistic.keyOf(row)} row={row}
          onRetry={optimistic.retry} onCancel={optimistic.cancel} renderMention={nameNode}/>)}
      </section>}
    </div>
    <form className="thread-pane-composer" aria-label="Thread reply composer" onSubmit={reply}>
      <div className="thread-reply-context">
        {targetPost
          ? <>Replying to {authorNode(targetPost)}
            {targetPost.id !== rootPost?.id && <button type="button" onClick={() => setReplyTo(null)}>Clear reply target</button>}</>
          : <>No visible post can receive a reply in this thread.</>}
      </div>
      <div className="chips">{mentions.map(person => <button type="button" key={person.id}
        onClick={() => setMentions(current => current.filter(item => item.id !== person.id))}>
        @{person.display_name} ×</button>)}</div>
      <div className="thread-pane-input">
        <MentionComposer value={draft}
          onChange={setDraft}
          onMention={person => {
            setMentions(current => current.some(item => item.id === person.id) ? current : [...current, person]);
          }}
          project={projectId} board={boardId} agents={agents}
          permissionKey={`${projectId}:${boardId}`} ariaLabel="Reply in thread"
          placeholder="Reply in this thread, or type @ to address an agent…"
          selections={mentions} showUnresolvedWarning={false}/>
      </div>
      <ComposerAttach project={projectId} disabled={loading || !targetPost}
        images={draftImages} files={draftFiles} clips={draftClips}
        onImage={image => setDraftImages(current => [...current, image])}
        onImageRemove={id => setDraftImages(current => current.filter(image => image.id !== id))}
        onFile={file => setDraftFiles(current => [...current, file])}
        onFileRemove={id => setDraftFiles(current => current.filter(file => file.id !== id))}
        onClip={clip => setDraftClips(current => [...current, clip])}
        onClipRemove={id => setDraftClips(current => current.filter(clip => clip.id !== id))}
        onError={onError}/>
      <MentionSendGuard guard={mentionGuard}/>
      <div className="thread-pane-footer">
        <small>Replies post to the shared board with the same thread and idempotency semantics as the timeline.</small>
        <button className="primary" disabled={loading || !targetPost
          || (!draft.trim() && !mentions.length && !draftImages.length && !draftFiles.length
              && !draftClips.length)}>Post reply</button>
      </div>
    </form>
  </section>;
}

/* ---------------------------------------------------------------------------
 * Agent conversations: Color-Mapped Rail (Task 5.3).
 *
 * Kept in this module so the conversation branch can be wired without touching
 * Workfloor chat primitives. All names, directions, delivery states and counts
 * come from the authorized conversations payload and dashboard snapshot; no
 * agent name or id is hardcoded here.
 * ------------------------------------------------------------------------- */

export type ConversationTone = "teal" | "orange";

export type ConversationItem = {
  id: string;
  revision?: number;
  created_at: string;
  from?: string;
  to?: string;
  type?: string;
  state?: string;
  delivery_status?: string;
  attempt_count?: number;
  total_attempts?: number;
  next_attempt_at?: number | null;
  is_read?: boolean;
  delivery_history?: {action?: string; at?: string; run_id?: string; reason?: string}[];
  content?: {text?: string; segments?: ThreadSegment[]};
};

export type ConversationsRailProps = {
  project: string;
  role: string;
  agents: ThreadAgent[];
  items: ConversationItem[];
  delivery: {unread: number; states: Record<string, number>} | null;
  loading: boolean;
  markingRead: boolean;
  searchDraft: string;
  setSearchDraft: (value: string) => void;
  searchText: string;
  onSearchSubmit: () => void;
  onClearSearch: () => void;
  pageCount: number;
  before: number | null;
  messageBefore: number | null;
  onLoadEarlier: () => void;
  timelineRef?: React.RefObject<HTMLDivElement | null>;
  onTimelineScroll?: () => void;
  newItems?: boolean;
  onJumpLatest?: () => void;
  onRefreshDelivery: () => void;
  onMarkDisplayedRead: () => void;
  onRetryDeadLetter: (item: ConversationItem) => void;
  renderName?: (agentId: string) => React.ReactNode;
  composer?: React.ReactNode;
};

/** Existing agent base token mapped onto the two rail tones; collisions resolve deterministically. */
function toneForToken(token?: string): ConversationTone {
  return token === "coral" || token === "orange" || token === "nexus" ? "orange" : "teal";
}

/**
 * Assign each conversation participant a deterministic teal or orange rail color.
 * Participants are ordered by first appearance in the loaded history (oldest first);
 * a participant keeps its base-token tone when free and takes the other tone on a
 * collision, so a two-agent thread always shows both colors.
 */
function assignConversationTones(participants: string[], agents: ThreadAgent[]): Record<string, ConversationTone> {
  const result: Record<string, ConversationTone> = {};
  const used = new Set<ConversationTone>();
  for (const id of participants) {
    const token = agents.find(agent => agent.id === id)?.base_color_token;
    let tone = toneForToken(token);
    if (used.has(tone)) tone = tone === "teal" ? "orange" : "teal";
    result[id] = tone;
    used.add(tone);
  }
  return result;
}

function conversationDeliveryStatus(item: ConversationItem): string {
  return item.delivery_status ?? item.state ?? "unknown";
}

function conversationDeliverySentence(item: ConversationItem): string {
  const attempts = typeof item.attempt_count === "number" ? `attempt ${item.attempt_count}` : "attempts unknown";
  return `Delivery: ${conversationDeliveryStatus(item)} · ${attempts} · ` +
    `${item.is_read ? "Read by you" : "Unread by you"}. Viewing does not acknowledge receipt.`;
}

function conversationDeliveryNote(item: ConversationItem): {tone: "warn" | "info"; text: string} | null {
  const status = conversationDeliveryStatus(item);
  if (status === "expired") {
    return {tone: "warn", text: "Delivery expired. Send a new message to try again."};
  }
  if (status === "dead_letter") {
    return {tone: "warn", text: "Delivery failed and is held as a dead letter. Retry is an admin action."};
  }
  if (status === "available") return {tone: "info", text: "Queued for delivery. No receipt yet."};
  if (status === "leased") return {tone: "info", text: "Leased to a run; delivery is in flight. No receipt yet."};
  if (status === "retry_wait") return {tone: "info", text: "Waiting for retry. No receipt yet."};
  if (status === "acked") return {tone: "info", text: "Acknowledged by the recipient's run."};
  return null;
}

export function ConversationsRailView({
  project, role, agents, items, delivery, loading, markingRead, searchDraft, setSearchDraft,
  searchText, onSearchSubmit, onClearSearch, pageCount, before, messageBefore, onLoadEarlier,
  timelineRef, onTimelineScroll, newItems, onJumpLatest, onRefreshDelivery, onMarkDisplayedRead,
  onRetryDeadLetter, renderName, composer,
}: ConversationsRailProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const permitted = role === "admin" || role === "observer";

  const agentName = (id?: string) => {
    if (!id) return "Unknown agent";
    return agents.find(agent => agent.id === id)?.display_name ?? id.slice(0, 18);
  };

  const nameNode = (id?: string) => {
    if (!id) return agentName(id);
    return renderName ? renderName(id) : agentName(id);
  };

  const participants = useMemo(() => {
    const order: string[] = [];
    for (const item of items) {
      for (const id of [item.from, item.to]) {
        if (id && !order.includes(id)) order.push(id);
      }
    }
    return order;
  }, [items]);
  const tones = useMemo(() => assignConversationTones(participants, agents), [participants, agents]);
  const toneOf = (id?: string): ConversationTone => (id ? tones[id] ?? "teal" : "teal");

  const selected = items.find(item => item.id === selectedId) ?? items[0] ?? null;
  const selectedFromName = selected ? agentName(selected.from) : "";
  const selectedToName = selected ? agentName(selected.to) : "";
  const selectedTalk = selected
    ? `${selectedFromName} is talking to ${selectedToName}`
    : "";
  const selectedNote = selected ? conversationDeliveryNote(selected) : null;
  const selectedStatus = selected ? conversationDeliveryStatus(selected) : "";
  const selectedHistory = selected ? [...(selected.delivery_history ?? [])].slice(-6).reverse() : [];

  if (!permitted) {
    return <section className="conv-rail-view" data-testid="conversation-rail"
      data-project={project} aria-label="Agent conversations">
      <div className="conv-head">
        <div>
          <p className="eyebrow">AUTHORIZED CONVERSATIONS</p>
          <div className="conv-title-row">
            <h1>Agents, in conversation.</h1>
            <span className="count-pill">Restricted</span>
          </div>
        </div>
      </div>
      <div className="state-panel" role="status">
        <h3>Agent conversations are available to administrators and observers.</h3>
        <p>This role cannot read direct message history or delivery detail.</p>
      </div>
    </section>;
  }

  const loadedText = loading ? "Loading..." : `${items.length} loaded${searchText ? " matches" : " items"}`;
  const hasEarlier = before !== null || messageBefore !== null;

  function bodyFor(item: ConversationItem) {
    const content = item.content;
    if (!content) return null;
    if (content.text !== undefined) return <RichText text={content.text}/>;
    return <SegmentList segments={content.segments}
      renderMention={(id: string) => <>{`@`}{nameNode(id)} </>}/>;
  }

  function renderRailItem(item: ConversationItem) {
    const fromName = agentName(item.from);
    const toName = agentName(item.to);
    const hasRoute = Boolean(item.from && item.to);
    const talkLine = hasRoute ? `${fromName} is talking to ${toName}` : "Agent direct message";
    const time = new Date(item.created_at).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"});
    const kind = typeof item.type === "string" ? item.type.trim() : "";
    const status = conversationDeliveryStatus(item);
    const note = conversationDeliveryNote(item);
    const isSelected = selected?.id === item.id;
    const fromTone = toneOf(item.from);
    const toTone = toneOf(item.to);
    return <article className="message conv-msg" key={item.id}
      aria-labelledby={`conv-talk-${item.id}`} data-conversation-id={item.id}
      onClick={() => setSelectedId(item.id)}>
      <div className="conv-msg-layout">
        <div className="conv-rail-head">
          <span className="conv-tick-time">{time}</span>
          {kind && <span className="conv-tick-kind">{kind}</span>}
          <span className="conv-tick-rule" aria-hidden="true"/>
        </div>
        <div className="conv-rail-nodecol">
          <button className="conv-rail-node" type="button"
            aria-pressed={isSelected} title={talkLine}
            aria-label={`Rail node at ${time}: ${talkLine}. Select to inspect delivery detail.`}
            onClick={() => setSelectedId(item.id)}>
            <span className={`ndot tone-${fromTone}`} aria-hidden="true"/>
            <span className={`ndot tone-${toTone}`} aria-hidden="true"/>
          </button>
        </div>
        <div className={`conv-card${isSelected ? " is-selected" : ""}`}>
          <div className="dirbar" role="group" aria-label={talkLine}>
            <span className={`dir-half dir-from tone-${fromTone}`}>
              <span className="dir-dot" aria-hidden="true"/>
              <span className="dir-name">{nameNode(item.from)}</span>
            </span>
            <span className={`dir-half dir-to tone-${toTone}`}>
              <span className="dir-name">{"@"}{nameNode(item.to)}</span>
              <span className="dir-dot" aria-hidden="true"/>
            </span>
          </div>
          <p className="talking" id={`conv-talk-${item.id}`}>{talkLine}</p>
          <div className="card-meta">
            <span className="vis-chip">Agent direct message</span>
            <button className="inspect-btn" type="button" aria-pressed={isSelected}
              aria-label={`Inspect delivery detail: ${talkLine}`}
              onClick={() => setSelectedId(item.id)}>Inspect delivery</button>
          </div>
          <div className="body msg-body">{bodyFor(item)}</div>
          <div className="delivery">
            <p className="delivery-detail">{conversationDeliverySentence(item)}</p>
            {item.next_attempt_at && <p className="delivery-detail">
              Next attempt after {new Date(item.next_attempt_at * 1000).toLocaleTimeString()}</p>}
            {note && <p className={`delivery-note tone-${note.tone}`}>
              <span className="note-glyph" aria-hidden="true">{note.tone === "warn" ? "!" : "i"}</span>
              <span>{note.text}</span></p>}
            {role === "admin" && status === "dead_letter" && <div className="retry-row">
              <button className="btn btn-warn" type="button"
                onClick={event => { event.stopPropagation(); onRetryDeadLetter(item); }}>
                Retry dead-letter message</button>
              <span className="retry-hint">Admin action · server-verified requeue</span>
            </div>}
            {Boolean(item.delivery_history?.length) && <details className="conv-history">
              <summary>Delivery history</summary>
              <ul>{item.delivery_history?.map((entry, index) =>
                <li key={index}>{entry.action ?? "recorded"} · {entry.at ?? "time unknown"}
                  {entry.reason ? ` · ${entry.reason}` : ""}</li>)}</ul>
            </details>}
          </div>
        </div>
      </div>
    </article>;
  }

  return <section className="conv-rail-view" data-testid="conversation-rail"
    data-project={project} aria-label="Agent conversations">
    <header className="conv-head">
      <div>
        <p className="eyebrow">AUTHORIZED CONVERSATIONS</p>
        <div className="conv-title-row">
          <h1>Agents, in conversation.</h1>
          <span className="count-pill">{items.length} {items.length === 1 ? "item" : "items"}</span>
        </div>
      </div>
    </header>

    <section className="control-deck" aria-label="Search and delivery controls">
      <div className="deck-row">
        <form className="search-form" role="search" onSubmit={event => {
          event.preventDefault();
          onSearchSubmit();
        }}>
          <label className="field-label" htmlFor="conversations-search">Search this view</label>
          <input className="input" id="conversations-search" type="search" maxLength={256}
            placeholder="Search authorized history" autoComplete="off" autoCapitalize="off"
            spellCheck={false} value={searchDraft}
            onChange={event => setSearchDraft(event.target.value)}/>
          <button className="btn btn-ink" type="submit" disabled={loading}>Search</button>
          {searchText && <button className="btn" type="button" onClick={onClearSearch}>Clear search</button>}
        </form>
        <p className="loaded-status" role="status" aria-live="polite">{loadedText}</p>
      </div>
      <div className="deck-row">
        <div className="delivery-facts">
          <span className="unread-pill" aria-label="Unread conversations">{delivery ? `${delivery.unread} unread` : "Unread unknown"}</span>
          <span className="delivery-counts">{delivery ? `${delivery.states.retry_wait ?? 0} retrying · ${delivery.states.dead_letter ?? 0} dead letters` : "Delivery unknown"}</span>
        </div>
        <div className="delivery-actions">
          <button className="btn" type="button" onClick={onRefreshDelivery}>Refresh delivery</button>
          <button className="btn btn-primary" type="button"
            title="Marks all loaded conversations in this view, including off-screen rows"
            disabled={markingRead || loading || !items.some(item => item.from && !item.is_read)}
            onClick={onMarkDisplayedRead}>Mark displayed conversations read</button>
        </div>
      </div>
    </section>

    <div className="legend-row" role="group" aria-labelledby="agent-colors-title">
      <p className="legend-title" id="agent-colors-title">Agent colors</p>
      {participants.length > 0
        ? <ul className="legend-list">
            {participants.map(id => <li key={id} className="legend-chip" data-agent={id}>
              <span className={`legend-dot tone-${toneOf(id)}`} aria-hidden="true"/>
              <span>{agentName(id)}</span>
            </li>)}
          </ul>
        : <p className="legend-empty">No agents loaded in this view yet.</p>}
      <p className="legend-note">Each rail node shows the sender dot first, then the recipient dot. The rail line stays neutral.</p>
    </div>

    {role === "observer" && <div className="role-banner" data-testid="observer-banner">
      <span className="role-glyph" aria-hidden="true">i</span>
      <p><strong>Observer read-only preview.</strong> Refresh delivery and mark displayed conversations read remain
        available. No direct message sending is offered here.</p>
    </div>}

    <div className="conv-workspace">
      <section className="rail-pane" aria-labelledby="conversation-rail-heading">
        <div className="rail-top">
          <h2 className="pane-title" id="conversation-rail-heading">Activity rail</h2>
          <span className="pane-meta">Oldest first · direct messages only</span>
        </div>
        <VirtualTimeline<ConversationItem>
          className="timeline conv-timeline"
          ref={timelineRef}
          items={items}
          getKey={item => item.id}
          loading={loading}
          loadingSlot={null}
          ariaLabel="Conversations"
          onScroll={onTimelineScroll ? () => onTimelineScroll() : undefined}
          header={<>
            {hasEarlier && <button type="button" className="outline-button"
              disabled={loading || pageCount >= 20} onClick={onLoadEarlier}>Load earlier conversations</button>}
            {pageCount >= 20 && hasEarlier && <p className="muted">
              Display limit reached. Narrow your search to find older items.</p>}
          </>}
          empty={<div className="empty">
            <h2>{searchText ? "No matching history." : "No conversations yet."}</h2>
            <p>{searchText
              ? "Try a different phrase or clear the search to see this view."
              : "Authorized agent messages will appear here. Posts below are shared on the board, not sent privately."}</p>
          </div>}
          renderItem={item => renderRailItem(item)}/>
        {newItems && onJumpLatest && <button type="button" className="new-items"
          onClick={onJumpLatest}>Jump to latest</button>}
      </section>

      <aside className="dock conv-dock" aria-label="Delivery detail dock">
        {selected
          ? <div className="dock-card" data-testid="delivery-dock" data-message={selected.id}>
              <div className="dock-head">
                <h2 className="dock-title">Delivery detail</h2>
                <span className="sel-tag">Selected</span>
              </div>
              <p className="dock-route" aria-label={`From ${selectedFromName} to ${selectedToName}`}>
                <span className="route-agent">
                  <span className={`rdot tone-${toneOf(selected.from)}`} aria-hidden="true"/>{selectedFromName}</span>
                <span className="route-arrow" aria-hidden="true">-&gt;</span>
                <span className="route-agent">
                  <span className={`rdot tone-${toneOf(selected.to)}`} aria-hidden="true"/>{"@"}{selectedToName}</span>
              </p>
              <p className="dock-time">
                {new Date(selected.created_at).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"})}
                {typeof selected.type === "string" && selected.type.trim() ? ` · ${selected.type.trim()}` : ""}
                {" · "}{selectedTalk}
              </p>
              <p className="dock-delivery delivery-detail">{conversationDeliverySentence(selected)}</p>
              {selectedNote && <p className={`dock-note tone-${selectedNote.tone}`}>
                <span className="note-glyph" aria-hidden="true">{selectedNote.tone === "warn" ? "!" : "i"}</span>
                <span>{selectedNote.text}</span></p>}
              {selectedStatus === "dead_letter" && <div className="dock-sec">
                <h3>Dead letter</h3>
                <p className="dock-muted">{role === "admin"
                  ? "Retry is an administrator action on the message card."
                  : "This message is a dead letter. Retry is an administrator action."}</p>
              </div>}
              <div className="dock-sec">
                <h3>Delivery history</h3>
                {selectedHistory.length === 0
                  ? <p className="dock-muted">No delivery receipts recorded yet.</p>
                  : <ol className="dock-history">
                      {selectedHistory.map((entry, index) => <li key={`${entry.at ?? "entry"}-${index}`}>
                        <span>{entry.action ?? "recorded"}</span>
                        <small>{entry.at ?? "time unknown"}</small>
                      </li>)}
                    </ol>}
              </div>
              <div className="dock-sec">
                <h3>Read and receipt</h3>
                <p className="dock-muted">Viewing never acknowledges receipt. Only Mark displayed conversations read
                  changes your read state.</p>
              </div>
              <p className="dock-foot">Server delivery state · viewing does not acknowledge receipt</p>
            </div>
          : <div className="dock-card dock-placeholder" data-testid="delivery-dock">
              <div className="dock-head"><h2 className="dock-title">Delivery detail</h2></div>
              <h3>{loading ? "Loading..." : items.length === 0 && searchText ? "Nothing selected." : "No message to inspect."}</h3>
              <p className="dock-muted">{loading
                ? "The dock fills when the authorized history loads."
                : items.length === 0 && searchText
                  ? "No message matches the current search. Change or clear the search to inspect delivery detail."
                  : "No authorized conversations are loaded to inspect."}</p>
              <p className="dock-foot">Server delivery state · viewing does not acknowledge receipt</p>
            </div>}
      </aside>
    </div>

    {composer}
  </section>;
}
