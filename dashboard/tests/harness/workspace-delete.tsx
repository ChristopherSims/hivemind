// Isolated mount for dashboard/tests/workspace-delete.spec.ts. Network is stubbed per
// test with page.route; nothing here touches a Hivemind store.
//
// Query parameters: `projects` (workspace count, default 2), `project` (project id),
// `title` (workspace title; an empty value passes ""), `notitle=1` (passes an undefined
// title, as the shell does before GET /v1/projects resolves), `role` (admin | human).
// `onDeleted` sets an observable attribute and re-reads GET /v1/projects so the spec can
// assert the reload happened.
import React, {useEffect, useState} from "react";
import {createRoot} from "react-dom/client";
import {api} from "../../src/api";
import WorkspaceDelete from "../../src/WorkspaceDelete";
import "../../src/tokens.css";
import "../../src/style.css";

type Project = {id: string; title: string};

function Harness() {
  const params = new URLSearchParams(location.search);
  const projectId = params.get("project") ?? "proj-1";
  const title: string | undefined = params.get("notitle") === "1"
    ? undefined
    : params.get("title") ?? "Example workspace";
  const role = params.get("role") ?? "admin";
  const projectsCount = Number(params.get("projects") ?? "2");
  const [deleted, setDeleted] = useState("no");
  const [reloads, setReloads] = useState(0);
  const [projects, setProjects] = useState("");

  useEffect(() => {
    void api<Project[]>("projects")
      .then(list => setProjects(list.map(item => item.title).join(", ")))
      .catch(() => {});
  }, []);

  return <main className="admin-workspace">
    <p data-testid="harness-deleted" data-deleted={deleted}>{deleted}</p>
    <p data-testid="harness-reloads" data-reloads={String(reloads)}>{reloads}</p>
    <p data-testid="harness-projects">{projects}</p>
    <WorkspaceDelete projectId={projectId} title={title} role={role} projectsCount={projectsCount}
      onDeleted={async () => {
        setDeleted("yes");
        const list = await api<Project[]>("projects");
        setProjects(list.map(item => item.title).join(", "));
        setReloads(value => value + 1);
      }}/>
  </main>;
}

createRoot(document.getElementById("root")!).render(<Harness/>);
