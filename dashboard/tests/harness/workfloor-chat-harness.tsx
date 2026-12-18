// Isolated mount for dashboard/tests/workfloor-chat-harness.spec.ts. Renders the Workfloor
// chat components inside the Neon scope (.workfloor[data-wf-theme="neon"] .wf-neon) on a
// dark page background. No network and no Hivemind store: tests drive the state through
// the window.__wfChat handle and read the counters below.
import React, {useEffect, useRef, useState} from "react";
import {createRoot} from "react-dom/client";
import "@fontsource/press-start-2p/400.css";
import "@fontsource/vt323/400.css";
import "../../src/tokens.css";
import {
  ChatBubble, ChatComposer, CommsBar, CourierPacket, StationMenu, WorkfloorDockComposer,
} from "../../src/WorkfloorChat";
import type {MentionSelection} from "../../src/MentionComposer";
import type {ChatFile, ChatImage} from "../../src/chat-images";
import type {ChatMediaRecord} from "../../src/ChatMediaAttach";
import {mergeChatHistory, type WorkfloorChatItem} from "../../src/workfloor-chat";

const VIEW = new URLSearchParams(location.search).get("view") ?? "all";

const NAMES: Record<string, string> = {"agent-ada": "Ada", "agent-bram": "Bram"};
const COLORS: Record<string, string> = {"agent-ada": "#7aa2ff", "agent-bram": "#4fe0c2"};
const nameOf = (agentId: string) => NAMES[agentId] ?? agentId;
const colorOf = (agentId: string) => COLORS[agentId];

type ComposerPatch = {busy?: boolean; error?: string | null; value?: string};
type DeleteMode = "ok" | "pending" | "error";

type HarnessApi = {
  setItems: (items: WorkfloorChatItem[]) => void;
  push: (item: WorkfloorChatItem) => void;
  flash: () => void;
  openMenu: (x: number, y: number, name: string) => void;
  closeMenu: () => void;
  setComposer: (patch: ComposerPatch) => void;
  setDeleteMode: (mode: DeleteMode) => void;
};

declare global {
  interface Window { __wfChat?: HarnessApi; }
}

