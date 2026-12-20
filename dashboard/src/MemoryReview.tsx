import {Decisions} from "./Decisions";
import React, {useEffect, useMemo, useRef, useState} from "react";
import {api} from "./api";
import {SimpleLineDiff} from "./RichText";
import {
  MEMORY_PERSPECTIVES, localInputToUtc, memoryEmptyCopy, perspectiveCountLabel,
  perspectiveCounts, perspectiveCountText, utcToLocalInput, type PerspectiveId,
} from "./memory-review-model";
import {
  STEWARD_THRESHOLDS, asMemoryStewardPayload, stewardThresholdLabel,
  type MemoryStewardPayload,
} from "./memory-steward-model";
import {MemoryCardAdvice, parseLabelsInput, type MemoryAdviceMemory} from "./MemoryCardAdvice";
import {MemoryRetentionPanel} from "./MemoryRetentionPanel";
import {ConflictSuggestions} from "./ConflictSuggestions";
import "./memory-review.css";

type Evidence = {kind: string; id: string; revision?: number};
type Memory = {
  id: string; title: string; content: {media_type?: string; text?: string}; revision: number;
  status: string; effective_status: string; memory_version_id: string;
  evidence_refs: Evidence[]; expires_at?: string | null;
  validity?: {valid_from?: string | null; valid_until?: string | null; repository_id?: string | null;
    branch?: string | null; observed_commit?: string | null};
  labels?: string[];
};
type Proposal = Memory & {memory_id: string; base_revision: number; review_reason?: string};
type Dispute = {id: string; status: string; revision: number; reason: string;
  left_memory_id: string; right_memory_id: string; resolution?: string; review_reason?: string;
  evidence_unavailable?: boolean};
type Queue = {memories: Memory[]; proposals: Proposal[]; disputes: Dispute[]};
type BoardItem = {id: string; revision: number; content: {text?: string}};

const STATUSES = ["all", "proposed", "verified", "disputed", "expired", "not_yet_valid", "rejected", "superseded"];
const REVIEWABLE = ["proposed", "verified"];
const PROPOSEABLE = ["proposed", "verified", "expired", "not_yet_valid"];

function statusLabel(status: string): string {
  return status.replaceAll("_", " ");
}

function successCopy(path: string, body: unknown): string {
  const decision = body && typeof body === "object"
    ? (body as {decision?: string}).decision : undefined;
  if (path === "memory-disputes") return "Contradiction reported. Canonical state refreshed.";
  if (path.endsWith(":review")) {
    if (path.startsWith("memories/")) {
      return decision === "verify" ? "Memory verified. Canonical state refreshed."
        : "Memory rejected. Canonical state refreshed.";
    }
    if (path.startsWith("memory-proposals/")) {
      return decision === "approve" ? "Version proposal approved. Canonical state refreshed."
        : "Version proposal rejected. Canonical state refreshed.";
    }
    return "Contradiction review recorded. Canonical state refreshed.";
  }
  if (path.endsWith("/versions")) {
    return "Version proposal submitted. Current content stays active until a human approves it.";
  }
  return "Memory review updated. Canonical state refreshed.";
}

