/**
 * Briefing Room: per-agent briefing index, revision history, operator
 * responses and update requests.
 *
 * Page content is untrusted, agent-authored data rendered through
 * BriefingBlocks. Writes go only through the operator response and update
 * request endpoints; the briefing content itself is never editable here.
 */
import React, {useCallback, useEffect, useId, useMemo, useRef, useState} from "react";
import {Check, Megaphone, RefreshCw} from "lucide-react";
import {api} from "./api";
import {BriefingBlocks} from "./briefing-blocks";
import {
  asBriefingDetail, asBriefingRoom, orderedAgents, summaryFor, updatedLabel,
  type BriefingAuthor, type BriefingDetail, type BriefingResponse,
  type BriefingRoomPayload, type BriefingUpdateRequest,
} from "./briefing-model";
import "./briefing-room.css";
import "./primitives.css";

export type BriefingRoomViewProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
};

const ZONE_TOKENS: Record<string, string> = {
  Build: "var(--agent-blue)",
  Review: "var(--agent-violet)",
  Research: "var(--agent-teal)",
  Coordination: "var(--agent-nexus)",
  Studio: "var(--agent-coral)",
};

function zoneColor(zone: string | null | undefined): string {
  return (zone && ZONE_TOKENS[zone]) || "var(--agent-blue)";
}

function zoneStyle(zone: string | null | undefined): React.CSSProperties {
  return {"--zc": zoneColor(zone)} as React.CSSProperties;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.charAt(0) ?? "";
  const second = parts.length > 1 ? parts[1]?.charAt(0) ?? "" : "";
  return (first + second || "?").toUpperCase();
}

function blockCount(count: number): string {
  return count === 1 ? "1 block" : `${count} blocks`;
}

function authorKindLabel(author: BriefingAuthor | null | undefined): string {
  return author?.kind === "agent" ? "Agent" : "Operator";
}

