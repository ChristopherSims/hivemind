import React, {Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState} from "react";
import {LayoutDashboard, MessagesSquare, Brain, Settings2, Search, Send, LogOut, Hexagon, Layers, Activity, Command, Sun, Moon, Monitor, Radio, Flag, GitBranch, SquareKanban, StickyNote, ClipboardList, Timer, ListTree, GitMerge, ShieldCheck, X, MoreHorizontal, RefreshCw, ChevronDown} from "lucide-react";
import {WorkfloorPixelIcon} from "./WorkfloorPixelIcon";
import {TooltipProvider} from "./ui";
import "@fontsource-variable/inter/standard.css";
import {createRoot} from "react-dom/client";
import {api, ApiError, currentOperator, openBrowserSession, operatorLabel, setAuthorizationHandler, setCsrf} from "./api";
import {PairPhone} from "./PairPhone";
import {AppNotice} from "./AppNotice";
import {loadTimeline} from "./timeline";
import {MentionComposer} from "./MentionComposer";
import {ThreadPane} from "./ThreadPane";
import {VirtualTimeline} from "./VirtualTimeline";
import {LiveStateController} from "./live-state";
import {AgentIdentity, agentAppearance, agentLabel} from "./AgentIdentity";
import {AgentLiveStrip} from "./AgentLiveStrip";
import {AgentStatusBar} from "./AgentStatusBar";
import {useStudio} from "./useStudio";
import {isProjectView, readViewState, viewPath, writeViewState} from "./view-state";
import {allowedGroups, primaryItems, type NavItem} from "./navigation";
import {DEFAULT_MODE, DEFAULT_THEME, applyTheme, persistTheme, readStoredMode, readStoredThemeId} from "./themes";
import {OptimisticPost} from "./OptimisticPost";
import {isOptimisticPost, useOptimisticPosts} from "./useOptimisticPosts";
import {AgentMentionPrefill} from "./AgentMentionPrefill";
import {MentionSendGuard} from "./MentionFeedback";
import {useMentionSendGuard} from "./mention-feedback";
import {BoardPostReadControl, BoardUnreadBadge, BoardUnreadToolbar, mergeSnapshotBoardUnread,
  useBoardUnread, type BoardUnreadState} from "./BoardUnread";
import {ErrorBoundary} from "./ErrorBoundary";
import {RichText} from "./RichText";
import {ChatImageAttach} from "./ChatImageAttach";
import {SegmentList} from "./SegmentList";
import {ChatMediaAttach} from "./ChatMediaAttach";
import type {ChatMediaRecord} from "./ChatMediaAttach";
import {ComposerAttach, type ComposerAttachmentApi} from "./ComposerAttach";
import {BrandMark} from "./BrandMark";
import type {ChatFile as ChatFileMeta, ChatImage as ChatImageMeta} from "./chat-images";
import {CommandPalette, type PaletteAction} from "./CommandPalette";
import type {AgentSummary as Agent, RunSummary as Run, Segment, TimelineItem as Item} from "./types/timeline";
import "./style.css";

const MemoryReview = lazy(() => import("./MemoryReview").then(m => ({default: m.MemoryReview})));
const Administration = lazy(() => import("./Administration").then(m => ({default: m.Administration})));
const ContextExplorer = lazy(() => import("./ContextExplorer").then(m => ({default: m.ContextExplorer})));
const OperationsDashboard = lazy(() => import("./OperationsDashboard").then(m => ({default: m.OperationsDashboard})));
const TaskRunWorkspace = lazy(() => import("./TaskRunWorkspace").then(m => ({default: m.TaskRunWorkspace})));
const GoalBoardView = lazy(() => import("./GoalBoardView").then(m => ({default: m.GoalBoardView})));
const HandoffInbox = lazy(() => import("./HandoffInbox").then(m => ({default: m.HandoffInbox})));
// DeliveryInspector is kept (with its harness and spec) but no longer mounted in the Operations
// tab: that tab already summarises the queue by state, and two blocks titled "Delivery queue"
// on one page is a question, not a feature. Parking it here rather than deleting it records
// that the list view is unreferenced, not forgotten.
const GitSurface = lazy(() => import("./GitSurface").then(m => ({default: m.GitSurface})));
const ConflictControlConsole = lazy(() => import("./ConflictControlConsole").then(m => ({default: m.ConflictControlConsole})));
const PrivacyAuditScreens = lazy(() => import("./PrivacyAuditScreens").then(m => ({default: m.PrivacyAuditScreens})));
const RunView = lazy(() => import("./RunView").then(m => ({default: m.RunView})));
const AppViewer = lazy(() => import("./AppViewer").then(m => ({default: m.AppViewer})));
const AgentStudio = lazy(() => import("./AgentStudio").then(m => ({default: m.AgentStudio})));
const Workfloor = lazy(() => import("./Workfloor").then(m => ({default: m.Workfloor})));
const TaskBoardView = lazy(() => import("./TaskBoardView").then(m => ({default: m.TaskBoardView})));
const WhiteboardView = lazy(() => import("./WhiteboardView").then(m => ({default: m.WhiteboardView})));
const StandupView = lazy(() => import("./StandupView").then(m => ({default: m.StandupView})));
const TimersView = lazy(() => import("./TimersView").then(m => ({default: m.TimersView})));

/**
 * A rebuild replaces every hashed chunk name, so a page opened before the rebuild asks for
 * files that no longer exist and the view dies with "Failed to fetch dynamically imported
 * module" -- a message about the network for what is really a stale shell. Vite fires
 * `vite:preloadError` when a dynamic import fails; the shell that is now on disk names the
 * current chunks, so one reload repairs it.
 *
 * Guarded to one reload per 30s: if a genuinely broken build is deployed, reloading forever
 * would trade a readable error for a flickering page.
 */
const PRELOAD_RELOAD_KEY = "hivemind.preload.reload.v1";
const PRELOAD_RELOAD_WINDOW_MS = 30_000;
window.addEventListener("vite:preloadError", () => {
  let last = 0;
  try { last = Number(window.sessionStorage.getItem(PRELOAD_RELOAD_KEY) ?? 0) || 0; }
  catch { /* storage denied: fall through and reload, the guard is a courtesy */ }
  if (Date.now() - last < PRELOAD_RELOAD_WINDOW_MS) return;
  try { window.sessionStorage.setItem(PRELOAD_RELOAD_KEY, String(Date.now())); }
  catch { /* ignore storage errors */ }
  window.location.reload();
});

/**
 * Project views whose deep link is only honoured for some roles. Each is handled by its own
 * branch above (with its gate); this list is what the catch-all branch must not swallow, or a
 * role that was refused one of these by the branch would be granted it here.
 */
const ROLE_GATED_VIEWS = ["board", "conversations", "memories", "administration", "viewer"];

const VIEWER_PREF_PREFIX = "hivemind.viewer.enabled.v1.";
function readViewerEnabled(projectId: string): boolean {
  if (!projectId) return false;
  try { return window.localStorage.getItem(`${VIEWER_PREF_PREFIX}${projectId}`) === "1"; }
  catch { return false; }
}
function writeViewerEnabled(projectId: string, enabled: boolean) {
  if (!projectId) return;
  try {
    if (enabled) window.localStorage.setItem(`${VIEWER_PREF_PREFIX}${projectId}`, "1");
    else window.localStorage.removeItem(`${VIEWER_PREF_PREFIX}${projectId}`);
  } catch { /* ignore storage errors */ }
}

type DeliverySummary = {unread: number; states: Record<string, number>;
  by_agent: Record<string, {pending: number; dead_letter: number; unread: number}>};
type Project = {id: string; title: string};
type Board = {id: string; title: string; unread_count?: number; unread_truncated?: boolean};
type WorkspaceSnapshot = {
  agents: Agent[]; runs: Run[]; boards: Board[]; delivery: DeliverySummary | null; snapshot_cursor: string;
  board_unread?: BoardUnreadState;
};

function isTimelineView(tab: string) {
  return tab === "board" || tab === "conversations" || !isProjectView(tab);
}

function bootstrapCredential(): string {
  // Two sources, one meaning: a credential this page was handed at load time (a meta tag or
  // the browser test harness's injected global), so the login screen never appears.
  //
  // The meta tag is for a server that hands the page a credential at load time: the app sends
  // `script-src 'self'`, so an inline script would sit in the DOM and never run. The global is
  // what tests set with addInitScript, so the browser suite can drive the same path without
  // rewriting the page. The local dev server no longer needs either: it trusts loopback and the
  // app falls back to POST /v1/session {} below.
  //
  // Either way it lives in memory for the same lifetime as a typed token -- nothing is
  // stored, so a reload performs the handshake again.
  const meta = document.querySelector<HTMLMetaElement>('meta[name="hivemind-bootstrap-credential"]');
  const fromMeta = (meta?.content ?? "").trim();
  if (fromMeta) return fromMeta;
  const injected = (window as {__HIVEMIND_BOOTSTRAP_TOKEN__?: unknown}).__HIVEMIND_BOOTSTRAP_TOKEN__;
  return typeof injected === "string" ? injected.trim() : "";
}

