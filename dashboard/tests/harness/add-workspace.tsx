// Isolated mount for dashboard/tests/add-workspace.spec.ts. Network is stubbed per
// test with page.route; nothing here touches a Hivemind store.
//
// Query parameter: `role` (admin | human, default admin). The harness mirrors the
// shell wiring: AppHeader owns the workspace menu and dialog; onWorkspaceCreated
// appends the returned project and switches to it.
import React, {useState} from "react";
import {createRoot} from "react-dom/client";
import {AppHeader} from "../../src/AppHeader";
import {NAV_GROUPS} from "../../src/navigation";
import {DEFAULT_THEME} from "../../src/themes";
import "../../src/tokens.css";
import "../../src/style.css";

type Created = {project_id: string; title: string; board_id?: string; created?: boolean};

function Harness() {
  const params = new URLSearchParams(location.search);
  const role = params.get("role") ?? "admin";
  const mobile = params.get("mobile") === "1";
  const [projects, setProjects] = useState([{id: "p1", title: "Alpha"}]);
  const [project, setProject] = useState("p1");
  const [created, setCreated] = useState<Created | null>(null);
  return <div>
    <AppHeader groups={NAV_GROUPS} currentTab="board" project={project} projects={projects}
      onProjectChange={setProject}
      onWorkspaceCreated={workspace => {
        setCreated(workspace);
        setProjects(list => [...list, {id: workspace.project_id, title: workspace.title}]);
        setProject(workspace.project_id);
      }}
      connection="Live" role={role} operatorHash={null}
      studio={{snapshot: null, loading: false, error: ""}} agents={[]} openAgentTabs={[]}
      onSelectTab={() => {}} onCloseAgentTab={() => {}} viewerEnabled={false}
      onToggleViewer={() => {}} onCloseViewerTab={() => {}} themeMode="dark"
      uiTheme={DEFAULT_THEME} onModeChange={() => {}} onOpenPalette={() => {}}
      onOpenStudio={() => {}} onSignOut={() => {}} mobile={mobile} shellReady={false}/>
    <output data-testid="harness-created">{created ? JSON.stringify(created) : ""}</output>
    <output data-testid="harness-current">{project}</output>
    <output data-testid="harness-projects">{projects.map(item => item.title).join(", ")}</output>
  </div>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
