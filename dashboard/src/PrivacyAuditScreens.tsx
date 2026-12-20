// Operator privacy & audit screens for /projects/{id}/privacy.
//
// Ledger / Table Console: one sticky-header sortable ledger per section
// (permission review, retention, exports, audit) with derived summaries from
// the real API payload, a row detail drawer, and target-bound confirmations.
//
// All data comes from the canonical privacy-audit endpoints; destructive and
// sensitive actions require a typed, target-bound confirmation and reuse the
// canonical ACL/deletion lifecycle. Async safety model:
//
// * Scope identity (project + role + permissionKey) is recomputed every render
//   and mirrored into a ref synchronously, so a role/project/session change
//   masks previously loaded evidence *during the same render* -- nothing stale
//   is ever painted while the passive reload is still in flight.
// * Read tickets: every load increments a read epoch; only the newest ticket
//   for the current scope may write state. A healthy same-scope refresh
//   (e.g. a shared SSE invalidation after our own canonical write) is not an
//   actor change: data reloads, statuses survive, actions stay available.
// * Action tickets: every action captures the current action epoch. A scope
//   change, a refresh, a selection change or unmount invalidates it, its late
//   completion is dropped, and `busy` is reset by the scope effect so no
//   fenced `finally` can strand the UI.
// * Fail closed: any read/auth failure clears every scoped section.
// * Status retention: a healthy refresh drops unconfirmed previews and typed
//   confirmations (the revision may have moved) but keeps completed-action
//   statuses; a scope change, a failed read or a non-operator clears statuses,
//   selection and drawer state too, so an A -> B -> A revisit starts clean.
import {useCallback, useEffect, useId, useRef, useState, type ReactNode} from "react";
import {Search} from "lucide-react";
import {api} from "./api";
import {
  AuditEvent, AuditHistory, DeletionPreview, ExportDescriptor, ExportList,
  LedgerSort, PermissionResource, PermissionsReview, RetentionCapabilities,
  RetentionCapability, auditSearchText, auditSummary, capabilityLabel,
  capabilitySearchText, confirmationMatches, cycleSort, deletionConfirmation,
  deletionPath, exportConfirmation, exportSearchText, exportSummary,
  filterRows, normalizeAudit, normalizeExports, normalizePermissions,
  normalizePreview, normalizeRetention, permissionSearchText, permissionSummary,
  policySummary, retentionOrder, retentionSummary, sortRows,
} from "./privacy-audit";
import "./privacy-audit.css";
import "./primitives.css";

export type PrivacyAuditAgent = {
  id: string;
  display_name: string;
  base_color_token?: string;
  effective_role?: string;
};

export type PrivacyAuditScreensProps = {
  project: string;
  role: string;
  agents?: PrivacyAuditAgent[];
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
  onOpenAgent?: (id: string) => void;
};

type Tab = "permissions" | "retention" | "exports" | "audit";
type DrawerKind = "permission" | "retention" | "export" | "audit";
type DrawerTarget = {kind: DrawerKind; id: string};

const TAB_ORDER: Tab[] = ["permissions", "retention", "exports", "audit"];
const TAB_LABELS: Record<Tab, string> = {
  permissions: "Permission review",
  retention: "Retention & deletion",
  exports: "Exports",
  audit: "Audit history",
};
const DRAWER_LABELS: Record<DrawerKind, string> = {
  permission: "Resource policy",
  retention: "Retention capability",
  export: "Export descriptor",
  audit: "Audit event",
};
const OPERATOR_ROLES = ["admin", "human"];
const EMPTY_QUERIES: Record<Tab, string> = {
  permissions: "", retention: "", exports: "", audit: "",
};
const EMPTY_SORTS: Record<Tab, LedgerSort> = {
  permissions: null, retention: null, exports: null, audit: null,
};

type CapabilityRow = {name: string; capability: RetentionCapability};

const PERMISSION_COMPARE: Record<string, (a: PermissionResource, b: PermissionResource) => number> = {
  resource: (a, b) => a.resource_id.localeCompare(b.resource_id),
  kind: (a, b) => a.kind.localeCompare(b.kind) || a.resource_id.localeCompare(b.resource_id),
  title: (a, b) => (a.title ?? "").localeCompare(b.title ?? "")
    || a.resource_id.localeCompare(b.resource_id),
  revision: (a, b) => (a.revision - b.revision) || a.resource_id.localeCompare(b.resource_id),
  policy: (a, b) => policySummary(a.policy).localeCompare(policySummary(b.policy))
    || a.resource_id.localeCompare(b.resource_id),
};

const CAPABILITY_COMPARE: Record<string, (a: CapabilityRow, b: CapabilityRow) => number> = {
  capability: (a, b) => a.name.localeCompare(b.name),
  status: (a, b) => (Number(b.capability.supported) - Number(a.capability.supported))
    || a.name.localeCompare(b.name),
  mechanism: (a, b) => (a.capability.mechanism ?? a.capability.reason ?? "")
    .localeCompare(b.capability.mechanism ?? b.capability.reason ?? ""),
  semantics: (a, b) => (a.capability.semantics ?? "").localeCompare(b.capability.semantics ?? ""),
};

const EXPORT_COMPARE: Record<string, (a: ExportDescriptor, b: ExportDescriptor) => number> = {
  descriptor: (a, b) => a.id.localeCompare(b.id),
  created: (a, b) => a.created_at.localeCompare(b.created_at),
  status: (a, b) => a.state.localeCompare(b.state),
};

const AUDIT_COMPARE: Record<string, (a: AuditEvent, b: AuditEvent) => number> = {
  timestamp: (a, b) => a.time.localeCompare(b.time) || a.resource_id.localeCompare(b.resource_id),
  operation: (a, b) => a.operation.localeCompare(b.operation)
    || a.resource_id.localeCompare(b.resource_id),
  resource: (a, b) => a.resource_id.localeCompare(b.resource_id),
  kind: (a, b) => a.resource_kind.localeCompare(b.resource_kind)
    || a.resource_id.localeCompare(b.resource_id),
  actor: (a, b) => a.principal_role.localeCompare(b.principal_role)
    || a.resource_id.localeCompare(b.resource_id),
};

/** State tagged with the scope that produced it; reads mask foreign scopes synchronously. */
function useScoped<T>(scopeKey: string, keyRef: {current: string}, initial: T) {
  const [state, setState] = useState<{key: string; value: T}>({key: scopeKey, value: initial});
  const set = useCallback((value: T) => {
    setState({key: keyRef.current, value});
  }, [keyRef]);
  return [state.key === scopeKey ? state.value : initial, set] as const;
}

function SortTh(props: {
  label: string;
  column: string;
  sort: LedgerSort;
  onSort: (column: string) => void;
}) {
  const {label, column, sort, onSort} = props;
  const activeSort = sort !== null && sort.key === column ? sort : null;
  const ariaSort: "ascending" | "descending" | "none" =
    activeSort ? (activeSort.dir === "asc" ? "ascending" : "descending") : "none";
  return <th scope="col" data-col={column} aria-sort={ariaSort}
    className="pa-th">
    <button type="button" className="pa-sort" data-sort={column}
      onClick={() => onSort(column)}>
      {label}
      <span className="pa-arrow" aria-hidden="true">
        {activeSort ? (activeSort.dir === "asc" ? "↑" : "↓") : ""}
      </span>
    </button>
  </th>;
}