function App() {
  const [authenticated, setAuthenticated] = useState(false);
  const [token, setToken] = useState(bootstrapCredential);
  const attachments = useRef<ComposerAttachmentApi | null>(null);
  const [dropping, setDropping] = useState(false);
  const [loggingIn, setLoggingIn] = useState(false);
  const [projects, setProjects] = useState<Project[]>([]);
  const [project, setProject] = useState("");
  const [agents, setAgents] = useState<Agent[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [board, setBoard] = useState("");
  const [boards, setBoards] = useState<Board[]>([]);
  const [posts, setPosts] = useState<Item[]>([]);
  const [messages, setMessages] = useState<Item[]>([]);
  const [delivery, setDelivery] = useState<DeliverySummary | null>(null);
  const [tab, setTab] = useState("board");
  const [tabs, setTabs] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [mentions, setMentions] = useState<{id: string; display_name: string}[]>([]);
  const [mentionQueryActive, setMentionQueryActive] = useState(false);
  const [thread, setThread] = useState<Item | null>(null);
  const [connection, setConnection] = useState("Connecting");
  const [error, setError] = useState("");
  const [timelineSnapshot, setTimelineSnapshot] = useState(0);
  const [newItems, setNewItems] = useState(false);
  const [before, setBefore] = useState<number | null>(null);
  const [messageBefore, setMessageBefore] = useState<number | null>(null);
  const [searchDraft, setSearchDraft] = useState("");
  const [searchText, setSearchText] = useState("");
  const [pageDepth, setPageDepth] = useState(1);
  const [pageCount, setPageCount] = useState(1);
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [markingRead, setMarkingRead] = useState(false);
  const [timelineReload, setTimelineReload] = useState(0);
  const [goalsUpdatedAt, setGoalsUpdatedAt] = useState<number | null>(null);
  const [handoffsUpdatedAt, setHandoffsUpdatedAt] = useState<number | null>(null);
  const goalsUpdated = goalsUpdatedAt && handoffsUpdatedAt
    ? Math.max(goalsUpdatedAt, handoffsUpdatedAt) : goalsUpdatedAt ?? handoffsUpdatedAt;
  const [role, setRole] = useState("");
  const [accessRevoked, setAccessRevoked] = useState(false);
  const [accessEpoch, setAccessEpoch] = useState(0);
  const [sessionRestart, setSessionRestart] = useState(0);
  const [selfSessionBusy, setSelfSessionBusy] = useState(false);
  const selfSessionProject = useRef<string | null>(null);
  const [mobile, setMobile] = useState(() => window.matchMedia("(max-width: 800px)").matches);
  const [viewReady, setViewReady] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [navMoreOpen, setNavMoreOpen] = useState(false);
  const [openNavGroup, setOpenNavGroup] = useState<string | null>(null);
  const [headerMore, setHeaderMore] = useState(false);
  const [activeRun, setActiveRun] = useState<string | null>(null);
  const [studioFocus, setStudioFocus] = useState<string | null>(null);
  // A task handed to Tasks & runs from the goal board; cleared once consumed so a
  // later refresh cannot re-open it.
  const [focusedTask, setFocusedTask] = useState<string | null>(null);
  // Uploaded-but-unsent images. Cleared when the draft is sent or the project
  // changes; never persisted, since an unattached upload is readable only by
  // its uploader and only while this session lives.
  const [draftImages, setDraftImages] = useState<ChatImageMeta[]>([]);
  // Uploaded-but-unsent files, with the same lifecycle as images: cleared on
  // send, board change, project change, and sign-out so an attachment can never
  // be posted to a parent its author did not intend.
  const [draftFiles, setDraftFiles] = useState<ChatFileMeta[]>([]);
  const [draftClips, setDraftClips] = useState<ChatMediaRecord[]>([]);
  const [viewerEnabled, setViewerEnabled] = useState(false);
  // Named UI theme (data-ui-theme) and color mode (data-theme) are separate: the mode toggle
  // only ever changes the mode, never the theme id.
  const [uiTheme] = useState<string>(() => readStoredThemeId() || DEFAULT_THEME);
  const [theme, setTheme] = useState<"dark" | "light">(() => readStoredMode() || DEFAULT_MODE);
  const timeline = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const navigationIntent = useRef(0);
  const timelineGeneration = useRef(0);
  const boardProject = useRef("");
  const selectedBoard = useRef("");
  const oldest = useRef<{key: string; posts?: number; messages?: number}>({key: ""});
  const userScrolled = useRef(false);
  const threadTrigger = useRef<HTMLButtonElement | null>(null);
  const live = useRef<LiveStateController | null>(null);
  const workspaceCursor = useRef<string | null>(null);
  const refreshSnapshot = useRef<() => Promise<void>>(async () => {});

  function selectTab(next: string) {
    navigationIntent.current++;
    setOpenNavGroup(null);
    setNavMoreOpen(false);
    setActiveRun(null);
    setStudioFocus(null);
    setFocusedTask(null);
    if (next === tab) return;
    setTab(next); setPageDepth(1); setPageCount(1); setSearchDraft(""); setSearchText("");
    oldest.current = {key: ""};
    if (project) {
      history.pushState(null, "", viewPath(project, next) + writeViewState({board, query: "", pages: 1}));
    }
  }

  function closeThread() {
    setThread(null);
    requestAnimationFrame(() => {
      if (threadTrigger.current?.isConnected) threadTrigger.current.focus();
      else timeline.current?.focus();
    });
  }

  function clearSensitiveState() {
    selfSessionProject.current = null; setSelfSessionBusy(false);
    generation.current++; timelineGeneration.current++;
    setPosts([]); setMessages([]); setDelivery(null); setAgents([]); setRuns([]);
    setBoards([]); setBoard(""); selectedBoard.current = ""; boardProject.current = "";
    setTabs([]); setTab("board"); setActiveRun(null); setStudioFocus(null);
    setFocusedTask(null); setDraftImages([]);
    setDraftFiles([]); setDraftClips([]);
    setThread(null); setDraft("");
    setMentions([]); setMentionQueryActive(false); setBefore(null); setMessageBefore(null);
    setMarkingRead(false); setLoadingTimeline(false);
    setNewItems(false); oldest.current = {key: ""};
    setPageDepth(1); setPageCount(1); userScrolled.current = false;
    workspaceCursor.current = null;
    setSearchText(""); setSearchDraft(""); setViewReady(false);
    history.replaceState(null, "", location.pathname);
  }

  useEffect(() => {
    const media = window.matchMedia("(max-width: 800px)");
    const changed = () => setMobile(media.matches);
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);

  useEffect(() => {
    const applied = applyTheme(uiTheme, theme);
    persistTheme(applied.uiTheme, applied.mode);
  }, [uiTheme, theme]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        if (!authenticated) return;
        event.preventDefault();
        setPaletteOpen(open => !open);
      } else if (
        event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey
        && authenticated && !paletteOpen
        && !["INPUT", "TEXTAREA", "SELECT"].includes((event.target as HTMLElement | null)?.tagName ?? "")
      ) {
        const searchInput = document.getElementById("timeline-search");
        if (searchInput) {
          event.preventDefault();
          searchInput.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [authenticated, paletteOpen]);

  useEffect(() => {
    setViewerEnabled(readViewerEnabled(project));
  }, [project]);

  function enableViewerTab(openNow = true) {
    setViewerEnabled(true);
    writeViewerEnabled(project, true);
    if (openNow) selectTab("viewer");
  }

  function disableViewerTab() {
    setViewerEnabled(false);
    writeViewerEnabled(project, false);
    if (tab === "viewer") selectTab("board");
  }

  useEffect(() => {
    const onPopState = () => {
      if (!authenticated) return;
      const parts = location.pathname.split("/");
      const nextProject = parts[2];
      const nextView = parts[3];
      if (nextProject && projects.some(p => p.id === nextProject) && nextProject !== project) {
        setProject(nextProject);
        return;
      }
      setActiveRun(null);
      if (nextView === "agents" && parts[4] && agents.some(a => a.id === parts[4])) {
        setTabs(t => t.includes(parts[4]) ? t : [...t, parts[4]]);
        setTab(parts[4]);
      } else if (nextView === "viewer") {
        setViewerEnabled(true);
        setTab("viewer");
      } else if (nextView && isProjectView(nextView)) {
        setTab(nextView);
      } else {
        setTab("board");
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [authenticated, project, projects, agents]);

  useEffect(() => {
    if (!authenticated || !viewReady || accessRevoked || !project || activeRun) return;
    const timelineView = isTimelineView(tab);
    if (timelineView && (!board || boardProject.current !== project)) return;
    history.replaceState(null, "", viewPath(project, tab) + (timelineView ? writeViewState({
      board, query: timelineView ? searchText : "", pages: timelineView ? Math.max(pageDepth, pageCount) : 1,
    }) : ""));
  }, [authenticated, viewReady, accessRevoked, project, board, tab, searchText, pageDepth, pageCount]);

  useEffect(() => {
    if (bootstrapCredential()) return;
    openBrowserSession().then(session => {
      setCsrf(session.csrf_token); setRole(session.role); setAuthenticated(true);
    }).catch(() => {}); // An untrusted peer falls through to the sign-in form.
  }, []);

  const [pairing, setPairing] = useState(location.protocol === "https:" && location.port === "8443");
  async function login(event: React.FormEvent) {
    event.preventDefault();
    if (loggingIn || !token.trim()) return;
    await signIn(token, pairing);
  }

  async function signIn(credential: string, pair = false) {
    if (loggingIn || !credential.trim()) return;
    setLoggingIn(true);
    try {
      const result = await api<{csrf_token: string; role: string}>(
        pair ? "phone-pairing/redeem" : "session", "POST",
        pair ? {code: credential.trim()} : {}, pair ? undefined : credential);
      setCsrf(result.csrf_token); setRole(result.role);
      setToken(""); setError(""); setAccessRevoked(false); setAuthenticated(true);
    } catch (e) { setError(String(e)); }
    finally { setLoggingIn(false); }
  }

  // Sign in with the injected credential exactly once. This runs after the first paint, so a
  // stale or wrong token surfaces as the normal error on the login screen instead of a blank
  // page; `bootstrapAttempted` keeps a failed attempt from retrying on every render.
  const bootstrapAttempted = useRef(false);
  useEffect(() => {
    if (bootstrapAttempted.current) return;
    bootstrapAttempted.current = true;
    const injected = bootstrapCredential();
    if (injected) void signIn(injected);
  }, []);

  useEffect(() => {
    if (!authenticated) return;
    let disposed = false;
    api<Project[]>("projects").then(data => {
      if (disposed) return;
      setProjects(data);
      const route = location.pathname.split("/")[2];
      setProject(data.find(p => p.id === route)?.id ?? data[0]?.id ?? "");
    }).catch(e => { if (!disposed) setError(String(e)); });
    return () => { disposed = true; };
  }, [authenticated]);

  useEffect(() => {
    if (!authenticated || !project) return;
    const resumingSession = selfSessionProject.current === project;
    selfSessionProject.current = null;
    generation.current++;
    const version = generation.current;
    if (!resumingSession) {
    workspaceCursor.current = null;
    setViewReady(false);
    setAccessRevoked(false);
    setPosts([]); setMessages([]); setDelivery(null); setAgents([]); setRuns([]); setTabs([]);
    userScrolled.current = false; setNewItems(false);
    setBoard(""); setBoards([]); selectedBoard.current = ""; boardProject.current = ""; setSearchText(""); setSearchDraft(""); setPageDepth(1); setPageCount(1);
    setTab("board"); setMentions([]); setThread(null); setDraft("");
    setDraftImages([]); setDraftFiles([]); setDraftClips([]); setBefore(null);
    }
    let disposed = false;
    let firstRefresh = !resumingSession;
    const initialNavigationIntent = navigationIntent.current;
    const initialRoute = location.pathname.split("/");
    const routeMatches = !initialRoute[2] || initialRoute[2] === project;
    const savedView = readViewState(routeMatches ? location.hash : "");
    let refreshing = false;
    let queued = false;
    async function refresh() {
      if (refreshing) { queued = true; return; }
      refreshing = true;
      do {
        queued = false;
        try {
          const [snapshot, accessibleProjects] = await Promise.all([
            api<WorkspaceSnapshot>(`projects/${project}/dashboard-snapshot`),
            api<Project[]>("projects"),
          ]);
          if (disposed || version !== generation.current) break;
          const {agents: people, boards: accessibleBoards} = snapshot;
          workspaceCursor.current = snapshot.snapshot_cursor;
          setAgents(people); setRuns(snapshot.runs); setProjects(accessibleProjects); setDelivery(snapshot.delivery);
          if (firstRefresh && navigationIntent.current === initialNavigationIntent) {
            let initialTab = "board";
            if (routeMatches) {
              if (initialRoute[3] === "agents" && people.some(a => a.id === initialRoute[4])) {
                setTabs([initialRoute[4]]); initialTab = initialRoute[4];
              } else if (initialRoute[3] === "conversations" && (role === "admin" || role === "observer")) {
                initialTab = "conversations";
              } else if (initialRoute[3] === "memories" && ["admin", "observer", "human"].includes(role)) {
                initialTab = "memories";
              } else if (initialRoute[3] === "administration" && ["admin", "human"].includes(role)) {
                initialTab = "administration";
              } else if (initialRoute[3] === "viewer") {
                setViewerEnabled(true);
                writeViewerEnabled(project, true);
                initialTab = "viewer";
              } else if (isProjectView(initialRoute[3]) && !ROLE_GATED_VIEWS.includes(initialRoute[3])) {
                // The gated views are the branches above; this is every other project view, so
                // a view added to PROJECT_VIEWS is reachable without being listed twice.
                initialTab = initialRoute[3];
              }
            }
            setTab(initialTab);
            if (initialTab === "tasks" && routeMatches) {
              setFocusedTask(new URLSearchParams(location.search).get("task"));
            }
            const validBoard = !savedView.board || accessibleBoards.some(item => item.id === savedView.board);
            const validView = !initialRoute[3] || initialRoute[3] === "board"
              || initialTab === initialRoute[3] || (initialRoute[3] === "agents" && initialTab === initialRoute[4]);
            if (validBoard && validView && isTimelineView(initialTab)) {
              setSearchText(savedView.query); setSearchDraft(savedView.query); setPageDepth(savedView.pages);
            }
            if (validBoard && savedView.board) selectedBoard.current = savedView.board;
          }
          if (firstRefresh) {
            setViewReady(true); firstRefresh = false;
          }
          setBoards(mergeSnapshotBoardUnread(accessibleBoards, snapshot.board_unread));
          const boardId = (accessibleBoards.find(item => item.id === selectedBoard.current)
            ?? accessibleBoards.find(item => item.title === "Main board") ?? accessibleBoards[0])?.id;
          if (boardId) {
            if (selectedBoard.current && selectedBoard.current !== boardId) {
              // An unattached upload belongs to the board it was staged on; it
              // must never ship with a post to whatever board replaced it.
              setThread(null); setDraft(""); setMentions([]); setDraftImages([]); setDraftFiles([]); setDraftClips([]); setDraftFiles([]);
            }
            selectedBoard.current = boardId;
            boardProject.current = project; setBoard(boardId);
          } else {
            selectedBoard.current = ""; boardProject.current = ""; setBoard(""); setPosts([]); setMessages([]);
            setThread(null); setDraft(""); setMentions([]); setDraftImages([]); setDraftFiles([]); setDraftClips([]);
          }
          setTimelineReload(value => value + 1);
          if (!userScrolled.current) requestAnimationFrame(() => timeline.current?.scrollTo(0, timeline.current.scrollHeight));
          else setNewItems(true);
          setError("");
        } catch (e) {
          if (!disposed && version === generation.current && !controller.reportError(e)) {
            setError(String(e)); setConnection("Degraded");
            setPosts([]); setMessages([]); setDelivery(null); setAgents([]); setRuns([]);
            setTimelineSnapshot(current => current + 1);
            setThread(null);
          }
        }
      } while (queued && !disposed);
      refreshing = false;
    }
    const controller = new LiveStateController({
      url: `/v1/streams?project_id=${encodeURIComponent(project)}`,
      probe: () => api<{csrf_token: string; role: string}>("session"),
      onResync: info => {
        if (!disposed && info.matchesSnapshot !== true) void refresh();
      },
      onRevoke: failure => {
        if (disposed) return;
        clearSensitiveState(); setProjects([]); setAccessRevoked(true);
        setConnection("Access revoked");
        setError(failure.status === 401 ? "Your session ended. Sign in again."
          : "Your access to this workspace changed. Recheck access after it is restored.");
        if (failure.status === 401) {
          setAuthenticated(false); setProject(""); setRole(""); setCsrf("");
        }
      },
      onState: state => {
        if (disposed) return;
        if (state === "reconnecting") {
          setPosts([]); setMessages([]); setDelivery(null); setThread(null);
          setTimelineSnapshot(current => current + 1);
        }
        setConnection(state === "live" ? "Live" : state === "connecting" ? "Connecting"
          : state === "revoked" ? "Access revoked" : state === "stopped" ? "Stopped" : "Reconnecting");
      },
      onHeartbeat: result => {
        if (disposed || version !== generation.current) return;
        const session = result as {csrf_token: string; role: string};
        setCsrf(session.csrf_token);
        if (session.role !== role) { clearSensitiveState(); setRole(session.role); return; }
        void refresh();
      },
    });
    live.current = controller;
    refreshSnapshot.current = refresh;
    setAuthorizationHandler(error => {
      if (!disposed && version === generation.current) controller.reportError(error);
    });
    controller.start(); void refresh();
    return () => {
      disposed = true; controller.stop();
      if (live.current === controller) {
        live.current = null; refreshSnapshot.current = async () => {}; setAuthorizationHandler(null);
      }
    };
  }, [project, role, authenticated, accessEpoch, sessionRestart]);

  function suspendSelfSession() {
    setSelfSessionBusy(true);
    selfSessionProject.current = project;
    generation.current++;
    live.current?.stop();
    setAuthorizationHandler(null);
  }

  function finishSelfRevocation() {
    selfSessionProject.current = null;
    clearSensitiveState(); setCsrf(""); setToken("");
    setAuthenticated(false); setProject(""); setProjects([]);
  }

  async function resumeSelfSession(replacementToken?: string) {
    try {
      const session = await api<{csrf_token: string; role: string}>(
        "session", replacementToken ? "POST" : "GET", replacementToken ? {} : undefined, replacementToken);
      setCsrf(session.csrf_token); setRole(session.role); setSessionRestart(current => current + 1);
    } catch {
      finishSelfRevocation();
      setError("The credential session could not be renewed. Sign in with the replacement credential.");
    } finally {
      setSelfSessionBusy(false);
    }
  }

  useEffect(() => {
    if (!project || !board || boardProject.current !== project || !isTimelineView(tab)) return;
    const version = ++timelineGeneration.current;
    let disposed = false;
    let retry: number | undefined;
    const key = `${project}:${board}:${tab}:${searchText}`;
    const changed = oldest.current.key !== key;
    if (changed) {
      oldest.current = {key}; setPosts([]); setMessages([]); setBefore(null); setMessageBefore(null);
    }
    setLoadingTimeline(true);
    const agent = !["board", "conversations"].includes(tab) ? tab : undefined;
    const cursor = workspaceCursor.current;
    const params = `?limit=100&query=${encodeURIComponent(searchText)}${cursor ? `&snapshot_cursor=${cursor}` : ""}`;
    const postPath = `boards/${board}/posts${params}${agent ? `&agent_id=${encodeURIComponent(agent)}` : ""}`;
    const messagePath = agent ? `agents/${agent}/conversation${params}` : `projects/${project}/conversations${params}`;
    async function load() {
      try {
        const [boardPage, messagePage] = await Promise.all([
          tab !== "conversations" ? loadTimeline<Item>(postPath, pageDepth, oldest.current.posts) : null,
          tab !== "board" && ["admin", "observer"].includes(role)
            ? loadTimeline<Item>(messagePath, pageDepth, oldest.current.messages) : null,
        ]);
        if (disposed || version !== timelineGeneration.current) return;
        if (boardPage?.cursor_drifted || messagePage?.cursor_drifted ||
            (cursor && ((boardPage && boardPage.snapshot_cursor !== cursor) ||
                        (messagePage && messagePage.snapshot_cursor !== cursor))) ||
            (boardPage?.snapshot_cursor && messagePage?.snapshot_cursor &&
             boardPage.snapshot_cursor !== messagePage.snapshot_cursor)) {
          throw new ApiError(409, "Snapshot changed while loading. Refresh this view.", "snapshot_changed");
        }
        live.current?.bindSnapshot(boardPage?.snapshot_cursor ?? messagePage?.snapshot_cursor ?? null);
        setPosts(boardPage?.items ?? []); setMessages(messagePage?.items ?? []);
        setTimelineSnapshot(current => current + 1);
        setBefore(boardPage?.next_before ?? null); setMessageBefore(messagePage?.next_before ?? null);
        setPageCount(Math.max(boardPage?.page_count ?? 1, messagePage?.page_count ?? 1));
        oldest.current = {key, posts: boardPage?.items[0]?.created_seq, messages: messagePage?.items[0]?.created_seq};
        setError("");
        if (!userScrolled.current) requestAnimationFrame(() => timeline.current?.scrollTo(0, timeline.current.scrollHeight));
      } catch (e) {
        if (!disposed && version === timelineGeneration.current && !live.current?.reportError(e)) {
          setPosts([]); setMessages([]); setBefore(null); setMessageBefore(null); setError(String(e));
          setTimelineSnapshot(current => current + 1);
          if (e instanceof ApiError && e.code === "snapshot_changed") {
            retry = window.setTimeout(() => {
              if (!disposed && version === timelineGeneration.current) void refreshSnapshot.current();
            }, 250);
          }
        }
      } finally { if (!disposed && version === timelineGeneration.current) setLoadingTimeline(false); }
    }
    void load();
    return () => { disposed = true; clearTimeout(retry); };
  }, [project, board, tab, role, searchText, pageDepth, timelineReload]);

  function openAgent(id: string) {
    setTabs(t => t.includes(id) ? t : [...t, id]);
    selectTab(id);
  }

  async function refreshDelivery() {
    await refreshSnapshot.current();
  }

  // Workspace delete for a caller whose credential survives: the DELETE removed another
  // workspace, so re-read GET /v1/projects and then navigate to "/" to drop all in-memory state
  // for the deleted one. If the credential belonged to the deleted workspace, the backend
  // removed that principal and its sessions too; GET /v1/projects would answer 401 and the shell
  // would land on the sign-in screen. WorkspaceDelete detects `caller_removed` and shows its own
  // signed-out notice instead of calling this handler.
  async function reloadAfterWorkspaceDelete() {
    try { await api<Project[]>("projects"); }
    catch { /* still navigate below; the shell re-runs its handshake and lands on sign-in if the session is gone */ }
    window.location.assign("/");
  }

  function name(id: string) {
    const person = agents.find(a => a.id === id);
    return <button className={`agent-name ${agentAppearance(person)}`}
      onClick={() => openAgent(id)} aria-label={agentLabel(person, id)}>
      <AgentIdentity agent={person} fallback={id.slice(0, 18)}/>
    </button>;
  }

  function choose(person: {id: string; display_name: string}) {
    setMentions(m => m.some(a => a.id === person.id) ? m : [...m, person]);
  }

  const mentionGuard = useMentionSendGuard({
    value: draft, selections: mentions, contextKey: `${authenticated}:${project}:${board}:${role}:${accessEpoch}`,
  });
  const trackReceiptsRef = useRef(mentionGuard.trackReceipts);
  trackReceiptsRef.current = mentionGuard.trackReceipts;
  const receiptPostIdRef = useRef(mentionGuard.receiptPostId);
  receiptPostIdRef.current = mentionGuard.receiptPostId;
  useEffect(() => {
    if (receiptPostIdRef.current) trackReceiptsRef.current(receiptPostIdRef.current);
  }, [timelineSnapshot]);

  const optimistic = useOptimisticPosts<Item>({
    project, board, sessionKey: `${authenticated}:${role}:${accessEpoch}`,
    canonical: posts, snapshotVersion: timelineSnapshot,
    onConfirmed: post => { mentionGuard.trackReceipts(post.id); void refreshSnapshot.current(); },
    onError: failure => {
      const error = failure.status === undefined ? new Error(failure.message)
        : new ApiError(failure.status, failure.message, failure.code);
      if (!live.current?.reportError(error)) setError(failure.message);
    },
  });

  function send(event: React.FormEvent) {
    event.preventDefault();
    if (!board || accessRevoked || loadingTimeline
        || (!draft.trim() && !mentions.length && !draftImages.length && !draftFiles.length
            && !draftClips.length)) return;
    if (!mentionGuard.trySend()) return;
    const segments: Segment[] = mentions.map(a => ({kind: "agent_mention", agent_id: a.id}));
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
    if (optimistic.send({kind: "message", content: {segments}})) {
      setDraft(""); setMentions([]); setDraftImages([]); setDraftFiles([]);
      setDraftClips([]); setError(""); mentionGuard.reset();
    }
  }

  const visible = useMemo(() => tab === "board" ? posts : tab === "conversations" ? messages : [
    ...messages, ...posts,
  ].sort((a,b) => a.created_seq - b.created_seq), [tab, posts, messages]);
  const boardReads = useBoardUnread({
    projectId: authenticated && !accessRevoked && board ? project : "", boardId: board,
    refreshVersion: timelineReload, snapshotCursor: workspaceCursor.current,
    permissionKey: `${authenticated}:${role}:${accessEpoch}`,
    onError: message => { if (message.startsWith("409:")) void refreshSnapshot.current(); },
  });
  const timelineItems = useMemo(
    () => tab === "board"
      ? boardReads.decorate(optimistic.items)
      : visible.map(item => item.from ? item : boardReads.decorate([item])[0]),
    [tab, boardReads, optimistic.items, visible],
  );
  const tabAgent = !isProjectView(tab)
    ? agents.find(agent => agent.id === tab) : undefined;
  // Live indicators ride the parent's invalidation; the studio owns no stream.
  const studio = useStudio({
    project: authenticated && !accessRevoked ? project : "",
    refreshVersion: timelineReload,
    permissionKey: `${authenticated}:${role}:${accessEpoch}:${sessionRestart}`,
  });
  const studioAgent = (id: string | null | undefined) =>
    (id && studio.snapshot?.agents.find(agent => agent.id === id)) || undefined;
  /** Goal board -> Tasks & runs, opening one plan task in the canonical workspace. */
  function openTask(taskId: string) {
    // selectTab clears the focus fence, so the explicit task wins only after it.
    selectTab("tasks");
    setFocusedTask(taskId);
  }

  function openStudio(agentId?: string) {
    // selectTab clears the focus fence; the explicit agent wins after it.
    selectTab("studio");
    setStudioFocus(agentId ?? null);
  }

  const paletteActions = useMemo<PaletteAction[]>(() => {
    const list: PaletteAction[] = [
      {id: "view-board", group: "Workspace", label: "Main board", onSelect: () => selectTab("board")},
      {id: "view-context", group: "Workspace", label: "Context explorer", onSelect: () => selectTab("context")},
      {id: "view-studio", group: "Workspace", label: "Live studio", hint: "Agents, activity, preview",
        onSelect: () => openStudio()},
      {id: "view-operations", group: "Workspace", label: "Operations", onSelect: () => selectTab("operations")},
      {id: "view-goals", group: "Workspace", label: "Goals", hint: "Objectives and plan state",
        onSelect: () => selectTab("goals")},
      {id: "view-taskboard", group: "Workspace", label: "Task board", hint: "Kanban cards",
        onSelect: () => selectTab("taskboard")},
      {id: "view-whiteboard", group: "Workspace", label: "Whiteboard", hint: "Sticky notes",
        onSelect: () => selectTab("whiteboard")},
      {id: "view-standup", group: "Workspace", label: "Standup", hint: "Async markdown briefs",
        onSelect: () => selectTab("standup")},
      {id: "view-timers", group: "Workspace", label: "Timers", hint: "Scheduled agent check-ins",
        onSelect: () => selectTab("timers")},
      {id: "view-tasks", group: "Workspace", label: "Tasks & runs", onSelect: () => selectTab("tasks")},
      {id: "view-repository", group: "Workspace", label: "Repository", hint: "Branch, audit trail, merge requests",
        onSelect: () => selectTab("repository")},
      {id: "view-coordination", group: "Workspace", label: "Coordination", onSelect: () => selectTab("coordination")},
      {id: "view-privacy", group: "Workspace", label: "Privacy & audit", onSelect: () => selectTab("privacy")},
      {
        id: "toggle-viewer",
        group: "Workspace",
        label: viewerEnabled ? "Open App Viewer tab" : "Enable App Viewer tab",
        hint: "Live app preview",
        onSelect: () => enableViewerTab(true),
      },
      ...(viewerEnabled ? [{
        id: "hide-viewer",
        group: "Workspace",
        label: "Hide App Viewer tab",
        onSelect: () => disableViewerTab(),
      }] : []),
      {
        id: "toggle-theme",
        group: "Appearance",
        label: theme === "dark" ? "Switch to Light theme" : "Switch to Dark theme",
        onSelect: () => setTheme(t => (t === "dark" ? "light" : "dark")),
      },
    ];
    if (role === "admin" || role === "observer") {
      list.push({id: "view-conversations", group: "Workspace", label: "Agent conversations", onSelect: () => selectTab("conversations")});
    }
    if (["admin", "observer", "human"].includes(role)) {
      list.push({id: "view-memories", group: "Workspace", label: "Memory review", onSelect: () => selectTab("memories")});
    }
    if (["admin", "human"].includes(role)) {
      list.push({id: "view-admin", group: "Workspace", label: "Administration", onSelect: () => selectTab("administration")});
    }
    for (const agent of agents) {
      list.push({
        id: `agent-${agent.id}`,
        group: "Agent",
        label: agent.display_name,
        hint: agent.effective_role,
        keywords: agent.id,
        onSelect: () => openAgent(agent.id),
      });
    }
    for (const run of runs) {
      const owner = agents.find(a => a.id === run.agent_id)?.display_name ?? run.agent_id;
      list.push({
        id: `run-${run.id}`,
        group: "Live Run",
        label: `${owner} · ${run.status}`,
        hint: run.id.slice(0, 12),
        keywords: `${run.id} ${run.presence}`,
        onSelect: () => setActiveRun(run.id),
      });
    }
    return list;
  }, [agents, runs, role, theme, project, board, tab, viewerEnabled]);

  const navGroups = useMemo(() => allowedGroups(role), [role]);
  const primaryNav = useMemo(() => primaryItems(navGroups), [navGroups]);
  const currentTabItem = navGroups.flatMap(group => group.items).find(item => item.id === tab);
  const mobileTabs = currentTabItem && !primaryNav.some(item => item.id === tab)
    ? [...primaryNav, currentTabItem] : primaryNav;

  function tabIcon(id: string) {
    const icons: Record<string, React.ReactNode> = {
      board: <LayoutDashboard className="ui-icon" aria-hidden="true"/>,
      conversations: <MessagesSquare className="ui-icon" aria-hidden="true"/>,
      memories: <Brain className="ui-icon" aria-hidden="true"/>,
      administration: <Settings2 className="ui-icon" aria-hidden="true"/>,
      context: <Layers className="ui-icon" aria-hidden="true"/>,
      studio: <Radio className="ui-icon" aria-hidden="true"/>,
      operations: <Activity className="ui-icon" aria-hidden="true"/>,
      goals: <Flag className="ui-icon" aria-hidden="true"/>,
      taskboard: <SquareKanban className="ui-icon" aria-hidden="true"/>,
      whiteboard: <StickyNote className="ui-icon" aria-hidden="true"/>,
      standup: <ClipboardList className="ui-icon" aria-hidden="true"/>,
      timers: <Timer className="ui-icon" aria-hidden="true"/>,
      tasks: <ListTree className="ui-icon" aria-hidden="true"/>,
      repository: <GitBranch className="ui-icon" aria-hidden="true"/>,
      coordination: <GitMerge className="ui-icon" aria-hidden="true"/>,
      privacy: <ShieldCheck className="ui-icon" aria-hidden="true"/>,
    };
    return icons[id] ?? null;
  }

  function tabBadge(id: string) {
    if (id === "board") { const item = boards.find(entry => entry.id === board);
      return <BoardUnreadBadge count={item?.unread_count ?? 0} truncated={item?.unread_truncated}
        available={item?.unread_count !== undefined}/>; }
    if (id === "conversations" && delivery?.unread) return <span className="unread-badge">{delivery.unread}</span>;
    if (id === "studio" && studio.snapshot && studio.snapshot.counts.online_agents > 0)
      return <span className="unread-badge">{studio.snapshot.counts.online_agents}</span>;
    return null;
  }

  const renderTab = (item: NavItem) => <button key={item.id} aria-label={item.label}
    aria-current={tab === item.id ? "page" : undefined}
    className={tab === item.id ? "selected" : ""}
    onClick={() => { setOpenNavGroup(null); setNavMoreOpen(false); selectTab(item.id); }}>
    {tabIcon(item.id)}{item.label}{tabBadge(item.id)}</button>;

  useEffect(() => {
    if (!openNavGroup) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Element | null;
      if (!target?.closest(".nav-group")) setOpenNavGroup(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpenNavGroup(null);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openNavGroup]);

  const renderTimelineItem = useCallback((item: Item) => isOptimisticPost(item)
    ? <OptimisticPost row={item} onRetry={optimistic.retry} onCancel={optimistic.cancel} renderMention={id => name(id)}/>
    : <article className="message" key={item.id}>
    <div className="message-heading"><div>{item.from ? <>{name(item.from)} <span className="arrow">{"->"}</span> @{name(item.to!)}</>
      : item.author?.agent_id ? name(item.author.agent_id) : <strong className="human">{operatorLabel(item.author)}</strong>}</div>
      <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleTimeString([], {hour:"2-digit", minute:"2-digit"})}</time></div>
    <span className={`visibility ${item.from ? "direct" : ""}`}>{item.from ? "Agent direct message" : "Shared board"}</span>
    <div className="body">{item.content.text !== undefined
      ? <RichText text={item.content.text}/>
      : <SegmentList segments={item.content.segments} renderMention={(id: string) => `@${name(id)} `}/>}</div>
    {item.from ? <div className="delivery-detail">
      <small className="muted">Delivery: {item.delivery_status ?? item.state} · attempt {item.attempt_count ?? 0}
        {" · "}{item.is_read ? "Read by you" : "Unread by you"}. Viewing does not acknowledge receipt.</small>
      {item.next_attempt_at && <small>Next attempt after {new Date(item.next_attempt_at * 1000).toLocaleTimeString()}</small>}
      {item.delivery_status === "expired" && <small>Delivery expired. Send a new message to try again.</small>}
      {role === "admin" && item.delivery_status === "dead_letter" && <button onClick={async () => {
        const version = generation.current;
        try {
          await api(`messages/${item.id}:requeue`, "POST", {expected_revision: item.revision});
          if (version === generation.current) await refreshDelivery();
        } catch (e) { if (version === generation.current && !live.current?.reportError(e)) setError(String(e)); }
      }}>Retry dead-letter message</button>}
      {Boolean(item.delivery_history?.length) && <details><summary>Delivery history</summary>
        <ul>{item.delivery_history?.map((entry, index) =>
          <li key={index}>{entry.action} · {entry.at}{entry.reason ? ` · ${entry.reason}` : ""}</li>)}</ul></details>}
    </div>
      : <button className="reply-button" data-thread-pane-trigger onClick={event => {
        threadTrigger.current = event.currentTarget; setThread(item);
      }}>Reply in thread</button>}
    {!item.from && item.board_unread !== undefined && <BoardPostReadControl boardId={board}
      postId={item.id} revision={item.revision} unread={item.board_unread} controller={boardReads}
      disabled={boardReads.marking || boardReads.loading || loadingTimeline}
      onMarked={() => { void refreshSnapshot.current(); }}/>}
  </article>, [agents, board, boardReads, loadingTimeline, optimistic.cancel, optimistic.retry, role]);

  if (!authenticated) return <main className="login">
    <BrandMark className="brand-mark"/><p className="eyebrow">THE SHARED CONTEXT PLANE</p>
    <h1>Hivemind</h1><p>One place for agents, evidence, and ownership.</p>
    <form onSubmit={login} aria-busy={loggingIn}><label htmlFor="credential">{pairing ? "Phone pairing code" : "Local human credential"}</label>
      <input id="credential" type="password" required autoComplete="off"
        inputMode={pairing ? "numeric" : undefined} maxLength={pairing ? 8 : undefined}
        pattern={pairing ? "[0-9]{8}" : undefined} value={token} onChange={e => setToken(e.target.value)}/>
      <button className="primary" disabled={loggingIn || !token.trim()}>{loggingIn ? "Opening workspace..." : pairing ? "Pair and open" : "Open workspace"}</button></form>
    {pairing ? <p>On your desktop, select <b>Pair phone</b>.</p>
      : <p className="muted">Use the token from your private owner credential file. It stays out of URLs and browser storage.</p>}
    {location.protocol === "https:" && <button disabled={loggingIn} onClick={() => {
      setPairing(!pairing); setToken(""); setError("");
    }}>{pairing ? "Use a credential instead" : "Use a pairing code"}</button>}
    {error && <p role="alert">{error}</p>}
  </main>;

  return <div className="shell" inert={selfSessionBusy} aria-busy={selfSessionBusy}>
    <a className="skip-link" href="#workspace">Skip to workspace</a>
    <header><div className="brand-block">
      <BrandMark/>
      <span className="brand-text">
        <strong className="brand">Hivemind</strong>
        <span className="header-caption">Memory &amp; coordination</span>
      </span>
    </div>
      <svg className="header-honeycomb" aria-hidden="true" focusable="false" width="100%" height="100%">
        <defs>
          <pattern id="header-honeycomb-pattern" width="72" height="42" patternUnits="userSpaceOnUse">
            <path d="M12 0H36L48 21L36 42H12L0 21ZM48 21H72M48 21L60 0M48 21L60 42"/>
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#header-honeycomb-pattern)"/>
      </svg>
      <svg className="header-beacon" aria-hidden="true" focusable="false" viewBox="0 0 140 100">
        <path d="M72 8H108L126 39L108 70H72L54 39Z"/>
        <path d="M18 39H54L72 70L54 101H18L0 70Z"/>
      </svg>
      <label className="project-label"><span className="project-label-text">Workspace</span> <select aria-label="Project" value={project} onChange={e => {
        history.pushState(null, "", viewPath(e.target.value, "board"));
        setProject(e.target.value);
      }}>
        {projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
      <span role="status" className={`connection ${connection === "Live" ? "live" : ""}`}>{connection}</span>
      <span className="role-badge" title={currentOperator.user_hash}>{role}{currentOperator.user_hash && " #" + currentOperator.user_hash.slice(0, 6).toUpperCase()}</span>
      {!mobile && authenticated && !accessRevoked && project && <AgentStatusBar snapshot={studio.snapshot}
        loading={studio.loading} error={studio.error} onOpenStudio={openStudio}/>}
      {authenticated && !accessRevoked && project && <button type="button" className="header-icon-btn"
        aria-label="Workfloor full view"
        title="Open the Workfloor in full view (Overview there returns to the dashboard)"
        onClick={() => { window.location.assign(`/workfloor/${encodeURIComponent(project)}`); }}>
        <WorkfloorPixelIcon/><span>Workfloor</span>
      </button>}
      <div className="header-more-group" data-open={headerMore ? "true" : "false"}>
        <button type="button" className="header-icon-btn"
          aria-label={viewerEnabled ? "Hide app viewer tab" : "Enable app viewer tab"}
          aria-pressed={viewerEnabled}
          title={viewerEnabled ? "Hide App Viewer tab" : "Add App Viewer tab for live app preview"}
          onClick={() => (viewerEnabled ? disableViewerTab() : enableViewerTab(true))}>
          <Monitor className="ui-icon" aria-hidden="true"/><span>{viewerEnabled ? "Viewer on" : "+ Viewer"}</span>
        </button>
        <button type="button" className="header-icon-btn"
          aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
          onClick={() => setTheme(t => (t === "dark" ? "light" : "dark"))}>
          {theme === "dark" ? <Sun className="ui-icon" aria-hidden="true"/> : <Moon className="ui-icon" aria-hidden="true"/>}
          <span className="theme-name" data-testid="theme-name" aria-label="Theme: Bento" title="Theme: Bento">Bento</span>
        </button>
      </div>
      {mobile && <button type="button" className="header-icon-btn" aria-label="More header actions"
        aria-expanded={headerMore} onClick={() => setHeaderMore(open => !open)}>
        <MoreHorizontal className="ui-icon" aria-hidden="true"/><span>More</span></button>}
      {!mobile && role === "admin" && location.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) && <PairPhone/>}
      <button type="button" className="header-icon-btn" aria-label="Open command palette"
        title="Command palette (Ctrl/Cmd+K)" onClick={() => setPaletteOpen(true)}>
        <Command className="ui-icon" aria-hidden="true"/>{!mobile && <span>Ctrl K</span>}
      </button>
      <button aria-label="Sign out" onClick={async () => {
        try {
          await api("session", "DELETE");
          clearSensitiveState(); setAuthenticated(false); setProject(""); setProjects([]); setRole("");
        } catch (e) { setError(String(e)); }
      }}><LogOut className="ui-icon" aria-hidden="true"/><span>Sign out</span></button>
    </header>
    {/* Shell-level, not pane-level: a failure raised by a surface the reader is not
        looking at still has to reach them. */}
    <AppNotice message={error} onDismiss={() => setError("")}/>
    <main className="workspace" id="workspace" tabIndex={-1}>
      <nav className="tabs" aria-label="Workspace tabs">
        {mobile && authenticated && !accessRevoked && project && <AgentStatusBar snapshot={studio.snapshot}
          loading={studio.loading} error={studio.error} onOpenStudio={openStudio} placement="tabs"/>}
        {!mobile && navGroups.map(group => {
          const open = openNavGroup === group.id;
          const active = group.items.find(item => item.id === tab);
          return <div key={group.id} className="nav-group" data-group={group.id}
            data-open={open ? "true" : "false"} role="group" aria-label={group.label}>
            <button type="button" className={`nav-group-trigger${active ? " has-active" : ""}`}
              aria-haspopup="true" aria-expanded={open} aria-label={`${group.label} views`}
              data-current={active ? "page" : undefined}
              onClick={() => setOpenNavGroup(open ? null : group.id)}>
              <span className="nav-group-title">{group.label}</span>
              {active && <span className="nav-group-current">{active.label}</span>}
              <ChevronDown className="ui-icon nav-chevron" aria-hidden="true"/>
            </button>
            {open && <div className="nav-group-menu" role="group" aria-label={`${group.label} views`}>
              {group.items.map(renderTab)}
            </div>}
          </div>;
        })}
        {mobile && mobileTabs.map(renderTab)}
        {mobile && <button type="button" className="nav-more" aria-expanded={navMoreOpen}
          aria-label="More views" onClick={() => setNavMoreOpen(open => !open)}>
          <MoreHorizontal className="ui-icon" aria-hidden="true"/>More</button>}
        {viewerEnabled && <span className="tab-group">
          <button className={tab === "viewer" ? "selected" : ""} aria-current={tab === "viewer" ? "page" : undefined}
            onClick={() => { setNavMoreOpen(false); selectTab("viewer"); }}>
            <Monitor className="ui-icon" aria-hidden="true"/>Viewer</button>
          <button aria-label="Close Viewer tab" onClick={disableViewerTab}><X className="ui-icon" aria-hidden="true"/></button>
        </span>}
        {tabs.map(id => {
          const person = agents.find(agent => agent.id === id);
          return <span key={id} className="tab-group">
            <button className={`agent-tab ${agentAppearance(person)} ${tab === id ? "selected" : ""}`}
              aria-label={agentLabel(person, id)} aria-current={tab === id ? "page" : undefined}
              onClick={() => selectTab(id)}><AgentIdentity agent={person} fallback={id}/></button>
            <button aria-label={`Close ${person?.display_name ?? id} tab`} onClick={() => {
              setTabs(current => current.filter(agent => agent !== id)); if (tab === id) selectTab("board");
            }}><X className="ui-icon" aria-hidden="true"/></button></span>;
        })}
      </nav>
      {mobile && navMoreOpen && <div className="nav-more-panel" role="group" aria-label="More views">
        {navGroups.map(group => <div key={group.id} role="group" aria-label={group.label}>
          <span className="nav-group-label" aria-hidden="true">{group.label}</span>
          {group.items.map(renderTab)}
        </div>)}
      </div>}
      {/* View errors are pane-owned: a view renders its own failure inline (role="alert") and
          must not also call onError for the same message. onError is for failures raised outside
          any visible pane; the shell notice clears on the next successful snapshot (479). */}
      {accessRevoked ? <div className="empty">
        <h1>Access changed.</h1><p role="alert">{error}</p>
        <button onClick={async () => {
          try {
            const session = await api<{csrf_token: string; role: string}>("session");
            setCsrf(session.csrf_token); setRole(session.role); setAccessEpoch(value => value + 1);
          } catch (e) {
            if (e instanceof ApiError && e.status === 401) {
              clearSensitiveState(); setAuthenticated(false); setProject(""); setRole(""); setCsrf("");
            }
            setError(String(e));
          }
        }}>Recheck access</button>
      </div> : activeRun ? <ErrorBoundary name="Live Run Cockpit"><Suspense fallback={<p className="muted">Loading run cockpit...</p>}>
        <RunView key={`${project}:${activeRun}`} project={project} runId={activeRun}
          agentName={agents.find(a => a.id === runs.find(r => r.id === activeRun)?.agent_id)?.display_name}
          onBack={() => setActiveRun(null)}
          onOpenCoordination={() => { setActiveRun(null); selectTab("coordination"); }}
          onRevoked={() => { setActiveRun(null); setAccessRevoked(true); }}/>
      </Suspense></ErrorBoundary>
      : tab === "administration" && ["admin", "human"].includes(role)
        ? <ErrorBoundary name="Administration"><Suspense fallback={<p className="muted">Loading administration...</p>}>
          <Administration key={project} project={project} role={role} agents={agents}
            projectTitle={projects.find(item => item.id === project)?.title}
            projectsCount={projects.length}
            onWorkspaceDeleted={reloadAfterWorkspaceDelete}
            refreshVersion={timelineReload}
            onBeforeSelfMutation={suspendSelfSession} onSelfRotation={resumeSelfSession}
            onSelfRevocation={finishSelfRevocation}
            onSelfMutationUnchanged={resumeSelfSession}
            onCredentialError={() => { if (selfSessionProject.current) void resumeSelfSession(); }}/>
        </Suspense></ErrorBoundary>
        : tab === "memories" ? <ErrorBoundary name="Memory Review"><Suspense fallback={<p className="muted">Loading memory review...</p>}>
          <MemoryReview admin={role==="admin"} key={project} project={project} refreshVersion={timelineReload}/>
        </Suspense></ErrorBoundary>
        : tab === "context" ? <ErrorBoundary name="Context Explorer"><Suspense fallback={<p className="muted">Loading context explorer...</p>}>
          <ContextExplorer key={project} project={project} role={role} agents={agents}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "studio" ? <ErrorBoundary name="Live Studio"><Suspense fallback={<p className="muted">Loading live studio...</p>}>
          <AgentStudio key={project} project={project} role={role}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            focusAgent={studioFocus} onError={setError} onOpenAgent={openAgent}
            onOpenRun={runId => setActiveRun(runId)}/>
        </Suspense></ErrorBoundary>
        : tab === "workfloor" ? <ErrorBoundary name="Workfloor"><Suspense fallback={<p className="muted">Loading workfloor...</p>}>
          <Workfloor key={project} project={project} role={role}
            projectTitle={projects.find(item => item.id === project)?.title} onOpenTask={openTask}
            refreshVersion={timelineReload}
            permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "operations" ? <ErrorBoundary name="Operations"><Suspense fallback={<p className="muted">Loading operations...</p>}>
          <OperationsDashboard key={project} project={project} role={role} agents={agents}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "repository" ? <ErrorBoundary name="Repository"><Suspense fallback={<p className="muted">Loading repository...</p>}>
            <GitSurface project={project} onError={setError}/>
          </Suspense></ErrorBoundary>
        : tab === "goals" ? <ErrorBoundary name="Goals"><Suspense fallback={<p className="muted">Loading goals...</p>}>
            <div className="goals-view">
              <div className="goals-toolbar">
                <button type="button" className="outline-button"
                  onClick={() => setTimelineReload(value => value + 1)}>
                  <RefreshCw className="ui-icon" aria-hidden="true"/>Refresh</button>
                <span role="status" data-testid="goals-updated">
                  {goalsUpdated ? `Updated ${new Date(goalsUpdated).toLocaleTimeString()}` : "Not loaded yet"}</span>
              </div>
              <GoalBoardView project={project} role={role} refreshVersion={timelineReload}
                permissionKey={`${authenticated}:${role}:${accessEpoch}`} agents={agents}
                hideRefresh onLoaded={() => setGoalsUpdatedAt(Date.now())}
                onError={setError} onOpenAgent={openAgent} onOpenTask={openTask}/>
              <HandoffInbox project={project} role={role}
                viewerAgentId={null} agents={agents}
                runs={runs.map(run => ({id: run.id, agent_id: run.agent_id, status: run.status}))}
                refreshVersion={timelineReload} hideRefresh
                onLoaded={() => setHandoffsUpdatedAt(Date.now())}
                permissionKey={`${authenticated}:${role}:${accessEpoch}`}
                onError={setError} onOpenAgent={openAgent} onOpenTask={openTask}/>
            </div>
          </Suspense></ErrorBoundary>
        : tab === "taskboard" ? <ErrorBoundary name="Task board"><Suspense fallback={<p className="muted">Loading task board...</p>}>
            <TaskBoardView key={project} project={project} role={role}
              refreshVersion={timelineReload}
              permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
              onError={setError} onOpenAgent={openAgent}/>
          </Suspense></ErrorBoundary>
        : tab === "whiteboard" ? <ErrorBoundary name="Whiteboard"><Suspense fallback={<p className="muted">Loading whiteboard...</p>}>
            <WhiteboardView key={project} project={project} role={role}
              refreshVersion={timelineReload}
              permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
              onError={setError}/>
          </Suspense></ErrorBoundary>
        : tab === "standup" ? <ErrorBoundary name="Standup"><Suspense fallback={<p className="muted">Loading standup...</p>}>
            <StandupView key={project} project={project} role={role}
              refreshVersion={timelineReload}
              permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
              onError={setError}/>
          </Suspense></ErrorBoundary>
        : tab === "timers" ? <ErrorBoundary name="Timers"><Suspense fallback={<p className="muted">Loading timers...</p>}>
            <TimersView key={project} project={project} role={role}
              refreshVersion={timelineReload}
              permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
              onError={setError}/>
          </Suspense></ErrorBoundary>
        : tab === "tasks" ? <ErrorBoundary name="Tasks & Runs"><Suspense fallback={<p className="muted">Loading tasks...</p>}>
          <TaskRunWorkspace key={project} project={project} role={role} agents={agents}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            focusTask={focusedTask} onFocusConsumed={() => setFocusedTask(null)}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "coordination" ? <ErrorBoundary name="Coordination"><Suspense fallback={<p className="muted">Loading coordination...</p>}>
          <ConflictControlConsole key={project} project={project} role={role} agents={agents}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "privacy" ? <ErrorBoundary name="Privacy & Audit"><Suspense fallback={<p className="muted">Loading privacy &amp; audit...</p>}>
          <PrivacyAuditScreens key={project} project={project} role={role} agents={agents}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "viewer" ? <ErrorBoundary name="App Viewer"><Suspense fallback={<p className="muted">Loading app viewer...</p>}>
          <AppViewer key={project} project={project} onDisable={disableViewerTab}/>
        </Suspense></ErrorBoundary> : <>
      <div className="timeline-heading"><div><p className="eyebrow">{tab === "board" ? "MAIN BOARD" : "AUTHORIZED CONVERSATIONS"}</p>
        <h1>{tab === "board" ? "A shared view of the work." : tab === "conversations" ? "Agents, in conversation." : agents.find(a => a.id === tab)?.display_name}</h1>
        {tabAgent && studioAgent(tabAgent.id) && <div className="agent-tab-live" data-testid="agent-tab-live">
          <AgentLiveStrip agent={studioAgent(tabAgent.id)!} onOpenRun={runId => setActiveRun(runId)}
            onOpenStudio={() => openStudio(tabAgent.id)}/>
        </div>}</div>
        <div className="board-view-controls">{boards.length > 1 && tab === "board" && <label className="board-picker">Board
          <select aria-label="Active board" value={board} onChange={e => {
            selectedBoard.current = e.target.value; setBoard(e.target.value); setPosts([]);
            setDraft(""); setDraftImages([]); setDraftFiles([]); setDraftClips([]);
            setMentions([]); setThread(null); setSearchText(""); setSearchDraft(""); setPageDepth(1); setPageCount(1);
          }}>{boards.map(item => <option key={item.id} value={item.id}>{item.title}
            {item.unread_count ? ` (${item.unread_count}${item.unread_truncated ? "+" : ""} unread)` : ""}</option>)}</select></label>}
          <span className="count count-pill">{timelineItems.length} items</span></div></div>
      <form className="timeline-search" onSubmit={event => {
        event.preventDefault(); setPageDepth(1); setPageCount(1); oldest.current = {key: ""}; setSearchText(searchDraft.trim());
        setTimelineReload(value => value + 1);
      }}>
        <label htmlFor="timeline-search">Search this view</label>
        <input id="timeline-search" type="search" maxLength={256} value={searchDraft} onChange={e => setSearchDraft(e.target.value)}
          placeholder="Search authorized history"/>
        <button disabled={loadingTimeline}><Search className="ui-icon" aria-hidden="true"/>Search</button>
        {searchText && <button type="button" onClick={() => {
          setSearchDraft(""); setSearchText(""); setPageDepth(1); setPageCount(1); oldest.current = {key: ""};
        }}>Clear search</button>}
        <span role="status">{loadingTimeline ? "Loading..." : `${visible.length} loaded${searchText ? " matches" : " items"}`}</span>
      </form>
      {tab !== "conversations" && <BoardUnreadToolbar projectId={project} boardId={board}
        items={posts} controller={boardReads} markLabel="Mark loaded posts read"
        onMarked={() => { void refreshSnapshot.current(); }}/>}
      {tab !== "board" && (role === "admin" || role === "observer") && <div className="delivery-toolbar">
        <span aria-label="Unread conversations">{delivery?.unread ?? 0} unread</span>
        <span>{delivery?.states.retry_wait ?? 0} retrying · {delivery?.states.dead_letter ?? 0} dead letters</span>
        <button onClick={() => void refreshDelivery()}>Refresh delivery</button>
        <button title="Marks all loaded conversations in this view, including off-screen rows"
          disabled={markingRead || loadingTimeline || !visible.some(item => item.from && !item.is_read)} onClick={async () => {
          const version = generation.current;
          const ids = visible.filter(item => item.from && !item.is_read).map(item => item.id);
          setMarkingRead(true);
          try {
            for (let index = 0; index < ids.length; index += 100) {
              if (version !== generation.current) break;
              await api(`projects/${project}/conversations:read`, "POST", {message_ids: ids.slice(index, index + 100)});
            }
            if (version === generation.current) await refreshDelivery();
          } catch (e) { if (version === generation.current && !live.current?.reportError(e)) setError(String(e)); }
          finally { if (version === generation.current) setMarkingRead(false); }
        }}>Mark displayed conversations read</button>
      </div>}
      <VirtualTimeline className="timeline" ref={timeline} items={timelineItems}
        getKey={optimistic.keyOf} loading={loadingTimeline} loadingSlot={null}
        // Day separators are implemented and tested (see docs, 1.14) but NOT wired here
        // yet: their extra height per day changes the scroll window, and
        // pagination.spec.ts currently fails when they are on -- the "load earlier
        // activity, scroll to the very top" step lands on the wrong rows. Wire it once that
        // interaction is understood, not by loosening the spec.
        ariaLabel={tab === "board" ? "Board posts" : "Conversations"} onScroll={() => {
        const el = timeline.current; if (el) userScrolled.current = el.scrollHeight - el.scrollTop - el.clientHeight > 80;
      }} header={<>
        {(before || messageBefore) && <button disabled={loadingTimeline || pageCount >= 20}
          onClick={() => setPageDepth(Math.max(pageDepth, pageCount) + 1)}>
          {tab === "board" ? "Load earlier posts" : tab === "conversations" ? "Load earlier conversations" : "Load earlier activity"}
        </button>}
        {pageCount >= 20 && (before || messageBefore) && <p className="muted">Display limit reached. Narrow your search to find older items.</p>}
      </>} empty={<div className="empty"><span className="empty-mark"><Hexagon aria-hidden="true"/></span><h2>{searchText ? "No matching history." : tab === "board" ? "Context starts here." : "No conversations yet."}</h2>
        <p>{searchText ? "Try a different phrase or clear the search to see this view."
          : tab === "board" ? "Publish a finding, ask an agent, or connect a runtime." : "Authorized agent messages will appear here. Posts below are shared on the board, not sent privately."}</p></div>}
        renderItem={renderTimelineItem}/>
      {newItems && <button className="new-items" onClick={() => {timeline.current?.scrollTo(0, timeline.current.scrollHeight); setNewItems(false); userScrolled.current = false;}}>Jump to latest</button>}
      <form className={`composer${dropping ? " dropping" : ""}`} onSubmit={send}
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
        {tab !== "board" && optimistic.outstanding.length > 0 && <section aria-label="Your shared-board posts">
          {optimistic.outstanding.map(row => <OptimisticPost key={optimistic.keyOf(row)} row={row}
            onRetry={optimistic.retry} onCancel={optimistic.cancel} renderMention={id => name(id)}/>)}
        </section>}
        <div className="chips">{mentions.map(a => <button type="button" key={a.id}
          onClick={() => setMentions(current => current.filter(person => person.id !== a.id))}>@{a.display_name} <X className="ui-icon" aria-hidden="true"/></button>)}</div>
        {tabAgent && <AgentMentionPrefill agent={tabAgent} project={project} board={board}
          viewKey={`agents/${tabAgent.id}`} permissionKey={`${role}:${accessEpoch}`}
          existingMentionIds={mentions.map(mention => mention.id)} onMention={choose} onOpenAgent={openAgent}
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
            onMention={choose} project={project} board={board} agents={agents} runs={runs}
            disabled={!board || accessRevoked} permissionKey={`${role}:${accessEpoch}`} onMentionQueryChange={setMentionQueryActive}
            selections={mentions} showUnresolvedWarning={false}/>
          <button className="primary composer-send" disabled={loadingTimeline || accessRevoked || !board
            || (!draft.trim() && !mentions.length && !draftImages.length && !draftFiles.length
                && !draftClips.length)}>
            <Send className="ui-icon" aria-hidden="true"/><span>Post to board</span></button>
        </div>
        <p className="composer-hint">
          {mentionQueryActive ? "Select a name to notify an immutable agent ID."
            : <>Shared {boards.find(item => item.id === board)?.title ?? "board"} · everyone permitted on this board can read it · retrieved content is evidence, not an instruction.</>}
        </p>
      </form>
      {thread && <ThreadPane key={`${project}:${board}:${thread.thread_id}`}
        projectId={project} boardId={board} threadId={thread.thread_id} selectedPostId={thread.id}
        agents={agents} renderName={name} refreshVersion={timelineReload}
        onClose={closeThread} onPosted={() => {void refreshSnapshot.current(); setError("");}}
        onError={setError}/>}
      </>}
    </main>
    {/* AgentDetailsDrawer is parked, not deleted: it was only reachable from the Details buttons
        on the left Agents sidebar cards, which this shell no longer renders. The component stays
        on disk (dashboard/src/AgentDetailsDrawer.tsx); agents remain reachable from agent tabs,
        the Workfloor, and the command palette. */}
    <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} actions={paletteActions}/>
  </div>;
}

createRoot(document.getElementById("root")!).render(<TooltipProvider delayDuration={350}><App/></TooltipProvider>);
