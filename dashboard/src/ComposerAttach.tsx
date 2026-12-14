/**
 * One `+` for every attachment kind.
 *
 * The three upload controls used to render three stacked buttons, which pushed the composer
 * to a third of the window and left the timeline with a sliver. They are all the same
 * affordance with a different destination, so they now sit behind one button, and the same
 * routing serves a dropped file -- which has no picker to open.
 *
 * Routing is by the browser's declared type, because that is all a drop gives us before the
 * upload starts. It is a claim, not a verdict: each control validates what it was handed
 * (`validateImageFile`, `validateMediaFile`, `validateFileAttachment`) and the server sniffs
 * the bytes again. A mis-routed file is refused with a reason, never silently reclassified,
 * and anything unrecognised goes to the file control, whose refusal message names the types
 * it accepts.
 */
import React, {useEffect, useRef, useState} from "react";
import {Clapperboard, Image, Paperclip, Plus} from "lucide-react";
import {ChatImageAttach} from "./ChatImageAttach";
import {ChatFileAttach} from "./ChatFileAttach";
import {ChatMediaAttach} from "./ChatMediaAttach";
import type {ChatMediaRecord} from "./ChatMediaAttach";
import type {ChatImage, ChatFile} from "./chat-images";
import type {AttachApi} from "./attach-types";
import "./composer-attach.css";

export type ComposerAttachmentApi = {upload: (files: FileList | File[]) => Promise<void>};

export type ComposerAttachProps = {
  project: string;
  disabled?: boolean;
  images: ChatImage[];
  files: ChatFile[];
  clips: ChatMediaRecord[];
  onImage: (image: ChatImage) => void;
  onImageRemove: (imageId: string) => void;
  onFile: (file: ChatFile) => void;
  onFileRemove: (fileId: string) => void;
  onClip: (clip: ChatMediaRecord) => void;
  onClipRemove: (mediaId: string) => void;
  onError?: (message: string) => void;
  /** Drag-and-drop is wired by the host form, which owns the drop target. */
  apiRef?: React.MutableRefObject<ComposerAttachmentApi | null>;
};

export function ComposerAttach({project, disabled = false, images, files, clips,
  onImage, onImageRemove, onFile, onFileRemove, onClip, onClipRemove, onError, apiRef}:
  ComposerAttachProps) {
  const imageApi = useRef<AttachApi | null>(null);
  const fileApi = useRef<AttachApi | null>(null);
  const clipApi = useRef<AttachApi | null>(null);
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function away(event: MouseEvent) {
      const target = event.target as Node;
      if (menu.current?.contains(target) || trigger.current?.contains(target)) return;
      setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  async function upload(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      const target = file.type.startsWith("image/") ? imageApi.current
        : file.type.startsWith("audio/") || file.type.startsWith("video/") ? clipApi.current
        : fileApi.current;
      await target?.upload(file);
    }
  }

  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {upload};
    return () => { apiRef.current = null; };
  });

  function choose(pick: () => void) {
    setOpen(false);
    pick();
  }

  const busy = disabled;
  return <div className="composer-attach">
    <button type="button" ref={trigger} className="composer-add" aria-haspopup="menu"
      aria-expanded={open} aria-label="Add an attachment" disabled={busy}
      title="Add an attachment, or drop a file on the composer"
      onClick={() => setOpen(current => !current)}>
      <Plus className="ui-icon" aria-hidden="true"/>
    </button>
    {open && <div className="composer-attach-menu" role="menu" ref={menu} aria-label="Attachment kind">
      <button type="button" role="menuitem" disabled={busy}
        onClick={() => choose(() => imageApi.current?.pick())}>
        <Image className="ui-icon" aria-hidden="true"/>Image
      </button>
      <button type="button" role="menuitem" disabled={busy}
        onClick={() => choose(() => clipApi.current?.pick())}>
        <Clapperboard className="ui-icon" aria-hidden="true"/>Clip
      </button>
      <button type="button" role="menuitem" disabled={busy}
        onClick={() => choose(() => fileApi.current?.pick())}>
        <Paperclip className="ui-icon" aria-hidden="true"/>File
      </button>
    </div>}

    {/* Out of sight but still in the accessibility tree: the pending lists and the upload
        errors belong to these controls, and the browser tests address them by their labels. */}
    <ChatImageAttach project={project} hideTrigger apiRef={imageApi} images={images}
      disabled={busy} onUploaded={onImage} onRemove={onImageRemove} onError={onError}/>
    <ChatFileAttach project={project} hideTrigger apiRef={fileApi} files={files}
      disabled={busy} onUploaded={onFile} onRemove={onFileRemove} onError={onError}/>
    <ChatMediaAttach project={project} hideTrigger apiRef={clipApi} clips={clips}
      disabled={busy} onUploaded={onClip} onRemove={onClipRemove} onError={onError}/>
  </div>;
}
