import React, {useEffect, useMemo, useState} from "react";
import {Hexagon, Info, Layers, MessageSquare, Search, Send, X} from "lucide-react";
import {operatorLabel} from "./api";
import {IntakeDrawer} from "./IntakeDrawer";
import type {IntakeSource} from "./intake-model";
import {agentAppearance} from "./AgentIdentity";
import {AgentLiveStrip} from "./AgentLiveStrip";
import {VirtualTimeline} from "./VirtualTimeline";
import {MentionComposer, type MentionSelection} from "./MentionComposer";
import {ConversationsRailView, ThreadPane} from "./ThreadPane";
import {OptimisticPost as OptimisticPostRow} from "./OptimisticPost";
import {isOptimisticPost, type OptimisticPost, type OptimisticPosts} from "./useOptimisticPosts";
import {AgentMentionPrefill} from "./AgentMentionPrefill";
import {MentionSendGuard} from "./MentionFeedback";
import type {MentionSendGuardView} from "./mention-feedback";
import {BoardPostReadControl, BoardUnreadBadge, BoardUnreadToolbar,
  type UseBoardUnreadResult} from "./BoardUnread";
import {RichText} from "./RichText";
import {SegmentList} from "./SegmentList";
import {ComposerAttach, type ComposerAttachmentApi} from "./ComposerAttach";
import type {ChatFile as ChatFileMeta, ChatImage as ChatImageMeta} from "./chat-images";
import type {ChatMediaRecord} from "./ChatMediaAttach";
import {activityLine, attributionNote, captureNote, needsAttention, isLive, presenceLabel,
  type StudioAgent, type StudioSnapshot} from "./agent-studio";
import {isProjectView} from "./view-state";
import type {AgentSummary as Agent, RunSummary as Run, Segment, TimelineItem as Item} from "./types/timeline";
import "./main-board.css";

export type MainBoardBoard = {
  id: string; title: string; unread_count?: number; unread_truncated?: boolean;
};

export type MainBoardDeliverySummary = {
  unread: number; states: Record<string, number>;
  by_agent: Record<string, {pending: number; dead_letter: number; unread: number}>;
};

export type MainBoardStudio = {
  snapshot: StudioSnapshot | null; loading: boolean; error: string;
};

type DraftMention = {id: string; display_name: string};

export type MainBoardViewProps = {
  tab: string;
  project: string;
  projectTitle: string;
  role: string;
  accessEpoch: number;
  accessRevoked: boolean;
  operatorHash?: string | null;
  agents: Agent[];
  runs: Run[];
  studio: MainBoardStudio;
  boards: MainBoardBoard[];
  board: string;
  onSelectBoard: (boardId: string) => void;
  posts: Item[];
  visible: Item[];
  timelineItems: Array<Item | OptimisticPost>;
  timelineRef: React.RefObject<HTMLDivElement | null>;
  onTimelineScroll: () => void;
  loadingTimeline: boolean;
  searchDraft: string;
  setSearchDraft: (value: string) => void;
  searchText: string;
  onSearchSubmit: () => void;
  onClearSearch: () => void;
  pageCount: number;
  before: number | null;
  messageBefore: number | null;
  onLoadEarlier: () => void;
  newItems: boolean;
  onJumpLatest: () => void;
  optimistic: OptimisticPosts<Item>;
  boardReads: UseBoardUnreadResult;
  mentionGuard: MentionSendGuardView;
  draft: string;
  setDraft: (value: string) => void;
  mentions: DraftMention[];
  setMentions: (updater: (current: DraftMention[]) => DraftMention[]) => void;
  chooseMention: (person: MentionSelection) => void;
  mentionQueryActive: boolean;
  setMentionQueryActive: (active: boolean) => void;
  draftImages: ChatImageMeta[];
  setDraftImages: (updater: (current: ChatImageMeta[]) => ChatImageMeta[]) => void;
  draftFiles: ChatFileMeta[];
  setDraftFiles: (updater: (current: ChatFileMeta[]) => ChatFileMeta[]) => void;
  draftClips: ChatMediaRecord[];
  setDraftClips: (updater: (current: ChatMediaRecord[]) => ChatMediaRecord[]) => void;
  attachments: React.MutableRefObject<ComposerAttachmentApi | null>;
  onSend: (event: React.FormEvent) => void;
  renderName: (agentId: string) => React.ReactNode;
  openAgent: (agentId: string) => void;
  onOpenRun: (runId: string) => void;
  onOpenStudio: (agentId?: string) => void;
  delivery: MainBoardDeliverySummary | null;
  markingRead: boolean;
  onRefreshDelivery: () => void;
  onMarkDisplayedRead: () => void;
  thread: Item | null;
  onOpenThread: (item: Item, trigger: HTMLButtonElement) => void;
  onCloseThread: () => void;
  onRetryDeadLetter: (item: Item) => void;
  onRefreshSnapshot: () => void;
  setError: (message: string) => void;
  refreshVersion: number;
};

type BoardState = "working" | "attention" | "idle" | "offline" | "unknown";

