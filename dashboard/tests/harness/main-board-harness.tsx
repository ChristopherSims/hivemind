// Isolated mount for dashboard/tests/main-board-triage.spec.ts. Network is
// stubbed per test with page.route; nothing here touches a Hivemind store.
import React, {useMemo, useRef, useState} from "react";
import {createRoot} from "react-dom/client";
import {MainBoardView} from "../../src/MainBoardView";
import type {AgentSummary, RunSummary, TimelineItem} from "../../src/types/timeline";
import type {UseBoardUnreadResult} from "../../src/BoardUnread";
import type {MentionSendGuardView} from "../../src/mention-feedback";
import type {OptimisticPosts} from "../../src/useOptimisticPosts";
import "../../src/tokens.css";

const params = new URLSearchParams(location.search);

const AGENTS: AgentSummary[] = [{
  id: "agent_1", display_name: "Ada", base_color_token: "agent-blue",
  effective_role: "agent", description: "Builder",
}];

const POST: TimelineItem = {
  id: "post_1", revision: 3, created_at: "2026-12-20T10:00:00Z", created_seq: 5,
  content: {text: "We should add a triage button to posts."},
  author: {kind: "operator"}, thread_id: "thread_1", visibility: "Shared board",
  state: "delivered",
};

function Harness() {
  const [project, setProject] = useState(params.get("project") ?? "proj-1");
  const [role] = useState(params.get("role") ?? "human");
  const [error, setError] = useState("");
  const timelineRef = useRef<HTMLDivElement | null>(null);
  const attachments = useRef(null);
  const posts = useMemo(() => [POST], []);
  const boardReads = useMemo<UseBoardUnreadResult>(() => ({
    state: null, loading: false, marking: false, error: "",
    unreadIds: new Set<string>(),
    decorate: items => items,
    refresh: async () => undefined,
    markIds: async () => null,
    markVisible: async () => null,
    unreadAmong: () => [],
  }), []);
  const mentionGuard = useMemo<MentionSendGuardView>(() => ({
    unresolved: [], blocked: false, plainTextConfirmed: false,
    confirmPlainText: () => undefined, reset: () => undefined, trySend: () => true,
    receipts: {status: "idle", message: "", recipients: []},
    receiptPostId: null, trackReceipts: () => undefined, resetReceipts: () => undefined,
  }), []);
  const optimistic = useMemo<OptimisticPosts<TimelineItem>>(() => ({
    items: [], keyOf: item => item.id,
    isOptimistic: (() => false) as unknown as OptimisticPosts<TimelineItem>["isOptimistic"],
    send: () => null, retry: () => undefined, cancel: () => undefined,
    outstanding: [], pendingCount: 0, failedCount: 0,
  }), []);
  const noop = () => undefined;
  return <main style={{fontFamily: "system-ui", color: "#e8eef7", background: "#0c121c",
    minHeight: "100vh", boxSizing: "border-box"}}>
    <p data-testid="harness-scope" data-project={project}>{project}</p>
    {error && <p data-testid="harness-error" role="alert">{error}</p>}
    <button type="button" data-testid="harness-switch-project"
      onClick={() => setProject("proj-2")}>Switch project</button>
    <MainBoardView
      tab="board"
      project={project}
      projectTitle="Demo workspace"
      role={role}
      accessEpoch={1}
      accessRevoked={false}
      operatorHash={null}
      agents={AGENTS}
      runs={[] as RunSummary[]}
      studio={{snapshot: null, loading: false, error: ""}}
      boards={[{id: "board_1", title: "Main board"}]}
      board="board_1"
      onSelectBoard={noop}
      posts={posts}
      visible={posts}
      timelineItems={posts}
      timelineRef={timelineRef}
      onTimelineScroll={noop}
      loadingTimeline={false}
      searchDraft=""
      setSearchDraft={noop}
      searchText=""
      onSearchSubmit={noop}
      onClearSearch={noop}
      pageCount={1}
      before={null}
      messageBefore={null}
      onLoadEarlier={noop}
      newItems={false}
      onJumpLatest={noop}
      optimistic={optimistic}
      boardReads={boardReads}
      mentionGuard={mentionGuard}
      draft=""
      setDraft={noop}
      mentions={[]}
      setMentions={noop}
      chooseMention={noop}
      mentionQueryActive={false}
      setMentionQueryActive={noop}
      draftImages={[]}
      setDraftImages={noop}
      draftFiles={[]}
      setDraftFiles={noop}
      draftClips={[]}
      setDraftClips={noop}
      attachments={attachments}
      onSend={event => event.preventDefault()}
      renderName={id => id}
      openAgent={noop}
      onOpenRun={noop}
      onOpenStudio={noop}
      delivery={null}
      markingRead={false}
      onRefreshDelivery={noop}
      onMarkDisplayedRead={noop}
      thread={null}
      onOpenThread={noop}
      onCloseThread={noop}
      onRetryDeadLetter={noop}
      onRefreshSnapshot={noop}
      setError={setError}
      refreshVersion={0}
    />
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
