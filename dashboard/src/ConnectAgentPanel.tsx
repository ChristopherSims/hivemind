import React, {useState} from "react";
import {api, ApiError} from "./api";
import "./connect-agent.css";

const RUNTIMES = ["generic", "droid", "oh_my_pi", "hermes", "codex", "claude_code", "pi", "opencode"];

export function ConnectAgentPanel({project, role, agents}: {
  project: string; role: string; agents: {id: string; display_name: string}[];
}) {
  const [name, setName] = useState("");
  const [runtime, setRuntime] = useState("generic");
  const [zone, setZone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState<{id: string; display_name: string} | null>(null);

  if (role !== "admin") return null;

  async function register(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true); setError("");
    try {
      const body = {
        project_id: project, display_name: name.trim(), runtime,
        description: "", supported_actions: [], scope_permit_enforcement: false,
        zone: zone.trim() || null,
      };
      const agent = await api<{id: string; display_name: string}>(
        "agents", "POST", body, undefined, crypto.randomUUID());
      setCreated({id: agent.id, display_name: agent.display_name || body.display_name});
      setName(""); setZone("");
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : String(cause));
    } finally { setBusy(false); }
  }

  const command = created
    ? `hivemind issue-token --project ${project} --agent ${created.id} --role agent --out agent-credential.json`
    : "";

  return <section className="connect-agent" data-testid="connect-agent" aria-label="Connect an agent">
    <header className="connect-head">
      <h2>Connect an agent</h2>
      <p className="muted">Register the agent in this workspace, then issue a separate credential
        with the local CLI. The token is written to a private file and is never shown here.</p>
    </header>
    <p className="muted">{agents.length} agents are already registered in this workspace.</p>
    <form className="connect-form" onSubmit={event => void register(event)}>
      <label className="form-field">Agent name
        <input required maxLength={120} value={name} onChange={e => setName(e.target.value)}/></label>
      <label className="form-field">Runtime
        <select aria-label="Runtime" value={runtime} onChange={e => setRuntime(e.target.value)}>
          {RUNTIMES.map(value => <option key={value} value={value}>{value}</option>)}
        </select></label>
      <label className="form-field">Zone (optional)
        <input maxLength={64} value={zone} placeholder="Build" onChange={e => setZone(e.target.value)}/></label>
      <button type="submit" className="primary" disabled={busy || !name.trim()}>
        {busy ? "Registering..." : "Register agent"}</button>
    </form>
    {error && <p className="connect-error" role="alert">{error}</p>}
    {created && <div className="connect-result" data-testid="connect-result" role="status">
      <h3>{created.display_name} registered</h3>
      <p>Next step: run this on the machine that serves Hivemind. It creates a separate credential
        for the agent; the token is written to the file and is never shown here.</p>
      <pre data-testid="connect-command"><code>{command}</code></pre>
      <p className="muted">Then point the runtime adapter at that credential file. The agent appears
        on the Workfloor after its first heartbeat. Rotate or revoke existing credentials under
        Credentials.</p>
    </div>}
  </section>;
}