function MetaRow({label, children, stack = false}: {
  label: string; children: ReactNode; stack?: boolean;
}) {
  return <div className={stack ? "pa-meta-row pa-meta-row-stack" : "pa-meta-row"}>
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>;
}

function SummaryBar({label, items}: {
  label: string; items: {k: string; v: string; mono?: boolean}[];
}) {
  return <div className="pa-summary" aria-label={label}>
    {items.map(item => <span key={item.k} className="pa-sum-item">
      <span className="pa-sum-k">{item.k}</span>
      <span className={item.mono ? "pa-sum-v pa-mono" : "pa-sum-v"}>{item.v}</span>
    </span>)}
  </div>;
}

function Notice({kind, tag, children, testId}: {
  kind: "warn" | "err" | "ok"; tag: string; children: ReactNode; testId?: string;
}) {
  return <div className={`pa-notice pa-notice-${kind}`} data-testid={testId}
    role={kind === "err" ? "alert" : "status"}>
    <span className="pa-notice-tag">{tag}</span>
    <span className="pa-notice-body">{children}</span>
  </div>;
}

export function PrivacyAuditScreens({project, role, agents = [], refreshVersion = 0,
                                     permissionKey = "", onError, onOpenAgent}: PrivacyAuditScreensProps) {
  const [tab, setTab] = useState<Tab>("permissions");
  const [busy, setBusy] = useState(false);
  const [drawer, setDrawer] = useState<DrawerTarget | null>(null);
  const [queries, setQueries] = useState<Record<Tab, string>>({...EMPTY_QUERIES});
  const [sorts, setSorts] = useState<Record<Tab, LedgerSort>>({...EMPTY_SORTS});
  const drawerTitleId = useId();
  const drawerCloseRef = useRef<HTMLButtonElement | null>(null);
  const drawerReturnFocus = useRef<HTMLElement | null>(null);

  // Scope identity, updated synchronously on every render: completions compare
  // against this ref, so an authority change invalidates them immediately.
  const scopeKey = `${project}:${role}:${permissionKey}`;
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const previousScope = useRef(scopeKey);
  const mounted = useRef(true);
  const readEpoch = useRef(0);
  const actionEpoch = useRef(0);
  const selectionRef = useRef("");
  // Frozen per reviewed action: a confirmation cannot be replayed by a later click.
  const deleteKey = useRef<string | null>(null);
  const exportKey = useRef<string | null>(null);
  // Host callbacks may be inline; keep them out of effect dependency sets.
  const callbacks = useRef({onError, onOpenAgent});
  callbacks.current = {onError, onOpenAgent};
  const reportError = useCallback((message: string) => {
    callbacks.current.onError?.(message);
  }, []);

  const [permissions, setPermissions] = useScoped<PermissionsReview | null>(scopeKey, scopeRef, null);
  const [audit, setAudit] = useScoped<AuditHistory | null>(scopeKey, scopeRef, null);
  const [retention, setRetention] = useScoped<RetentionCapabilities | null>(scopeKey, scopeRef, null);
  const [exports_, setExports] = useScoped<ExportList | null>(scopeKey, scopeRef, null);
  const [preview, setPreview] = useScoped<DeletionPreview | null>(scopeKey, scopeRef, null);
  const [error, setError] = useScoped(scopeKey, scopeRef, "");
  const [selectedResource, setSelectedResource] = useScoped(scopeKey, scopeRef, "");
  const [deleteConfirm, setDeleteConfirm] = useScoped(scopeKey, scopeRef, "");
  const [deleteStatus, setDeleteStatus] = useScoped(scopeKey, scopeRef, "");
  const [exportConfirm, setExportConfirm] = useScoped(scopeKey, scopeRef, "");
  const [exportStatus, setExportStatus] = useScoped(scopeKey, scopeRef, "");

  const isOperator = OPERATOR_ROLES.includes(role);

  const clearData = useCallback(() => {
    setPermissions(null); setAudit(null); setRetention(null); setExports(null);
  }, [setPermissions, setAudit, setRetention, setExports]);
  const clearActions = useCallback(() => {
    // Healthy refresh drops unconfirmed previews/confirmations only; completed
    // action statuses stay with the scope so the operator can still read them.
    setPreview(null); setDeleteConfirm("");
    setExportConfirm("");
    deleteKey.current = null; exportKey.current = null;
  }, [setPreview, setDeleteConfirm, setExportConfirm]);

  const closeDrawer = useCallback(() => {
    if (drawer?.kind === "permission") {
      setPreview(null); setDeleteConfirm(""); deleteKey.current = null;
    }
    setDrawer(null);
  }, [drawer, setPreview, setDeleteConfirm]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      actionEpoch.current += 1;  // invalidate in-flight actions after unmount
    };
  }, []);

  useEffect(() => {
    // New scope or refresh: cancel in-flight reads/actions, free `busy` (a
    // fenced finally cannot), and drop unconfirmed previews/confirmations.
    const key = scopeKey;
    const scopeChanged = previousScope.current !== key;
    previousScope.current = key;
    readEpoch.current += 1;
    actionEpoch.current += 1;
    const ticket = readEpoch.current;
    setBusy(false);
    clearActions();
    setError("");
    if (scopeChanged) {
      // A different project/role/session never inherits loaded evidence or a
      // completed status, selected delete target, open drawer or filter state.
      clearData();
      setDeleteStatus("");
      setExportStatus("");
      setSelectedResource("");
      selectionRef.current = "";
      setDrawer(null);
      setQueries({...EMPTY_QUERIES});
      setSorts({...EMPTY_SORTS});
    }
    const live = () => mounted.current && scopeRef.current === key && readEpoch.current === ticket;
    if (!project || !isOperator) {
      clearData();
      setExportStatus("");
      setDeleteStatus("");
      setSelectedResource("");
      selectionRef.current = "";
      setDrawer(null);
      return;
    }
    async function load() {
      try {
        const encoded = encodeURIComponent(project);
        const [perms, auditData, retentionData, exportData] = await Promise.all([
          api<unknown>(`projects/${encoded}/privacy-audit/permissions`),
          api<unknown>(`projects/${encoded}/privacy-audit/audit`),
          api<unknown>(`projects/${encoded}/privacy-audit/retention`),
          api<unknown>(`projects/${encoded}/privacy-audit/exports`),
        ]);
        if (!live()) return;
        setPermissions(normalizePermissions(perms));
        setAudit(normalizeAudit(auditData));
        setRetention(normalizeRetention(retentionData));
        setExports(normalizeExports(exportData));
        setError("");
      } catch (failure) {
        if (!live()) return;
        // Fail closed: never keep this scope's (possibly unauthorized) data on screen.
        clearData(); clearActions();
        setExportStatus(""); setDeleteStatus(""); setSelectedResource("");
        selectionRef.current = ""; setDrawer(null);
        const message = String(failure);
        setError(message);
        reportError(message);
      }
    }
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey, refreshVersion, isOperator, project]);

  // Drawer focus management: focus the close button on open, restore the row
  // that opened the drawer on close, and close on Escape.
  useEffect(() => {
    if (!drawer) return;
    drawerReturnFocus.current = document.activeElement as HTMLElement | null;
    drawerCloseRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (drawer.kind === "permission") {
          setPreview(null); setDeleteConfirm(""); deleteKey.current = null;
        }
        setDrawer(null);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      drawerReturnFocus.current?.focus?.();
      drawerReturnFocus.current = null;
    };
  }, [drawer, setPreview, setDeleteConfirm]);

  /** Guard for action completions: current scope, current action epoch, still mounted. */
  const actionLive = useCallback((key: string, ticket: number) =>
    mounted.current && scopeRef.current === key && actionEpoch.current === ticket, []);

  const agentName = useCallback((id: string) =>
    agents.find(agent => agent.id === id)?.display_name ?? id, [agents]);

  const resourceGrants = useCallback((item: PermissionResource) => {
    return [...new Set([
      ...item.policy.reader_agent_ids,
      ...item.policy.contributor_agent_ids,
    ])];
  }, []);

  const openDrawer = useCallback((target: DrawerTarget) => {
    setDrawer(target);
  }, []);

  function updateQuery(name: Tab, value: string) {
    setQueries(current => ({...current, [name]: value}));
  }

  function clearQuery(name: Tab) {
    setQueries(current => ({...current, [name]: ""}));
  }

  function toggleSort(name: Tab, column: string) {
    setSorts(current => ({...current, [name]: cycleSort(current[name], column)}));
  }

  function selectDeletionTarget(resourceId: string) {
    // A selection change cancels any reviewed preview for the old target.
    setSelectedResource(resourceId);
    selectionRef.current = resourceId;
    setPreview(null); setDeleteConfirm(""); setDeleteStatus("");
    deleteKey.current = null;
  }

  async function runPreview(resourceId: string) {
    const key = scopeKey;
    const ticket = actionEpoch.current;
    selectionRef.current = resourceId;
    setBusy(true); setDeleteStatus(""); setPreview(null); setDeleteConfirm("");
    deleteKey.current = null;
    const live = () => actionLive(key, ticket) && selectionRef.current === resourceId;
    try {
      const raw = await api<unknown>(
        `projects/${encodeURIComponent(project)}/privacy-audit/deletion-preview` +
        `?resource_id=${encodeURIComponent(resourceId)}`);
      if (!live()) return;  // stale: scope changed, refreshed, or selection moved on
      const normalized = normalizePreview(raw);
      if (!normalized || normalized.project_id !== project) {
        throw new Error("deletion preview did not match this project");
      }
      setPreview(normalized);
      // Freeze the idempotency key at review time; it is used exactly once.
      deleteKey.current = crypto.randomUUID();
    } catch (failure) {
      if (!live()) return;
      setPreview(null); deleteKey.current = null;
      setError(String(failure)); reportError(String(failure));
    } finally {
      if (actionLive(key, ticket)) setBusy(false);
    }
  }

  async function runDelete() {
    if (!preview || !deleteKey.current) return;
    const path = deletionPath(preview);
    if (!path) return;
    if (!confirmationMatches(deleteConfirm, deletionConfirmation(preview.resource_id))) return;
    const key = scopeKey;
    const ticket = actionEpoch.current;
    const frozenKey = deleteKey.current;
    const target = preview.resource_id;
    const revision = preview.revision;
    const fromDrawer = drawer?.kind === "permission" && drawer.id === target;
    setBusy(true);
    try {
      await api(path, "DELETE", {expected_revision: revision}, undefined, frozenKey);
      if (!actionLive(key, ticket)) return;
      deleteKey.current = null;
      setPreview(null); setSelectedResource(""); selectionRef.current = ""; setDeleteConfirm("");
      setDeleteStatus(`Deleted ${target}: logically deleted, content history purged, ` +
        "derived index cleanup pending, dependent memories invalidated (not erased).");
      if (fromDrawer) {
        setDrawer(null);
        setTab("retention");
      }
      // Re-read canonical state; never trust the local copy after a mutation.
      const encoded = encodeURIComponent(project);
      const [perms, auditData] = await Promise.all([
        api<unknown>(`projects/${encoded}/privacy-audit/permissions`),
        api<unknown>(`projects/${encoded}/privacy-audit/audit`),
      ]);
      if (!actionLive(key, ticket)) return;
      setPermissions(normalizePermissions(perms));
      setAudit(normalizeAudit(auditData));
    } catch (failure) {
      if (!actionLive(key, ticket)) return;
      setDeleteStatus("");
      setPreview(null); setDeleteConfirm(""); deleteKey.current = null;
      setError(`${String(failure)}. Review the affected scope again before retrying.`);
      reportError(String(failure));
    } finally {
      if (actionLive(key, ticket)) setBusy(false);
    }
  }

  async function runExportCreate() {
    if (!confirmationMatches(exportConfirm, exportConfirmation(project))) return;
    const key = scopeKey;
    const ticket = actionEpoch.current;
    if (!exportKey.current) exportKey.current = crypto.randomUUID();
    const frozenKey = exportKey.current;
    setBusy(true);
    try {
      await api(`projects/${encodeURIComponent(project)}/privacy-audit/exports`, "POST",
        {confirmation: exportConfirmation(project)}, undefined, frozenKey);
      if (!actionLive(key, ticket)) return;
      exportKey.current = null;
      setExportConfirm("");
      const raw = await api<unknown>(`projects/${encodeURIComponent(project)}/privacy-audit/exports`);
      if (!actionLive(key, ticket)) return;
      setExports(normalizeExports(raw));
      setExportStatus("Export descriptor created. Download regenerates the payload from " +
        "current, authorized records and re-checks your access.");
    } catch (failure) {
      if (!actionLive(key, ticket)) return;
      setError(String(failure)); reportError(String(failure));
    } finally {
      if (actionLive(key, ticket)) setBusy(false);
    }
  }

  async function runExportDownload(exportId: string) {
    // Explicit user action: the network read and the browser download both
    // happen only inside this click handler, and only while this mounted
    // component still owns the scope that started them.
    const key = scopeKey;
    const ticket = actionEpoch.current;
    setBusy(true);
    try {
      const payload = await api<unknown>(`privacy-exports/${encodeURIComponent(exportId)}/download`);
      if (!actionLive(key, ticket)) return;  // unmounted, rescoped or refreshed: save nothing
      const blob = new Blob([JSON.stringify(payload, null, 2)], {type: "application/json"});
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `privacy-audit-export-${exportId.slice(-8)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setExportStatus(`Downloaded export ${exportId} (${blob.size} bytes). ` +
        "The file was regenerated from current authorized records; sharing it is your responsibility.");
    } catch (failure) {
      if (!actionLive(key, ticket)) return;
      setError(String(failure)); reportError(String(failure));
    } finally {
      if (actionLive(key, ticket)) setBusy(false);
    }
  }

  function renderDeletionReview(current: DeletionPreview) {
    return <div className="pa-preview" data-testid="pa-preview">
      {!current.deletable && <p className="pa-warning">
        {current.unsupported_reason ?? "This resource is not deletable through the canonical lifecycle."}
      </p>}
      {current.deletable && <>
        <p className="pa-preview-title">Deleting{" "}
          <code className="pa-mono">{current.resource_id}</code>{" "}
          ({current.kind}, revision {current.revision}):</p>
        <ul className="pa-consequences">
          {current.consequences.map(item => <li key={item}>{item}</li>)}
        </ul>
        <p className="pa-not-performed">Not performed: {current.not_performed.join("; ")}.</p>
        {current.dependent_count > 0 && <>
          <p className="pa-dep-title">{current.dependent_count} dependent{" "}
            {current.dependent_count === 1 ? "memory" : "memories"} will be invalidated (not erased)
            {current.dependents_truncated ? " (list truncated)" : ""}:</p>
          <ul className="pa-deps">
            {current.dependent_memories.map(item => <li key={item.id}>
              <code className="pa-mono">{item.id}</code>
              {item.title ? ` ${item.title}` : ""} · {item.effect}
            </li>)}
          </ul>
        </>}
        <div className="pa-confirm">
          <label className="pa-confirm-label">
            Type <code className="pa-mono">{deletionConfirmation(current.resource_id)}</code> to confirm
            <input aria-label="Deletion confirmation" value={deleteConfirm} disabled={busy}
              autoComplete="off" spellCheck={false}
              onChange={event => setDeleteConfirm(event.target.value)}/>
          </label>
          <p className="pa-hint" data-tone={
            deleteConfirm && !confirmationMatches(deleteConfirm, deletionConfirmation(current.resource_id))
              ? "bad" : deleteConfirm ? "ok" : ""}>
            {busy ? "Canonical delete in flight. No retry is issued automatically."
              : !deleteConfirm
                ? "Type the exact confirmation string. The delete is revision-fenced and uses the canonical lifecycle only."
                : confirmationMatches(deleteConfirm, deletionConfirmation(current.resource_id))
                  ? "Confirmation matches. Deletion is enabled."
                  : "Confirmation does not match the target string."}
          </p>
          <div className="pa-drawer-actions">
            <button type="button" className="pa-btn pa-btn-danger" disabled={busy ||
              !confirmationMatches(deleteConfirm, deletionConfirmation(current.resource_id))}
              onClick={() => void runDelete()}>Delete via canonical lifecycle</button>
          </div>
        </div>
      </>}
    </div>;
  }

  function renderPermissionPanel() {
    return <div className="pa-panel" id="pa-panel-permissions" role="tabpanel"
      aria-labelledby="pa-tab-permissions" data-testid="pa-permissions">
      {!permissions && !error && <p className="pa-muted">Loading current access policies...</p>}
      {permissions && (() => {
        const summary = permissionSummary(permissions);
        const query = queries.permissions;
        const filtered = filterRows(permissions.resources, query, permissionSearchText);
        const rows = sortRows(filtered, sorts.permissions, PERMISSION_COMPARE);
        const grantTotal = summary.agentGrants;
        return <>
          <p className="pa-admin-line">{permissions.administration ||
            "Policies are changed only via PUT /v1/resources/{resource_id}/access (expected revisions apply)."}</p>
          {permissions.truncated && <Notice kind="warn" tag="truncated" testId="pa-truncated">
            Showing the first {permissions.resources.length} resources; the list is truncated.
          </Notice>}
          <SummaryBar label="Derived resource summary" items={[
            {k: "Resources", v: String(summary.resources)},
            {k: "Boards", v: String(summary.boards)},
            {k: "Board posts", v: String(summary.boardPosts)},
            {k: "Teams", v: String(summary.teams)},
            {k: "Agent grants", v: String(grantTotal)},
            {k: "Project", v: summary.projectId || "unknown", mono: true},
          ]}/>
          <div className="pa-block-head">
            <h2 className="pa-block-title">Teams</h2>
            <span className="pa-block-meta">{summary.teams} {summary.teams === 1 ? "team" : "teams"}</span>
          </div>
          {permissions.teams.length === 0 && <p className="pa-empty-line">No teams in this project.</p>}
          <ul className="pa-teams">
            {permissions.teams.map(team => <li key={team.id} className="pa-team" data-testid="pa-team">
              <strong>{team.title ?? team.id}</strong>
              <span className={`pa-chip ${team.active ? "pa-chip-ok" : "pa-chip-warn"}`}>
                {team.active ? "active" : "inactive"}
              </span>
              <span className="pa-muted"> {team.member_agent_ids.length} member
                {team.member_agent_ids.length === 1 ? "" : "s"} · revision {team.revision}</span>
            </li>)}
          </ul>
          <div className="pa-block-head">
            <h2 className="pa-block-title">Resource policies</h2>
            <span className="pa-block-meta">read-only ledger</span>
          </div>
          <div className="pa-toolbar" role="group" aria-label="Resource policy filter controls">
            <span className="pa-search">
              <Search className="pa-search-ico" aria-hidden="true"/>
              <input type="search" aria-label="Filter resource policies"
                placeholder="Filter by resource id, kind, title or policy"
                autoComplete="off" value={query}
                onChange={event => updateQuery("permissions", event.target.value)}/>
            </span>
            {query && <button type="button" className="pa-btn pa-btn-ghost pa-btn-small"
              onClick={() => clearQuery("permissions")}>Clear filter</button>}
            <span className="pa-rows-count" aria-live="polite">
              {query ? `${rows.length} of ${permissions.resources.length} rows match`
                : `${rows.length} of ${permissions.resources.length} rows`}
            </span>
          </div>
          <div className="pa-table-scroll pa-table-scroll-permission" data-testid="pa-permission-scroll">
            <table className="pa-ledger pa-ledger-permission" aria-label="Resource policies ledger">
              <thead>
                <tr>
                  <SortTh label="Resource" column="resource" sort={sorts.permissions}
                    onSort={column => toggleSort("permissions", column)}/>
                  <SortTh label="Kind" column="kind" sort={sorts.permissions}
                    onSort={column => toggleSort("permissions", column)}/>
                  <SortTh label="Title" column="title" sort={sorts.permissions}
                    onSort={column => toggleSort("permissions", column)}/>
                  <SortTh label="Revision" column="revision" sort={sorts.permissions}
                    onSort={column => toggleSort("permissions", column)}/>
                  <SortTh label="Policy" column="policy" sort={sorts.permissions}
                    onSort={column => toggleSort("permissions", column)}/>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr className="pa-empty-row">
                  <td colSpan={5}>
                    <p className="pa-empty-title">{query
                      ? `No resources match "${query}".`
                      : "No resources in this project ledger."}</p>
                    {query && <button type="button" className="pa-btn pa-btn-small"
                      onClick={() => clearQuery("permissions")}>Clear filter</button>}
                  </td>
                </tr>}
                {rows.map(item => {
                  const grants = resourceGrants(item);
                  const selected = drawer?.kind === "permission" && drawer.id === item.resource_id;
                  return <tr key={item.resource_id} className="pa-row" data-testid="pa-resource"
                    data-resource-id={item.resource_id} data-row="permission"
                    aria-selected={selected ? "true" : "false"}
                    onClick={() => openDrawer({kind: "permission", id: item.resource_id})}>
                    <td>
                      <button type="button" className="pa-idlink pa-mono" aria-haspopup="dialog"
                        onClick={event => { event.stopPropagation();
                          openDrawer({kind: "permission", id: item.resource_id}); }}>
                        {item.resource_id}
                      </button>
                    </td>
                    <td><span className="pa-chip">{item.kind}</span></td>
                    <td>{item.title ?? <span className="pa-dim">(no title)</span>}</td>
                    <td className="pa-mono">revision {item.revision}</td>
                    <td className="pa-policy-cell">
                      <span>{policySummary(item.policy)}</span>
                      {grants.length > 0 && <span className="pa-grants">Agent grants:{" "}
                        {grants.map(id => <button key={id} type="button" className="pa-link"
                          onClick={event => { event.stopPropagation();
                            callbacks.current.onOpenAgent?.(id); }}>{agentName(id)}</button>)}
                      </span>}
                    </td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
          <p className="pa-table-hint">Click a row to open the detail drawer. Headers sort ascending,
            descending, then default order. Rows scroll inside the ledger and headers stay pinned.</p>
        </>;
      })()}
    </div>;
  }

  function renderRetentionPanel() {
    return <div className="pa-panel" id="pa-panel-retention" role="tabpanel"
      aria-labelledby="pa-tab-retention" data-testid="pa-retention">
      {!retention && !error && <p className="pa-muted">Loading retention capabilities...</p>}
      {retention && (() => {
        const summary = retentionSummary(retention);
        const allRows: CapabilityRow[] = retentionOrder()
          .map(name => ({name, capability: retention.capabilities[name]}))
          .filter((row): row is CapabilityRow => Boolean(row.capability));
        const query = queries.retention;
        const filtered = filterRows(allRows, query,
          row => capabilitySearchText(row.name, row.capability));
        const rows = sortRows(filtered, sorts.retention, CAPABILITY_COMPARE);
        const deletable = (permissions?.resources ?? []).filter(item => item.deletable_via);
        const selectedStillValid = deletable.some(item => item.resource_id === selectedResource);
        return <>
          <SummaryBar label="Derived capability summary" items={[
            {k: "Capabilities", v: String(summary.capabilities)},
            {k: "Supported", v: String(summary.supported)},
            {k: "Not supported", v: String(summary.notSupported)},
            {k: "Basis", v: "canonical lifecycle only"},
          ]}/>
          <div className="pa-block-head">
            <h2 className="pa-block-title">Capabilities</h2>
            <span className="pa-block-meta">what this build does and does not perform</span>
          </div>
          <div className="pa-toolbar" role="group" aria-label="Filter retention capabilities">
            <span className="pa-search">
              <Search className="pa-search-ico" aria-hidden="true"/>
              <input type="search" aria-label="Filter retention capabilities"
                placeholder="Filter by capability, status, mechanism or reason"
                autoComplete="off" value={query}
                onChange={event => updateQuery("retention", event.target.value)}/>
            </span>
            {query && <button type="button" className="pa-btn pa-btn-ghost pa-btn-small"
              onClick={() => clearQuery("retention")}>Clear filter</button>}
            <span className="pa-rows-count" aria-live="polite">
              {query ? `${rows.length} of ${allRows.length} rows match`
                : `${rows.length} of ${allRows.length} rows`}
            </span>
          </div>
          <div className="pa-table-scroll pa-table-scroll-retention" data-testid="pa-retention-scroll">
            <table className="pa-ledger pa-ledger-retention" aria-label="Retention capabilities ledger">
              <thead>
                <tr>
                  <SortTh label="Capability" column="capability" sort={sorts.retention}
                    onSort={column => toggleSort("retention", column)}/>
                  <SortTh label="Status" column="status" sort={sorts.retention}
                    onSort={column => toggleSort("retention", column)}/>
                  <SortTh label="Mechanism / reason" column="mechanism" sort={sorts.retention}
                    onSort={column => toggleSort("retention", column)}/>
                  <SortTh label="Semantics" column="semantics" sort={sorts.retention}
                    onSort={column => toggleSort("retention", column)}/>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr className="pa-empty-row">
                  <td colSpan={4}>
                    <p className="pa-empty-title">{query
                      ? `No capabilities match "${query}".`
                      : "No retention capabilities reported for this project."}</p>
                    {query && <button type="button" className="pa-btn pa-btn-small"
                      onClick={() => clearQuery("retention")}>Clear filter</button>}
                  </td>
                </tr>}
                {rows.map(row => {
                  const capability = row.capability;
                  const selected = drawer?.kind === "retention" && drawer.id === row.name;
                  return <tr key={row.name} className={capability.supported ? "pa-row" : "pa-row pa-row-muted"}
                    data-testid={`pa-cap-${row.name}`} data-row="retention"
                    aria-selected={selected ? "true" : "false"}
                    onClick={() => openDrawer({kind: "retention", id: row.name})}>
                    <td>
                      <button type="button" className="pa-idlink pa-idlink-plain"
                        aria-haspopup="dialog"
                        onClick={event => { event.stopPropagation();
                          openDrawer({kind: "retention", id: row.name}); }}>
                        {capabilityLabel(row.name)}
                      </button>
                    </td>
                    <td><span className={`pa-chip ${capability.supported ? "pa-chip-ok" : "pa-chip-warn"}`}>
                      {capability.supported ? "supported" : "not supported"}</span></td>
                    <td>{capability.supported
                      ? (capability.mechanism ?? <span className="pa-dim">not reported</span>)
                      : (capability.reason ?? <span className="pa-dim">not reported</span>)}</td>
                    <td>{capability.supported
                      ? (capability.semantics
                        ?? <span className="pa-dim">No separate semantics line; covered by logical deletion.</span>)
                      : <span className="pa-dim">Not available in this build; no control is offered.</span>}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
          <p className="pa-table-hint">Unsupported boundaries stay visible as not supported.
            No control is offered for them.</p>

          <div className="pa-delete-console" id="pa-delete-console">
            <div className="pa-block-head">
              <h2 className="pa-block-title">Delete a resource</h2>
              <span className="pa-block-meta">canonical lifecycle only</span>
            </div>
            <p className="pa-note">Deletion is logical deletion plus synchronous content-history purge
              with derived index invalidation queued. It is not physical erasure, a cache purge, or verified
              external-provider deletion. Review the affected scope first; dependent memories are
              invalidated, never silently erased.</p>
            <div className="pa-del-grid">
              <div className="pa-del-controls">
                <label className="pa-field-label" htmlFor="pa-delete-resource">Resource</label>
                <select id="pa-delete-resource" aria-label="Resource to delete"
                  value={selectedStillValid ? selectedResource : ""}
                  disabled={deletable.length === 0}
                  onChange={event => selectDeletionTarget(event.target.value)}>
                  <option value="">Select a deletable resource</option>
                  {deletable.map(item => <option key={item.resource_id} value={item.resource_id}>
                    {item.kind} · {item.title ?? item.resource_id}
                  </option>)}
                </select>
                <div>
                  <button type="button" className="pa-btn pa-btn-primary"
                    disabled={busy || !selectedStillValid}
                    onClick={() => void runPreview(selectedResource)}>Review affected scope</button>
                </div>
                <p className="pa-hint">{!deletable.length
                  ? "No deletable resources remain in this project ledger."
                  : !selectedStillValid
                    ? "Select a deletable resource to review deletion scope."
                    : preview
                      ? "Scope reviewed. Type the exact confirmation to enable deletion."
                      : "Review the affected scope before deleting. Nothing is deleted until the confirmation matches exactly."}</p>
              </div>
              <div className="pa-del-preview-wrap">
                {preview && renderDeletionReview(preview)}
              </div>
            </div>
            {deleteStatus && <p className="pa-status" data-testid="pa-delete-status" role="status">
              {deleteStatus}
            </p>}
          </div>
        </>;
      })()}
    </div>;
  }

  function renderExportsPanel() {
    return <div className="pa-panel" id="pa-panel-exports" role="tabpanel"
      aria-labelledby="pa-tab-exports" data-testid="pa-exports">
      {!exports_ && !error && <p className="pa-muted">Loading export descriptors...</p>}
      {exports_ && (() => {
        const summary = exportSummary(exports_);
        const query = queries.exports;
        const filtered = filterRows(exports_.exports, query, exportSearchText);
        const rows = sortRows(filtered, sorts.exports, EXPORT_COMPARE);
        return <>
          <p className="pa-note">Exports contain only whitelisted audit metadata and the current
            permission posture of resources you can see. The payload is regenerated and your access
            re-checked on every download. Nothing is uploaded or shared.</p>
          <div className="pa-export-form">
            <label className="pa-long-label" htmlFor="pa-export-confirm">
              Type <code className="pa-mono">{exportConfirmation(project)}</code> to create an export descriptor
            </label>
            <div className="pa-confirm-row">
              <input id="pa-export-confirm" type="text" aria-label="Export confirmation"
                value={exportConfirm} disabled={busy} autoComplete="off" spellCheck={false}
                onChange={event => { setExportConfirm(event.target.value); exportKey.current = null; }}/>
              <button type="button" className="pa-btn pa-btn-primary" disabled={busy ||
                !confirmationMatches(exportConfirm, exportConfirmation(project))}
                onClick={() => void runExportCreate()}>Create export descriptor</button>
            </div>
            <p className="pa-hint" data-tone={
              exportConfirm && !confirmationMatches(exportConfirm, exportConfirmation(project))
                ? "bad" : exportConfirm ? "ok" : ""}>
              {busy ? "Creating the descriptor with the current permission posture."
                : !exportConfirm
                  ? `Enter ${exportConfirmation(project)} exactly to enable creation.`
                  : confirmationMatches(exportConfirm, exportConfirmation(project))
                    ? "Confirmation matches. Creating the descriptor re-checks your access for the records it can include."
                    : `Confirmation does not match. Enter ${exportConfirmation(project)} exactly.`}
            </p>
          </div>
          {exportStatus && <p className="pa-status" data-testid="pa-export-status" role="status">
            {exportStatus}
          </p>}
          <SummaryBar label="Derived export summary" items={[
            {k: "Descriptors", v: String(summary.descriptors)},
            {k: "Available", v: String(summary.available)},
            {k: "Project", v: exports_.project_id || project, mono: true},
          ]}/>
          <div className="pa-block-head">
            <h2 className="pa-block-title">Export descriptors</h2>
            <span className="pa-block-meta">regenerated on every download</span>
          </div>
          <div className="pa-toolbar" role="group" aria-label="Filter export descriptors">
            <span className="pa-search">
              <Search className="pa-search-ico" aria-hidden="true"/>
              <input type="search" aria-label="Filter export descriptors"
                placeholder="Filter by descriptor id, created time or status"
                autoComplete="off" value={query}
                onChange={event => updateQuery("exports", event.target.value)}/>
            </span>
            {query && <button type="button" className="pa-btn pa-btn-ghost pa-btn-small"
              onClick={() => clearQuery("exports")}>Clear filter</button>}
            <span className="pa-rows-count" aria-live="polite">
              {query ? `${rows.length} of ${exports_.exports.length} rows match`
                : `${rows.length} of ${exports_.exports.length} rows`}
            </span>
          </div>
          <div className="pa-table-scroll pa-table-scroll-exports" data-testid="pa-exports-scroll">
            <table className="pa-ledger pa-ledger-exports" aria-label="Export descriptors ledger">
              <thead>
                <tr>
                  <SortTh label="Descriptor" column="descriptor" sort={sorts.exports}
                    onSort={column => toggleSort("exports", column)}/>
                  <SortTh label="Created" column="created" sort={sorts.exports}
                    onSort={column => toggleSort("exports", column)}/>
                  <SortTh label="Status" column="status" sort={sorts.exports}
                    onSort={column => toggleSort("exports", column)}/>
                  <th scope="col" className="pa-th pa-th-plain">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr className="pa-empty-row">
                  <td colSpan={4}>
                    <p className="pa-empty-title">{query
                      ? `No export descriptors match "${query}".`
                      : "No export descriptors yet."}</p>
                    {!query && <p className="pa-hint">Type the confirmation string above to create
                      the first descriptor for this project.</p>}
                    {query && <button type="button" className="pa-btn pa-btn-small"
                      onClick={() => clearQuery("exports")}>Clear filter</button>}
                  </td>
                </tr>}
                {rows.map(item => {
                  const selected = drawer?.kind === "export" && drawer.id === item.id;
                  return <tr key={item.id} className="pa-row" data-testid="pa-export"
                    data-export-id={item.id} data-row="exports"
                    aria-selected={selected ? "true" : "false"}
                    onClick={() => openDrawer({kind: "export", id: item.id})}>
                    <td>
                      <button type="button" className="pa-idlink pa-mono" aria-haspopup="dialog"
                        onClick={event => { event.stopPropagation();
                          openDrawer({kind: "export", id: item.id}); }}>
                        {item.id}
                      </button>
                    </td>
                    <td className="pa-mono">created {item.created_at || "unknown"}</td>
                    <td><span className="pa-chip pa-chip-ok">{item.state}</span></td>
                    <td>
                      <button type="button" className="pa-btn pa-btn-small" disabled={busy}
                        onClick={event => { event.stopPropagation();
                          void runExportDownload(item.id); }}>
                        Download (re-authorized)
                      </button>
                    </td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
          <p className="pa-table-hint">Click a row to open the detail drawer. Download re-checks your
            access and regenerates the payload.</p>
        </>;
      })()}
    </div>;
  }

  function renderAuditPanel() {
    return <div className="pa-panel" id="pa-panel-audit" role="tabpanel"
      aria-labelledby="pa-tab-audit" data-testid="pa-audit">
      {!audit && !error && <p className="pa-muted">Loading audit history...</p>}
      {audit && (() => {
        const summary = auditSummary(audit);
        const query = queries.audit;
        const filtered = filterRows(audit.events, query, auditSearchText);
        const rows = sortRows(filtered, sorts.audit, AUDIT_COMPARE);
        return <>
          <p className="pa-note">Canonical audit metadata only ({audit.scope.replaceAll("_", " ")}).
            Excludes: {audit.excludes.join(", ")}. Audit events are records, not permissions.</p>
          {audit.truncated && <Notice kind="warn" tag="truncated" testId="pa-audit-truncated">
            Showing the most recent {audit.events.length} events; history is truncated.
          </Notice>}
          <SummaryBar label="Derived audit summary" items={[
            {k: "Events", v: String(summary.events)},
            {k: "Operations", v: summary.operations.join(", ") || "none"},
            {k: "Kinds", v: summary.kinds.join(", ") || "none"},
            {k: "Actors", v: summary.actors.join(", ") || "none"},
          ]}/>
          <div className="pa-block-head">
            <h2 className="pa-block-title">Audit events</h2>
            <span className="pa-block-meta">read-only ledger</span>
          </div>
          <div className="pa-toolbar" role="group" aria-label="Filter audit events">
            <span className="pa-search">
              <Search className="pa-search-ico" aria-hidden="true"/>
              <input type="search" aria-label="Filter audit events"
                placeholder="Filter by timestamp, operation, resource, kind or actor"
                autoComplete="off" value={query}
                onChange={event => updateQuery("audit", event.target.value)}/>
            </span>
            {query && <button type="button" className="pa-btn pa-btn-ghost pa-btn-small"
              onClick={() => clearQuery("audit")}>Clear filter</button>}
            <span className="pa-rows-count" aria-live="polite">
              {query ? `${rows.length} of ${audit.events.length} rows match`
                : `${rows.length} of ${audit.events.length} rows`}
            </span>
          </div>
          <div className="pa-table-scroll pa-table-scroll-audit" data-testid="pa-audit-scroll">
            <table className="pa-ledger pa-ledger-audit" aria-label="Audit history ledger">
              <thead>
                <tr>
                  <SortTh label="Timestamp" column="timestamp" sort={sorts.audit}
                    onSort={column => toggleSort("audit", column)}/>
                  <SortTh label="Operation" column="operation" sort={sorts.audit}
                    onSort={column => toggleSort("audit", column)}/>
                  <SortTh label="Resource" column="resource" sort={sorts.audit}
                    onSort={column => toggleSort("audit", column)}/>
                  <SortTh label="Kind" column="kind" sort={sorts.audit}
                    onSort={column => toggleSort("audit", column)}/>
                  <SortTh label="Actor" column="actor" sort={sorts.audit}
                    onSort={column => toggleSort("audit", column)}/>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && <tr className="pa-empty-row">
                  <td colSpan={5}>
                    <p className="pa-empty-title">{query
                      ? `No audit events match "${query}".`
                      : "No audit events for this project yet."}</p>
                    {query && <button type="button" className="pa-btn pa-btn-small"
                      onClick={() => clearQuery("audit")}>Clear filter</button>}
                  </td>
                </tr>}
                {rows.map(event => {
                  const selected = drawer?.kind === "audit" && drawer.id === event.id;
                  return <tr key={event.id} className="pa-row" data-testid="pa-audit-event"
                    data-audit-id={event.id} data-row="audit"
                    aria-selected={selected ? "true" : "false"}
                    onClick={() => openDrawer({kind: "audit", id: event.id})}>
                    <td className="pa-mono">{event.time}</td>
                    <td><strong>{event.operation}</strong></td>
                    <td>
                      <button type="button" className="pa-idlink pa-mono" aria-haspopup="dialog"
                        onClick={rowEvent => { rowEvent.stopPropagation();
                          openDrawer({kind: "audit", id: event.id}); }}>
                        {event.resource_id}
                      </button>
                    </td>
                    <td>
                      <span className="pa-chip">{event.resource_kind}</span>{" "}
                      {event.resource_deleted &&
                        <span className="pa-chip pa-chip-danger">deleted</span>}
                    </td>
                    <td>by {event.principal_role}</td>
                  </tr>;
                })}
              </tbody>
            </table>
          </div>
          <p className="pa-table-hint">Click a row to open the audit detail drawer.
            A deleted badge appears only when a resource_deleted flag is present.</p>
        </>;
      })()}
    </div>;
  }

  function renderDrawerBody() {
    if (!drawer) return null;
    if (drawer.kind === "permission") {
      const resource = permissions?.resources.find(item => item.resource_id === drawer.id);
      if (!resource) {
        return <>
          <h2 className="pa-drawer-title" id={drawerTitleId}>Resource not found</h2>
          <p className="pa-hint">This resource is not present in the current permission ledger.</p>
        </>;
      }
      const grants = resourceGrants(resource);
      return <>
        <h2 className="pa-drawer-title pa-mono" id={drawerTitleId}>{resource.resource_id}</h2>
        <dl className="pa-meta">
          <MetaRow label="Kind"><span className="pa-chip">{resource.kind}</span></MetaRow>
          <MetaRow label="Title">{resource.title ?? <span className="pa-dim">(no title)</span>}</MetaRow>
          <MetaRow label="Revision">revision {resource.revision}</MetaRow>
          <MetaRow label="Policy">{policySummary(resource.policy)}</MetaRow>
          <MetaRow label="Agent grants">
            {grants.length === 0 ? <span className="pa-dim">none on this resource</span>
              : <span className="pa-policy-cell">{grants.map(id =>
                <button key={id} type="button" className="pa-link"
                  onClick={() => callbacks.current.onOpenAgent?.(id)}>{agentName(id)}</button>)}</span>}
          </MetaRow>
          <MetaRow label="Deletable via">
            {resource.deletable_via ?? <span className="pa-dim">not offered</span>}
          </MetaRow>
        </dl>
        <p className="pa-drawer-note">{permissions?.administration ||
          "Policies are changed only via PUT /v1/resources/{resource_id}/access (expected revisions apply)."}</p>
        {resource.deletable_via ? <>
          <div className="pa-drawer-actions">
            <button type="button" className="pa-btn pa-btn-primary" disabled={busy}
              onClick={() => {
                setSelectedResource(resource.resource_id);
                selectionRef.current = resource.resource_id;
                void runPreview(resource.resource_id);
              }}>Review deletion scope</button>
          </div>
          {preview && preview.resource_id === resource.resource_id &&
            <div className="pa-drawer-review">{renderDeletionReview(preview)}</div>}
        </> : <p className="pa-hint">This resource is not offered for deletion. Only resources with
          a canonical delete endpoint are deletable.</p>}
      </>;
    }
    if (drawer.kind === "retention") {
      const capability = retention?.capabilities[drawer.id];
      if (!capability) {
        return <>
          <h2 className="pa-drawer-title" id={drawerTitleId}>Capability not found</h2>
          <p className="pa-hint">This capability is not present in the current retention ledger.</p>
        </>;
      }
      return <>
        <h2 className="pa-drawer-title" id={drawerTitleId}>{capabilityLabel(drawer.id)}</h2>
        <dl className="pa-meta">
          <MetaRow label="Status"><span className={`pa-chip ${capability.supported ? "pa-chip-ok" : "pa-chip-warn"}`}>
            {capability.supported ? "supported" : "not supported"}</span></MetaRow>
          {capability.supported ? <>
            <MetaRow label="Mechanism" stack>{capability.mechanism ?? "not reported"}</MetaRow>
            <MetaRow label="Semantics" stack>{capability.semantics
              ?? "No separate semantics line; covered by logical deletion."}</MetaRow>
          </> : <MetaRow label="Reason" stack>{capability.reason ?? "not reported"}</MetaRow>}
        </dl>
        <p className="pa-drawer-note">{capability.supported
          ? "Supported through the canonical lifecycle only. No control bypasses it."
          : "Shown as not supported; no control is offered for this boundary."}</p>
      </>;
    }
    if (drawer.kind === "export") {
      const item = exports_?.exports.find(entry => entry.id === drawer.id);
      if (!item) {
        return <>
          <h2 className="pa-drawer-title" id={drawerTitleId}>Export descriptor not found</h2>
          <p className="pa-hint">This descriptor is not present in the current export ledger.</p>
        </>;
      }
      return <>
        <h2 className="pa-drawer-title pa-mono" id={drawerTitleId}>{item.id}</h2>
        <dl className="pa-meta">
          <MetaRow label="Ledger line" stack>created {item.created_at || "unknown"} · {item.state}</MetaRow>
          <MetaRow label="Created">{item.created_at || "unknown"}</MetaRow>
          <MetaRow label="Status"><span className="pa-chip pa-chip-ok">{item.state}</span></MetaRow>
          <MetaRow label="Scope">{item.scope || "not reported"}</MetaRow>
          <MetaRow label="Revision">revision {item.revision}</MetaRow>
          <MetaRow label="Contents" stack>whitelisted audit metadata and the current permission
            posture of resources you can see</MetaRow>
        </dl>
        <p className="pa-drawer-note">The payload is regenerated and your access re-checked on every
          download. Nothing is uploaded or shared.</p>
        <div className="pa-drawer-actions">
          <button type="button" className="pa-btn pa-btn-primary" disabled={busy}
            onClick={() => void runExportDownload(item.id)}>Download descriptor (re-authorized)</button>
        </div>
      </>;
    }
    const event = audit?.events.find(entry => entry.id === drawer.id);
    if (!event) {
      return <>
        <h2 className="pa-drawer-title" id={drawerTitleId}>Audit event not found</h2>
        <p className="pa-hint">This event is not present in the current audit ledger.</p>
      </>;
    }
    return <>
      <h2 className="pa-drawer-title" id={drawerTitleId}>{event.operation}</h2>
      <dl className="pa-meta">
        <MetaRow label="Timestamp" stack><span className="pa-mono">{event.time}</span></MetaRow>
        <MetaRow label="Operation">{event.operation}</MetaRow>
        <MetaRow label="Resource" stack><span className="pa-mono">{event.resource_id}</span></MetaRow>
        <MetaRow label="Kind"><span className="pa-chip">{event.resource_kind}</span>{" "}
          {event.resource_deleted && <span className="pa-chip pa-chip-danger">deleted</span>}</MetaRow>
        <MetaRow label="Actor">by {event.principal_role}</MetaRow>
      </dl>
      <p className="pa-drawer-note">Canonical audit metadata only. Excludes: command payloads,
        request bodies, tokens, session data, filesystem paths, transcripts.</p>
      <p className="pa-drawer-note">Audit events are records, not permissions.</p>
    </>;
  }

  if (!isOperator) {
    return <section className="pa-root" aria-label="Privacy and audit">
      <header className="pa-head">
        <p className="pa-eyebrow">PRIVACY &amp; AUDIT</p>
        <h1>Operator access required.</h1>
      </header>
      <p className="pa-muted">Permission review, deletion controls, exports and audit history are
        available to project operators (admin or human) only. Your role ({role || "unknown"})
        can read this boundary but cannot act here.</p>
    </section>;
  }

  return <section className="pa-root" aria-label="Privacy and audit">
    <header className="pa-head">
      <p className="pa-eyebrow">PRIVACY &amp; AUDIT</p>
      <h1>Review access, retention and audit history.</h1>
      <p className="pa-note">Reads are scoped to this project and your operator role. Deletion uses the
        canonical lifecycle only; unsupported boundaries are shown as disabled, never faked. Exports
        are re-authorized and regenerated on every download.</p>
    </header>
    {error && <Notice kind="err" tag="read failed">{error}</Notice>}
    <div className="pa-tabs" role="tablist" aria-label="Privacy and audit sections"
      onKeyDown={event => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        const index = TAB_ORDER.indexOf(tab);
        const next = event.key === "ArrowRight"
          ? TAB_ORDER[(index + 1) % TAB_ORDER.length]
          : TAB_ORDER[(index + TAB_ORDER.length - 1) % TAB_ORDER.length];
        event.preventDefault();
        setTab(next);
        document.getElementById(`pa-tab-${next}`)?.focus();
      }}>
      {TAB_ORDER.map(name => <button key={name} type="button" role="tab"
        id={`pa-tab-${name}`} aria-controls={`pa-panel-${name}`}
        aria-selected={tab === name} tabIndex={tab === name ? 0 : -1}
        className={tab === name ? "selected" : ""}
        onClick={() => setTab(name)}>{TAB_LABELS[name]}</button>)}
    </div>

    {tab === "permissions" && renderPermissionPanel()}
    {tab === "retention" && renderRetentionPanel()}
    {tab === "exports" && renderExportsPanel()}
    {tab === "audit" && renderAuditPanel()}

    {drawer && <>
      <div className="pa-scrim" onClick={closeDrawer} aria-hidden="true"/>
      <aside className="pa-drawer" role="dialog" aria-modal="true"
        aria-labelledby={drawerTitleId} data-testid="pa-drawer">
        <div className="pa-drawer-head">
          <span className="pa-kicker">ROW DETAIL · {DRAWER_LABELS[drawer.kind]}</span>
          <button ref={drawerCloseRef} type="button"
            className="pa-btn pa-btn-ghost pa-btn-small"
            aria-label="Close row detail" onClick={closeDrawer}>Close</button>
        </div>
        <div className="pa-drawer-body">{renderDrawerBody()}</div>
      </aside>
    </>}
  </section>;
}
