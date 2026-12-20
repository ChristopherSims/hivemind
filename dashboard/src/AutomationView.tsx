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
import {PlaybooksPanel} from "./PlaybooksPanel";
import {ReflectionPanel} from "./ReflectionPanel";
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

type AutomationTab = "rules" | "supervisor" | "playbooks" | "reflection";

const TABS: {id: AutomationTab; label: string; hint: string}[] = [
  {id: "rules", label: "Trigger rules", hint: "Canonical events to one allowlisted action"},
  {id: "supervisor", label: "Supervisor", hint: "Bounded dispatch, escalation and reminders"},
  {id: "playbooks", label: "Playbooks", hint: "Approved templates applied to canonical tasks"},
  {id: "reflection", label: "Reflection", hint: "Decided verifications become proposed memories"},
];

const OPERATOR_ROLES = new Set(["admin", "human"]);

export function AutomationView({project, role, refreshVersion = 0, permissionKey = "", agents}: AutomationViewProps) {
  const [tab, setTab] = useState<AutomationTab>("rules");
  const [visited, setVisited] = useState<Set<AutomationTab>>(() => new Set<AutomationTab>(["rules"]));
  const [reload, setReload] = useState(0);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const allowed = OPERATOR_ROLES.has(role);
  const version = refreshVersion + reload;

  useEffect(() => { setUpdatedAt(null); }, [project]);

  function selectTab(id: AutomationTab) {
    setTab(id);
    setVisited(current => current.has(id) ? current : new Set(current).add(id));
  }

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
    selectTab(id);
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
            tabIndex={selected ? 0 : -1} title={item.hint} onClick={() => selectTab(item.id)}>
            {item.label}
          </button>;
        })}
      </div>
      <div className="auto-panes">
        <section className="auto-pane" role="tabpanel" id="automation-pane-rules"
          data-testid="automation-pane-rules"
          aria-labelledby="automation-tab-rules" hidden={tab !== "rules"}>
          <TriggerRulesPanel project={project} permissionKey={permissionKey}
            refreshVersion={version} agents={agents}
            onLoaded={() => setUpdatedAt(Date.now())}/>
        </section>
        <section className="auto-pane" role="tabpanel" id="automation-pane-supervisor"
          data-testid="automation-pane-supervisor"
          aria-labelledby="automation-tab-supervisor" hidden={tab !== "supervisor"}>
          {visited.has("supervisor") && <SupervisorPanel project={project} permissionKey={permissionKey}
            refreshVersion={version} onLoaded={() => setUpdatedAt(Date.now())}/>}
        </section>
        <section className="auto-pane" role="tabpanel" id="automation-pane-playbooks"
          data-testid="automation-pane-playbooks"
          aria-labelledby="automation-tab-playbooks" hidden={tab !== "playbooks"}>
          {visited.has("playbooks") && <PlaybooksPanel project={project} role={role}
            permissionKey={permissionKey} refreshVersion={version} agents={agents}
            onLoaded={() => setUpdatedAt(Date.now())}/>}
        </section>
        <section className="auto-pane" role="tabpanel" id="automation-pane-reflection"
          data-testid="automation-pane-reflection"
          aria-labelledby="automation-tab-reflection" hidden={tab !== "reflection"}>
          {visited.has("reflection") && <ReflectionPanel project={project} role={role}
            permissionKey={permissionKey} refreshVersion={version} agents={agents}
            onLoaded={() => setUpdatedAt(Date.now())}/>}
        </section>
      </div>
    </>}
  </section>;
}
