import {useEffect, useId, useRef, useState, type CSSProperties} from "react";

import {ApiError, api} from "./api";
import {
  AuditEntry,
  BranchOwnership,
  GitSelection,
  MergeRequestView,
  RepositoryView,
  auditBoundNote,
  auditDetail,
  auditLabel,
  branchOwnership,
  buildDockModel,
  countsText,
  filterRecords,
  gitAvailability,
  graphBranchRequest,
  graphCopy,
  graphMarkers,
  headCaption,
  isOpenStatus,
  mergeRequestBoundNote,
  mergeRequestCounts,
  noResultsText,
  ownershipSummary,
  primaryMergeRequest,
  recordsCountText,
  resolveMergeRequests,
  resolveSelection,
  shortOid,
  transportCaption,
} from "./git-surface";
import type {DockRow, GraphMarker, ResolvedMergeRequest} from "./git-surface";
import "./git-surface.css";
import "./primitives.css";

const AUDIT_LIMIT = 50;

type State =
  | {kind: "loading"}
  | {kind: "disabled"}
  | {kind: "uninitialized"}
  | {kind: "failed"; reason: string}
  | {kind: "ready"; repository: RepositoryView};

function LockGlyph() {
  return <svg className="git-pill-ico" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
    <rect x="2.2" y="5.2" width="7.6" height="5.4" rx="1.2" fill="none"
      stroke="currentColor" strokeWidth="1.4"/>
    <path d="M4 5.2V4a2 2 0 0 1 4 0v1.2" fill="none" stroke="currentColor" strokeWidth="1.4"/>
  </svg>;
}

function BranchGlyph() {
  return <svg className="git-pill-ico" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
    <circle cx="3" cy="3" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.4"/>
    <circle cx="3" cy="9" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.4"/>
    <circle cx="9" cy="9" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.4"/>
    <path d="M3 4.7v2.6M3 7.3c0-1.6 3-1.2 4.6-1.2" fill="none"
      stroke="currentColor" strokeWidth="1.4"/>
  </svg>;
}

function ViewHead() {
  return <>
    <div className="git-viewhead">
      <div className="git-vtitle">
        <h1>Repository</h1>
        <span className="git-ro" data-testid="git-readonly">Read-only</span>
      </div>
    </div>
    <p className="git-notice">
      Read-only panel: branch, head and transport facts, recorded actions and merge requests.
      No init, commit, merge, delete or push actions.
    </p>
  </>;
}

function markerStyle(marker: GraphMarker): CSSProperties {
  return {"--x": `${marker.x}%`, "--y": `${marker.y}%`} as CSSProperties;
}

function DockValue({row}: {row: DockRow}) {
  if (row.chip) {
    return <span className={`git-chip${isOpenStatus(row.value) ? " is-open" : ""}`}>{row.value}</span>;
  }
  if (row.breakAll) return <span className="git-oid">{row.value}</span>;
  return <>{row.value}</>;
}

function OwnershipKey({entries}: {entries: BranchOwnership[]}) {
  return <div className="git-branchkey" data-testid="git-branch-key" aria-label="Branch ownership">
    {entries.map(entry => <div className="git-bk-row" key={`${entry.role}:${entry.branch}`}>
      <span className="git-bk-item">
        <span className={`git-bk-dot${entry.role === "agent" ? " is-branch" : ""}`} aria-hidden="true"/>
        <b>{entry.branch}</b> {entry.role === "protected" ? "Protected branch" : "Agent branch"}
      </span>
      {entry.role === "agent" && <span className="git-bk-item git-bk-used">
        Used by: {ownershipSummary(entry)}
      </span>}
    </div>)}
  </div>;
}

function StateArt({kind}: {kind: "uninitialized" | "failed"}) {
  if (kind === "failed") {
    return <svg className="git-stateart" viewBox="0 0 66 66" aria-hidden="true" focusable="false">
      <circle cx="33" cy="33" r="16" className="git-sa-body"/>
      <path d="M25 25 L41 41" className="git-sa-slash"/>
    </svg>;
  }
  return <svg className="git-stateart" viewBox="0 0 66 66" aria-hidden="true" focusable="false">
    <line x1="10" y1="38" x2="33" y2="38" className="git-sa-rail"/>
    <circle cx="33" cy="38" r="7" className="git-sa-body"/>
    <path d="M39 38 C46 38 46 22 54 22" className="git-sa-rail"/>
  </svg>;
}

