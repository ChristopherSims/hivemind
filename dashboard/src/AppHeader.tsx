import React, {useEffect, useMemo, useRef, useState} from "react";
import {ChevronDown, Command, LogOut, Monitor, Moon, MoreHorizontal, Sun, X} from "lucide-react";
import {AgentIdentity, agentAppearance, agentLabel} from "./AgentIdentity";
import {AgentStatusBar} from "./AgentStatusBar";
import {statusBarGroups, statusBarSummary, type StudioSnapshot} from "./agent-studio";
import {BrandMark} from "./BrandMark";
import {HeaderSearch} from "./HeaderSearch";
import {PairPhone} from "./PairPhone";
import {themeById} from "./themes";
import type {NavGroup} from "./navigation";
import type {AgentSummary} from "./types/timeline";
import {WorkfloorPixelIcon} from "./WorkfloorPixelIcon";
import "./app-header.css";

type ProjectOption = {id: string; title: string};

export type AppHeaderProps = {
  groups: NavGroup[];
  currentTab: string;
  project: string;
  projects: ProjectOption[];
  onProjectChange: (projectId: string) => void;
  connection: string;
  role: string;
  operatorHash?: string | null;
  studio: {snapshot: StudioSnapshot | null; loading: boolean; error: string};
  agents: AgentSummary[];
  openAgentTabs: string[];
  onSelectTab: (id: string) => void;
  onCloseAgentTab: (id: string) => void;
  viewerEnabled: boolean;
  onToggleViewer: () => void;
  onCloseViewerTab: () => void;
  themeMode: "dark" | "light";
  uiTheme: string;
  onModeChange: (mode: "dark" | "light") => void;
  onOpenPalette: () => void;
  onOpenStudio: (agentId?: string) => void;
  onSignOut: () => void;
  mobile: boolean;
  shellReady: boolean;
};

/**
 * Minimal Header shell navigation: brand, workspace meta, Work/Agents/System group menus,
 * selected-destination chip, destination search, operator/fleet meta, shell action cluster
 * and the Light/Dark theme control. Agent tabs stay as a compact removable chip row below.
 */