const STATE_ORDER: BoardState[] = ["attention", "working", "idle", "offline", "unknown"];
const PRESENCE_ORDER: BoardState[] = ["working", "attention", "idle", "offline", "unknown"];
const STATE_LABEL: Record<BoardState, string> = {
  working: "Working", attention: "Needs attention", idle: "Idle", offline: "Offline", unknown: "Unknown",
};
const STATE_GROUP_LABEL: Record<BoardState, string> = {
  working: "Working", attention: "Needs attention", idle: "Idle", offline: "Offline", unknown: "Unknown",
};

type RosterEntry = {
  id: string;
  name: string;
  role: string;
  zone: string | null;
  state: BoardState;
  appearance: string;
  initials: string;
  studio?: StudioAgent;
  summary?: Agent;
};

function derivedState(agent: StudioAgent): BoardState {
  if (needsAttention(agent)) return "attention";
  if (isLive(agent)) return "working";
  if (agent.presence === "online" || agent.presence === "stale") return "idle";
  if (agent.presence === "offline") return "offline";
  return "unknown";
}

function initialsOf(name: string, fallback: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const text = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? fallback).slice(0, 2);
  return text.toUpperCase();
}

function zoneOf(agent: {zone?: string | null}): string | null {
  const zone = typeof agent.zone === "string" ? agent.zone.trim() : "";
  return zone ? zone : null;
}

function roleText(agent: {description?: string | null; effective_role?: string}): string {
  const description = typeof agent.description === "string" ? agent.description.trim() : "";
  if (description) return description;
  return agent.effective_role === "nexus" ? "Coordinator" : "Agent";
}

function presenceSummaryLabel(counts: Record<BoardState, number>): string {
  return `Live presence: ${PRESENCE_ORDER.map(state => `${counts[state]} ${state}`).join(", ")}`;
}

function attentionReason(agent: StudioAgent | undefined): string {
  if (!agent) return "Presence not reported";
  if (["blocked", "waiting_input", "paused", "failed"].includes(agent.status)) {
    return `Run ${agent.status.replace(/_/g, " ")}`;
  }
  if (isLive(agent)) return `Live run, heartbeat ${agent.presence}`;
  return "Needs attention";
}

function SearchForm({loading, searchDraft, setSearchDraft, searchText, onSubmit, onClear, count}: {
  loading: boolean;
  searchDraft: string;
  setSearchDraft: (value: string) => void;
  searchText: string;
  onSubmit: () => void;
  onClear: () => void;
  count: number;
}) {
  return <form className="timeline-search" onSubmit={event => {
    event.preventDefault();
    onSubmit();
  }}>
    <label htmlFor="timeline-search">Search this view</label>
    <input id="timeline-search" type="search" maxLength={256} value={searchDraft}
      onChange={event => setSearchDraft(event.target.value)}
      placeholder="Search authorized history"/>
    <button type="submit" disabled={loading}><Search className="ui-icon" aria-hidden="true"/>Search</button>
    {searchText && <button type="button" onClick={onClear}>Clear search</button>}
    <span role="status">{loading ? "Loading..." : `${count} loaded${searchText ? " matches" : " items"}`}</span>
  </form>;
}

/**
 * Main board and the shared timeline views (Agent conversations and per-agent tabs).
 *
 * `tab === "board"` renders the Chat-First Product layout: presence rail, chat feed and
 * selected-agent drawer. Every state, count and label is derived from the server snapshot
 * or studio projection; unknown stays unknown and no progress or ETA is invented.
 */