function responseTimeLabel(createdAt: string | null | undefined): string {
  if (!createdAt) return "just now";
  const parsed = Date.parse(createdAt);
  if (Number.isNaN(parsed)) return createdAt.slice(0, 40);
  const minutes = Math.floor(Math.max(0, Date.now() - parsed) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return `${days} d ago`;
}

function mergeResponses(backend: BriefingResponse[], extra: BriefingResponse[]): BriefingResponse[] {
  if (!extra.length) return backend;
  const seen = new Set(backend.map(item => item.id));
  const out = [...backend];
  for (const item of extra) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function knownDetailFor(details: Record<string, BriefingDetail>, agentId: string): BriefingDetail | null {
  const current = details[`${agentId}|current`];
  if (current) return current;
  const prefix = `${agentId}|`;
  for (const [key, value] of Object.entries(details)) {
    if (key.startsWith(prefix)) return value;
  }
  return null;
}

function localResponse(raw: unknown, revision: number, fallbackText: string): BriefingResponse {
  const item = raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw as Record<string, unknown> : {};
  const id = typeof item.id === "string" && item.id
    ? item.id.slice(0, 160)
    : `local-${revision}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const text = typeof item.text === "string" && item.text.trim()
    ? item.text.trim().slice(0, 2000) : fallbackText;
  const rawAuthor = item.author && typeof item.author === "object" && !Array.isArray(item.author)
    ? item.author as Record<string, unknown> : null;
  const author: BriefingAuthor | null = rawAuthor
    ? {kind: typeof rawAuthor.kind === "string" ? rawAuthor.kind : "operator",
       ...(typeof rawAuthor.role === "string" ? {role: rawAuthor.role} : {})}
    : {kind: "operator"};
  const itemRevision = typeof item.revision === "number" && Number.isFinite(item.revision)
    ? item.revision : revision;
  return {id, revision: itemRevision, text, author, created_at: null};
}

function localRequest(raw: unknown, fallbackNote: string): BriefingUpdateRequest {
  const item = raw && typeof raw === "object" && !Array.isArray(raw)
    ? raw as Record<string, unknown> : {};
  const id = typeof item.id === "string" && item.id
    ? item.id.slice(0, 160) : `request-${Date.now()}`;
  const note = typeof item.note === "string"
    ? item.note.trim().slice(0, 300) : fallbackNote;
  const createdAt = typeof item.created_at === "string" ? item.created_at.slice(0, 64) : null;
  return {id, note, author: null, created_at: createdAt};
}

export function BriefingRoomView({project, role, refreshVersion = 0, permissionKey = ""}: BriefingRoomViewProps) {
  const [room, setRoom] = useState<BriefingRoomPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [roomError, setRoomError] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedRevision, setSelectedRevision] = useState<number | null>(null);
  const [details, setDetails] = useState<Record<string, BriefingDetail>>({});
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState(false);
  const [postedResponses, setPostedResponses] = useState<Record<string, BriefingResponse[]>>({});
  const [responseDraft, setResponseDraft] = useState("");
  const [responseError, setResponseError] = useState("");
  const [responseStatus, setResponseStatus] = useState("");
  const [responseSending, setResponseSending] = useState(false);
  const [sentRequests, setSentRequests] = useState<Record<string, BriefingUpdateRequest>>({});
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestDraft, setRequestDraft] = useState("");
  const [requestError, setRequestError] = useState("");
  const [requestSending, setRequestSending] = useState(false);
  const roomTicket = useRef(0);
  const detailTicket = useRef(0);
  const requestTicket = useRef(0);
  const responseTicket = useRef(0);
  const mounted = useRef(true);
  const lastProject = useRef("");
  const selectedIdRef = useRef<string | null>(null);
  const requestNoteRef = useRef<HTMLTextAreaElement | null>(null);
  const responseTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const baseId = useId();
  const requestNoteId = `br-request-note-${baseId}`;
  const responseTextId = `br-response-${baseId}`;

  selectedIdRef.current = selectedId;

  const canOperate = role === "admin" || role === "human";

  const resetTransient = useCallback(() => {
    setRequestOpen(false);
    setRequestDraft("");
    setRequestError("");
    setRequestSending(false);
    setResponseDraft("");
    setResponseError("");
    setResponseStatus("");
    setResponseSending(false);
    setDetailError(false);
    requestTicket.current += 1;
    responseTicket.current += 1;
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const loadRoom = useCallback(async () => {
    const ticket = ++roomTicket.current;
    setLoading(true);
    setRoomError(false);
    try {
      const data = await api<unknown>(`projects/${encodeURIComponent(project)}/briefing-room`, "GET");
      if (!mounted.current || ticket !== roomTicket.current) return;
      const next = asBriefingRoom(data);
      if (!next) {
        setRoom(null);
        setRoomError(true);
        return;
      }
      setRoom(next);
      setRoomError(false);
      const ordered = orderedAgents(next);
      const current = selectedIdRef.current;
      const keep = current && next.agents.some(agent => agent.id === current)
        ? current : (ordered[0]?.id ?? null);
      if (keep !== current) {
        setSelectedRevision(null);
        resetTransient();
      }
      setSelectedId(keep);
    } catch {
      if (!mounted.current || ticket !== roomTicket.current) return;
      setRoom(null);
      setRoomError(true);
    } finally {
      if (mounted.current && ticket === roomTicket.current) setLoading(false);
    }
  }, [project, resetTransient]);

  const loadDetail = useCallback(async (agentId: string, revision: number | null) => {
    const ticket = ++detailTicket.current;
    setDetailLoading(true);
    setDetailError(false);
    const key = `${agentId}|${revision ?? "current"}`;
    try {
      const query = revision !== null ? `?revision=${revision}` : "";
      const data = await api<unknown>(
        `agents/${encodeURIComponent(agentId)}/briefing${query}`, "GET");
      if (!mounted.current || ticket !== detailTicket.current) return;
      const next = asBriefingDetail(data);
      if (!next) {
        setDetailError(true);
        return;
      }
      setDetails(current => ({...current, [key]: next}));
    } catch {
      if (!mounted.current || ticket !== detailTicket.current) return;
      setDetailError(true);
    } finally {
      if (mounted.current && ticket === detailTicket.current) setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    const switched = lastProject.current !== project;
    lastProject.current = project;
    if (switched) {
      selectedIdRef.current = null;
      setRoom(null);
      setSelectedId(null);
      setSelectedRevision(null);
      setDetails({});
      setDetailLoading(false);
      setDetailError(false);
      setPostedResponses({});
      setSentRequests({});
      setRoomError(false);
      resetTransient();
    }
    void loadRoom();
  }, [loadRoom, project, permissionKey, refreshVersion, resetTransient]);

  useEffect(() => {
    if (!selectedId) return;
    void loadDetail(selectedId, selectedRevision);
  }, [selectedId, selectedRevision, loadDetail, permissionKey, refreshVersion]);

  useEffect(() => {
    if (canOperate) return;
    setRequestOpen(false);
    setRequestDraft("");
    setRequestError("");
    setResponseDraft("");
    setResponseError("");
    setResponseStatus("");
  }, [canOperate]);

  const panelOpen = canOperate && requestOpen;

  useEffect(() => {
    if (!panelOpen) return;
    const node = requestNoteRef.current;
    if (!node) return;
    try {
      node.focus({preventScroll: true});
    } catch {
      try { node.focus(); } catch { /* focus refused */ }
    }
  }, [panelOpen]);

  const refreshAll = useCallback(() => {
    setRequestOpen(false);
    setRequestDraft("");
    setRequestError("");
    requestTicket.current += 1;
    void loadRoom();
    if (selectedId) void loadDetail(selectedId, selectedRevision);
  }, [loadRoom, loadDetail, selectedId, selectedRevision]);

  const agents = useMemo(() => orderedAgents(room), [room]);
  const selectedAgent = agents.find(agent => agent.id === selectedId) ?? null;
  const detailKey = selectedId ? `${selectedId}|${selectedRevision ?? "current"}` : "";
  const snapshot = detailKey ? details[detailKey] ?? null : null;
  const known = selectedId ? snapshot ?? knownDetailFor(details, selectedId) : null;
  const detailAgent = known?.agent ?? selectedAgent;
  const revisions = known?.revisions ?? [];
  const currentRevision = revisions.find(item => item.current)?.revision
    ?? revisions[0]?.revision ?? known?.page?.revision ?? null;
  const activeRevision = snapshot?.page?.revision ?? selectedRevision ?? currentRevision;
  const totalRevisions = revisions.length || (known?.published && currentRevision !== null ? 1 : 0);
  const page = snapshot?.published ? snapshot.page : null;
  const viewingHistory = snapshot !== null && snapshot.published && page !== null
    && activeRevision !== null && currentRevision !== null
    && activeRevision !== currentRevision;

  const selectedRequest = selectedId ? sentRequests[selectedId] ?? null : null;
  const serverRequest = snapshot?.update_request ?? known?.update_request ?? (
    selectedId
      ? Object.entries(details).find(([key, value]) =>
          key.startsWith(`${selectedId}|`) && value.update_request)?.[1].update_request ?? null
      : null);
  const effectiveRequest = selectedRequest ?? serverRequest;
  const responseKey = selectedId && activeRevision !== null
    ? `${selectedId}|${activeRevision}` : "";
  const responseExtras = responseKey ? postedResponses[responseKey] ?? [] : [];
  const responses = mergeResponses(snapshot?.responses ?? [], responseExtras);
  const detailName = detailAgent?.display_name ?? "";

  const selectAgent = (agentId: string) => {
    if (agentId === selectedId) return;
    setSelectedId(agentId);
    setSelectedRevision(null);
    resetTransient();
  };

  const selectRevision = (revision: number) => {
    const target = currentRevision !== null && revision === currentRevision ? null : revision;
    if (target === selectedRevision) return;
    setSelectedRevision(target);
    resetTransient();
  };

  const backToCurrent = () => {
    if (selectedRevision === null) return;
    setSelectedRevision(null);
    resetTransient();
  };

  const closeRequestPanel = () => {
    setRequestOpen(false);
    setRequestDraft("");
    setRequestError("");
  };

  const toggleRequest = () => {
    if (!canOperate) return;
    if (panelOpen) {
      closeRequestPanel();
      return;
    }
    setRequestError("");
    setRequestDraft("");
    setRequestOpen(true);
  };

  const sendRequest = async () => {
    if (!canOperate || !selectedId || requestSending) return;
    const agentId = selectedId;
    const note = requestDraft.trim().slice(0, 300);
    setRequestOpen(false);
    setRequestDraft("");
    setRequestError("");
    setRequestSending(true);
    const ticket = ++requestTicket.current;
    try {
      const result = await api<unknown>(
        `agents/${encodeURIComponent(agentId)}/briefing/update-request`,
        "POST", {note}, undefined, crypto.randomUUID());
      if (!mounted.current) return;
      const saved = localRequest(result, note);
      setSentRequests(current => ({...current, [agentId]: saved}));
      if (ticket !== requestTicket.current) return;
    } catch {
      if (!mounted.current) return;
      if (ticket === requestTicket.current) {
        setRequestError("Could not send the update request. Try again.");
      }
    } finally {
      if (mounted.current && ticket === requestTicket.current) setRequestSending(false);
    }
  };

  const postResponse = async () => {
    if (!canOperate || !selectedId || !page || activeRevision === null || responseSending) return;
    const text = responseDraft.trim().slice(0, 600);
    if (!text) {
      setResponseError("Write a response first.");
      const node = responseTextareaRef.current;
      try { node?.focus({preventScroll: true}); }
      catch { try { node?.focus(); } catch { /* focus refused */ } }
      return;
    }
    const agentId = selectedId;
    const revision = activeRevision;
    const key = `${agentId}|${revision}`;
    setResponseError("");
    setResponseStatus("");
    setResponseSending(true);
    const ticket = ++responseTicket.current;
    try {
      const result = await api<unknown>(
        `agents/${encodeURIComponent(agentId)}/briefing/responses`,
        "POST", {revision, text}, undefined, crypto.randomUUID());
      if (!mounted.current) return;
      const saved = localResponse(result, revision, text);
      setPostedResponses(current => {
        const existing = current[key] ?? [];
        if (existing.some(item => item.id === saved.id)) return current;
        return {...current, [key]: [...existing, saved]};
      });
      if (ticket !== responseTicket.current) return;
      setResponseDraft("");
      setResponseStatus("Response posted.");
    } catch {
      if (!mounted.current) return;
      if (ticket === responseTicket.current) {
        setResponseError("Could not post the response. Try again.");
      }
    } finally {
      if (mounted.current && ticket === responseTicket.current) setResponseSending(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || !panelOpen) return;
    event.preventDefault();
    closeRequestPanel();
  };

  const requestButton = canOperate
    ? <button type="button" className="br-btn br-btn--sm req-btn" data-act="toggle-request"
        aria-expanded={panelOpen} onClick={toggleRequest}>Request update</button>
    : null;

  const requestBanner = effectiveRequest
    ? <div className="req-banner" role="status">
        <span className="req-banner-ic" aria-hidden="true"><Check className="ui-icon"/></span>
        <div className="req-banner-body">
          <p className="req-banner-text">Update requested from {detailName}.</p>
          {effectiveRequest.note.trim() && (
            <p className="req-note">Note: {effectiveRequest.note.trim()}</p>
          )}
        </div>
      </div>
    : null;

  const requestArea = (
    <div className="req-slot">
      {requestError && <p className="req-error" role="alert">{requestError}</p>}
      {requestBanner}
      {panelOpen && (
        <div className="req-panel" data-panel="request-update" id={`request-panel-${baseId}`}>
          <h3 className="req-title">Request an update from {detailName}</h3>
          <label className="req-label" htmlFor={requestNoteId}>Update request note</label>
          <textarea ref={requestNoteRef} id={requestNoteId} className="comp-area req-text"
            aria-label="Update request note"
            placeholder={`What should ${detailName} update? (optional)`}
            maxLength={300} rows={2} value={requestDraft}
            onChange={event => {
              setRequestDraft(event.target.value);
              if (requestError) setRequestError("");
            }}/>
          <div className="req-foot">
            <span className="req-hint">Optional note. Sends a request to {detailName} to refresh
              this briefing.</span>
            <div className="req-btns">
              <button type="button" className="br-btn br-btn--sm req-cancel"
                data-act="cancel-request" onClick={closeRequestPanel}>Cancel</button>
              <button type="button" className="br-btn br-btn--sm br-btn--accent"
                data-act="send-request" onClick={() => void sendRequest()}
                disabled={requestSending}>Send request</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  const historyRail = (() => {
    const head = <div className="rail-head">
      <span className="col-title">History</span>
      {!detailError && snapshot?.published && revisions.length > 0 &&
        <span className="count">{revisions.length}</span>}
    </div>;
    if (!selectedId || !detailAgent) {
      return <aside className="rail br-rail" aria-label="Page rail">
        <section className="br-history" aria-label="Revision history">
          {head}
          <p className="br-rail-empty">Select an agent to read its history.</p>
        </section>
      </aside>;
    }
    if (detailError) {
      return <aside className="rail br-rail" aria-label="Page rail">
        <section className="br-history" aria-label="Revision history">
          {head}
          <p className="br-rail-empty">The page did not load, so there is no history yet.</p>
        </section>
      </aside>;
    }
    if (!known || (!known.published && !known.page)) {
      return <aside className="rail br-rail" aria-label="Page rail">
        <section className="br-history" aria-label="Revision history">
          {head}
          <p className="br-rail-empty">{known ? "No history yet." : "Loading history..."}</p>
        </section>
      </aside>;
    }
    if (revisions.length === 0) {
      return <aside className="rail br-rail" aria-label="Page rail">
        <section className="br-history" aria-label="Revision history">
          {head}
          <p className="br-rail-empty">No history yet.</p>
        </section>
      </aside>;
    }
    return <aside className="rail br-rail" aria-label="Page rail">
      <section className="br-history" aria-label="Revision history">
        <div className="rail-head">
          <span className="col-title">History</span>
          <span className="count">{revisions.length}</span>
        </div>
        <ol className="hist-list">
          {revisions.map(item => {
            const active = item.revision === activeRevision;
            const current = item.current || item.revision === currentRevision;
            return <li key={item.revision}>
              <button type="button"
                className={`hist-item${active ? " is-active" : ""}${current ? " is-current" : ""}`}
                data-revision={item.revision}
                aria-current={active ? "true" : undefined}
                onClick={() => selectRevision(item.revision)}>
                <span className="hi-dot" aria-hidden="true"/>
                <span className="hi-body">
                  <span className="hi-top">
                    <span className="hi-rev">Rev {item.revision}</span>
                    {current && <span className="hi-cur">Current</span>}
                  </span>
                  <span className="hi-when">
                    <span className="hi-time">{updatedLabel(item.updated_at)}</span>
                    <span className="br-sep" aria-hidden="true">·</span>
                    <span className="hi-by">{authorKindLabel(item.author)}</span>
                  </span>
                  <span className="hi-sum">{item.summary || "No summary"}</span>
                </span>
              </button>
            </li>;
          })}
        </ol>
      </section>
    </aside>;
  })();

  const agentAvatar = (agent: {display_name: string; zone: string | null}, large = false) =>
    <span className={`a-av${large ? " av-lg" : ""}`} style={zoneStyle(agent.zone)} aria-hidden="true">
      {initials(agent.display_name)}
    </span>;

  const roster = room && agents.length > 0
    ? <nav className="br-agents roster" aria-label="Agents">
        <div className="r-head">
          <span className="col-title">Agents</span>
          <span className="count">{agents.length}</span>
        </div>
        <p className="r-order">Most recently updated first</p>
        <p className="r-hint">Select an agent to read its page. Use History to open earlier
          revisions.</p>
        <ul className="roster-list">
          {agents.map(agent => {
            const item = summaryFor(room, agent.id);
            const selected = agent.id === selectedId;
            return <li key={agent.id}>
              <button type="button"
                className={`br-agent agent${selected ? " is-on selected" : ""}${item ? "" : " is-unpub"}`}
                data-testid="br-agent"
                data-agent={agent.id}
                data-published={item ? "true" : "false"}
                aria-pressed={selected}
                aria-current={selected ? "true" : undefined}
                onClick={() => selectAgent(agent.id)}>
                {agentAvatar(agent)}
                <span className="a-body">
                  <span className="a-top">
                    <span className="a-name">{agent.display_name}</span>
                    {agent.zone && <span className="a-zone">{agent.zone}</span>}
                  </span>
                  <span className="a-title">{item ? (item.title || "Untitled briefing") : "No briefing yet"}</span>
                  <span className="a-meta">{item
                    ? <>{blockCount(item.block_count)}<span className="br-sep" aria-hidden="true">·</span>rev {item.revision ?? "unknown"}<span className="br-sep" aria-hidden="true">·</span>{updatedLabel(item.updated_at)}</>
                    : "Not published"}</span>
                </span>
              </button>
            </li>;
          })}
        </ul>
      </nav>
    : null;

  const detailErrorView = (
    <div className="br-error br-detail-error" role="alert" data-testid="br-detail-error">
      <div>
        <h2>Could not load this page.</h2>
        <p>The roster entry is still readable. Retry the page read to load it.</p>
        <button type="button" className="br-btn br-btn--sm br-btn--accent" data-act="retry-page"
          onClick={() => { if (selectedId) void loadDetail(selectedId, selectedRevision); }}>
          Retry page</button>
      </div>
    </div>
  );

  const responsesSection = page
    ? <section className="responses" aria-label="Responses">
        <div className="resp-head">
          <h3 className="resp-title">Responses ({responses.length})</h3>
          <span className="resp-sub">Revision {activeRevision ?? "unknown"} thread</span>
        </div>
        {responses.length > 0
          ? <ul className="resp-list">
              {responses.map(response => {
                const author = authorKindLabel(response.author);
                return <li key={response.id}>
                  <article className="response">
                    <span className="resp-av" aria-hidden="true">{author === "Operator" ? "OP" : "AG"}</span>
                    <div className="resp-body">
                      <p className="resp-meta">
                        <span className="resp-author">{author}</span>
                        <span className="resp-tag">Review</span>
                        <span className="br-sep" aria-hidden="true">·</span>
                        <span className="resp-time">{responseTimeLabel(response.created_at)}</span>
                      </p>
                      <p className="resp-text">{response.text}</p>
                    </div>
                  </article>
                </li>;
              })}
            </ul>
          : <p className="resp-empty">No responses yet.</p>}
        {canOperate && (
          <div className="composer">
            <label className="comp-label" htmlFor={responseTextId}>Add a response</label>
            <textarea ref={responseTextareaRef} id={responseTextId} className="comp-area"
              aria-label="Response message" placeholder="Write a response or review..."
              maxLength={600} rows={3} value={responseDraft}
              onChange={event => {
                setResponseDraft(event.target.value);
                if (responseError) setResponseError("");
              }}/>
            {responseError && <p className="comp-err" role="alert">{responseError}</p>}
            <div className="comp-foot">
              <span className="comp-hint">Visible to operators on this revision.</span>
              <button type="button" className="br-btn br-btn--sm br-btn--accent comp-post"
                data-act="post-response" onClick={() => void postResponse()}
                disabled={responseSending}>Post response</button>
            </div>
            {responseStatus && <p className="comp-status" role="status">{responseStatus}</p>}
          </div>
        )}
      </section>
    : null;

  const pageView = page
    ? <>
        <header className="br-page-head">
          <div className="br-page-top ph-top">
            {detailAgent && agentAvatar(detailAgent, true)}
            <div className="br-page-ident ph-names">
              <p className="br-page-kicker ph-kicker">
                <span className="br-page-agent ph-agent">{detailName}</span>
                {detailAgent?.zone && <span className="zone">{detailAgent.zone}</span>}
                <span className="br-sep" aria-hidden="true">·</span>
                <span>{authorKindLabel(page.author)}</span>
              </p>
              <h2>{page.title || detailName}</h2>
            </div>
            <div className="br-page-actions ph-actions">{requestButton}</div>
          </div>
          <p className="br-page-meta ph-facts">
            <span>Revision {activeRevision ?? "unknown"}{totalRevisions ? ` of ${totalRevisions}` : ""}</span>
            <span className="br-sep" aria-hidden="true">·</span>
            <span>{blockCount(page.blocks.length)}</span>
            <span className="br-sep" aria-hidden="true">·</span>
            <span>{updatedLabel(page.updated_at)}</span>
          </p>
          {page.summary && <p className="br-page-summary">{page.summary}</p>}
          {page.author?.kind === "operator" &&
            <p className="op-note">Edited by operator</p>}
        </header>
        {requestArea}
        {viewingHistory && (
          <div className="hist-banner">
            <p className="hb-text" role="status">Viewing history: revision {activeRevision} of
              {" "}{totalRevisions}. Current revision is {currentRevision}.</p>
            <button type="button" className="br-btn hb-btn" data-act="back-current"
              onClick={backToCurrent}>Back to current</button>
          </div>
        )}
        {page.blocks.length > 0
          ? <BriefingBlocks blocks={page.blocks} attachments={page.attachments}/>
          : <div className="br-empty br-empty--tall" data-testid="briefing-empty-page">
              <span className="br-empty-mark"><Megaphone aria-hidden="true"/></span>
              <h2>No blocks on this page.</h2>
              <p>{detailName} published a page with no content yet.</p>
            </div>}
        {responsesSection}
      </>
    : selectedId && detailAgent
      ? <div className="br-unpublished" data-testid="briefing-unpublished">
          <header className="br-page-head">
            <div className="br-page-top ph-top">
              {agentAvatar(detailAgent, true)}
              <div className="br-page-ident ph-names">
                <p className="br-page-kicker ph-kicker">
                  <span className="br-page-agent ph-agent">{detailName}</span>
                  {detailAgent.zone && <span className="zone">{detailAgent.zone}</span>}
                  <span className="br-sep" aria-hidden="true">·</span>
                  <span>Not published</span>
                </p>
                <h2>{detailName} has not published a briefing yet.</h2>
              </div>
              <div className="br-page-actions ph-actions">{requestButton}</div>
            </div>
          </header>
          {requestArea}
          <div className="br-empty br-empty--tall">
            <span className="br-empty-mark"><Megaphone aria-hidden="true"/></span>
            <p>Agents publish their own pages. Ask {detailName} to call
              {" "}<code>hivemind_update_agent_briefing</code> or send
              {" "}<code>PUT /v1/agents/{"{agent_id}"}/briefing</code>.</p>
          </div>
        </div>
      : null;

  const detailView = !selectedId || !detailAgent
    ? <p className="br-loading" role="status">Select an agent to read its briefing.</p>
    : detailError
      ? detailErrorView
      : !snapshot
        ? <p className="br-loading" role="status">
            {detailLoading ? `Loading ${detailAgent.display_name}'s briefing...` : "Loading briefing..."}</p>
        : pageView;

  return <section className="briefing-room" data-testid="briefing-room" data-role={role}
      onKeyDown={handleKeyDown}>
    <header className="br-head">
      <div className="br-head-text">
        <p className="eyebrow">BRIEFING ROOM</p>
        <div className="br-title-row">
          <h1>Briefing Room</h1>
          <span className="br-pill">Agent pages, operator reviews, update requests</span>
        </div>
        <p className="br-note">Agents publish briefings through the API and MCP. Operators read,
          post responses and request updates.</p>
      </div>
      <div className="br-head-actions">
        {room && <span className="br-generated" role="status">{updatedLabel(room.generated_at)}</span>}
        <button type="button" className="outline-button" onClick={refreshAll} disabled={loading}>
          <RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>
      </div>
    </header>
    {room?.truncated && <p className="br-truncated" role="status">
      Showing the first {agents.length} agents and {room.pages.length} pages.</p>}
    {roomError
      ? <div className="br-stage" role="alert" data-testid="briefing-error">
          <div className="stage-card err">
            <span className="br-empty-mark" aria-hidden="true"><Megaphone aria-hidden="true"/></span>
            <h2>Could not load the briefing room.</h2>
            <p>The room read failed before any agent page was listed. Nothing was changed.
              Retry the read.</p>
            <button type="button" className="br-btn br-btn--accent" data-act="retry-room"
              onClick={refreshAll}>Retry</button>
          </div>
        </div>
      : loading && !room
        ? <p className="br-loading" role="status">Loading the briefing room...</p>
        : room && agents.length === 0
          ? <div className="br-empty br-stage-empty" data-testid="briefing-empty-room">
              <span className="br-empty-mark"><Megaphone aria-hidden="true"/></span>
              <h2>No agents yet.</h2>
              <p>Agents appear here once the workspace has one, and each can publish its own page.</p>
            </div>
          : room
            ? <div className="br-layout">
                {roster}
                {historyRail}
                <article className="br-page" data-testid="br-page" data-agent={selectedId ?? ""}>
                  {detailView}
                </article>
              </div>
            : <p className="br-loading" role="status">Loading the briefing room...</p>}
  </section>;
}
