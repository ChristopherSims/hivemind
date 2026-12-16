import React, {useState} from "react";
import {api, ApiError, currentOperator} from "./api";

const fields = ["display_name", "description", "zone"] as const;
type Field = typeof fields[number];
type Agent = Record<Field, string> & {revision: number};
const labels = {display_name: "Display name", description: "Description", zone: "Room"};

function normalize(agent: Agent): Agent {
  return {revision: agent.revision, display_name: agent.display_name,
    description: agent.description ?? "", zone: agent.zone ?? ""};
}

function SharedSettings({agent, refresh}: {agent: string; refresh: () => void}) {
  const path = "agents/" + encodeURIComponent(agent);
  const [base, setBase] = useState<Agent>();
  const [draft, setDraft] = useState<Agent>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [conflicts, setConflicts] = useState<Field[]>([]);

  async function edit() {
    setBusy(true);
    setNotice("");
    try {
      const value = normalize(await api<Agent>(path));
      setBase(value);
      setDraft(value);
    } catch { setNotice("Could not load agent settings."); }
    finally { setBusy(false); }
  }

  async function save() {
    if (!draft || !base || busy || conflicts.length) return;
    setBusy(true);
    setNotice("");
    try {
      const latest = normalize(await api<Agent>(path));
      const merged = {...latest};
      const overlap: Field[] = [];
      for (const field of fields) {
        if (draft[field] === base[field]) continue;
        if (latest[field] !== base[field] && latest[field] !== draft[field]) overlap.push(field);
        merged[field] = draft[field];
      }
      if (overlap.length) {
        setBase(latest);
        setDraft(merged);
        setConflicts(overlap);
        setNotice("Another editor changed the same fields. Choose each value, then save.");
        return;
      }
      const changed = fields.some(field => latest[field] !== merged[field]);
      if (changed) {
        await api(path, "PATCH", {expected_revision: latest.revision, display_name: merged.display_name,
          description: merged.description, zone: merged.zone.trim() || null});
        refresh();
      }
      setDraft(undefined);
      setConflicts([]);
      setNotice(changed ? "Shared settings saved." : "No changes to save.");
    } catch (error) {
      setNotice(error instanceof ApiError && error.status === 412
        ? "Settings changed during save. Save again to compare versions."
        : "Could not confirm the save. Your draft is still here.");
    } finally { setBusy(false); }
  }

  return <>
    {notice && <p role="status">{notice}</p>}
    {!draft || !base ? <button disabled={busy} onClick={edit}>Edit shared settings</button>
      : <form onSubmit={event => {event.preventDefault(); void save();}}>
        {fields.map(field => {
          const props = {value: draft[field], disabled: busy,
            onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
              setDraft({...draft, [field]: event.target.value})};
          return <React.Fragment key={field}>
            <label>{labels[field]}{field === "description"
              ? <textarea rows={4} maxLength={4096} {...props}/>
              : <input maxLength={field === "zone" ? 64 : 120} required={field === "display_name"} {...props}/>}</label>
            {conflicts.includes(field) && <div className="wf-conflict">
              <p>Shared {labels[field].toLowerCase()} · {base[field] || "(empty)"}</p>
              <button type="button" onClick={() => setConflicts(conflicts.filter(f => f !== field))}>Keep mine</button>
              <button type="button" onClick={() => {
                setDraft({...draft, [field]: base[field]});
                setConflicts(conflicts.filter(f => f !== field));
              }}>Use shared</button>
            </div>}
          </React.Fragment>;
        })}
        <button disabled={busy || !!conflicts.length || !draft.display_name.trim()}>Save shared settings</button>
        <button type="button" disabled={busy} onClick={() => {
          setDraft(undefined); setConflicts([]); setNotice("");
        }}>Cancel</button>
      </form>}
  </>;
}

function LocalNote({storageKey}: {storageKey: string}) {
  const [saved, setSaved] = useState(() => {
    try { return localStorage.getItem(storageKey) ?? ""; } catch { return ""; }
  });
  const [text, setText] = useState(saved);
  const [notice, setNotice] = useState("");
  const [other, setOther] = useState<string>();
  function save() {
    try {
      const current = localStorage.getItem(storageKey) ?? "";
      if (current !== saved && current !== text) {
        setOther(current);
        setNotice("Another tab changed this note. Review its version before saving.");
        return;
      }
      if (text) localStorage.setItem(storageKey, text);
      else localStorage.removeItem(storageKey);
      setSaved(text);
      setNotice("Note saved on this device.");
    } catch { setNotice("Browser storage unavailable. Note not saved."); }
  }
  return <>
    <label>My note (this browser only)<textarea rows={3} value={text} maxLength={4096}
      onChange={event => { setText(event.target.value); setNotice(""); }}/></label>
    {notice && <p role="status">{notice}</p>}
    {other !== undefined && <div className="wf-conflict">
      <p>{other || "(empty)"}</p>
      <button onClick={() => {
        try {
          if (text) localStorage.setItem(storageKey, text);
          else localStorage.removeItem(storageKey);
          setSaved(text);
          setOther(undefined);
          setNotice("Note saved on this device.");
        } catch { setNotice("Browser storage unavailable. Note not saved."); }
      }}>Keep mine</button>
      <button onClick={() => {
        setSaved(other);
        setText(other);
        setOther(undefined);
        setNotice("");
      }}>Use saved</button>
    </div>}
    <button disabled={other !== undefined || text === saved} onClick={save}>Save note</button>
  </>;
}

export function AgentSettings({agent, canEdit, refresh}: {agent: string; canEdit: boolean; refresh: () => void}) {
  const profile = currentOperator.user_hash;
  if (!profile && !canEdit) return null;
  return <details className="wf-agent-settings">
    <summary>Settings &amp; notes</summary>
    {canEdit && <SharedSettings agent={agent} refresh={refresh}/>}
    {profile && <LocalNote storageKey={`hivemind.note.${profile}.${agent}`}/>}
  </details>;
}
