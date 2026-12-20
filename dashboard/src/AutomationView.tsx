/**
 * Automation destination: operator-only automations (admin and human roles).
 * Trigger rules and the floor supervisor are opt-in backend policies; each panel
 * renders the real enabled or disabled policy shape and drives only canonical,
 * audited commands. No model calls, no shell, no polling: panels reload on the
 * shell's invalidation, the Refresh button and after each mutation.
 */
import React, {useEffect, useRef, useState} from "react";
import {Lock, RefreshCw} from "lucide-react";
import {TriggerRulesPanel} from "./TriggerRulesPanel";
import {SupervisorPanel} from "./SupervisorPanel";
import "./automation.css";

export type AutomationAgent = {id: string; display_name: string};

export type AutomationViewProps = {
  project: string;
  role: string;
  refreshVersion?: number;
  permissionKey?: string;
  onError?: (message: string) => void;
  agents: AutomationAgent[];
};

type AutomationTab = "rules" | "supervisor";

const TABS: {id: AutomationTab; label: string; hint: string}[] = [
  {id: "rules", label: "Trigger rules", hint: "Canonical events to one allowlisted action"},
  {id: "supervisor", label: "Supervisor", hint: "Bounded dispatch, escalation and reminders"},
];

const OPERATOR_ROLES = new Set(["admin", "human"]);

export function AutomationView({project, role, refreshVersion = 0, agents}: AutomationViewProps) {
  const [tab, setTab] = useState<AutomationTab>("rules");
  const [reload, setReload] = useState(0);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const allowed = OPERATOR_ROLES.has(role);
  const version = refreshVersion + reload;

  useEffect(() => { setUpdatedAt(null); }, [project]);

  function onTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = TABS.findIndex(item => item.id === tab);
    let next = index < 0 ? 0 : index;
    if (event.key === "ArrowRight") next = (index + 1) % TABS.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = TABS.length - 1;
    const id = TABS[next].id;
    setTab(id);
    requestAnimationFrame(() => tabRefs.current[id]?.focus());
  }

  return <section className="auto-workspace" data-testid="automation-view" data-role={role}>
    <header className="auto-header">
      <div className="auto-header-text">
        <p className="auto-eyebrow">OPERATOR AUTOMATIONS</p>
        <h1 className="auto-title">Automation</h1>
        <p className="auto-subtitle">Operator-only automations. Every action is a canonical, audited
          command; nothing runs a model or a shell.</p>
      </div>
      <div className="auto-header-tools">
        <button type="button" className="auto-btn" data-testid="automation-refresh"
          onClick={() => setReload(value => value + 1)}>
          <RefreshCw className="auto-ico" aria-hidden="true"/>Refresh
        </button>
        <span role="status" className="auto-updated" data-testid="automation-updated">
          {updatedAt ? `Updated ${new Date(updatedAt).toLocaleTimeString()}` : "Not loaded yet"}</span>
      </div>
    </header>
    {!allowed ? <div className="auto-notice" data-testid="automation-unavailable">
      <Lock className="auto-ico" aria-hidden="true"/>
      <p>Automation is available to admin and human operators only.</p>
    </div> : <>
      <div className="auto-tabs" role="tablist" aria-label="Automation perspectives"
        onKeyDown={onTabKeyDown}>
        {TABS.map(item => {
          const selected = tab === item.id;
          return <button key={item.id} type="button" role="tab" className="auto-tab"
            id={`automation-tab-${item.id}`} data-testid={`automation-tab-${item.id}`}
            ref={node => { tabRefs.current[item.id] = node; }}
            aria-selected={selected} aria-controls={`automation-pane-${item.id}`}
            tabIndex={selected ? 0 : -1} title={item.hint} onClick={() => setTab(item.id)}>
            {item.label}
          </button>;
        })}
      </div>
      <div className="auto-panes">
        <section className="auto-pane" role="tabpanel" id="automation-pane-rules"
          data-testid="automation-pane-rules"
          aria-labelledby="automation-tab-rules" hidden={tab !== "rules"}>
          <TriggerRulesPanel project={project} refreshVersion={version} agents={agents}
            onLoaded={() => setUpdatedAt(Date.now())}/>
        </section>
        <section className="auto-pane" role="tabpanel" id="automation-pane-supervisor"
          data-testid="automation-pane-supervisor"
          aria-labelledby="automation-tab-supervisor" hidden={tab !== "supervisor"}>
          <SupervisorPanel project={project} refreshVersion={version}
            onLoaded={() => setUpdatedAt(Date.now())}/>
        </section>
      </div>
    </>}
  </section>;
}