/**
 * Read-only repository panel: protected branch, head, transport, a Git branch graph
 * built only from the records this read returned, recorded actions and merge requests.
 *
 * Two things it deliberately does not do. It does not initialize the repository --
 * `POST /git:initialize` writes a repository to disk, which is an operator decision
 * that should not hide behind a stray click in a review view. And it does not report
 * a dirty file count: the only endpoint that knows one is per-workspace, and there is
 * no bounded list of workspaces to walk. Unknown stays unknown.
 */
export function GitSurface({project, onError}: {
  project: string;
  onError?: (message: string) => void;
}) {
  const [state, setState] = useState<State>({kind: "loading"});
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [requests, setRequests] = useState<MergeRequestView[]>([]);
  const [selection, setSelection] = useState<GitSelection | null>(null);
  const [query, setQuery] = useState("");
  const uid = useId();
  const onErrorRef = useRef(onError);
  useEffect(() => { onErrorRef.current = onError; }, [onError]);

  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    setState({kind: "loading"});
    setAudit([]);
    setRequests([]);
    setSelection(null);
    setQuery("");
    const path = `projects/${encodeURIComponent(project)}/git`;
    api<RepositoryView>(path, "GET", undefined, undefined, undefined,
      {signal: controller.signal})
      .then(repository => {
        if (!live) return;
        setState({kind: "ready", repository});
        // Only after the repository answers: a project without one has no audit trail.
        void api<AuditEntry[]>(`${path}:audit?limit=${AUDIT_LIMIT}`, "GET", undefined,
          undefined, undefined, {signal: controller.signal})
          .then(rows => { if (live) setAudit(Array.isArray(rows) ? rows : []); })
          .catch(() => { /* the panel already reported the repository read */ });
        void api<MergeRequestView[]>(`merge-requests?project_id=${encodeURIComponent(project)}`,
          "GET", undefined, undefined, undefined, {signal: controller.signal})
          .then(rows => { if (live) setRequests(Array.isArray(rows) ? rows : []); })
          .catch(() => { /* merge requests are additive; absence is not an error here */ });
      })
      .catch((cause: unknown) => {
        if (!live || (cause instanceof DOMException && cause.name === "AbortError")) return;
        const kind = gitAvailability(cause as ApiError);
        if (kind !== "failed") {
          if (kind !== "ready") setState({kind});
          return;
        }
        const status = cause instanceof ApiError ? cause.status : 0;
        const code = cause instanceof ApiError && cause.code ? cause.code : "";
        const reason = `${status || "unknown status"}${code ? ` ${code}` : ""}`;
        setState({kind: "failed", reason});
        onErrorRef.current?.(`The repository could not be read (${reason}).`);
      });
    return () => { live = false; controller.abort(); };
  }, [project]);

  if (state.kind === "disabled") return null;

  if (state.kind === "loading") {
    return <section className="git-surface" data-testid="git-surface" data-state="loading" aria-busy="true">
      <ViewHead/>
      <section className="git-statepanel" data-testid="git-loading" aria-live="polite">
        <div className="git-statebox">
          <div className="git-sbmain">
            <span className="git-sbtag">Loading · waiting on the repository read</span>
            <div className="git-loadbar" aria-hidden="true"><span/></div>
            <h2>Reading the repository...</h2>
            <p className="git-sbnote">No facts are shown until the repository read returns.</p>
          </div>
        </div>
      </section>
    </section>;
  }

  if (state.kind === "uninitialized") {
    return <section className="git-surface" data-testid="git-surface" data-state="uninitialized">
      <ViewHead/>
      <section className="git-statepanel" data-testid="git-uninitialized" aria-live="polite">
        <div className="git-statebox">
          <div className="git-sbart"><StateArt kind="uninitialized"/></div>
          <div className="git-sbmain">
            <span className="git-sbtag">Uninitialized · 409 git_repository_not_initialized</span>
            <h2>No repository for this project yet</h2>
            <p className="git-sblead">
              This project has no repository yet. Git collaboration is available here, but nothing
              has been initialized for this project, so there is no branch, history or audit trail
              to show.
            </p>
            <p className="git-sbnote">
              Not an error. No facts, recorded actions or merge requests are rendered until a
              repository exists.
            </p>
          </div>
        </div>
      </section>
    </section>;
  }

  if (state.kind === "failed") {
    return <section className="git-surface" data-testid="git-surface" data-state="failed">
      <ViewHead/>
      <section className="git-statepanel is-fail" data-testid="git-error" role="alert">
        <div className="git-statebox">
          <div className="git-sbart"><StateArt kind="failed"/></div>
          <div className="git-sbmain">
            <span className="git-sbtag">Read failed · {state.reason}</span>
            <h2>The repository could not be read.</h2>
            <p className="git-sblead">The repository could not be read ({state.reason}).</p>
            <p className="git-sbnote">
              No stale facts are kept on screen. Reload the page once the read is available.
            </p>
          </div>
        </div>
      </section>
    </section>;
  }

  const {repository} = state;
  const resolved = resolveMergeRequests(requests, repository.protected_branch);
  const counts = mergeRequestCounts(requests);
  const primary = primaryMergeRequest(resolved);
  const branchRequest = graphBranchRequest(resolved);
  const ownership = branchOwnership(resolved, repository.protected_branch);
  const activeSelection = resolveSelection(selection, audit, resolved);
  const markers = graphMarkers({auditCount: audit.length, primary, branchRequest});
  const auditNote = auditBoundNote(audit.length, AUDIT_LIMIT);
  const requestNote = mergeRequestBoundNote(resolved.length);
  const bounded = Boolean(auditNote || requestNote);
  const copy = graphCopy({
    resolved,
    branchRequest,
    protectedBranch: repository.protected_branch,
    bounded,
  });
  const filtered = filterRecords(audit, resolved, query);
  const totalRecords = audit.length + resolved.length;
  const shownRecords = filtered.actions.length + filtered.requests.length;
  const trimmedQuery = query.trim();
  const dock = buildDockModel({repository, audit, resolved, counts, selection: activeSelection});
  const filterId = `${uid}-filter`;
  const actionsHeadingId = `${uid}-actions-heading`;
  const requestsHeadingId = `${uid}-requests-heading`;
  const branchName = (repository.protected_branch ?? "").trim() || "unknown";
  const fullHead = (repository.main_oid ?? "").trim();
  const shortHead = shortOid(repository.main_oid);
  const transport = (repository.transport ?? "").trim() || "unknown";
  const newestAction = audit[0];

  const select = (kind: GitSelection["kind"], id?: string) => setSelection({kind, id});
  const clearFilter = () => setQuery("");

  const renderMarker = (marker: GraphMarker) => {
    const pos = markerStyle(marker);
    if (marker.id === "main") {
      return <button key="main" type="button" className="git-marker git-mk-pill git-mk-main"
        data-marker="main" data-testid="git-marker-main"
        aria-pressed={activeSelection.kind === "main"}
        aria-label={`Protected branch ${branchName}`} style={pos} onClick={() => select("main")}>
        <span className="git-pill git-pill-main"><LockGlyph/>{branchName}</span>
      </button>;
    }
    if (marker.id === "agents" && branchRequest) {
      return <button key="agents" type="button" className="git-marker git-mk-pill git-mk-agents"
        data-marker="agents" data-testid="git-marker-agents"
        aria-pressed={activeSelection.kind === "agents"}
        aria-label={`Agent branch ${branchRequest.sourceBranch}, source of the merge request, used by an agent workspace`}
        style={pos} onClick={() => select("agents", branchRequest.id)}>
        <span className="git-pill git-pill-side">
          <BranchGlyph/>{branchRequest.sourceBranch}
        </span>
      </button>;
    }
    if (marker.id === "head") {
      return <button key="head" type="button" className="git-marker git-mk-dot git-mk-head"
        data-marker="head" data-testid="git-marker-head"
        aria-pressed={activeSelection.kind === "head"}
        aria-label={`Head node ${shortHead}`} title={`Head ${fullHead || "unknown"}`}
        style={pos} onClick={() => select("head")}>
        <span className="git-dot git-dot-head"/>
        <span className="git-plate up">
          <span className="git-p-k">Head</span>
          <span className="git-p-v">{shortHead}</span>
        </span>
      </button>;
    }
    if (marker.id === "commit" && newestAction) {
      const detail = auditDetail(newestAction);
      const at = (newestAction.at ?? "").trim();
      return <button key="commit" type="button" className="git-marker git-mk-dot git-mk-commit"
        data-marker="commit" data-testid="git-marker-commit"
        aria-pressed={activeSelection.kind === "commit" && activeSelection.id === newestAction.id}
        aria-label={`Recorded action ${auditLabel(newestAction)}, ${detail || "no detail recorded"}, ${at || "no timestamp"}`}
        style={pos} onClick={() => select("commit", newestAction.id)}>
        <span className="git-dot git-dot-commit"/>
        <span className="git-plate down">
          <span className="git-p-k">Recorded action</span>
          <span className="git-p-v">{auditLabel(newestAction)}</span>
          {detail && <span className="git-p-m">{detail}</span>}
          {at && <span className="git-p-m">{at}</span>}
        </span>
      </button>;
    }
    if (marker.id === "mr" && primary) {
      const source = primary.sourceKnown ? primary.sourceBranch : "an unknown branch";
      const target = primary.targetKnown ? primary.targetBranch : "an unknown branch";
      return <button key="mr" type="button" className="git-marker git-mk-dot git-mk-mr"
        data-marker="mr" data-testid="git-marker-mr"
        aria-pressed={activeSelection.kind === "mr" && activeSelection.id === primary.id}
        aria-label={`Merge request ${primary.title}, ${source} into ${target}`}
        style={pos} onClick={() => select("mr", primary.id)}>
        <span className="git-dot git-dot-mr"/>
        <span className="git-plate up">
          <span className="git-p-k">Merge request</span>
          <span className="git-p-vline">
            <span className="git-p-v">{primary.title}</span>
            <span className={`git-chip${isOpenStatus(primary.status) ? " is-open" : ""}`}>
              {primary.status}
            </span>
          </span>
          <span className="git-p-m">
            <span className="git-br">{source}</span> -&gt; <span className="git-br">{target}</span>
          </span>
        </span>
      </button>;
    }
    return null;
  };

  const renderActionRow = (entry: AuditEntry) => {
    const pressed = activeSelection.kind === "commit" && activeSelection.id === entry.id;
    const detail = auditDetail(entry);
    const at = (entry.at ?? "").trim();
    const operation = (entry.action ?? "").trim();
    return <button key={entry.id} type="button" className="git-row"
      data-testid="git-audit-row" data-marker="commit" aria-pressed={pressed}
      onClick={() => select("commit", entry.id)}>
      <span className="git-rowglyph" aria-hidden="true"/>
      <span className="git-row-main">
        <span className="git-row-title">
          {auditLabel(entry)} {operation && <em className="git-tag">{operation}</em>}
        </span>
        {detail && <span className="git-row-meta">{detail}</span>}
      </span>
      {at && <time className="git-row-ts" dateTime={at}>{at}</time>}
    </button>;
  };

  const renderRequestRow = (request: ResolvedMergeRequest) => {
    const pressed = activeSelection.kind === "mr" && activeSelection.id === request.id;
    return <button key={request.id} type="button" className="git-row"
      data-testid="git-request-row" data-marker="mr" aria-pressed={pressed}
      onClick={() => select("mr", request.id)}>
      <span className="git-rowglyph mr" aria-hidden="true"/>
      <span className="git-row-main">
        <span className="git-row-title">{request.title}</span>
        <span className="git-row-meta">
          <span className="git-br">{request.sourceBranch}</span> -&gt;{" "}
          <span className="git-br">{request.targetBranch}</span>
        </span>
      </span>
      <span className={`git-chip${isOpenStatus(request.status) ? " is-open" : ""}`}>
        {request.status}
      </span>
    </button>;
  };

  return <section className="git-surface" data-testid="git-surface" data-state="ready">
    <ViewHead/>

    <dl className="git-tiles" data-testid="git-facts" aria-label="Repository facts">
      <div className="git-tile git-fact">
        <span className="git-fact-mark is-main" aria-hidden="true"/>
        <div className="git-fact-body">
          <dt>Protected branch</dt>
          <dd>
            <strong>{branchName}</strong>
            <span className="git-fact-cap">read-only protected ref</span>
          </dd>
        </div>
      </div>
      <div className="git-tile git-fact">
        <span className="git-fact-mark" aria-hidden="true"/>
        <div className="git-fact-body">
          <dt>Head</dt>
          <dd>
            <strong title={fullHead || "unknown"}>{shortHead}</strong>
            <span className="git-fact-cap">{headCaption(repository.main_oid)}</span>
          </dd>
        </div>
      </div>
      <div className="git-tile git-fact">
        <span className="git-fact-mark is-open" aria-hidden="true"/>
        <div className="git-fact-body">
          <dt>Transport</dt>
          <dd>
            <strong>{transport}</strong>
            <span className="git-fact-cap">{transportCaption(repository.transport)}</span>
          </dd>
        </div>
      </div>
    </dl>

    <div className="git-boardrow" data-testid="git-boardrow">
      <section className="git-card git-board" aria-labelledby={`${uid}-graph-heading`}>
        <div className="git-cardhead">
          <div>
            <h2 id={`${uid}-graph-heading`}>Git branch graph</h2>
            <p className="git-sub" data-testid="git-graph-sub">{copy.sub}</p>
          </div>
          <span className="git-legend" aria-hidden="true">
            <span className="git-lkey"/>branch line
            <span className="git-lkey is-node"/>node
            <span className="git-lkey is-side"/>agent branch
          </span>
        </div>

        <OwnershipKey entries={ownership}/>

        <div className="git-yard" data-testid="git-graph">
          <svg className="git-railsvg" viewBox="0 0 1000 380"
            preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <line x1="40" y1="262" x2="960" y2="262" className="git-main"/>
            {branchRequest && <>
              <path className="git-branch"
                d="M 350 262 C 420 262 430 112 500 112 L 650 112 C 730 112 730 262 790 262"/>
              <circle cx="350" cy="262" r="4" className="git-junction"/>
              <circle cx="790" cy="262" r="4" className="git-junction"/>
            </>}
          </svg>
          {markers.map(renderMarker)}
        </div>
        <p className="git-yardnote" data-testid="git-graph-note">{copy.note}</p>
      </section>

      <aside className="git-card git-dock" data-testid="git-dock" aria-label="Detail dock">
        <div className="git-dockhead">
          <span className="git-eyebrow">Detail dock</span>
          <span className="git-kind">{dock.kind}</span>
        </div>
        <h2>{dock.title}</h2>
        <p className="git-docksub">{dock.sub}</p>
        <dl className="git-dockdl">
          {dock.rows.map(row => <div className="git-drow" key={row.label}>
            <dt>{row.label}</dt>
            <dd><DockValue row={row}/></dd>
          </div>)}
        </dl>
        <p className="git-docknote">{dock.note}</p>
        <p className="git-dockfoot">
          Selected node on the Git branch graph. Choose any node or record row to update this dock.
        </p>
      </aside>
    </div>

    <section className="git-records" data-testid="git-records" aria-label="Repository records">
      <div className="git-recbar">
        <label htmlFor={filterId}>Filter</label>
        <input id={filterId} data-testid="git-filter" type="search"
          placeholder="Filter recorded actions and merge requests" autoComplete="off"
          value={query} onChange={event => setQuery(event.target.value)}/>
        <span className="git-reccount" data-testid="git-records-count" role="status" aria-live="polite">
          {recordsCountText(totalRecords, shownRecords)}
        </span>
        <button type="button" className="git-mini" data-testid="git-clear-filter"
          onClick={clearFilter} hidden={!trimmedQuery}>Clear filter</button>
      </div>

      {totalRecords > 0 && shownRecords === 0
        ? <div className="git-noresults" data-testid="git-no-results">
            <p>{noResultsText(query)}</p>
            <button type="button" className="git-mini" onClick={clearFilter}>Clear filter</button>
          </div>
        : <div className="git-reclists">
            <section className="git-card git-rec" data-testid="git-audit-section"
              aria-labelledby={actionsHeadingId}>
              <div className="git-rechead">
                <h2 id={actionsHeadingId}>Recorded actions</h2>
                <span className="git-recmeta">newest first</span>
              </div>
              <p className="git-recsub">
                Operator audit entries for this project; not agent self-reports.
              </p>
              {auditNote && <p className="git-bound" data-testid="git-audit-bound">{auditNote}</p>}
              {audit.length === 0
                ? <p className="git-empty" data-testid="git-audit-empty">
                    No actions are recorded for this project.
                  </p>
                : filtered.actions.length === 0
                  ? <p className="git-nomatch">No matching entries in this list.</p>
                  : <div className="git-reclist" data-testid="git-audit">
                      {filtered.actions.map(renderActionRow)}
                    </div>}
            </section>

            <section className="git-card git-rec" data-testid="git-requests-section"
              aria-labelledby={requestsHeadingId}>
              <div className="git-rechead">
                <h2 id={requestsHeadingId}>Merge requests</h2>
                <span className="git-recmeta">newest first</span>
              </div>
              <p className="git-counts" data-testid="git-request-counts">{countsText(counts)}</p>
              {requestNote && <p className="git-bound" data-testid="git-requests-bound">{requestNote}</p>}
              {resolved.length === 0
                ? <p className="git-empty" data-testid="git-requests-empty">
                    No merge requests have been opened for this project.
                  </p>
                : filtered.requests.length === 0
                  ? <p className="git-nomatch">No matching entries in this list.</p>
                  : <div className="git-reclist" data-testid="git-requests">
                      {filtered.requests.map(renderRequestRow)}
                    </div>}
            </section>
          </div>}
    </section>
  </section>;
}