export function AppHeader({
  groups, currentTab, project, projects, onProjectChange, connection, role, operatorHash,
  studio, agents, openAgentTabs, onSelectTab, onCloseAgentTab, viewerEnabled, onToggleViewer,
  onCloseViewerTab, themeMode, uiTheme, onModeChange, onOpenPalette, onOpenStudio, onSignOut,
  mobile, shellReady,
}: AppHeaderProps) {
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [shellOpen, setShellOpen] = useState(false);
  const headerRef = useRef<HTMLElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const triggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const currentItem = useMemo(
    () => groups.flatMap(group => group.items).find(item => item.id === currentTab),
    [groups, currentTab],
  );
  const currentAgent = agents.find(agent => agent.id === currentTab);
  const currentLabel = currentItem?.label
    ?? (currentTab === "viewer" ? "Viewer"
      : currentTab === "workfloor" ? "Workfloor"
        : currentAgent?.display_name ?? (currentTab === "board" ? "Main board" : currentTab));

  const themeLabel = themeById(uiTheme).label;
  const snapshot = studio.snapshot;
  const fleetAgents = snapshot?.agents ?? [];
  const fleetSummary = snapshot ? statusBarSummary(fleetAgents, snapshot.counts.online_agents) : null;
  const attentionCount = snapshot
    ? statusBarGroups(fleetAgents).find(group => group.id === "attention")?.agents.length ?? 0
    : null;
  const hashPart = operatorHash ? `#${operatorHash.slice(0, 6).toUpperCase()}` : "";
  const roleLabel = role || "unknown";

  useEffect(() => {
    setOpenGroup(null);
    setSearchOpen(false);
    setShellOpen(false);
  }, [currentTab]);

  useEffect(() => {
    if (!openGroup && !shellOpen) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Element | null;
      if (openGroup && target?.closest(".group")) {
        setShellOpen(false);
        return;
      }
      if (shellOpen && (target?.closest("#shell-actions") || target?.closest(".more-btn"))) {
        setOpenGroup(null);
        return;
      }
      setOpenGroup(null);
      setShellOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      const previousGroup = openGroup;
      setOpenGroup(null);
      setShellOpen(false);
      if (previousGroup) triggerRefs.current[previousGroup]?.focus();
      else if (shellOpen) moreRef.current?.focus();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openGroup, shellOpen]);

  function closePanels() {
    setOpenGroup(null);
    setSearchOpen(false);
    setShellOpen(false);
  }

  function chooseDestination(id: string) {
    closePanels();
    onSelectTab(id);
  }

  function toggleGroup(id: string) {
    setSearchOpen(false);
    setShellOpen(false);
    setOpenGroup(current => (current === id ? null : id));
  }

  const projectSelect = <select aria-label="Project" value={project}
    onChange={event => { onProjectChange(event.target.value); setShellOpen(false); }}>
    {projects.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
  </select>;

  const connectionBadge = <span role="status"
    className={`connection ${connection === "Live" ? "live" : ""}`}>{connection}</span>;

  const operatorNode = <div className="op" aria-label={`Operator: You. ${roleLabel} ${hashPart}`.trim()}>
    <div className="op-line"><span className="op-you">You</span><span className="op-role">Operator</span></div>
    <div className="op-badge role-badge" title={operatorHash ?? undefined}>
      {roleLabel}{hashPart ? ` ${hashPart}` : ""}
    </div>
  </div>;

  const workfloorButton = shellReady && <button type="button" className="app-icon shell-btn"
    aria-label="Workfloor full view" data-tip="Workfloor full view"
    onClick={() => { window.location.assign(`/workfloor/${encodeURIComponent(project)}`); }}>
    <WorkfloorPixelIcon className="wf-pixel-icon"/>
    <span className="shell-label" aria-hidden="true">Workfloor</span>
  </button>;

  const viewerButton = <button type="button" className="app-icon shell-btn"
    aria-label={viewerEnabled ? "Hide app viewer tab" : "Enable app viewer tab"}
    aria-pressed={viewerEnabled}
    data-tip={viewerEnabled ? "Hide app viewer tab" : "Enable app viewer tab"}
    onClick={onToggleViewer}>
    <Monitor className="ui-icon" aria-hidden="true"/>
    <span className="shell-label" aria-hidden="true">Viewer</span>
  </button>;

  const ctrlKButton = <button type="button" className="app-icon shell-btn"
    aria-label="Open command palette" data-tip="Command palette (Ctrl/Cmd+K)"
    onClick={() => {
      setOpenGroup(null);
      setSearchOpen(false);
      setShellOpen(false);
      onOpenPalette();
    }}>
    <Command className="ui-icon" aria-hidden="true"/>
    <span className="shell-label" aria-hidden="true">Ctrl K</span>
  </button>;

  const signOutButton = <button type="button" className="app-icon shell-btn"
    aria-label="Sign out" data-tip="Sign out" onClick={onSignOut}>
    <LogOut className="ui-icon" aria-hidden="true"/>
    <span className="shell-label" aria-hidden="true">Sign out</span>
  </button>;

  const themeControl = <div className="theme-control">
    <span className="theme-name" data-testid="theme-name" aria-label={`Theme: ${themeLabel}`}
      title={`Theme: ${themeLabel}`}>{themeLabel}</span>
    <div className="theme-seg" role="group" aria-label="Theme">
      <button type="button" className="theme-opt" aria-label="Switch to light theme"
        aria-pressed={themeMode === "light"} data-tip="Light" onClick={() => onModeChange("light")}>
        <Sun className="ui-icon" aria-hidden="true"/><span>Light</span>
      </button>
      <button type="button" className="theme-opt" aria-label="Switch to dark theme"
        aria-pressed={themeMode === "dark"} data-tip="Dark" onClick={() => onModeChange("dark")}>
        <Moon className="ui-icon" aria-hidden="true"/><span>Dark</span>
      </button>
    </div>
  </div>;

  const fleetLine = <div className="fleet-line" title={fleetSummary
    ? `Fleet summary: ${fleetSummary}${attentionCount ? `, ${attentionCount} alert${attentionCount === 1 ? "" : "s"}` : ""}`
    : "Fleet status not reported"}>
    {snapshot ? <>
      <span className="fleet-ok">{fleetSummary}</span>
      {attentionCount !== null && attentionCount > 0 && <>
        <span className="fleet-sep" aria-hidden="true">·</span>
        <span className="fleet-alert">{attentionCount} alert{attentionCount === 1 ? "" : "s"}</span>
      </>}
    </> : <span className="fleet-unknown">{studio.loading ? "Reading fleet" : "Fleet not reported"}</span>}
  </div>;

  const pairPhoneEligible = !mobile && role === "admin" && location.protocol === "http:"
    && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

  return <div className="app-chrome">
    <header ref={headerRef} className="app-header" aria-label="Navigation">
      <div className="app-hdr-row">
        <div className="brand-block">
          <BrandMark className="brand-hex"/>
          <span className="brand-text">
            <strong className="brand">Hivemind</strong>
            <span className="header-caption">Memory &amp; coordination</span>
          </span>
        </div>

        {!mobile && <div className="ws-meta">
          <div className="ws-line">
            <label className="project-label"><span className="project-label-text">Workspace</span>
              {projectSelect}
            </label>
            {connectionBadge}
          </div>
          {fleetLine}
        </div>}

        <nav className="groups" aria-label="Destination groups">
          {groups.map(group => {
            const open = openGroup === group.id;
            return <div key={group.id} className="group" data-group={group.id}>
              <button ref={node => { triggerRefs.current[group.id] = node; }} type="button"
                className="group-trigger" aria-haspopup="true" aria-expanded={open}
                aria-controls={`menu-${group.id}`} onClick={() => toggleGroup(group.id)}>
                {group.label}
                <ChevronDown className="chev ui-icon" aria-hidden="true"/>
              </button>
              {open && <div className="menu" id={`menu-${group.id}`} role="group"
                aria-label={`${group.label} destinations`}>
                <div className="menu-head">
                  <span className="menu-title">{group.label} destinations</span>
                  <span className="menu-count">{group.items.length}</span>
                </div>
                {group.items.map(item => <button key={item.id} type="button" className="dest"
                  aria-label={`Open ${item.label}`}
                  aria-current={currentTab === item.id ? "page" : undefined}
                  onClick={() => chooseDestination(item.id)}>
                  <span className="dest-mark" aria-hidden="true"/>
                  <span className="dest-name">{item.label}</span>
                  <span className="dest-cur">{currentTab === item.id ? "CURRENT" : ""}</span>
                </button>)}
              </div>}
            </div>;
          })}
        </nav>

        <div className="sel-chip" title="Current destination" data-testid="selected-destination">
          <span className="sel-dot" aria-hidden="true"/>
          <span className="sel-chip-text" role="status" aria-live="polite">
            Selected destination: {currentLabel}
          </span>
        </div>

        <div className="hdr-right">
          {!mobile && operatorNode}
          {!mobile && shellReady && <AgentStatusBar snapshot={studio.snapshot} loading={studio.loading}
            error={studio.error} onOpenStudio={onOpenStudio}/>}
          <HeaderSearch groups={groups} currentId={currentTab} open={searchOpen}
            onOpenChange={setSearchOpen} onSelect={chooseDestination}/>
          {mobile && <button ref={moreRef} type="button" className="app-icon more-btn"
            aria-label="More shell actions" aria-expanded={shellOpen} aria-controls="shell-actions"
            data-tip="Shell actions" onClick={() => {
              setOpenGroup(null);
              setSearchOpen(false);
              setShellOpen(current => !current);
            }}>
            <MoreHorizontal className="ui-icon" aria-hidden="true"/>
          </button>}
          <div id="shell-actions" className={`shell-cluster${mobile && shellOpen ? " open" : ""}`}
            aria-label="Shell actions">
            {mobile && <div className="more-section">
              {connectionBadge}
              <label className="more-field"><span>Workspace</span>
                {projectSelect}
              </label>
              {operatorNode}
              {themeControl}
            </div>}
            {workfloorButton}
            {viewerButton}
            {pairPhoneEligible && <PairPhone/>}
            {ctrlKButton}
            {signOutButton}
          </div>
          {!mobile && themeControl}
        </div>
      </div>
    </header>

    <nav className="tabs tab-chip-row" aria-label="Open tabs">
      {mobile && shellReady && <AgentStatusBar snapshot={studio.snapshot} loading={studio.loading}
        error={studio.error} onOpenStudio={onOpenStudio} placement="tabs"/>}
      {viewerEnabled && <span className="tab-group">
        <button type="button" className={currentTab === "viewer" ? "selected" : ""}
          aria-current={currentTab === "viewer" ? "page" : undefined}
          onClick={() => onSelectTab("viewer")}>
          <Monitor className="ui-icon" aria-hidden="true"/>Viewer
        </button>
        <button type="button" aria-label="Close Viewer tab" onClick={onCloseViewerTab}>
          <X className="ui-icon" aria-hidden="true"/>
        </button>
      </span>}
      {openAgentTabs.map(id => {
        const person = agents.find(agent => agent.id === id);
        return <span key={id} className="tab-group">
          <button type="button" className={`agent-tab ${agentAppearance(person)} ${currentTab === id ? "selected" : ""}`}
            aria-label={agentLabel(person, id)} aria-current={currentTab === id ? "page" : undefined}
            onClick={() => onSelectTab(id)}>
            <AgentIdentity agent={person} fallback={id}/>
          </button>
          <button type="button" aria-label={`Close ${person?.display_name ?? id} tab`}
            onClick={() => onCloseAgentTab(id)}>
            <X className="ui-icon" aria-hidden="true"/>
          </button>
        </span>;
      })}
    </nav>
  </div>;
}