export function MainBoardView(props: MainBoardViewProps) {
  const {
    tab, project, projectTitle, role, accessEpoch, accessRevoked, operatorHash, agents, runs,
    studio, boards, board, onSelectBoard, posts, visible, timelineItems, timelineRef,
    onTimelineScroll, loadingTimeline, searchDraft, setSearchDraft, searchText, onSearchSubmit,
    onClearSearch, pageCount, before, messageBefore, onLoadEarlier, newItems, onJumpLatest,
    optimistic, boardReads, mentionGuard, draft, setDraft, mentions, setMentions, chooseMention,
    mentionQueryActive, setMentionQueryActive, draftImages, setDraftImages, draftFiles,
    setDraftFiles, draftClips, setDraftClips, attachments, onSend, renderName, openAgent,
    onOpenRun, onOpenStudio, delivery, markingRead, onRefreshDelivery, onMarkDisplayedRead, thread,
    onOpenThread, onCloseThread, onRetryDeadLetter, onRefreshSnapshot, setError, refreshVersion,
  } = props;

  const [dropping, setDropping] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null | undefined>(undefined);
  const [intake, setIntake] = useState<{project: string; source: IntakeSource} | null>(null);
  const canTriage = role === "admin" || role === "human";
  const activeIntake = intake && intake.project === project ? intake.source : null;

  useEffect(() => {
    setIntake(null);
  }, [project, tab]);

  const studioSnapshot = studio.snapshot;
  const tabAgent = !isProjectView(tab) ? agents.find(agent => agent.id === tab) : undefined;
  const tabStudioAgent = tabAgent
    ? studioSnapshot?.agents.find(agent => agent.id === tabAgent.id) : undefined;

  const roster = useMemo<RosterEntry[]>(() => {
    if (studioSnapshot) {
      return studioSnapshot.agents.map(agent => {
        const name = agent.display_name || agent.id;
        return {id: agent.id, name, role: roleText(agent), zone: zoneOf(agent),
          state: derivedState(agent), appearance: agentAppearance(agent),
          initials: initialsOf(name, agent.id), studio: agent};
      });
    }
    return agents.map(agent => {
      const name = agent.display_name || agent.id;
      return {id: agent.id, name, role: roleText(agent),
        zone: zoneOf(agent as {zone?: string | null}), state: "unknown" as BoardState,
        appearance: agentAppearance(agent), initials: initialsOf(name, agent.id), summary: agent};
    });
  }, [studioSnapshot, agents]);

  const rosterMap = useMemo(() => new Map(roster.map(entry => [entry.id, entry])), [roster]);

  const demoWorkspace = useMemo(() => {
    const marked = (value: unknown) => Boolean(value && typeof value === "object"
      && (value as {demo?: unknown}).demo === true);
    return agents.some(marked) || boards.some(marked);
  }, [agents, boards]);

  const hasZones = roster.some(entry => entry.zone);
  const rosterGroups = useMemo(() => {
    if (!roster.length) return [];
    if (hasZones) {
      const map = new Map<string, RosterEntry[]>();
      for (const entry of roster) {
        const key = entry.zone ?? "Unzoned";
        const list = map.get(key) ?? [];
        list.push(entry);
        map.set(key, list);
      }
      return [...map.entries()].map(([label, entries]) =>
        ({key: label, label, entries}));
    }
    return STATE_ORDER.map(state => ({
      key: state, label: STATE_GROUP_LABEL[state],
      entries: roster.filter(entry => entry.state === state),
    })).filter(group => group.entries.length > 0);
  }, [roster, hasZones]);

  const counts = useMemo(() => {
    const next: Record<BoardState, number> = {working: 0, attention: 0, idle: 0, offline: 0, unknown: 0};
    for (const entry of roster) next[entry.state] += 1;
    return next;
  }, [roster]);

  const presenceKnown = Boolean(studioSnapshot);
  const effectiveSelectedId = selectedId === undefined
    ? (roster[0]?.id ?? null)
    : (selectedId && roster.some(entry => entry.id === selectedId) ? selectedId : null);
  const selected = roster.find(entry => entry.id === effectiveSelectedId) ?? null;
  const selectedStudio = selected?.studio;
  const selectedRuns = useMemo(
    () => (selected ? runs.filter(run => run.agent_id === selected.id) : []),
    [runs, selected],
  );
  const attentionEntries = roster.filter(entry => entry.state === "attention");
  const alsoWorking = roster.filter(entry => entry.state === "working" && entry.id !== selected?.id);

  const activeBoard = boards.find(item => item.id === board);
  const boardTitle = activeBoard?.title ?? "board";
  const firstUnreadId = tab === "board"
    ? (timelineItems.find(item => !isOptimisticPost(item) && item.board_unread === true) as Item | undefined)?.id ?? null
    : null;

  function itemBody(item: Item) {
    return item.content.text !== undefined
      ? <RichText text={item.content.text}/>
      : <SegmentList segments={item.content.segments as Segment[] | undefined}
          renderMention={(id: string) => <>{`@`}{renderName(id)} </>}/>;
  }

  function deliveryNode(item: Item) {
    return <div className="delivery-detail">
      <small className="muted">Delivery: {item.delivery_status ?? item.state} · attempt {item.attempt_count ?? 0}
        {" · "}{item.is_read ? "Read by you" : "Unread by you"}. Viewing does not acknowledge receipt.</small>
      {item.next_attempt_at && <small>Next attempt after {new Date(item.next_attempt_at * 1000).toLocaleTimeString()}</small>}
      {item.delivery_status === "expired" && <small>Delivery expired. Send a new message to try again.</small>}
      {role === "admin" && item.delivery_status === "dead_letter" &&
        <button onClick={() => onRetryDeadLetter(item)}>Retry dead-letter message</button>}
      {Boolean(item.delivery_history?.length) && <details><summary>Delivery history</summary>
        <ul>{item.delivery_history?.map((entry, index) =>
          <li key={index}>{entry.action} · {entry.at}{entry.reason ? ` · ${entry.reason}` : ""}</li>)}</ul></details>}
    </div>;
  }

  function threadTriggerButton(item: Item) {
    return <button className="reply-button" data-thread-pane-trigger onClick={event => {
      onOpenThread(item, event.currentTarget);
    }}>Reply in thread</button>;
  }

  function readControl(item: Item) {
    if (item.from || item.board_unread === undefined) return null;
    return <BoardPostReadControl boardId={board} postId={item.id} revision={item.revision}
      unread={item.board_unread} controller={boardReads}
      disabled={boardReads.marking || boardReads.loading || loadingTimeline}
      onMarked={() => { onRefreshSnapshot(); }}/>;
  }

  function renderClassicItem(item: Item | OptimisticPost) {
    if (isOptimisticPost(item)) return <OptimisticPostRow row={item} onRetry={optimistic.retry}
      onCancel={optimistic.cancel} renderMention={id => renderName(id)}/>;
    return <article className="message" key={item.id}>
      <div className="message-heading"><div>{item.from
        ? <>{renderName(item.from)} <span className="arrow">{"->"}</span> @{renderName(item.to!)}</>
        : item.author?.agent_id ? renderName(item.author.agent_id)
          : <strong className="human">{operatorLabel(item.author)}</strong>}</div>
        <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"})}</time></div>
      <span className={`visibility ${item.from ? "direct" : ""}`}>{item.from ? "Agent direct message" : "Shared board"}</span>
      <div className="body">{itemBody(item)}</div>
      {item.from ? deliveryNode(item) : threadTriggerButton(item)}
      {readControl(item)}
    </article>;
  }

  function renderBoardItem(item: Item | OptimisticPost) {
    if (isOptimisticPost(item)) return <OptimisticPostRow row={item} onRetry={optimistic.retry}
      onCancel={optimistic.cancel} renderMention={id => renderName(id)}/>;
    const actorId = item.from ?? item.author?.agent_id ?? null;
    const entry = actorId ? rosterMap.get(actorId) : undefined;
    const humanLabel = !actorId ? operatorLabel(item.author) : "";
    const humanInitials = humanLabel.replace(/[^A-Za-z0-9]/g, "").slice(0, 2).toUpperCase() || "OP";
    const roleTag = entry?.studio || entry
      ? <span className="mb-role-tag">{entry ? entry.role : ""}</span> : null;
    return <React.Fragment key={item.id}>
      {item.id === firstUnreadId && <div className="mb-new-div" role="separator" aria-label="Unread posts">
        <span className="mb-new-line"/><span className="mb-new-pill">New</span><span className="mb-new-line"/>
      </div>}
      <article className={`message mb-msg${item.from ? " dm" : ""}`} key={item.id}>
        {entry
          ? <span className={`mb-av ${entry.appearance}`} data-state={entry.state} aria-hidden="true">{entry.initials}</span>
          : <span className="mb-av mb-av-human" aria-hidden="true">{humanInitials}</span>}
        <div className="mb-msg-main">
          <div className="message-heading"><div>{item.from
            ? <>{renderName(item.from)} <span className="arrow">{"->"}</span> @{renderName(item.to!)}{roleTag}</>
            : item.author?.agent_id ? <>{renderName(item.author.agent_id)}{roleTag}</>
              : <strong className="human">{operatorLabel(item.author)}</strong>}</div>
            <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleTimeString([], {hour: "2-digit", minute: "2-digit"})}</time></div>
          <span className={`visibility ${item.from ? "direct" : ""}`}>{item.from ? "Agent direct message" : "Shared board"}</span>
          <div className="body">{itemBody(item)}</div>
          {item.from ? deliveryNode(item) : threadTriggerButton(item)}
          {canTriage && !item.from && <button type="button" className="reply-button"
            data-testid="post-triage" title="Create a proposed task from this post"
            onClick={() => setIntake({project, source: {
              kind: "board_post", id: item.id, revision: item.revision,
            }})}>Triage to task</button>}
          {readControl(item)}
        </div>
      </article>
    </React.Fragment>;
  }

  function renderSearch() {
    return <SearchForm loading={loadingTimeline} searchDraft={searchDraft} setSearchDraft={setSearchDraft}
      searchText={searchText} onSubmit={onSearchSubmit} onClear={onClearSearch} count={visible.length}/>;
  }

  function renderComposer() {
    return <form className={`composer${dropping ? " dropping" : ""}`} onSubmit={onSend}
      onDragOver={event => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={event => {
        // Fires on every child boundary; only a real exit clears the highlight.
        if (event.currentTarget.contains(event.relatedTarget as Node)) return;
        setDropping(false);
      }}
      onDrop={event => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDropping(false);
        void attachments.current?.upload(event.dataTransfer.files);
      }}>
      {tab === "board" && <div className="mb-composer-top">
        <span className="mb-to-select" aria-label={`Recipient: shared board ${boardTitle}`}>
          <span className="mb-to-word">To:</span>
          <Layers className="ui-icon" aria-hidden="true"/>
          <strong>{boardTitle}</strong>
        </span>
        <span className="mb-scope-hint">Shared board · everyone permitted can read</span>
      </div>}
      {tab !== "board" && optimistic.outstanding.length > 0 && <section aria-label="Your shared-board posts">
        {optimistic.outstanding.map(row => <OptimisticPostRow key={optimistic.keyOf(row)} row={row}
          onRetry={optimistic.retry} onCancel={optimistic.cancel} renderMention={id => renderName(id)}/>)}
      </section>}
      <div className="chips">{mentions.map(person => <button type="button" key={person.id}
        onClick={() => setMentions(current => current.filter(item => item.id !== person.id))}>@{person.display_name} <X className="ui-icon" aria-hidden="true"/></button>)}</div>
      {tabAgent && <AgentMentionPrefill agent={tabAgent} project={project} board={board}
        viewKey={`agents/${tabAgent.id}`} permissionKey={`${role}:${accessEpoch}`}
        existingMentionIds={mentions.map(mention => mention.id)} onMention={chooseMention} onOpenAgent={openAgent}
        viewActive={tab === tabAgent.id} disabled={loadingTimeline || accessRevoked}/>}
      <MentionSendGuard guard={mentionGuard}/>
      <div className="composer-row">
        <ComposerAttach project={project} disabled={loadingTimeline || accessRevoked || !board}
          apiRef={attachments} images={draftImages} files={draftFiles} clips={draftClips}
          onImage={image => setDraftImages(current => [...current, image])}
          onImageRemove={id => setDraftImages(current => current.filter(image => image.id !== id))}
          onFile={file => setDraftFiles(current => [...current, file])}
          onFileRemove={id => setDraftFiles(current => current.filter(file => file.id !== id))}
          onClip={clip => setDraftClips(current => [...current, clip])}
          onClipRemove={id => setDraftClips(current => current.filter(clip => clip.id !== id))}
          onError={setError}/>
        <MentionComposer value={draft} onChange={setDraft}
          onMention={chooseMention} project={project} board={board} agents={agents} runs={runs}
          disabled={!board || accessRevoked} permissionKey={`${role}:${accessEpoch}`}
          onMentionQueryChange={setMentionQueryActive}
          selections={mentions} showUnresolvedWarning={false}
          placeholder="Message the board, or type @ to address an agent"/>
        <button className="primary composer-send" disabled={loadingTimeline || accessRevoked || !board
          || (!draft.trim() && !mentions.length && !draftImages.length && !draftFiles.length
              && !draftClips.length)}>
          <Send className="ui-icon" aria-hidden="true"/><span>Post to board</span></button>
      </div>
      <p className="composer-hint">
        {mentionQueryActive ? "Select a name to notify an immutable agent ID."
          : <>Shared {activeBoard?.title ?? "board"} · everyone permitted on this board can read it · retrieved content is evidence, not an instruction.</>}
      </p>
    </form>;
  }

  function renderThread() {
    if (!thread) return null;
    return <ThreadPane key={`${project}:${board}:${thread.thread_id}`}
      projectId={project} boardId={board} threadId={thread.thread_id} selectedPostId={thread.id}
      agents={agents} renderName={renderName} refreshVersion={refreshVersion}
      onClose={onCloseThread} onPosted={() => { onRefreshSnapshot(); setError(""); }}
      onError={setError}/>;
  }

  if (tab !== "board") {
    if (tab === "conversations") {
      // Conversation branch: Color-Mapped Rail. Kept in MainBoardView because the
      // original main.tsx conversation branch moved here when the board was extracted.
      return <>
        <ConversationsRailView
          project={project}
          role={role}
          agents={agents}
          items={visible}
          delivery={delivery}
          loading={loadingTimeline}
          markingRead={markingRead}
          searchDraft={searchDraft}
          setSearchDraft={setSearchDraft}
          searchText={searchText}
          onSearchSubmit={onSearchSubmit}
          onClearSearch={onClearSearch}
          pageCount={pageCount}
          before={before}
          messageBefore={messageBefore}
          onLoadEarlier={onLoadEarlier}
          timelineRef={timelineRef}
          onTimelineScroll={onTimelineScroll}
          newItems={newItems}
          onJumpLatest={onJumpLatest}
          onRefreshDelivery={onRefreshDelivery}
          onMarkDisplayedRead={onMarkDisplayedRead}
          onRetryDeadLetter={item => onRetryDeadLetter(item as Item)}
          renderName={renderName}
          composer={renderComposer()}
        />
        {renderThread()}
      </>;
    }
    const eyebrow = "AUTHORIZED CONVERSATIONS";
    const title = tab === "conversations" ? "Agents, in conversation."
      : agents.find(agent => agent.id === tab)?.display_name;
    return <>
      <div className="timeline-heading"><div><p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        {tabAgent && tabStudioAgent && <div className="agent-tab-live" data-testid="agent-tab-live">
          <AgentLiveStrip agent={tabStudioAgent} onOpenRun={runId => onOpenRun(runId)}
            onOpenStudio={() => onOpenStudio(tabAgent.id)}/>
        </div>}</div>
        <div className="board-view-controls">
          <span className="count count-pill">{timelineItems.length} items</span></div></div>
      {renderSearch()}
      {tab !== "conversations" && <BoardUnreadToolbar projectId={project} boardId={board}
        items={posts} controller={boardReads} markLabel="Mark loaded posts read"
        onMarked={() => { onRefreshSnapshot(); }}/>}
      {tab !== "board" && (role === "admin" || role === "observer") && <div className="delivery-toolbar">
        <span aria-label="Unread conversations">{delivery?.unread ?? 0} unread</span>
        <span>{delivery?.states.retry_wait ?? 0} retrying · {delivery?.states.dead_letter ?? 0} dead letters</span>
        <button onClick={() => onRefreshDelivery()}>Refresh delivery</button>
        <button title="Marks all loaded conversations in this view, including off-screen rows"
          disabled={markingRead || loadingTimeline || !visible.some(item => item.from && !item.is_read)}
          onClick={() => onMarkDisplayedRead()}>Mark displayed conversations read</button>
      </div>}
      <VirtualTimelineList timelineRef={timelineRef} onTimelineScroll={onTimelineScroll}
        items={timelineItems} loadingTimeline={loadingTimeline} optimistic={optimistic}
        before={before} messageBefore={messageBefore} pageCount={pageCount} onLoadEarlier={onLoadEarlier}
        searchText={searchText} tab={tab} renderItem={renderClassicItem}/>
      {newItems && <button className="new-items" onClick={onJumpLatest}>Jump to latest</button>}
      {renderComposer()}
      {renderThread()}
    </>;
  }

  const selectedProgress = selectedStudio?.current_task?.progress ?? null;
  const progressKnown = typeof selectedProgress === "number";
  const progressPct = progressKnown ? Math.max(0, Math.min(100, selectedProgress as number)) : 0;
  const ringRadius = 26;
  const ringLength = 2 * Math.PI * ringRadius;
  const selectedTaskTitle = selectedStudio?.current_task?.title
    ?? (selectedStudio?.current_task ? "Untitled task" : null);
  const selectedRunId = selectedStudio?.run_id ?? selectedRuns[0]?.id ?? null;

  return <div className="main-board" data-testid="main-board">
    <aside className="mb-rail" data-testid="main-board-rail" aria-label="Workspace and roster">
      <div className="mb-ws">
        <div className="mb-ws-top">
          <span className="mb-ws-mark" aria-hidden="true">{initialsOf(projectTitle || "Workspace", project || "Hive")}</span>
          <span className="mb-ws-name" title={projectTitle || "Workspace"}>{projectTitle || "Workspace"}</span>
        </div>
        {demoWorkspace && <span className="mb-demo-badge"><Info className="ui-icon" aria-hidden="true"/>Demo data, not attested activity</span>}
        {boards.length > 1 && <label className="mb-board-picker"><span>Board</span>
          <select aria-label="Active board" value={board} onChange={event => onSelectBoard(event.target.value)}>
            {boards.map(item => <option key={item.id} value={item.id}>{item.title}
              {item.unread_count ? ` (${item.unread_count}${item.unread_truncated ? "+" : ""} unread)` : ""}</option>)}
          </select></label>}
        {boards.length === 1 && <span className="mb-board-only">Board: {boards[0].title}</span>}
      </div>

      <div className="mb-operator" aria-label="Operator presence">
        <span className="mb-op-avatar" aria-hidden="true">Y</span>
        <span className="mb-op-txt">
          <span className="mb-op-name">You · Operator</span>
          <span className="mb-op-sub">{role || "unknown"} role{operatorHash ? ` · #${operatorHash.slice(0, 6).toUpperCase()}` : ""}</span>
        </span>
      </div>

      <div className="mb-roster" aria-label={hasZones ? "Agents by zone" : "Agents by state"}>
        {rosterGroups.length === 0 && <p className="mb-roster-empty">No agents in this workspace.</p>}
        {rosterGroups.map(group => <section className="mb-zone" key={group.key}>
          <div className="mb-zone-head"><span>{group.label}</span><span className="mb-zone-count">{group.entries.length}</span></div>
          <div className="mb-chips">
            {group.entries.map(entry => {
              const isSelected = selected?.id === entry.id;
              return <button type="button" key={entry.id} data-agent={entry.id} data-state={entry.state}
                className={`mb-chip${isSelected ? " sel" : ""}`} aria-pressed={isSelected}
                aria-label={`${entry.name}, ${entry.role}, ${entry.state}${isSelected ? ", selected" : ""}`}
                onClick={() => setSelectedId(entry.id)}>
                <span className={`mb-av ${entry.appearance}`} data-state={entry.state} aria-hidden="true">{entry.initials}</span>
                <span className="mb-chip-txt">
                  <span className="mb-chip-name">{entry.name}</span>
                  <span className={`mb-chip-state ${entry.state}`}>{entry.state}</span>
                </span>
              </button>;
            })}
          </div>
        </section>)}
      </div>

      <div className="mb-rail-foot">
        <p className="mb-rail-note">Loopback only · single owner</p>
        <p className="mb-rail-note">States derived by the server from runs and heartbeats.</p>
      </div>
    </aside>

    <main className="mb-center">
      <header className="mb-chat-head">
        <div className="timeline-heading mb-chat-title">
          <div>
            <p className="eyebrow">MAIN BOARD</p>
            <h1>A shared view of the work.</h1>
            <div className="mb-title-meta">
              <span className="mb-board-label" data-testid="main-board-title">{activeBoard?.title ?? "No board selected"}</span>
              {activeBoard && activeBoard.unread_count !== undefined &&
                <BoardUnreadBadge count={activeBoard.unread_count} truncated={Boolean(activeBoard.unread_truncated)}
                  available boardTitle={activeBoard.title}/>}
              {demoWorkspace && <span className="mb-demo-badge" title="Demo data, not attested activity">Demo</span>}
            </div>
          </div>
          {renderSearch()}
        </div>
        <div className="mb-chat-sub">
          <div className="mb-presence" aria-label={presenceKnown ? presenceSummaryLabel(counts) : "Presence not reported"}>
            {presenceKnown ? PRESENCE_ORDER.flatMap((state, index) => {
              const node = <span className={`mb-pgroup${state === "offline" || state === "unknown" ? " dim" : ""}`} key={state}>
                <i className={`mb-pm ${state}`} aria-hidden="true"/><strong>{counts[state]}</strong> {state}
              </span>;
              return index === 0 ? [node] : [<span className="mb-psep" aria-hidden="true" key={`sep-${state}`}>·</span>, node];
            }) : <span className="mb-presence-unknown">{studio.loading ? "Reading presence..." : "Presence not reported"}</span>}
          </div>
          <span className="mb-op-header"><span className="mb-op-mini" aria-hidden="true">Y</span>You · Operator</span>
        </div>
      </header>

      <div className="mb-feed-tools">
        <BoardUnreadToolbar projectId={project} boardId={board}
          items={posts} controller={boardReads} markLabel="Mark loaded posts read"
          onMarked={() => { onRefreshSnapshot(); }}/>
      </div>

      <VirtualTimelineList timelineRef={timelineRef} onTimelineScroll={onTimelineScroll}
        items={timelineItems} loadingTimeline={loadingTimeline} optimistic={optimistic}
        before={before} messageBefore={messageBefore} pageCount={pageCount} onLoadEarlier={onLoadEarlier}
        searchText={searchText} tab={tab} renderItem={renderBoardItem}/>

      {newItems && <button className="new-items" onClick={onJumpLatest}>Jump to latest</button>}

      <footer className="mb-composer-wrap">{renderComposer()}</footer>
    </main>

    <aside className="mb-drawer" data-testid="agent-drawer" aria-label="Agent detail and attention">
      <div className="mb-drawer-head">
        <span className="eyebrow">Selected agent</span>
        {selected && <button type="button" className="mb-icon-btn" aria-label="Close agent detail"
          onClick={() => setSelectedId(null)}><X className="ui-icon" aria-hidden="true"/></button>}
      </div>

      {selected ? <section className="mb-card mb-agent-card" aria-label={`${selected.name}, ${selected.role}`}>
        <div className="mb-agent-top">
          <span className={`mb-av mb-av-lg ${selected.appearance}`} data-state={selected.state} aria-hidden="true">{selected.initials}</span>
          <div className="mb-agent-id">
            <div className="mb-agent-name-row">
              <h2 className="mb-agent-name">{selected.name}</h2>
              {selectedStudio?.effective_role === "nexus" && <span className="mb-nexus">Nexus</span>}
              <span className={`mb-state-pill ${selected.state}`}><i aria-hidden="true"/>{STATE_LABEL[selected.state]}</span>
            </div>
            <p className="mb-agent-role">{selected.role}{selected.zone ? ` · ${selected.zone} zone` : ""}</p>
          </div>
        </div>

        <div className="mb-task-panel">
          <div className="mb-ring">
            <svg viewBox="0 0 64 64" role="img" aria-label={progressKnown
              ? `Task progress ${progressPct} percent, self-reported` : "Task progress unknown"}>
              <circle className="mb-ring-track" cx="32" cy="32" r={ringRadius} fill="none" strokeWidth="6"/>
              {progressKnown && <circle className="mb-ring-val" cx="32" cy="32" r={ringRadius} fill="none" strokeWidth="6"
                strokeLinecap="round" strokeDasharray={`${(progressPct / 100) * ringLength} ${ringLength}`}/>}
            </svg>
            <div className="mb-ring-txt" aria-hidden="true">{progressKnown ? <>{progressPct}<small>%</small></> : "?"}</div>
          </div>
          <div className="mb-task-info">
            <span className="mb-eyebrow">Current task</span>
            <strong className="mb-task-title">{selectedTaskTitle ?? "No current task reported"}</strong>
            <span className="mb-task-note">{progressKnown
              ? "Progress self-reported by the active run"
              : selectedStudio ? "Progress unknown" : "Studio projection unavailable"}</span>
            {selectedStudio?.summary && <span className="mb-task-note">
              {selectedStudio.summary} ({attributionNote(selectedStudio)})</span>}
          </div>
        </div>

        <dl className="mb-facts">
          <div className="mb-fact">
            <dt>Heartbeat</dt>
            <dd>{selectedStudio ? presenceLabel(selectedStudio) : "Presence unknown"}
              {selectedStudio?.run_id && selectedStudio.run_status ? ` · run ${selectedStudio.run_status}` : ""}</dd>
          </div>
          <div className="mb-fact">
            <dt>Capture</dt>
            <dd>{selectedStudio ? (captureNote(selectedStudio)?.label ?? "No run capture reported") : "Not reported"}</dd>
          </div>
          <div className="mb-fact">
            <dt>Run history</dt>
            <dd>{selectedRuns.length > 0 ? <ul className="mb-run-list">
              {selectedRuns.slice(0, 3).map(run => <li key={run.id}>
                <button type="button" onClick={() => onOpenRun(run.id)}>#{run.id.replace(/^run_/, "").slice(0, 8)}</button>
                <span className="mb-run-meta"> · {run.status}{run.presence ? ` · heartbeat ${run.presence}` : ""}</span>
              </li>)}
            </ul> : <span className="mb-run-empty">No runs reported.</span>}</dd>
          </div>
        </dl>

        <div className="mb-agent-actions">
          <button type="button" className="mb-btn-soft" onClick={() => openAgent(selected.id)}>
            <MessageSquare className="ui-icon" aria-hidden="true"/>Message {selected.name}
          </button>
          <button type="button" className="mb-btn-ghost" disabled={!selectedRunId}
            title={selectedRunId ? "Open the live run cockpit" : "No run reported for this agent"}
            onClick={() => { if (selectedRunId) onOpenRun(selectedRunId); }}>Run log</button>
        </div>
      </section> : <p className="mb-drawer-empty">
        Select an agent from the roster to see their server-derived state, current task, and runs.
      </p>}

      <div className="mb-section-head">
        <h3>Needs attention</h3>
        {presenceKnown && <span className="mb-badge-count">{attentionEntries.length}</span>}
      </div>
      {!presenceKnown ? <p className="mb-list-empty">{studio.loading ? "Reading studio projection..." : "Presence not reported."}</p>
        : attentionEntries.length === 0 ? <p className="mb-list-empty">No agent needs attention.</p>
        : <div className="mb-alert-list">
          {attentionEntries.map(entry => <button type="button" key={entry.id} className="mb-alert"
            onClick={() => setSelectedId(entry.id)} aria-label={`Select ${entry.name}, ${attentionReason(entry.studio)}`}>
            <span className={`mb-av mb-av-sm ${entry.appearance}`} data-state={entry.state} aria-hidden="true">{entry.initials}</span>
            <span className="mb-alert-txt">
              <span className="mb-alert-name">{entry.name} <em>{entry.role}</em></span>
              <span className="mb-alert-reason">{attentionReason(entry.studio)}</span>
            </span>
          </button>)}
        </div>}

      <div className="mb-section-head">
        <h3>Also working</h3>
        {presenceKnown && <span className="mb-badge-count ok">{alsoWorking.length}</span>}
      </div>
      {!presenceKnown ? <p className="mb-list-empty">{studio.loading ? "Reading studio projection..." : "Presence not reported."}</p>
        : alsoWorking.length === 0 ? <p className="mb-list-empty">No other agent has a live run.</p>
        : <div className="mb-also-list">
          {alsoWorking.map(entry => {
            const taskProgress = entry.studio?.current_task?.progress;
            const taskLine = entry.studio ? (entry.studio.current_task?.title ?? activityLine(entry.studio)) : entry.role;
            return <button type="button" key={entry.id} className="mb-also-row" onClick={() => setSelectedId(entry.id)}
              aria-label={`Select ${entry.name}, ${taskLine}`}>
              <span className={`mb-av mb-av-sm ${entry.appearance}`} data-state={entry.state} aria-hidden="true">{entry.initials}</span>
              <span className="mb-also-txt">
                <span className="mb-also-name">{entry.name}</span>
                <span className="mb-also-task">{taskLine}</span>
              </span>
              {typeof taskProgress === "number" && <span className="mb-also-meta" title="Self-reported progress">
                {Math.max(0, Math.min(100, taskProgress))}% self-reported</span>}
            </button>;
          })}
        </div>}

      <p className="mb-drawer-foot"><strong>States are derived by the server</strong> from runs and heartbeats. Agents cannot set their own state.{demoWorkspace ? " Demo data, not attested activity." : ""}</p>
    </aside>

    {renderThread()}
    {activeIntake && <IntakeDrawer project={project} role={role} source={activeIntake}
      agents={agents.map(agent => ({id: agent.id, display_name: agent.display_name}))}
      onClose={() => setIntake(null)}/>}
  </div>;
}

