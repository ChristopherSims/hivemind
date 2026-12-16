import React, {Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState} from "react";
import {LayoutDashboard, MessagesSquare, Brain, Settings2, Search, Send, LogOut, Users, ArrowUpRight, Hexagon, Layers, Activity, Command, Sun, Moon, Monitor, Radio, Flag, GitBranch} from "lucide-react";
import {AgentAvatar, ControlTooltip, TooltipProvider} from "./ui";
import "@fontsource-variable/inter/standard.css";
import {createRoot} from "react-dom/client";
import {api, ApiError, setAuthorizationHandler, setCsrf} from "./api";
import {AppNotice} from "./AppNotice";
import {loadTimeline} from "./timeline";
import {MentionComposer} from "./MentionComposer";
import {ThreadPane} from "./ThreadPane";
import {VirtualTimeline} from "./VirtualTimeline";
import {AgentDetailsDrawer} from "./AgentDetailsDrawer";
import {LiveStateController} from "./live-state";
import {AgentIdentity, agentAppearance, agentLabel} from "./AgentIdentity";
import {AgentLiveStrip} from "./AgentLiveStrip";
import {AgentStatusBar} from "./AgentStatusBar";
import {useStudio} from "./useStudio";
import {isProjectView, readViewState, viewPath, writeViewState} from "./view-state";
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
  // Two sources, one meaning: a credential this page was handed at load time by
  // scripts/serve_ui.py, so the login screen never appears.
  //
  // The meta tag is what the dev server uses: the app sends `script-src 'self'`, so an inline
  // script would sit in the DOM and never run. The global is what tests set with
  // addInitScript, so the browser suite can drive the same path without rewriting the page.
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
  const [detailsAgent, setDetailsAgent] = useState<string | null>(null);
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
  const [role, setRole] = useState("");
  const [accessRevoked, setAccessRevoked] = useState(false);
  const [accessEpoch, setAccessEpoch] = useState(0);
  const [sessionRestart, setSessionRestart] = useState(0);
  const [selfSessionBusy, setSelfSessionBusy] = useState(false);
  const selfSessionProject = useRef<string | null>(null);
  const [mobile, setMobile] = useState(() => window.matchMedia("(max-width: 800px)").matches);
  const [rosterOpen, setRosterOpen] = useState(false);
  const [viewReady, setViewReady] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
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
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    document.documentElement.dataset.theme === "light" ? "light" : "dark",
  );
  const timeline = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const navigationIntent = useRef(0);
  const timelineGeneration = useRef(0);
  const boardProject = useRef("");
  const selectedBoard = useRef("");
  const oldest = useRef<{key: string; posts?: number; messages?: number}>({key: ""});
  const userScrolled = useRef(false);
  const threadTrigger = useRef<HTMLButtonElement | null>(null);
  const detailsTrigger = useRef<HTMLButtonElement | null>(null);
  const live = useRef<LiveStateController | null>(null);
  const workspaceCursor = useRef<string | null>(null);
  const refreshSnapshot = useRef<() => Promise<void>>(async () => {});
  const roster = useRef<HTMLElement>(null);
  const rosterToggle = useRef<HTMLButtonElement>(null);
  const rosterClose = useRef<HTMLButtonElement>(null);
  const activeAgentTab = useRef<HTMLButtonElement>(null);
  const restoreRoster = useRef(false);

  function closeRoster() {
    setRosterOpen(false);
    requestAnimationFrame(() => rosterToggle.current?.focus());
  }

  function selectTab(next: string) {
    navigationIntent.current++;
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

  function closeDetails() {
    setDetailsAgent(null);
    if (mobile && restoreRoster.current) setRosterOpen(true);
    restoreRoster.current = false;
    requestAnimationFrame(() => {
      if (detailsTrigger.current?.isConnected && detailsTrigger.current.getClientRects().length) detailsTrigger.current.focus();
      else if (mobile) rosterToggle.current?.focus();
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
    setDetailsAgent(null); setThread(null); setDraft("");
    setMentions([]); setMentionQueryActive(false); setBefore(null); setMessageBefore(null);
    setMarkingRead(false); setLoadingTimeline(false);
    setNewItems(false); oldest.current = {key: ""};
    setPageDepth(1); setPageCount(1); userScrolled.current = false;
    workspaceCursor.current = null;
    setSearchText(""); setSearchDraft(""); setViewReady(false); setRosterOpen(false);
    restoreRoster.current = false;
    history.replaceState(null, "", location.pathname);
  }

  useEffect(() => {
    const media = window.matchMedia("(max-width: 800px)");
    const changed = () => {
      setMobile(media.matches);
      if (!media.matches) { setRosterOpen(false); restoreRoster.current = false; }
    };
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, []);

  useEffect(() => {
    if (!mobile || !rosterOpen) return;
    rosterClose.current?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeRoster(); return; }
      if (event.key !== "Tab" || !roster.current) return;
      const controls = Array.from(roster.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"))
        .filter(element => element.getClientRects().length > 0);
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && (document.activeElement === first || !roster.current.contains(document.activeElement))) {
        event.preventDefault(); last?.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !roster.current.contains(document.activeElement))) {
        event.preventDefault(); first?.focus();
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [mobile, rosterOpen]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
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
    api<{csrf_token: string; role: string}>("session").then(session => {
      setCsrf(session.csrf_token); setRole(session.role); setAuthenticated(true);
    }).catch(() => {
      // No cookie yet. If the server trusts this peer it will open a session without a token, and
      // the login screen never appears -- that is the whole point of `--trust-local`. A 401 here is
      // the normal case for a server that does not, so falling through to the form is not an error.
      if (bootstrapCredential()) return;
      api<{csrf_token: string; role: string}>("session", "POST", {}).then(session => {
        setCsrf(session.csrf_token); setRole(session.role); setAuthenticated(true);
      }).catch(() => {});
    });
  }, []);

  async function login(event: React.FormEvent) {
    event.preventDefault();
    if (loggingIn || !token.trim()) return;
    await signIn(token);
  }

  async function signIn(credential: string) {
    if (loggingIn || !credential.trim()) return;
    setLoggingIn(true);
    try {
      const result = await api<{csrf_token: string; role: string}>("session", "POST", {}, credential);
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
    setViewReady(false); setRosterOpen(false); restoreRoster.current = false;
    setAccessRevoked(false);
    setPosts([]); setMessages([]); setDelivery(null); setAgents([]); setRuns([]); setTabs([]);
    userScrolled.current = false; setNewItems(false);
    setBoard(""); setBoards([]); selectedBoard.current = ""; boardProject.current = ""; setSearchText(""); setSearchDraft(""); setPageDepth(1); setPageCount(1);
    setTab("board"); setMentions([]); setThread(null); setDetailsAgent(null); setDraft("");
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
          if (!people.some(person => person.id === detailsTrigger.current?.dataset.agentId)) setDetailsAgent(null);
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
            setThread(null); setDetailsAgent(null);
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
          setPosts([]); setMessages([]); setDelivery(null); setThread(null); setDetailsAgent(null);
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
    if (mobile && rosterOpen) {
      setRosterOpen(false);
      requestAnimationFrame(() => activeAgentTab.current?.focus());
    }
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
  /** Goal board → Tasks & runs, opening one plan task in the canonical workspace. */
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

  const renderTimelineItem = useCallback((item: Item) => isOptimisticPost(item)
    ? <OptimisticPost row={item} onRetry={optimistic.retry} onCancel={optimistic.cancel} renderMention={id => name(id)}/>
    : <article className="message" key={item.id}>
    <div className="message-heading"><div>{item.from ? <>{name(item.from)} <span className="arrow">→</span> @{name(item.to!)}</>
      : item.author?.agent_id ? name(item.author.agent_id) : <strong className="human">Human</strong>}</div>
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
    <form onSubmit={login} aria-busy={loggingIn}><label htmlFor="credential">Local human credential</label>
      <input id="credential" type="password" required autoComplete="off" value={token} onChange={e => setToken(e.target.value)}/>
      <button className="primary" disabled={loggingIn || !token.trim()}>{loggingIn ? "Opening workspace…" : "Open workspace"}</button></form>
    <p className="muted">Use the token from your private owner credential file. It stays out of URLs and browser storage.</p>
    {error && <p role="alert">{error}</p>}
  </main>;

  return <div className="shell" inert={selfSessionBusy} aria-busy={selfSessionBusy}>
    <a className="skip-link" href="#workspace" inert={mobile && rosterOpen}>Skip to workspace</a>
    <header inert={mobile && rosterOpen}><div className="brand-block">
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
      <label className="project-label">Workspace <select aria-label="Project" value={project} onChange={e => {
        history.pushState(null, "", viewPath(e.target.value, "board"));
        setProject(e.target.value);
      }}>
        {projects.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
      <span role="status" className={`connection ${connection === "Live" ? "live" : ""}`}>{connection}</span>
      <span className="role-badge">{role}</span>
      {!mobile && authenticated && !accessRevoked && project && <AgentStatusBar snapshot={studio.snapshot}
        loading={studio.loading} error={studio.error} onOpenStudio={openStudio}/>}
      <button type="button" className="header-icon-btn"
        aria-label={viewerEnabled ? "Hide app viewer tab" : "Enable app viewer tab"}
        aria-pressed={viewerEnabled}
        title={viewerEnabled ? "Hide App Viewer tab" : "Add App Viewer tab for live app preview"}
        onClick={() => (viewerEnabled ? disableViewerTab() : enableViewerTab(true))}>
        <Monitor className="ui-icon" aria-hidden="true"/><span>{viewerEnabled ? "Viewer on" : "+ Viewer"}</span>
      </button>
      <button type="button" className="header-icon-btn" aria-label="Open command palette"
        title="Command palette (Ctrl/Cmd+K)" onClick={() => setPaletteOpen(true)}>
        <Command className="ui-icon" aria-hidden="true"/><span>⌘K</span>
      </button>
      <button type="button" className="header-icon-btn"
        aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        onClick={() => setTheme(t => (t === "dark" ? "light" : "dark"))}>
        {theme === "dark" ? <Sun className="ui-icon" aria-hidden="true"/> : <Moon className="ui-icon" aria-hidden="true"/>}
      </button>
      <button onClick={async () => {
        try {
          await api("session", "DELETE");
          clearSensitiveState(); setAuthenticated(false); setProject(""); setProjects([]); setRole("");
        } catch (e) { setError(String(e)); }
      }}><LogOut className="ui-icon" aria-hidden="true"/>Sign out</button>
    </header>
    {/* Shell-level, not pane-level: a failure raised by a surface the reader is not
        looking at still has to reach them. */}
    <AppNotice message={error} onDismiss={() => setError("")}/>
    {mobile && rosterOpen && <div className="mobile-roster-backdrop" onClick={closeRoster}/>}
    <aside ref={roster} id="agent-roster" className={`agent-roster ${mobile && rosterOpen ? "mobile-open" : ""}`}
      role={mobile && rosterOpen ? "dialog" : "complementary"}
      aria-modal={mobile && rosterOpen ? true : undefined} aria-label="Agent roster">
      <div className="section-title">AGENTS <span>{agents.length}</span>
        <button className="mobile-roster-close" ref={rosterClose} onClick={closeRoster}
          aria-label="Close agent roster">Close</button></div>
      {agents.length === 0 && <p className="muted">No agents registered yet.</p>}
      {agents.map(a => {
        const active = runs.filter(r => r.agent_id === a.id);
        const live = studioAgent(a.id);
        return <section className="roster-card" key={a.id}>
          <div className="roster-identity"><AgentAvatar name={a.display_name} appearance={agentAppearance(a)}/>{name(a.id)}</div>
          {live && <AgentLiveStrip agent={live} onOpenRun={runId => setActiveRun(runId)}
            onOpenStudio={() => openStudio(a.id)} onOpenAgent={() => openAgent(a.id)}/>}
          <ControlTooltip text="Review tasks, run health, and evidence">
          <button className="roster-details-button" data-agent-id={a.id} aria-label={`Details for ${a.display_name}`}
            aria-expanded={detailsAgent === a.id} onClick={event => {
              detailsTrigger.current = event.currentTarget; setDetailsAgent(a.id);
              restoreRoster.current = mobile && rosterOpen;
              if (mobile) setRosterOpen(false);
            }}>Details <ArrowUpRight className="ui-icon" aria-hidden="true"/></button>
          </ControlTooltip>
          <p>{active[0]?.summary?.text ?? a.description ?? "Ready to connect"}</p>
          <dl className="roster-work">
            <div><dt>Current task</dt><dd>{a.current_tasks?.length
              ? <ul>{a.current_tasks.map(task => <li key={task.id}>{task.title} <span className="muted">({task.status})</span></li>)}</ul>
              : "No current task"}</dd></div>
            <div><dt>Owned scopes</dt><dd>{a.owned_scopes?.length
              ? <ul>{a.owned_scopes.map(scope => <li key={scope.id}>{scope.display_name}</li>)}</ul>
              : "No owned scopes"}</dd></div>
            <div><dt>Blockers</dt><dd>{a.blockers?.length
              ? <ul className="warning">{a.blockers.map((blocker, index) => <li key={index}>{blocker.label}</li>)}</ul>
              : "No reported blockers"}</dd></div>
          </dl>
          <div className="run-tags">{active.map(r => (
            <button key={r.id} type="button" className="run-tag-btn"
              title={`Open live run cockpit for ${r.id}`}
              onClick={() => setActiveRun(r.id)}>
              {r.presence} · {r.status}
            </button>
          ))}</div>
          {delivery && <small className="roster-unread" aria-label={`${a.display_name} unread count`}>
            {delivery.by_agent[a.id]?.unread ?? 0} unread conversations</small>}
          {delivery?.by_agent[a.id] && <small className="muted">{delivery.by_agent[a.id].pending} pending messages
            {" · "}{delivery.by_agent[a.id].dead_letter} dead letters</small>}
          {active.some(r => r.capture_health.state !== "healthy") && <small className="warning">Capture incomplete or unconfirmed</small>}
        </section>;
      })}
      <div className="aside-note">Structured events are evidence.<br/>Messages are not permissions.</div>
    </aside>
    <main className="workspace" id="workspace" tabIndex={-1} inert={mobile && rosterOpen}>
      <nav className="tabs" aria-label="Workspace tabs">
        <button ref={rosterToggle} className="mobile-agents-button" aria-label="Open agent roster"
          aria-expanded={rosterOpen} aria-controls="agent-roster" disabled={accessRevoked}
          onClick={() => setRosterOpen(true)}><Users className="ui-icon" aria-hidden="true"/>Agents <span>{agents.length}</span></button>
        {mobile && authenticated && !accessRevoked && project && <AgentStatusBar snapshot={studio.snapshot}
          loading={studio.loading} error={studio.error} onOpenStudio={openStudio} placement="tabs"/>}
        <button aria-label="Main board" aria-current={tab === "board" ? "page" : undefined} className={tab === "board" ? "selected" : ""} onClick={() => selectTab("board")}><LayoutDashboard className="ui-icon" aria-hidden="true"/>Main board
          <BoardUnreadBadge count={boards.find(item => item.id === board)?.unread_count ?? 0}
            truncated={boards.find(item => item.id === board)?.unread_truncated}
            available={boards.find(item => item.id === board)?.unread_count !== undefined}/></button>
        {(role === "admin" || role === "observer") && <button aria-label="Agent conversations" aria-current={tab === "conversations" ? "page" : undefined} className={tab === "conversations" ? "selected" : ""} onClick={() => selectTab("conversations")}><MessagesSquare className="ui-icon" aria-hidden="true"/>Agent conversations
          {Boolean(delivery?.unread) && <span className="unread-badge">{delivery?.unread}</span>}</button>}
        {["admin", "observer", "human"].includes(role) && <button className={tab === "memories" ? "selected" : ""}
          aria-current={tab === "memories" ? "page" : undefined}
          onClick={() => selectTab("memories")}><Brain className="ui-icon" aria-hidden="true"/>Memory review</button>}
        {["admin", "human"].includes(role) && <button className={tab === "administration" ? "selected" : ""}
          aria-current={tab === "administration" ? "page" : undefined}
          onClick={() => selectTab("administration")}><Settings2 className="ui-icon" aria-hidden="true"/>Administration</button>}
        <button className={tab === "context" ? "selected" : ""} aria-current={tab === "context" ? "page" : undefined}
          onClick={() => selectTab("context")}><Layers className="ui-icon" aria-hidden="true"/>Context explorer</button>
        <button className={tab === "studio" ? "selected" : ""} aria-current={tab === "studio" ? "page" : undefined}
          onClick={() => selectTab("studio")}><Radio className="ui-icon" aria-hidden="true"/>Live studio
          {studio.snapshot && studio.snapshot.counts.online_agents > 0 &&
            <span className="unread-badge">{studio.snapshot.counts.online_agents}</span>}</button>
        <button className={tab === "workfloor" ? "selected" : ""} aria-current={tab === "workfloor" ? "page" : undefined}
          onClick={() => selectTab("workfloor")}><Hexagon className="ui-icon" aria-hidden="true"/>Workfloor</button>
        <button className={tab === "operations" ? "selected" : ""} aria-current={tab === "operations" ? "page" : undefined}
          onClick={() => selectTab("operations")}><Activity className="ui-icon" aria-hidden="true"/>Operations</button>
        <button className={tab === "goals" ? "selected" : ""} aria-current={tab === "goals" ? "page" : undefined}
          onClick={() => selectTab("goals")}><Flag className="ui-icon" aria-hidden="true"/>Goals</button>
        <button className={tab === "tasks" ? "selected" : ""} aria-current={tab === "tasks" ? "page" : undefined}
          onClick={() => selectTab("tasks")}><Layers className="ui-icon" aria-hidden="true"/>Tasks & runs</button>
        <button className={tab === "repository" ? "selected" : ""} aria-current={tab === "repository" ? "page" : undefined}
          onClick={() => selectTab("repository")}><GitBranch className="ui-icon" aria-hidden="true"/>Repository</button>
        <button className={tab === "coordination" ? "selected" : ""} aria-current={tab === "coordination" ? "page" : undefined}
          onClick={() => selectTab("coordination")}><Activity className="ui-icon" aria-hidden="true"/>Coordination</button>
        <button className={tab === "privacy" ? "selected" : ""} aria-current={tab === "privacy" ? "page" : undefined}
          onClick={() => selectTab("privacy")}><Settings2 className="ui-icon" aria-hidden="true"/>Privacy & audit</button>
        {viewerEnabled && <span className="tab-group">
          <button className={tab === "viewer" ? "selected" : ""} aria-current={tab === "viewer" ? "page" : undefined}
            onClick={() => selectTab("viewer")}><Monitor className="ui-icon" aria-hidden="true"/>Viewer</button>
          <button aria-label="Close Viewer tab" onClick={disableViewerTab}>×</button>
        </span>}
        {tabs.map(id => {
          const person = agents.find(agent => agent.id === id);
          return <span key={id} className="tab-group">
            <button ref={tab === id ? activeAgentTab : undefined}
              className={`agent-tab ${agentAppearance(person)} ${tab === id ? "selected" : ""}`}
              aria-label={agentLabel(person, id)} aria-current={tab === id ? "page" : undefined}
              onClick={() => selectTab(id)}><AgentIdentity agent={person} fallback={id}/></button>
            <button aria-label={`Close ${person?.display_name ?? id} tab`} onClick={() => {
              setTabs(current => current.filter(agent => agent !== id)); if (tab === id) selectTab("board");
            }}>×</button></span>;
        })}
      </nav>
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
      </div> : activeRun ? <ErrorBoundary name="Live Run Cockpit"><Suspense fallback={<p className="muted">Loading run cockpit…</p>}>
        <RunView key={`${project}:${activeRun}`} project={project} runId={activeRun}
          agentName={agents.find(a => a.id === runs.find(r => r.id === activeRun)?.agent_id)?.display_name}
          onBack={() => setActiveRun(null)}
          onOpenCoordination={() => { setActiveRun(null); selectTab("coordination"); }}
          onRevoked={() => { setActiveRun(null); setAccessRevoked(true); }}/>
      </Suspense></ErrorBoundary>
      : tab === "administration" && ["admin", "human"].includes(role)
        ? <ErrorBoundary name="Administration"><Suspense fallback={<p className="muted">Loading administration…</p>}>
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
        : tab === "memories" ? <ErrorBoundary name="Memory Review"><Suspense fallback={<p className="muted">Loading memory review…</p>}>
          <MemoryReview key={project} project={project} refreshVersion={timelineReload}/>
        </Suspense></ErrorBoundary>
        : tab === "context" ? <ErrorBoundary name="Context Explorer"><Suspense fallback={<p className="muted">Loading context explorer…</p>}>
          <ContextExplorer key={project} project={project} role={role} agents={agents}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "studio" ? <ErrorBoundary name="Live Studio"><Suspense fallback={<p className="muted">Loading live studio…</p>}>
          <AgentStudio key={project} project={project} role={role}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            focusAgent={studioFocus} onError={setError} onOpenAgent={openAgent}
            onOpenRun={runId => setActiveRun(runId)}/>
        </Suspense></ErrorBoundary>
        : tab === "workfloor" ? <ErrorBoundary name="Workfloor"><Suspense fallback={<p className="muted">Loading workfloor…</p>}>
          <Workfloor key={project} project={project} role={role}
            refreshVersion={timelineReload}
            permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "operations" ? <ErrorBoundary name="Operations"><Suspense fallback={<p className="muted">Loading operations…</p>}>
          <OperationsDashboard key={project} project={project} role={role} agents={agents}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "repository" ? <ErrorBoundary name="Repository"><Suspense fallback={<p className="muted">Loading repository…</p>}>
            <GitSurface project={project} onError={setError}/>
          </Suspense></ErrorBoundary>
        : tab === "goals" ? <ErrorBoundary name="Goals"><Suspense fallback={<p className="muted">Loading goals…</p>}>
            <div className="goals-view">
              <GoalBoardView project={project} role={role} refreshVersion={timelineReload}
                permissionKey={`${authenticated}:${role}:${accessEpoch}`}
                onError={setError} onOpenAgent={openAgent} onOpenTask={openTask}/>
              <HandoffInbox project={project} role={role}
                viewerAgentId={null} agents={agents}
                runs={runs.map(run => ({id: run.id, agent_id: run.agent_id, status: run.status}))}
                refreshVersion={timelineReload}
                permissionKey={`${authenticated}:${role}:${accessEpoch}`}
                onError={setError} onOpenAgent={openAgent} onOpenTask={openTask}/>
            </div>
          </Suspense></ErrorBoundary>
        : tab === "tasks" ? <ErrorBoundary name="Tasks & Runs"><Suspense fallback={<p className="muted">Loading tasks…</p>}>
          <TaskRunWorkspace key={project} project={project} role={role} agents={agents}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            focusTask={focusedTask} onFocusConsumed={() => setFocusedTask(null)}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "coordination" ? <ErrorBoundary name="Coordination"><Suspense fallback={<p className="muted">Loading coordination…</p>}>
          <ConflictControlConsole key={project} project={project} role={role} agents={agents}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "privacy" ? <ErrorBoundary name="Privacy & Audit"><Suspense fallback={<p className="muted">Loading privacy &amp; audit…</p>}>
          <PrivacyAuditScreens key={project} project={project} role={role} agents={agents}
            refreshVersion={timelineReload} permissionKey={`${authenticated}:${role}:${accessEpoch}:${sessionRestart}`}
            onError={setError} onOpenAgent={openAgent}/>
        </Suspense></ErrorBoundary>
        : tab === "viewer" ? <ErrorBoundary name="App Viewer"><Suspense fallback={<p className="muted">Loading app viewer…</p>}>
          <AppViewer key={project} project={project} onDisable={disableViewerTab}/>
        </Suspense></ErrorBoundary> : <>
      <div className="timeline-heading"><div><p className="eyebrow">{tab === "board" ? "PROJECT BLACKBOARD" : "AUTHORIZED CONVERSATIONS"}</p>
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
          <span className="count">{timelineItems.length} items</span></div></div>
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
        <span role="status">{loadingTimeline ? "Loading…" : `${visible.length} loaded${searchText ? " matches" : " items"}`}</span>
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
          onClick={() => setMentions(current => current.filter(person => person.id !== a.id))}>@{a.display_name} ×</button>)}</div>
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
    {detailsAgent && <AgentDetailsDrawer key={`${project}:${detailsAgent}`} project={project}
      agentId={detailsAgent} agentName={agents.find(agent => agent.id === detailsAgent)?.display_name}
      refreshVersion={timelineReload} onClose={closeDetails}/>}
    <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} actions={paletteActions}/>
  </div>;
}

createRoot(document.getElementById("root")!).render(<TooltipProvider delayDuration={350}><App/></TooltipProvider>);