function Harness() {
  const [items, setItems] = useState<WorkfloorChatItem[]>([]);
  const [flashKey, setFlashKey] = useState(0);
  const [cleared, setCleared] = useState(0);
  const [menu, setMenu] = useState<{x: number; y: number; name: string; key: number} | null>(null);
  const [menuEvents, setMenuEvents] = useState<string[]>([]);
  const [deleteMode, setDeleteMode] = useState<DeleteMode>("ok");
  const deleteModeRef = useRef<DeleteMode>(deleteMode);
  deleteModeRef.current = deleteMode;
  const [composerValue, setComposerValue] = useState("");
  const [composerBusy, setComposerBusy] = useState(false);
  const [composerError, setComposerError] = useState<string | null>(null);
  const [composerImages, setComposerImages] = useState<ChatImage[]>([]);
  const [composerFiles, setComposerFiles] = useState<ChatFile[]>([]);
  const [composerClips, setComposerClips] = useState<ChatMediaRecord[]>([]);
  const [sent, setSent] = useState(0);
  const [closed, setClosed] = useState(0);
  const [dockText, setDockText] = useState("");

  useEffect(() => {
    const api: HarnessApi = {
      setItems: next => setItems([...next].sort((left, right) => left.seq - right.seq)),
      push: item => setItems(current => mergeChatHistory(current, [item])),
      flash: () => setFlashKey(value => value + 1),
      openMenu: (x, y, name) => setMenu({x, y, name, key: Date.now() + Math.random()}),
      closeMenu: () => setMenu(null),
      setComposer: patch => {
        if ("busy" in patch) setComposerBusy(Boolean(patch.busy));
        if ("error" in patch) setComposerError(patch.error ?? null);
        if ("value" in patch) setComposerValue(patch.value ?? "");
      },
      setDeleteMode: mode => setDeleteMode(mode),
    };
    window.__wfChat = api;
    return () => { if (window.__wfChat === api) delete window.__wfChat; };
  }, []);

  const recordMenu = (event: string) => {
    setMenuEvents(list => [...list, event]);
    setMenu(null);
  };
  const handleClear = () => {
    setItems([]);
    setCleared(value => value + 1);
  };

  const showComms = VIEW === "all" || VIEW === "comms";
  const showComposer = VIEW === "all" || VIEW === "composer";
  const showDock = VIEW === "all";
  const showBubbles = VIEW === "all" || VIEW === "bubbles" || VIEW === "attachments";

  return (
    <main style={{background: "#070d18", color: "#f2ead8", minHeight: "100vh", padding: 12,
      fontFamily: "\"VT323\", monospace"}}>
      <span data-testid="harness-cleared" hidden>{cleared}</span>
      <span data-testid="harness-sent" hidden>{sent}</span>
      <span data-testid="harness-closed" hidden>{closed}</span>
      <span data-testid="harness-menu-events">{menuEvents.join(",")}</span>
      <section className="workfloor" data-wf-theme="neon" style={{minHeight: 200}}>
        <div className="wf-neon">
          {showComms && (
            <div className="wrap" style={{maxWidth: 1300, margin: "0 auto", padding: "12px 16px 20px"}}>
              <CommsBar items={items} names={nameOf} colors={colorOf} flashKey={flashKey}
                onClear={handleClear} />
            </div>
          )}
          {showComposer && (
            <div className="map" style={{position: "relative", minHeight: 240, padding: 12}}>
              <ChatComposer toName="Ada" color="#7aa2ff" value={composerValue}
                onChange={setComposerValue}
                onSend={() => {
                  setSent(value => value + 1);
                  setComposerValue("");
                  setComposerImages([]);
                  setComposerFiles([]);
                  setComposerClips([]);
                }}
                onClose={() => setClosed(value => value + 1)}
                busy={composerBusy} error={composerError} style={{left: 12, top: 12}}
                project="proj-1"
                attachments={{
                  images: composerImages,
                  files: composerFiles,
                  clips: composerClips,
                  onImage: image => { setComposerImages(current => [...current, image]); setComposerError(null); },
                  onImageRemove: id => setComposerImages(current => current.filter(image => image.id !== id)),
                  onFile: file => { setComposerFiles(current => [...current, file]); setComposerError(null); },
                  onFileRemove: id => setComposerFiles(current => current.filter(file => file.id !== id)),
                  onClip: clip => { setComposerClips(current => [...current, clip]); setComposerError(null); },
                  onClipRemove: id => setComposerClips(current => current.filter(clip => clip.id !== id)),
                  onError: message => setComposerError(message),
                }} />
            </div>
          )}
          {showBubbles && (
            <div className="map" style={{position: "relative", minHeight: 340, padding: 0}}>
              <div className="wf-fx-layer">
                {VIEW !== "attachments" && (
                  <>
                    <ChatBubble variant="incoming" tag="FROM ADA"
                      text="Token endpoint is green." color="#7aa2ff"
                      style={{left: 8, top: 8}} />
                    <ChatBubble variant="you" tag="YOU → ADA"
                      text="Can you take the review?" color="#f2cc8f"
                      style={{left: 8, top: 110}} />
                    <ChatBubble variant="chat" tag="ADA · CHAT"
                      text="On it." color="#7ff0a8"
                      style={{left: 8, top: 212}} />
                    <CourierPacket fromLabel="ADA" toLabel="BRAM"
                      style={{left: 300, top: 40, transform: "translate(-50%, -50%)"}} />
                  </>
                )}
                {VIEW === "attachments" && (
                  <>
                    <ChatBubble variant="you" tag="YOU → ADA" text="" color="#f2cc8f"
                      attachments={[
                        {kind: "image", image_id: "chat_image_harness-0001", alt: "screenshot"},
                        {kind: "file", file_id: "chat_file_harness-0001", alt: "notes.txt"},
                        {kind: "media", media_id: "chat_media_harness-0001", alt: "voice.wav"},
                      ]}
                      style={{left: 8, top: 8}} />
                    <ChatBubble variant="incoming" tag="FROM ADA" text="With attachment" color="#7aa2ff"
                      attachments={[{kind: "image", image_id: "chat_image_harness-0001", alt: "screenshot"}]}
                      style={{left: 8, top: 150}} />
                  </>
                )}
              </div>
            </div>
          )}
          {showDock && (
            <div className="wrap" style={{maxWidth: 1300, margin: "0 auto", padding: "12px 16px 20px"}}>
              <WorkfloorDockComposer project="proj-1" value={dockText} onChange={setDockText}
                mentions={[] as MentionSelection[]} onMention={() => {}} onRemoveMention={() => {}}
                onSend={() => setDockText("")} />
            </div>
          )}
          {menu && (
            <StationMenu key={menu.key} x={menu.x} y={menu.y} name={menu.name}
              canDelete={VIEW === "menu-admin"}
              onDelete={VIEW === "menu-admin" ? async () => {
                const mode = deleteModeRef.current;
                setMenuEvents(list => [...list, `delete:${mode}`]);
                if (mode === "error") throw new Error("409: agent has active runs");
                return mode === "pending" ? "pending" : "deleted";
              } : undefined}
              onSend={() => recordMenu("send")} onOpen={() => recordMenu("open")}
              onCopy={() => recordMenu("copy")} onClose={() => setMenu(null)} />
          )}
        </div>
      </section>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Harness/>);