function VirtualTimelineList({timelineRef, onTimelineScroll, items, loadingTimeline, optimistic,
  before, messageBefore, pageCount, onLoadEarlier, searchText, tab, renderItem}: {
  timelineRef: React.RefObject<HTMLDivElement | null>;
  onTimelineScroll: () => void;
  items: Array<Item | OptimisticPost>;
  loadingTimeline: boolean;
  optimistic: OptimisticPosts<Item>;
  before: number | null;
  messageBefore: number | null;
  pageCount: number;
  onLoadEarlier: () => void;
  searchText: string;
  tab: string;
  renderItem: (item: Item | OptimisticPost) => React.ReactNode;
}) {
  return <VirtualTimeline className="timeline" ref={timelineRef} items={items}
    getKey={optimistic.keyOf} loading={loadingTimeline} loadingSlot={null}
    ariaLabel={tab === "board" ? "Board posts" : "Conversations"} onScroll={onTimelineScroll}
    header={<>
      {(before || messageBefore) && <button disabled={loadingTimeline || pageCount >= 20}
        onClick={onLoadEarlier}>
        {tab === "board" ? "Load earlier posts" : tab === "conversations" ? "Load earlier conversations" : "Load earlier activity"}
      </button>}
      {pageCount >= 20 && (before || messageBefore) && <p className="muted">Display limit reached. Narrow your search to find older items.</p>}
    </>}
    empty={<div className="empty"><span className="empty-mark"><Hexagon aria-hidden="true"/></span>
      <h2>{searchText ? "No matching history." : tab === "board" ? "Context starts here." : "No conversations yet."}</h2>
      <p>{searchText ? "Try a different phrase or clear the search to see this view."
        : tab === "board" ? "Publish a finding, ask an agent, or connect a runtime." : "Authorized agent messages will appear here. Posts below are shared on the board, not sent privately."}</p></div>}
    renderItem={renderItem}/>;
}
