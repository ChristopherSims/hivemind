/**
 * Header status bar: a compact popover in the top-right that shows every agent
 * and its measured status (working / attention / idle), mirroring the reference
 * monitor.
 *
 * Ground truth is the same `agent-studio` projection the studio tab renders, so
 * the bar can never disagree with it: presence is heartbeat recency, "working"
 * means a non-terminal run, and attention means a measured problem. The bar
 * performs no fetch of its own — the shell already holds the snapshot.
 */
import React, {useEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {Activity, ArrowUpRight, ChevronDown, Radio} from "lucide-react";
import {ageLabel, statusBarGroups, statusBarLine, statusBarSummary, type StudioSnapshot} from "./agent-studio";
import {PresencePip} from "./AgentLiveStrip";
import "./agent-studio.css";

export type AgentStatusBarProps = {
  snapshot: StudioSnapshot | null;
  loading?: boolean;
  error?: string;
  onOpenStudio: (agentId?: string) => void;
  /**
   * Where the bar is mounted. `tabs` is the mobile placement inside the sticky
   * tab strip: the panel renders as a bottom sheet instead of an anchored
   * popover. There is exactly one mount at a time (chosen by the shell's media
   * query), never a hidden duplicate.
   */
  placement?: "header" | "tabs";
};

export function AgentStatusBar({snapshot, loading = false, error = "", onOpenStudio,
  placement = "header"}: AgentStatusBarProps) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  // Tick only while the panel is open: relative ages stay truthful, and the
  // closed bar costs nothing.
  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    };
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (panel.current?.contains(target) || trigger.current?.contains(target))) return;
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onPointer);
    };
  }, [open]);

  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      requestAnimationFrame(() => {
        panel.current?.querySelector<HTMLButtonElement>(".agent-status-row")?.focus();
      });
    } else if (wasOpen.current) {
      wasOpen.current = false;
      requestAnimationFrame(() => trigger.current?.focus());
    }
  }, [open]);

  const agents = snapshot?.agents ?? [];
  const groups = statusBarGroups(agents);
  const attention = groups.find(group => group.id === "attention")?.agents.length ?? 0;
  const online = snapshot?.counts.online_agents ?? 0;

  const triggerNode = <button ref={trigger} type="button" className="agent-status-trigger"
      aria-expanded={open} aria-controls="agent-status-panel"
      title="Live agents and their measured status" onClick={() => setOpen(current => !current)}>
      <Radio className="ui-icon" aria-hidden="true"/>
      {/* Dot only when a heartbeat measured at least one online agent; no dot
          for unknown, so the strip never implies health it did not observe. */}
      {snapshot && online > 0 && <span className="agent-status-dot" data-testid="agent-status-dot"
        data-online="true" aria-hidden="true"/>}
      <span className="agent-status-count" data-testid="agent-status-count">
        {snapshot ? statusBarSummary(agents, online) : "Agents"}
      </span>
      {attention > 0 && <span className="agent-status-alert" data-testid="agent-status-alert">
        {attention}</span>}
      <ChevronDown className="ui-icon agent-status-chevron" aria-hidden="true"/>
    </button>;

  const panelNode = open ? <div ref={panel} id="agent-status-panel"
    className={`agent-status-panel${placement === "tabs" ? " agent-status-panel--sheet" : ""}`}
    role="dialog" aria-label="Agent status" data-testid="agent-status-panel">
      <header className="agent-status-head">
        <div>
          <strong>Agents</strong>
          <span className="agent-status-meta">
            {snapshot ? `${online} online · ${agents.length} registered` : loading ? "Loading…" : "No snapshot"}
          </span>
        </div>
        <div className="agent-status-head-actions">
          {snapshot && <span className="agent-status-sample" data-testid="agent-status-sample">
            {ageLabel(snapshot.generated_at * 1000, now)}</span>}
          {/* Single jump control, pinned in the sheet header so it is reachable
              without scrolling past every group. */}
          <button type="button" className="agent-status-jump" data-testid="agent-status-jump"
            aria-label="Open live studio" title="Open the live studio"
            onClick={() => { setOpen(false); onOpenStudio(); }}>
            <ArrowUpRight className="ui-icon" aria-hidden="true"/>Studio
          </button>
        </div>
      </header>

      {error && <p className="agent-status-note" role="alert">{error}</p>}
      {!error && !snapshot && <p className="agent-status-note">
        {loading ? "Reading agent activity…" : "No authorized agent activity."}</p>}
      {snapshot && agents.length === 0 && <p className="agent-status-note">No agents registered yet.</p>}

      {groups.map(group => <section key={group.id} className="agent-status-group"
        data-group={group.id} data-testid={`agent-status-group-${group.id}`}>
        <h3 className="agent-status-group-label">
          {group.label}
          <span>{group.agents.length}</span>
        </h3>
        <ul>
          {group.agents.map(agent => <li key={agent.id}>
            <button type="button" className="agent-status-row" data-agent={agent.id}
              data-presence={agent.presence} onClick={() => { setOpen(false); onOpenStudio(agent.id); }}>
              <PresencePip agent={agent}/>
              <span className="agent-status-name">{agent.display_name}</span>
              <span className="agent-status-line" title={statusBarLine(agent)}>
                <Activity className="ui-icon" aria-hidden="true"/>{statusBarLine(agent)}
              </span>
            </button>
          </li>)}
        </ul>
      </section>)}

      <footer className="agent-status-foot">
        <span>Presence is heartbeat recency, not verified work.</span>
      </footer>
    </div> : null;
  return <div className={`agent-status-bar agent-status-bar--${placement}`}
    data-testid="agent-status-bar" data-placement={placement}>
    {triggerNode}
    {panelNode && (placement === "tabs" ? createPortal(panelNode, document.body) : panelNode)}
  </div>;
}
