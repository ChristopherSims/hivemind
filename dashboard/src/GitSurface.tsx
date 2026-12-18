import {useEffect, useRef, useState} from "react";

import {ApiError, api} from "./api";
import {
  AuditEntry,
  GitAvailability,
  MergeRequestView,
  RepositoryView,
  auditBoundNote,
  auditDetail,
  auditLabel,
  gitAvailability,
  mergeRequestBoundNote,
  mergeRequestCounts,
  mergeRequestLabel,
  shortOid,
} from "./git-surface";
import "./git-surface.css";
import "./primitives.css";

const AUDIT_LIMIT = 50;

type State =
  | {kind: "loading"}
  | {kind: "disabled" | "uninitialized" | "failed"}
  | {kind: "ready"; repository: RepositoryView};

/**
 * Read-only repository panel: branch, head, transport, recent recorded actions, and
 * merge requests.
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
  const onErrorRef = useRef(onError);
  useEffect(() => { onErrorRef.current = onError; }, [onError]);

  useEffect(() => {
    let live = true;
    const controller = new AbortController();
    setState({kind: "loading"});
    setAudit([]);
    setRequests([]);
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
        if (kind !== "ready") setState({kind});
        if (kind === "failed") {
          const status = cause instanceof ApiError ? cause.status : 0;
          const code = cause instanceof ApiError && cause.code ? ` ${cause.code}` : "";
          onErrorRef.current?.(`The repository could not be read (${status}${code}).`);
        }
      });
    return () => { live = false; controller.abort(); };
  }, [project]);

  if (state.kind === "disabled") return null;
  if (state.kind === "loading") {
    return <section className="git-surface" aria-busy="true">
      <h3>Repository</h3>
      <p className="muted">Reading the repository…</p>
    </section>;
  }
  if (state.kind === "uninitialized") {
    return <section className="git-surface" data-testid="git-surface">
      <h3>Repository</h3>
      <p className="git-note" data-testid="git-uninitialized">
        This project has no repository yet. Git collaboration is available here, but
        nothing has been initialized for this project, so there is no branch, history or
        audit trail to show.
      </p>
    </section>;
  }
  if (state.kind !== "ready") {
    return <section className="git-surface" data-testid="git-surface">
      <h3>Repository</h3>
      <p className="git-error" role="alert" data-testid="git-error">
        The repository could not be read.
      </p>
    </section>;
  }

  const {repository} = state;
  const counts = mergeRequestCounts(requests);
  const auditNote = auditBoundNote(audit.length, AUDIT_LIMIT);
  const requestNote = mergeRequestBoundNote(requests.length);
  return <section className="git-surface" data-testid="git-surface">
    <h3>Repository</h3>
    <dl className="git-facts" data-testid="git-facts">
      <div><dt>Protected branch</dt><dd>{repository.protected_branch || "unknown"}</dd></div>
      <div><dt>Head</dt><dd><code title={repository.main_oid || "unknown"}>
        {shortOid(repository.main_oid)}</code></dd></div>
      <div><dt>Transport</dt><dd>{repository.transport || "unknown"}</dd></div>
    </dl>

    <h4>Recorded actions</h4>
    {audit.length === 0
      ? <p className="muted" data-testid="git-audit-empty">No actions are recorded for this project.</p>
      : <ul className="git-list" data-testid="git-audit">
          {audit.map(entry => <li key={entry.id}>
            <span className="git-action">{auditLabel(entry)}</span>
            {auditDetail(entry) && <code className="git-detail">{auditDetail(entry)}</code>}
            <time className="git-time" dateTime={entry.at}>{entry.at}</time>
          </li>)}
        </ul>}
    {auditNote && <p className="muted">{auditNote}</p>}

    <h4>Merge requests</h4>
    {requests.length === 0
      ? <p className="muted" data-testid="git-requests-empty">
          No merge requests have been opened for this project.</p>
      : <>
        <p className="muted" data-testid="git-request-counts">
          {counts.open} open, {counts.merged} merged
          {counts.other ? `, ${counts.other} in another state` : ""}.
        </p>
        <ul className="git-list" data-testid="git-requests">
          {requests.map(request => <li key={request.id}>
            <span>{mergeRequestLabel(request)}</span>
            <span className="git-status chip">{request.status ?? "unknown"}</span>
          </li>)}
        </ul>
      </>}
    {requestNote && <p className="muted">{requestNote}</p>}
  </section>;
}