export function MemoryReview({project, admin = false, role = "", refreshVersion = 0}: {
  admin?: boolean; project: string; refreshVersion?: number; role?: string;
}) {
  const canAdmin = role ? role === "admin" : admin;
  const canSteward = role === "admin" || role === "human";
  const visiblePerspectives = canSteward
    ? MEMORY_PERSPECTIVES
    : MEMORY_PERSPECTIVES.filter(item => item.id !== "duplicates");
  const [queue, setQueue] = useState<Queue>({memories: [], proposals: [], disputes: []});
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [evidence, setEvidence] = useState<BoardItem[]>([]);
  const [boards, setBoards] = useState<{id: string; title: string}[]>([]);
  const [evidenceBoard, setEvidenceBoard] = useState("");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const reasonFor = (key: string) => reasons[key] ?? "";
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [versions, setVersions] = useState<Record<string, Memory[]>>({});
  const [historyFor, setHistoryFor] = useState("");
  const [historyLoadingId, setHistoryLoadingId] = useState("");
  const [filter, setFilter] = useState("all");
  const [memoryQuery, setMemoryQuery] = useState("");
  const [tab, setTab] = useState<PerspectiveId>("memories");
  const [steward, setSteward] = useState<MemoryStewardPayload | null>(null);
  const [stewardLoading, setStewardLoading] = useState(false);
  const [stewardError, setStewardError] = useState("");
  const [stewardThreshold, setStewardThreshold] = useState(0.5);
  const stewardSeq = useRef(0);
  const [editing, setEditing] = useState<Memory | null>(null);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [expires, setExpires] = useState("");
  const [validFrom, setValidFrom] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [labels, setLabels] = useState("");
  const [source, setSource] = useState("");
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const [disputeReason, setDisputeReason] = useState("");
  const [disputeSource, setDisputeSource] = useState("");

  async function refresh() {
    const data = await api<Queue>(`memories/review-queue?project_id=${encodeURIComponent(project)}`);
    setQueue(data);
    setLoaded(true);
    setLoading(false);
    if (canSteward && tab === "duplicates") void loadSteward();
  }

  async function loadSteward(signal?: AbortSignal) {
    if (!canSteward) return;
    const generation = ++stewardSeq.current;
    setStewardLoading(true);
    setStewardError("");
    try {
      const raw = await api<unknown>(
        `projects/${encodeURIComponent(project)}/memory-steward:suggestions?threshold=${stewardThreshold}&limit=20`,
        "GET", undefined, undefined, undefined, {signal});
      if (signal?.aborted || generation !== stewardSeq.current) return;
      const parsed = asMemoryStewardPayload(raw);
      if (!parsed) {
        setSteward(null);
        setStewardError("The steward response was not understood.");
      } else {
        setSteward(parsed);
      }
    } catch (e) {
      if (signal?.aborted || generation !== stewardSeq.current) return;
      setSteward(null);
      setStewardError(String(e));
    } finally {
      if (generation === stewardSeq.current) setStewardLoading(false);
    }
  }

  useEffect(() => {
    setSteward(null);
    setStewardError("");
    setStewardLoading(false);
  }, [project, canSteward]);

  useEffect(() => {
    if (!canSteward || tab !== "duplicates") {
      setStewardLoading(false);
      return;
    }
    const controller = new AbortController();
    void loadSteward(controller.signal);
    return () => {
      controller.abort();
      stewardSeq.current += 1;
    };
    // Load only on explicit perspective selection, threshold change, parent refresh or permission.
  }, [project, tab, stewardThreshold, refreshVersion, canSteward]);
  useEffect(() => {
    let disposed = false;
    async function load() {
      try {
        const [data, boardList] = await Promise.all([
          api<Queue>(`memories/review-queue?project_id=${encodeURIComponent(project)}`),
          api<{id: string; title: string}[]>(`boards?project_id=${encodeURIComponent(project)}`),
        ]);
        const selected = boardList.find(item => item.id === evidenceBoard)
          ?? boardList.find(item => item.title === "Main board") ?? boardList[0];
        const posts = selected ? await api<{items: BoardItem[]}>(`boards/${selected.id}/posts`) : {items: []};
        if (!disposed) {
          setQueue(data); setEvidence(posts.items); setBoards(boardList); setEvidenceBoard(selected?.id ?? "");
          setError(""); setLoaded(true); setLoading(false);
          setEditing(previous => previous && data.memories.some(item =>
            item.id === previous.id && item.revision === previous.revision) ? previous : null);
        }
      } catch (e) {
        if (!disposed) {
          setError(String(e)); setQueue({memories: [], proposals: [], disputes: []});
          setEvidence([]); setVersions({}); setHistoryFor(""); setEditing(null);
          setLoaded(false); setLoading(false);
        }
      }
    }
    void load();
    // Refresh is driven by parent SSE invalidation (refreshVersion); keep a slow
    // visibility-gated fallback so hidden tabs never poll unnecessarily.
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 15000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [project, evidenceBoard, refreshVersion]);

  async function change(path: string, body: unknown, requiresReason = false, key = "") {
    if (requiresReason && !reasonFor(key).trim()) { setError("Enter a review reason before deciding."); return; }
    setBusy(true);
    try {
      await api(path, "POST", body);
      await refresh();
      setVersions({}); setHistoryFor(""); setEditing(null); setError("");
      setNotice(successCopy(path, body));
    } catch (e) {
      setNotice("");
      setError(`${String(e)}. Refresh before retrying if this record changed.`);
    } finally { setBusy(false); }
  }
  function evidenceList(refs: Evidence[] | undefined) {
    const list = refs ?? [];
    return <ul className="mr-evidence" aria-label="Evidence references">{list.map((ref, index) =>
      <li key={index}><span className="mr-ev-kind">{ref.kind}</span> · <span>{ref.id}</span> · revision {ref.revision ?? "current"}</li>)}</ul>;
  }
  function sourceOptions() {
    return <><option value="">Select an authorized board source</option>{evidence.map(post =>
      <option value={post.id} key={post.id}>{(post.content.text ?? post.id).slice(0, 90)}</option>)}</>;
  }
  function changeFilter(value: string) {
    setFilter(value);
    if (value === "all") setMemoryQuery("");
    setHistoryFor("");
  }
  function clearMemoryQuery() {
    setMemoryQuery("");
    setHistoryFor("");
  }
  function openMemory(memoryId: string) {
    setFilter("all");
    setMemoryQuery(memoryId);
    setHistoryFor("");
    setEditing(null);
    setTab("memories");
  }
  function openVersionForm(memory: MemoryAdviceMemory) {
    setEditing(memory as Memory);
    setTitle(memory.title); setText(memory.content?.text ?? "");
    setExpires(utcToLocalInput(memory.expires_at));
    setValidFrom(utcToLocalInput(memory.validity?.valid_from));
    setValidUntil(utcToLocalInput(memory.validity?.valid_until));
    setLabels((memory.labels ?? []).join(", "));
    setSource(""); setHistoryFor("");
    setTab("memories");
  }
  async function openHistory(memory: Memory) {
    setTab("history");
    setHistoryFor(memory.id);
    if (versions[memory.id]) return;
    setHistoryLoadingId(memory.id);
    try {
      const data = await api<Memory[]>(`memories/${memory.id}/versions`);
      setVersions(current => ({...current, [memory.id]: data}));
    } catch (e) { setError(String(e)); }
    finally { setHistoryLoadingId(current => current === memory.id ? "" : current); }
  }
  function closeHistory() { setHistoryFor(""); }
  function labelLine(memory: Memory) {
    return memory.labels?.length
      ? "Labels: " + memory.labels.join(", ") : "No labels yet";
  }
  function chip(status: string) {
    return <span className={`mr-chip mr-chip-${status}`}><span className="mr-chip-mark" aria-hidden="true"/>{statusLabel(status)}</span>;
  }

  const counts = useMemo(() => perspectiveCounts({
    loaded: loaded && !loading,
    memories: queue.memories,
    proposals: queue.proposals,
    disputes: queue.disputes,
    versionsByMemory: versions,
    duplicates: steward ? (steward.enabled ? steward.clusters!.length : null) : null,
  }), [loaded, loading, queue.memories, queue.proposals, queue.disputes, versions, steward]);
  const memoryQueryText = memoryQuery.trim().toLowerCase();
  const visible = queue.memories.filter(memory =>
    (filter === "all" || (memory.effective_status ?? memory.status) === filter)
    && (!memoryQueryText || memory.id.toLowerCase().includes(memoryQueryText)
      || memory.title.toLowerCase().includes(memoryQueryText)));
  const eligible = queue.memories.filter(memory =>
    REVIEWABLE.includes(memory.effective_status ?? memory.status));

  function onTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const index = visiblePerspectives.findIndex(item => item.id === tab);
    let next = index < 0 ? 0 : index;
    if (event.key === "ArrowRight") next = (index + 1) % visiblePerspectives.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + visiblePerspectives.length) % visiblePerspectives.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = visiblePerspectives.length - 1;
    const id = visiblePerspectives[next].id;
    setTab(id);
    document.getElementById(`tab-${id}`)?.focus();
  }

  function emptyBlock(titleText: string, note: string, showClear = false) {
    return <div className="mr-empty-wrap"><p className="mr-empty-title">{titleText}</p>
      <p className="mr-empty-note">{note}</p>
      {showClear && <div className="mr-empty-actions">
        <button className="mr-btn" type="button" onClick={() => changeFilter("all")}>Show all memories</button>
      </div>}
    </div>;
  }

  function memoryCard(memory: Memory) {
    const status = memory.effective_status ?? memory.status ?? "unknown";
    const reason = reasonFor(memory.id);
    const hintId = `memory-reason-hint-${memory.id}`;
    const canReview = REVIEWABLE.includes(status);
    const canPropose = PROPOSEABLE.includes(status);
    const hasReason = reason.trim() !== "";
    return <article className="mr-card" data-testid="memory-card" data-memory-id={memory.id}
      data-status={status}>
      <div className="mr-card-top">
        {chip(status)}
        <h3 className="mr-card-title">{memory.title}</h3>
        <span className="mr-rev-tag" title={memory.memory_version_id}>Version revision {memory.revision}</span>
      </div>
      <div className="mr-card-body">{memory.content?.text ?? ""}</div>
      <p className="mr-validity">Valid from: {memory.validity?.valid_from ?? "now"} · valid until: {memory.validity?.valid_until ?? "unbounded"}
        {" · "}expires: {memory.expires_at ?? "never"}</p>
      {evidenceList(memory.evidence_refs)}
      {canAdmin ? <MemoryCardAdvice project={project} memory={memory} admin={canAdmin}
        onOpenVersion={openVersionForm}
        onChanged={() => void refresh().catch(e => setError(String(e)))}/> :
        <p className="mdt-labels mr-labels-line" data-testid="memory-card-labels">{labelLine(memory)}</p>}
      {status === "expired" && <p className="mr-expiry-note">
        <span className="mr-note-mark" aria-hidden="true">!</span>
        <span>Expired memory: excluded from retrieval now. Stored history is kept.</span></p>}
      {canReview && <div className="mr-review-block">
        <label className="mr-reason-label">Review reason for {memory.title}
          <input className="mr-reason-input" aria-label={`Review reason for ${memory.title}`}
            value={reason} onChange={e => setReasons(current => ({...current, [memory.id]: e.target.value}))}
            aria-describedby={!hasReason ? hintId : undefined} placeholder="Why this decision is justified"/></label>
        {!hasReason && <small id={hintId} className="mr-hint">Enter a reason to enable Verify and Reject.</small>}
      </div>}
      <div className="mr-card-actions">
        {canReview && <>
          <button className="mr-btn mr-btn-go" type="button" disabled={busy || !hasReason}
            aria-describedby={!hasReason ? hintId : undefined}
            onClick={() => void change(`memories/${memory.id}:review`,
              {expected_revision: memory.revision, decision: "verify", reason: reasonFor(memory.id)}, true, memory.id)}>Verify memory</button>
          <button className="mr-btn mr-btn-stop" type="button" disabled={busy || !hasReason}
            aria-describedby={!hasReason ? hintId : undefined}
            onClick={() => void change(`memories/${memory.id}:review`,
              {expected_revision: memory.revision, decision: "reject", reason: reasonFor(memory.id)}, true, memory.id)}>Reject memory</button>
        </>}
        {canAdmin && <Decisions project={project} source={{kind: "memory", id: memory.id, revision: memory.revision}}/>}
        <div className="mr-card-actions-end">
          {canPropose && <button className="mr-btn" type="button" disabled={busy}
            aria-expanded={editing?.id === memory.id} aria-controls={`propose-${memory.id}`}
            onClick={() => openVersionForm(memory)}>Propose new version</button>}
          <button className="mr-btn" type="button" disabled={busy}
            onClick={() => void openHistory(memory)}>View version history</button>
        </div>
      </div>
    </article>;
  }

  function versionForm(memory: Memory) {
    return <form className="mr-panelform" id={`propose-${memory.id}`} aria-label="New memory version"
      onSubmit={event => {
        event.preventDefault();
        const post = evidence.find(item => item.id === source);
        if (!post) { setError("Select authorized evidence for the new version."); return; }
        void change(`memories/${memory.id}/versions`, {
          expected_revision: memory.revision, title, content: {media_type: "text/plain", text},
          evidence_refs: [{kind: "board_post", id: post.id, revision: post.revision}],
          validity: {...memory.validity, valid_from: localInputToUtc(validFrom), valid_until: localInputToUtc(validUntil)},
          expires_at: localInputToUtc(expires),
          labels: parseLabelsInput(labels),
        }, false);
      }}>
      <div className="mr-pf-head">
        <div><h2>Propose a new version</h2>
          <p className="mr-pf-note">Current content stays active until a human approves this proposal.</p></div>
      </div>
      <p className="mr-pf-context">Proposal for {memory.title} · base revision {memory.revision}</p>
      <div className="mr-pf-grid">
        <label className="mr-field"><span>Version title</span>
          <input className="mr-ctl" aria-label="Version title" required value={title}
            onChange={e => setTitle(e.target.value)}/></label>
        <label className="mr-field"><span>Version labels</span>
          <input className="mr-ctl" aria-label="Version labels" placeholder="comma-separated operator labels"
            value={labels} onChange={e => setLabels(e.target.value)}/></label>
        <label className="mr-field mr-field-wide"><span>Version content</span>
          <textarea className="mr-ctl" aria-label="Version content" required rows={3} value={text}
            onChange={e => setText(e.target.value)}/></label>
        <label className="mr-field mr-field-wide"><span>Version evidence</span>
          <select className="mr-ctl" aria-label="Version evidence" required value={source}
            onChange={e => setSource(e.target.value)}>{sourceOptions()}</select></label>
        <label className="mr-field"><span>Valid from</span>
          <input className="mr-ctl" type="datetime-local" aria-label="Valid from" value={validFrom}
            onChange={e => setValidFrom(e.target.value)}/></label>
        <label className="mr-field"><span>Valid until</span>
          <input className="mr-ctl" type="datetime-local" aria-label="Valid until" value={validUntil}
            onChange={e => setValidUntil(e.target.value)}/></label>
        <label className="mr-field"><span>Expires at</span>
          <input className="mr-ctl" type="datetime-local" aria-label="Expires at" value={expires}
            onChange={e => setExpires(e.target.value)}/></label>
      </div>
      {validFrom && <small data-testid="valid-from-utc" className="mr-hint">
        Stored as {localInputToUtc(validFrom) ?? "invalid date"}</small>}
      <div className="mr-pf-actions">
        <button className="mr-btn mr-btn-primary" type="submit" disabled={busy}>Submit version proposal</button>
        <button className="mr-btn" type="button" disabled={busy}
          onClick={() => setEditing(null)}>Cancel version proposal</button>
        <span className="mr-pf-hint">Evidence must be an authorized board post. Approval never widens the original scope.</span>
      </div>
    </form>;
  }

  function memoriesPane() {
    const scoped = visible;
    return <>
      <div className="mr-mode-head">
        <div className="mr-mode-title"><h2>Memories</h2>
          <p className="mr-mode-note">Each card is one memory at its current revision. Decisions need a review reason; proposals and reports are untrusted evidence.</p></div>
        <div className="mr-mode-tools">
          <label className="mr-inline-field"><span>Memory status</span>
            <select className="mr-ctl" aria-label="Memory status" value={filter}
              onChange={e => changeFilter(e.target.value)}>
              {STATUSES.map(value => <option key={value} value={value}>{statusLabel(value)}</option>)}
            </select></label>
          <label className="mr-inline-field"><span>Memory filter</span>
            <input className="mr-ctl mr-query-input" aria-label="Filter memories"
              placeholder="Memory id or title" value={memoryQuery}
              onChange={e => { setMemoryQuery(e.target.value); setHistoryFor(""); }}/></label>
          <button className="mr-btn" type="button" disabled={busy}
            onClick={() => void refresh().catch(e => setError(String(e)))}>Refresh memories</button>
        </div>
      </div>
      <div className="mr-result-line">
        <span className="mr-match-count" aria-live="polite">Showing {scoped.length} of {queue.memories.length} {queue.memories.length === 1 ? "memory" : "memories"}</span>
        {filter !== "all" && <>
          <span className="mr-scope-pill">Status: {statusLabel(filter)}</span>
          <button className="mr-btn mr-btn-sm" type="button" onClick={() => changeFilter("all")}>Show all memories</button>
        </>}
        {memoryQuery && <>
          <span className="mr-scope-pill">Memory: {memoryQuery}</span>
          <button className="mr-btn mr-btn-sm" type="button" onClick={clearMemoryQuery}>Clear memory filter</button>
        </>}
      </div>
      {queue.memories.length === 0
        ? emptyBlock(memoryEmptyCopy("all", 0), "A memory appears here once a board post is recorded as an evidence-backed fact. Nothing is prefilled.")
        : scoped.length === 0
          ? emptyBlock(memoryQuery ? "No memories match this filter." : memoryEmptyCopy(filter, queue.memories.length),
            memoryQuery
              ? `No memory id or title matches "${memoryQuery}". The loaded memories are unchanged.`
              : `Nothing is recorded with the status "${statusLabel(filter)}". The loaded memories are unchanged.`, true)
          : <div className="mr-mem-list">{scoped.map(memory => <React.Fragment key={memory.id}>
            {memoryCard(memory)}
            {editing?.id === memory.id && versionForm(memory)}
          </React.Fragment>)}</div>}
    </>;
  }

  function proposalsPane() {
    const open = queue.proposals.filter(proposal => proposal.status === "proposed");
    const scopedIds = visible.map(memory => memory.id);
    const scoped = open.filter(proposal => scopedIds.includes(proposal.memory_id));
    return <>
      <div className="mr-mode-head">
        <div className="mr-mode-title"><h2>Proposal comparison</h2>
          <p className="mr-mode-note">Proposals are untrusted evidence. Compare the proposed content with the active content; Approve version and Reject version stay in the Review panel so the decision keeps its reason.</p></div>
        <div className="mr-mode-tools"><span className="mr-tag">{counts.proposals == null ? "count unknown" : `${counts.proposals} open`}</span></div>
      </div>
      {open.length === 0
        ? (queue.proposals.length === 0
          ? emptyBlock("No proposals yet.", "A submitted proposal appears here until a human approves or rejects it. The current content stays active meanwhile.")
          : emptyBlock("No open proposals.", "Resolved proposals are closed. Approved versions appear in History; rejected proposals change nothing."))
        : scoped.length === 0
          ? emptyBlock("No version proposals in this scope.",
            `The memory filter is set to "${statusLabel(filter)}".`, true)
          : scoped.map(proposal => {
            const current = queue.memories.find(memory => memory.id === proposal.memory_id);
            const stale = !current || current.revision !== proposal.base_revision;
            return <article className="mr-compare" key={proposal.id}
              data-testid="memory-proposal-compare" data-proposal-id={proposal.id}>
              <div className="mr-compare-head">
                <h3>{proposal.title} · {proposal.status}{stale ? " · stale" : ""}</h3>
                <span className="mr-rev-tag">Base revision {proposal.base_revision} · current revision {current ? current.revision : "unknown"}</span>
              </div>
              <div className="mr-compare-grid">
                <div className="mr-compare-col">
                  <p className="mr-col-label">Current content · revision {current ? current.revision : "unknown"} · {current ? statusLabel(current.effective_status ?? current.status) : "unknown"}</p>
                  <p className="mr-col-body">{current ? current.content?.text ?? "" : "The target memory is not loaded."}</p>
                  <p className="mr-labels-line">{current ? labelLine(current) : "No labels yet"}</p>
                </div>
                <div className="mr-compare-col mr-compare-col-proposed">
                  <p className="mr-col-label">Proposed content · base revision {proposal.base_revision}</p>
                  <p className="mr-labels-line">{proposal.labels?.length
                    ? `Proposed labels: ${proposal.labels.join(", ")}` : "Proposed labels: none"}</p>
                  <p className="mr-col-body">{proposal.content?.text ?? ""}</p>
                </div>
              </div>
              <details className="mr-diff-details" open>
                <summary>Line diff against the active content</summary>
                <SimpleLineDiff before={current?.content?.text ?? ""} after={proposal.content?.text ?? ""}/>
              </details>
              {evidenceList(proposal.evidence_refs)}
              {stale && <p className="mr-stale-note"><span className="mr-note-mark" aria-hidden="true">!</span>
                This proposal targets revision {proposal.base_revision}; the memory is at revision {current ? current.revision : "unknown"}. Approve version stays disabled until a new proposal targets the current revision.</p>}
              <p className="mr-compare-note">Decision controls are in the Review panel: Approve version and Reject version need a review reason and are blocked while a proposal is stale.</p>
            </article>;
          })}
    </>;
  }

  function pairSide(memory: Memory | undefined, side: "left" | "right") {
    const label = side === "left" ? "Left memory" : "Right memory";
    if (!memory) {
      return <div className={`mr-pair-side mr-pair-${side}`}>
        <p className="mr-pair-label"><span className="mr-pair-side-label">{label}</span></p>
        <p className="mr-pair-body">This memory is not loaded in the current queue.</p>
      </div>;
    }
    const status = memory.effective_status ?? memory.status;
    return <div className={`mr-pair-side mr-pair-${side}`}>
      <div className="mr-pair-label"><span className="mr-pair-side-label">{label}</span>{chip(status)}</div>
      <h4>{memory.title}</h4>
      <p className="mr-pair-body">{memory.content?.text ?? ""}</p>
      <p className="mr-pair-facts">revision {memory.revision} · expires: {memory.expires_at ?? "never"}</p>
    </div>;
  }

  function contradictionsPane() {
    const open = queue.disputes.filter(dispute => dispute.status === "reported" || dispute.status === "confirmed");
    const scopedIds = visible.map(memory => memory.id);
    const scoped = open.filter(dispute => scopedIds.includes(dispute.left_memory_id) && scopedIds.includes(dispute.right_memory_id));
    const resolved = queue.disputes.filter(dispute =>
      dispute.status !== "reported" && dispute.status !== "confirmed"
      && scopedIds.includes(dispute.left_memory_id) && scopedIds.includes(dispute.right_memory_id));
    const memoryById = (id: string) => queue.memories.find(memory => memory.id === id);
    return <>
      <div className="mr-mode-head">
        <div className="mr-mode-title"><h2>Contradiction pairs</h2>
          <p className="mr-mode-note">Two memories with conflicting claims. Reporting alone does not revoke either fact; Contradiction reviews and Report a contradiction stay in the Review panel.</p></div>
        <div className="mr-mode-tools"><span className="mr-tag">{counts.contradictions == null ? "count unknown" : `${counts.contradictions} open`}</span></div>
      </div>
      {queue.disputes.length === 0
        ? emptyBlock("No contradiction reports.", "When two memories conflict, report the pair with authorized board evidence. A human confirms or dismisses the review.")
        : scoped.length === 0 && resolved.length === 0
          ? emptyBlock("No contradiction reports in this scope.",
            `The memory filter is set to "${statusLabel(filter)}".`, true)
          : <>
            {scoped.map(dispute => {
              const a = memoryById(dispute.left_memory_id);
              const b = memoryById(dispute.right_memory_id);
              return <article className="mr-dispute-block" key={dispute.id}
                data-testid="memory-dispute-pair" data-dispute-id={dispute.id}>
                <div className="mr-dispute-head">
                  <h3>{a?.title ?? "Unknown memory"} &lt;-&gt; {b?.title ?? "Unknown memory"} · {dispute.status}</h3>
                  {dispute.evidence_unavailable && <span className="mr-chip mr-chip-disputed">
                    <span className="mr-chip-mark" aria-hidden="true"/>evidence unavailable</span>}
                </div>
                <p className="mr-mode-note">{dispute.reason}</p>
                <div className="mr-pair">{pairSide(a, "left")}
                  <div className="mr-pair-vs" aria-hidden="true">&lt;-&gt;</div>
                  {pairSide(b, "right")}</div>
                <p className="mr-dispute-note">{dispute.evidence_unavailable
                  ? "Evidence for this report is unavailable. Confirm contradiction and Keep decisions stay disabled; Dismiss contradiction remains available in the Review panel."
                  : "Decision controls and the review reason are in the Review panel under Contradiction reviews."}</p>
              </article>;
            })}
            {resolved.map(dispute => {
              const a = memoryById(dispute.left_memory_id);
              const b = memoryById(dispute.right_memory_id);
              return <article className="mr-dispute-block" key={dispute.id}
                data-testid="memory-dispute-pair" data-dispute-id={dispute.id}>
                <div className="mr-dispute-head">
                  <h3>{a?.title ?? "Unknown memory"} &lt;-&gt; {b?.title ?? "Unknown memory"} · {dispute.status}</h3>
                  <span className="mr-tag">resolved</span>
                </div>
                <p className="mr-mode-note">{dispute.reason}</p>
              </article>;
            })}
          </>}
    </>;
  }

  function historyPane() {
    const focused = historyFor ? queue.memories.find(memory => memory.id === historyFor) : undefined;
    if (focused) {
      const list = versions[focused.id];
      const sorted = list ? [...list].sort((a, b) => a.revision - b.revision) : [];
      return <div className="mr-history-detail" role="region" aria-label="Memory version history">
        <div className="mr-hd-head">
          <div><p className="mr-hd-eyebrow">Memory</p><h2>Version history</h2>
            <p className="mr-hd-sub">{focused.title} · current revision {focused.revision} · {statusLabel(focused.effective_status ?? focused.status)}</p></div>
          <button className="mr-btn" type="button" onClick={closeHistory}>Close history</button>
        </div>
        {historyLoadingId === focused.id
          ? <p className="mr-empty-note">Loading revisions...</p>
          : !list
            ? <p className="mr-empty-note">Revisions are not loaded yet.</p>
            : sorted.length === 0
              ? emptyBlock("No versions are recorded for this memory yet.",
                "Versions appear here after a proposal is approved or a revision is stored.")
              : sorted.map((version, index) => {
                const previous = index > 0 ? sorted[index - 1] : null;
                const status = version.effective_status ?? version.status ?? "unknown";
                return <article className="mr-ver-card" key={version.memory_version_id ?? `${focused.id}-${version.revision}`}>
                  <div className="mr-ver-head">
                    <h3>{version.title} · {statusLabel(status)}</h3>
                    <span className="mr-rev-tag" title={version.memory_version_id}>revision {version.revision}</span>
                    {version.revision === focused.revision && <span className="mr-cur-tag">current</span>}
                  </div>
                  <p className="mr-labels-line" data-testid="memory-history-labels">
                    {version.labels?.length ? "Labels: " + version.labels.join(", ") : "Labels: none"}</p>
                  <div className="mr-ver-body">{version.content?.text ?? ""}</div>
                  {evidenceList(version.evidence_refs)}
                  {previous && <details className="mr-diff-details" open>
                    <summary>Diff against previous version</summary>
                    <SimpleLineDiff before={previous.content?.text ?? ""} after={version.content?.text ?? ""}/>
                  </details>}
                </article>;
              })}
      </div>;
    }
    return <>
      <div className="mr-mode-head">
        <div className="mr-mode-title"><h2>Revisions by memory</h2>
          <p className="mr-mode-note">Choose a memory to inspect its revisions, labels and line diffs. Each memory card opens the same revision view from the Memories perspective.</p></div>
        <div className="mr-mode-tools"><span className="mr-tag">
          {counts.history == null ? "revision count unknown"
            : `${counts.history} ${counts.history === 1 ? "revision" : "revisions"} loaded`}</span></div>
      </div>
      {queue.memories.length === 0
        ? emptyBlock("No memories have been recorded yet.", "Revisions appear here once a memory exists. Nothing is prefilled.")
        : visible.length === 0
          ? emptyBlock("No revisions in this scope.",
            `The memory filter is set to "${statusLabel(filter)}".`, true)
          : <div className="mr-history-index">{visible.map(memory => {
            const list = versions[memory.id];
            return <div className="mr-hi-row" key={memory.id}>
              <div className="mr-hi-main"><h3>{memory.title}</h3>
                <p className="mr-hi-meta">{list
                  ? `${list.length} ${list.length === 1 ? "revision" : "revisions"} · current revision ${memory.revision}`
                  : `revisions unknown · current revision ${memory.revision}`}</p></div>
              {chip(memory.effective_status ?? memory.status)}
              <button className="mr-btn mr-btn-sm" type="button" disabled={busy}
                onClick={() => void openHistory(memory)}>Open versions</button>
            </div>;
          })}</div>}
    </>;
  }

  function evidencePane() {
    const scoped = visible;
    return <>
      <div className="mr-mode-head">
        <div className="mr-mode-title"><h2>Evidence references</h2>
          <p className="mr-mode-note">Evidence is what a memory points to. A reference does not verify the claim; human review decides the record. Expiry excludes retrieval but keeps the reference in stored history.</p></div>
        <div className="mr-mode-tools"><span className="mr-tag">
          {counts.evidence == null ? "reference count unknown"
            : `${counts.evidence} ${counts.evidence === 1 ? "reference" : "references"}`}</span></div>
      </div>
      {queue.memories.length === 0
        ? emptyBlock("No memories have been recorded yet.", "Evidence references appear here with the memories that cite them. Nothing is prefilled.")
        : scoped.length === 0
          ? emptyBlock("No evidence references in this scope.",
            `The memory filter is set to "${statusLabel(filter)}".`, true)
          : scoped.map(memory => {
            const status = memory.effective_status ?? memory.status;
            const refs = memory.evidence_refs;
            if (!Array.isArray(refs)) {
              return <article className="mr-ev-card" key={memory.id} data-testid="memory-evidence-card">
                <p className="mr-ev-line">Evidence references unknown for this memory.</p>
                <div className="mr-ev-meta">{chip(status)}<span className="mr-ev-supports">Supports: {memory.title}</span></div>
              </article>;
            }
            if (refs.length === 0) {
              return <article className="mr-ev-card" key={memory.id} data-testid="memory-evidence-card">
                <p className="mr-ev-line">No evidence references recorded for this memory.</p>
                <div className="mr-ev-meta">{chip(status)}
                  <span className="mr-ev-supports">Supports: {memory.title}</span>
                  <span className="mr-rev-tag">current revision {memory.revision}</span></div>
                <div className="mr-ev-actions">
                  <button className="mr-btn mr-btn-sm" type="button" onClick={() => setTab("memories")}>Open memory</button>
                  <button className="mr-btn mr-btn-sm" type="button" disabled={busy}
                    onClick={() => void openHistory(memory)}>Open versions</button>
                </div>
              </article>;
            }
            return <React.Fragment key={memory.id}>{refs.map((ref, index) =>
              <article className="mr-ev-card" key={`${memory.id}-${index}`}
                data-testid="memory-evidence-card" data-evidence-for={memory.id}>
                <p className="mr-ev-line"><span className="mr-ev-kind">{ref.kind}</span> · <span className="mr-ev-id">{ref.id}</span>
                  {" · "}revision {ref.revision ?? "current"}</p>
                <div className="mr-ev-meta">{chip(status)}
                  <span className="mr-ev-supports">Supports: {memory.title}</span>
                  <span className="mr-rev-tag">current revision {memory.revision}</span></div>
                <div className="mr-ev-actions">
                  <button className="mr-btn mr-btn-sm" type="button" onClick={() => setTab("memories")}>Open memory</button>
                  <button className="mr-btn mr-btn-sm" type="button" disabled={busy}
                    onClick={() => void openHistory(memory)}>Open versions</button>
                </div>
              </article>)}</React.Fragment>;
          })}
    </>;
  }

  function duplicatesPane() {
    if (!canSteward) return null;
    const clusters = steward?.enabled ? steward.clusters ?? [] : [];
    const countTag = steward == null ? "count unknown"
      : steward.enabled ? `${clusters.length} ${clusters.length === 1 ? "cluster" : "clusters"}`
        : "steward disabled";
    return <div className="mr-steward" data-testid="steward-pane">
      <div className="mr-mode-head">
        <div className="mr-mode-title"><h2>Duplicate candidates</h2>
          <p className="mr-mode-note">Verified memory wordings grouped by exact token overlap at or above the selected threshold. This perspective is advisory only.</p></div>
        <div className="mr-mode-tools"><span className="mr-tag">{countTag}</span></div>
      </div>
      {stewardLoading
        ? <p className="mr-empty-note mr-left mr-steward-state">Loading duplicate suggestions...</p>
        : stewardError
          ? <div className="mr-steward-error" role="alert">
            <p>{stewardError}</p>
            <button className="mr-btn mr-btn-sm" type="button"
              onClick={() => void loadSteward()}>Refresh suggestions</button>
          </div>
          : steward && steward.enabled === false
            ? <p data-testid="steward-disabled" className="muted mr-empty-note mr-left mr-steward-state">
              Memory steward is disabled. Enable the memory_steward policy in the integration configuration.</p>
            : steward && steward.enabled
              ? <>
                <p className="mr-steward-advisory">Advisory only. No memory was changed, merged or verified.</p>
                <div className="mr-steward-controls">
                  <label className="mr-inline-field"><span>Wording overlap threshold</span>
                    <select className="mr-ctl" aria-label="Wording overlap threshold"
                      value={String(stewardThreshold)}
                      onChange={event => setStewardThreshold(Number(event.target.value))}>
                      {STEWARD_THRESHOLDS.map(value =>
                        <option key={value} value={String(value)}>{stewardThresholdLabel(value)}</option>)}
                    </select></label>
                  <button className="mr-btn" type="button" disabled={stewardLoading}
                    onClick={() => void loadSteward()}>Refresh</button>
                </div>
                {clusters.length === 0
                  ? <p className="mr-empty-note mr-left mr-steward-state">
                    No duplicate wording candidates met this threshold. Nothing was changed.</p>
                  : <div className="mr-steward-clusters" data-testid="steward-clusters">
                    {clusters.map((cluster, clusterIndex) => <article className="mr-steward-cluster"
                      data-testid="steward-cluster" key={cluster.memory_ids.join("|") || clusterIndex}>
                      <div className="mr-steward-cluster-head">
                        <h3>Cluster {clusterIndex + 1}</h3>
                        <span className="mr-tag">{cluster.memory_ids.length} memories</span>
                      </div>
                      <ul className="mr-steward-members" aria-label={`Cluster ${clusterIndex + 1} members`}>
                        {cluster.memory_ids.map((memoryId, memberIndex) => <li key={memoryId}
                          className="mr-steward-member" data-memory-id={memoryId}>
                          <div className="mr-steward-member-main">
                            <p className="mr-steward-member-title">{cluster.titles[memberIndex] || "Title unknown"}</p>
                            <p className="mr-steward-member-id">{memoryId}</p>
                          </div>
                          <button className="mr-btn mr-btn-sm" type="button"
                            data-testid="steward-open-memory"
                            onClick={() => openMemory(memoryId)}>Open memory</button>
                        </li>)}
                      </ul>
                      {cluster.shared_tokens.length > 0 && <div className="mr-steward-tokens"
                        aria-label={`Cluster ${clusterIndex + 1} shared tokens`}>
                        <span className="mr-steward-tokens-label">Shared tokens</span>
                        {cluster.shared_tokens.map(token => <span className="mr-steward-token"
                          key={token}>{token}</span>)}
                      </div>}
                    </article>)}
                  </div>}
              </>
              : null}
    </div>;
  }

  function renderPane(id: PerspectiveId) {
    if (!loaded) {
      if (error) {
        return <div className="mr-state-block mr-state-error" role="alert">
          <p className="mr-state-kicker">Load error</p>
          <h2 className="mr-state-title">Memory review could not be loaded.</h2>
          <p className="mr-state-note">The review queue request failed. Refresh before retrying if this record changed.</p>
          <div className="mr-state-actions">
            <button className="mr-btn mr-btn-primary" type="button"
              onClick={() => void refresh().catch(e => setError(String(e)))}>Refresh memories</button>
          </div>
        </div>;
      }
      return <div className="mr-state-block" role="status">
        <p className="mr-state-kicker">Loading</p>
        <h2 className="mr-state-title">Loading memories...</h2>
        <p className="mr-state-note">The review queue is being read from the canonical store. Filters, tabs and decisions unlock when it arrives.</p>
        <div className="mr-loadbar" aria-hidden="true"><span/></div>
      </div>;
    }
    if (id === "memories") return memoriesPane();
    if (id === "proposals") return proposalsPane();
    if (id === "contradictions") return contradictionsPane();
    if (id === "duplicates") return duplicatesPane();
    if (id === "history") return historyPane();
    return evidencePane();
  }

  function proposalCard(proposal: Proposal) {
    const current = queue.memories.find(memory => memory.id === proposal.memory_id);
    const stale = proposal.status === "proposed" && (!current || current.revision !== proposal.base_revision);
    const reason = reasonFor(proposal.id);
    const hintId = `memory-reason-hint-${proposal.id}`;
    const hasReason = reason.trim() !== "";
    return <article className="mr-review-card mr-review-card-proposal" key={proposal.id}
      data-testid="memory-proposal" data-prop={proposal.id}>
      <h3 className="mr-rc-title">{proposal.title} · {proposal.status}{stale ? " · stale" : ""}</h3>
      <p className="mr-rc-meta">Base revision {proposal.base_revision} · current revision {current ? current.revision : "unknown"}</p>
      <p className="mr-labels-line" data-testid="memory-proposal-labels">
        {proposal.labels?.length ? "Proposed labels: " + proposal.labels.join(", ") : "Proposed labels: none"}</p>
      <div className="mr-rc-body">{proposal.content?.text ?? ""}</div>
      {evidenceList(proposal.evidence_refs)}
      {proposal.review_reason && <p className="mr-rc-meta">Review: {proposal.review_reason}</p>}
      {stale && <p className="mr-stale-note"><span className="mr-note-mark" aria-hidden="true">!</span>
        This proposal targets revision {proposal.base_revision}; the memory is at revision {current ? current.revision : "unknown"}. Approve version stays disabled until a new proposal targets the current revision.</p>}
      {proposal.status === "proposed" && <div className="mr-review-block">
        <label className="mr-reason-label">Review reason for proposal {proposal.title}
          <input className="mr-reason-input" aria-label={`Review reason for proposal ${proposal.title}`}
            value={reason} onChange={e => setReasons(currentReasons => ({...currentReasons, [proposal.id]: e.target.value}))}
            aria-describedby={!hasReason ? hintId : undefined} placeholder="Why this decision is justified"/></label>
        {!hasReason && <small id={hintId} className="mr-hint">Enter a reason to enable Approve and Reject.</small>}
        <div className="mr-rc-actions">
          <button className="mr-btn mr-btn-go" type="button" disabled={busy || stale || !hasReason}
            aria-describedby={!hasReason ? hintId : undefined}
            onClick={() => void change(`memory-proposals/${proposal.id}:review`,
              {expected_revision: proposal.revision, decision: "approve", reason: reasonFor(proposal.id)}, true, proposal.id)}>Approve version</button>
          <button className="mr-btn mr-btn-stop" type="button" disabled={busy || !hasReason}
            aria-describedby={!hasReason ? hintId : undefined}
            onClick={() => void change(`memory-proposals/${proposal.id}:review`,
              {expected_revision: proposal.revision, decision: "reject", reason: reasonFor(proposal.id)}, true, proposal.id)}>Reject version</button>
        </div>
      </div>}
    </article>;
  }

  function proposalsSection() {
    const scopedIds = visible.map(memory => memory.id);
    const inScope = queue.proposals.filter(proposal => scopedIds.includes(proposal.memory_id));
    const open = queue.proposals.filter(proposal => proposal.status === "proposed");
    if (inScope.length === 0) {
      return <>
        <p className="mr-empty-note mr-left">No version proposals in this scope.</p>
        {open.length > 0 && <p className="mr-scope-note">{open.length} open {open.length === 1 ? "proposal is" : "proposals are"} outside the current memory scope.{" "}
          <button className="mr-link-btn" type="button" onClick={() => changeFilter("all")}>Show all memories</button></p>}
      </>;
    }
    return <>{inScope.map(proposal => proposalCard(proposal))}
      {open.length > inScope.filter(proposal => proposal.status === "proposed").length && <p className="mr-scope-note">
        {open.length - inScope.filter(proposal => proposal.status === "proposed").length} open {open.length - inScope.filter(proposal => proposal.status === "proposed").length === 1 ? "proposal is" : "proposals are"} outside the current memory scope.{" "}
        <button className="mr-link-btn" type="button" onClick={() => changeFilter("all")}>Show all memories</button></p>}
    </>;
  }

  function disputeCard(dispute: Dispute) {
    const a = queue.memories.find(memory => memory.id === dispute.left_memory_id);
    const b = queue.memories.find(memory => memory.id === dispute.right_memory_id);
    const open = dispute.status === "reported" || dispute.status === "confirmed";
    const unresolved = dispute.status === "reported";
    const blocked = Boolean(dispute.evidence_unavailable);
    const reason = reasonFor(dispute.id);
    const hintId = `memory-reason-hint-${dispute.id}`;
    const hasReason = reason.trim() !== "";
    const decisions = unresolved ? ["confirm", "dismiss", "prefer_left", "prefer_right"] : ["dismiss", "prefer_left", "prefer_right"];
    const decisionLabels: Record<string, string> = {
      confirm: "Confirm contradiction", dismiss: "Dismiss contradiction",
      prefer_left: "Keep left memory", prefer_right: "Keep right memory",
    };
    return <article className={`mr-review-card mr-review-card-dispute${open ? "" : " mr-review-card-resolved"}`}
      key={dispute.id} data-testid="memory-dispute" data-dispute={dispute.id}>
      <h3 className="mr-rc-title">{a?.title ?? "Unknown memory"} &lt;-&gt; {b?.title ?? "Unknown memory"} · {dispute.status}</h3>
      <div className="mr-rc-body">{dispute.reason}</div>
      {dispute.review_reason && <p className="mr-rc-meta">Review: {dispute.review_reason}{dispute.resolution ? ` · ${dispute.resolution}` : ""}</p>}
      {blocked && <p className="mr-warn-note"><span className="mr-note-mark" aria-hidden="true">!</span>
        Evidence for this report is unavailable. Confirm contradiction, Keep left memory and Keep right memory stay disabled; Dismiss contradiction remains available.</p>}
      {open && a && b && <div className="mr-review-block">
        <label className="mr-reason-label">Review reason for this contradiction
          <input className="mr-reason-input" aria-label="Review reason for this contradiction"
            value={reason} onChange={e => setReasons(currentReasons => ({...currentReasons, [dispute.id]: e.target.value}))}
            aria-describedby={!hasReason ? hintId : undefined} placeholder="Why this decision is justified"/></label>
        {!hasReason && <small id={hintId} className="mr-hint">Enter a reason to enable contradiction decisions.</small>}
        <div className="mr-rc-actions">
          {decisions.map(decision => <button key={decision} className={`mr-btn ${decision === "confirm" ? "mr-btn-go" : decision === "dismiss" ? "mr-btn-stop" : ""}`}
            type="button" disabled={busy || !hasReason || (blocked && decision !== "dismiss")}
            aria-describedby={!hasReason ? hintId : undefined}
            onClick={() => void change(`memory-disputes/${dispute.id}:review`,
              {expected_revision: dispute.revision, left_expected_revision: a.revision,
                right_expected_revision: b.revision, decision, reason: reasonFor(dispute.id)}, true, dispute.id)}>
            {decisionLabels[decision]}</button>)}
        </div>
      </div>}
      {open && (!a || !b) && <p className="mr-empty-note mr-left">This report references a memory that is not loaded in the current queue.</p>}
      {!open && <p className="mr-resolved-note">No further decision is open for this report.</p>}
    </article>;
  }

  function disputesSection() {
    const scopedIds = visible.map(memory => memory.id);
    const inScope = queue.disputes.filter(dispute =>
      scopedIds.includes(dispute.left_memory_id) && scopedIds.includes(dispute.right_memory_id));
    if (inScope.length === 0) {
      const openAll = queue.disputes.filter(dispute => dispute.status === "reported" || dispute.status === "confirmed");
      return <>
        <p className="mr-empty-note mr-left">No contradiction reports in this scope.</p>
        {openAll.length > 0 && <p className="mr-scope-note">{openAll.length} open {openAll.length === 1 ? "report references" : "reports reference"} memories outside the current memory scope.{" "}
          <button className="mr-link-btn" type="button" onClick={() => changeFilter("all")}>Show all memories</button></p>}
      </>;
    }
    return <>{inScope.map(dispute => disputeCard(dispute))}</>;
  }

  function reportForm() {
    const eligibleInScope = visible.filter(memory => REVIEWABLE.includes(memory.effective_status ?? memory.status));
    const none = eligibleInScope.length === 0;
    return <>
      <h2 id="mr-report-title">Report a contradiction</h2>
      <p className="mr-pf-note">Reporting alone does not revoke either fact. A human confirms quarantine.</p>
      {queue.memories.length === 0
        ? <p className="mr-empty-note mr-left">No memories have been recorded yet. Reporting needs two recorded memories.</p>
        : none
          ? <p className="mr-empty-note mr-left">No eligible memories in this scope. Clear the memory filter to report a contradiction.</p>
          : eligibleInScope.length < 2
            ? <p className="mr-scope-note">Two distinct eligible memories are needed to report a contradiction.</p>
            : null}
      <form className="mr-report-form" aria-label="Report a contradiction" noValidate
        onSubmit={event => {
          event.preventDefault();
          const a = queue.memories.find(memory => memory.id === left);
          const b = queue.memories.find(memory => memory.id === right);
          const post = evidence.find(item => item.id === disputeSource);
          if (!a || !b || !post || a.id === b.id) { setError("Choose two distinct memories and evidence."); return; }
          void change("memory-disputes", {project_id: project, left_memory_id: a.id, right_memory_id: b.id,
            left_revision: a.revision, right_revision: b.revision, reason: disputeReason,
            evidence_refs: [{kind: "board_post", id: post.id, revision: post.revision}]}, false);
        }}>
        <div className="mr-rf-grid">
          <label className="mr-field"><span>Left memory</span>
            <select className="mr-ctl" aria-label="Left memory" required value={left} disabled={none}
              onChange={e => setLeft(e.target.value)}>
              <option value="">Choose a memory</option>
              {eligibleInScope.map(memory => <option key={memory.id} value={memory.id}>{memory.title}</option>)}
            </select></label>
          <label className="mr-field"><span>Right memory</span>
            <select className="mr-ctl" aria-label="Right memory" required value={right} disabled={none}
              onChange={e => setRight(e.target.value)}>
              <option value="">Choose a memory</option>
              {eligibleInScope.map(memory => <option key={memory.id} value={memory.id}>{memory.title}</option>)}
            </select></label>
          <label className="mr-field mr-field-wide"><span>Contradiction reason</span>
            <textarea className="mr-ctl" aria-label="Contradiction reason" required rows={2} disabled={none}
              value={disputeReason} placeholder="What do these memories disagree about?"
              onChange={e => setDisputeReason(e.target.value)}/></label>
          <label className="mr-field mr-field-wide"><span>Contradiction evidence</span>
            <select className="mr-ctl" aria-label="Contradiction evidence" required value={disputeSource}
              disabled={none} onChange={e => setDisputeSource(e.target.value)}>
              {sourceOptions()}
            </select></label>
        </div>
        <div className="mr-rf-actions">
          <button className="mr-btn mr-btn-primary" type="submit" disabled={busy || none}>Report contradiction</button>
          <span className="mr-pf-hint">A report is evidence for review, not a revocation.</span>
        </div>
      </form>
    </>;
  }

  function reviewPanel() {
    const scoped = visible;
    const mix = new Map<string, number>();
    for (const memory of queue.memories) {
      const status = memory.effective_status ?? memory.status;
      mix.set(status, (mix.get(status) ?? 0) + 1);
    }
    return <aside className="mr-reviewpanel" role="complementary" aria-label="Persistent review panel">
      <div className="mr-rp-head">
        <p className="mr-eyebrow"><span className="mr-eyebrow-mark" aria-hidden="true"/>Persistent</p>
        <h2 className="mr-rp-title">Review panel</h2>
        <p className="mr-rp-note">The filter and every human decision stay here while the perspective changes.</p>
      </div>
      <section className="mr-rp-section" aria-labelledby="mr-filter-title">
        <div className="mr-rp-sec-head">
          <h2 id="mr-filter-title">Memory scope</h2>
          {loaded && filter !== "all" && <button className="mr-link-btn" type="button"
            onClick={() => changeFilter("all")}>Show all</button>}
        </div>
        {!loaded
          ? <><p className="mr-empty-note mr-left">{error ? "Scope unknown after the load error." : "Scope unknown until the queue loads."}</p>
            <p className="mr-rp-foot">The memory filter applies to every perspective and to this panel.</p></>
          : <>
            <p className="mr-scope-line"><b>{scoped.length} of {queue.memories.length}</b> memories in scope · status <b>{statusLabel(filter)}</b></p>
            <div className="mr-mix" role="group" aria-label="Derived status counts. Choosing one sets the memory filter.">
              {STATUSES.filter(status => status !== "all").map(status =>
                <button className="mr-mix-row" type="button" key={status} data-status={status}
                  aria-pressed={filter === status} onClick={() => changeFilter(status)}
                  title={`Set the memory filter to ${statusLabel(status)}`}>
                  <span className={`mr-chip-mark mr-mark-${status}`} aria-hidden="true"/>
                  <span className="mr-mix-name">{statusLabel(status)}</span>
                  <span className="mr-mix-count">{mix.get(status) ?? 0}</span>
                </button>)}
            </div>
            <p className="mr-rp-foot">Counts derive from the {queue.memories.length} loaded memories. The filter scopes every perspective and this panel.</p>
          </>}
      </section>
      {!loaded
        ? <div className="mr-rp-section"><p className="mr-empty-note mr-left">
          {error ? "No review data loaded. Refresh memories to retry." : "No review data loaded yet. Loading memories..."}</p></div>
        : <>
          <section className="mr-rp-section" aria-labelledby="mr-proposals-title">
            <div className="mr-rp-sec-head">
              <h2 id="mr-proposals-title">Version proposals</h2>
              <span className="mr-rp-count">{counts.proposals == null ? "count unknown" : `${counts.proposals} open`}</span>
            </div>
            {queue.proposals.length === 0
              ? <p className="mr-empty-note mr-left">No proposals yet. A submitted proposal appears here until a human approves or rejects it. The current content stays active meanwhile.</p>
              : proposalsSection()}
          </section>
          <section className="mr-rp-section" aria-labelledby="mr-disputes-title">
            <div className="mr-rp-sec-head">
              <h2 id="mr-disputes-title">Contradiction reviews</h2>
              <span className="mr-rp-count">{counts.contradictions == null ? "count unknown" : `${counts.contradictions} open`}</span>
            </div>
            {queue.disputes.length === 0
              ? <p className="mr-empty-note mr-left">No contradiction reports. When two memories conflict, report the pair with authorized board evidence. A human confirms or dismisses the review.</p>
              : disputesSection()}
          </section>
          <section className="mr-rp-section" aria-labelledby="mr-report-title">
            {reportForm()}
          </section>
        </>}
    </aside>;
  }

  return <section className="memory-workspace mr-workspace" aria-label="Memory review">
    <header className="mr-head">
      <p className="mr-crumb">System <span className="mr-crumb-sep" aria-hidden="true">/</span> <b>Memory review</b></p>
      <div className="mr-title-row">
        <div className="mr-title-block">
          <p className="mr-eyebrow"><span className="mr-eyebrow-mark" aria-hidden="true"/>EVIDENCE-BACKED MEMORY</p>
          <h1>Review facts, not assumptions.</h1>
        </div>
        <span className="mr-count-badge" aria-label={loaded
          ? `${queue.memories.length} ${queue.memories.length === 1 ? "memory" : "memories"} loaded`
          : "Memory count unknown while the queue is unavailable"}>
          {loaded ? `${queue.memories.length} ${queue.memories.length === 1 ? "memory" : "memories"}` : "count unknown"}</span>
      </div>
      <p className="mr-view-note">Proposals and reports are untrusted evidence. Human approval never widens the original scope.
        Expiry excludes retrieval immediately; it does not erase stored history.</p>
    </header>
    {error && <div className="error mr-alert" role="alert">{error}</div>}
    {notice && <div className="mr-notice" role="status" aria-live="polite">
      <span className="mr-notice-text">{notice}</span>
      <button className="mr-notice-dismiss" type="button" onClick={() => setNotice("")}>Dismiss</button>
    </div>}
    <div className="mr-grid">
      <main className="mr-stage">
        <section className="mr-perspectives" id="perspectives" aria-label="Memory review perspectives">
          <div className="mr-tabbar">
            <div className="mr-tabs" role="tablist" aria-label="Memory review perspectives" onKeyDown={onTabKeyDown}>
              {visiblePerspectives.map(item => {
                const selected = tab === item.id;
                return <button key={item.id} className="mr-tab" role="tab" type="button"
                  id={`tab-${item.id}`} data-tab={item.id} aria-selected={selected}
                  aria-controls={`pane-${item.id}`} tabIndex={selected ? 0 : -1}
                  title={item.title ?? item.hint}
                  aria-label={item.ariaLabel} onClick={() => setTab(item.id)}>
                  <span className="mr-tab-name">{item.name}</span>
                  <span className="mr-tab-count" aria-hidden="true"
                    title={perspectiveCountLabel(item.name, counts[item.id])}>{perspectiveCountText(counts[item.id])}</span>
                </button>;
              })}
            </div>
            <span className="mr-tabbar-note">Counts derive from loaded records</span>
          </div>
          <div className="mr-panes">
            {visiblePerspectives.map(item =>
              <section key={item.id} className="mr-tabpane" role="tabpanel"
                id={`pane-${item.id}`} aria-labelledby={`tab-${item.id}`} hidden={tab !== item.id}>
                {renderPane(item.id)}
              </section>)}
          </div>
        </section>
      </main>
      {reviewPanel()}
    </div>
    {canAdmin && <div className="mr-admin" data-testid="memory-admin-tools">
      <MemoryRetentionPanel project={project} memories={queue.memories} onOpenVersion={openVersionForm}/>
      <ConflictSuggestions project={project} memories={queue.memories}
        onPrepareDispute={(sourceMemory, candidateMemory, reason) => {
          setLeft(sourceMemory.id); setRight(candidateMemory.id); setDisputeReason(reason);
        }}/>
    </div>}
  </section>;
}
