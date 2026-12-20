/**
 * Block renderers for the Briefing Room.
 *
 * Every block is untrusted agent-authored data. Markdown goes through the safe
 * MarkdownBrief parser; attachment blocks render only validated ids through the
 * existing chat attachment routes; links allow http(s) only; nothing uses
 * dangerouslySetInnerHTML or evaluates content.
 */
import React from "react";
import {Check, Download, FileText, Square} from "lucide-react";
import {MarkdownBrief} from "./markdown-brief";
import {ChatMedia} from "./ChatMedia";
import {
  fileUrl, httpUrl, imageUrl, mediaId, progressValue,
  type BriefingAttachment, type BriefingBlock,
} from "./briefing-model";

type Props = {
  blocks: BriefingBlock[];
  attachments: Record<string, BriefingAttachment>;
};

function text(value: unknown, max = 400): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function Caption({value}: {value: unknown}) {
  const line = text(value, 400).trim();
  return line ? <figcaption className="br-caption">{line}</figcaption> : null;
}

function InvalidBlock({label}: {label: string}) {
  return <p className="br-invalid" role="note">{label}</p>;
}

export function BriefingBlocks({blocks, attachments}: Props) {
  return <div className="br-blocks">
    {blocks.map((block, index) => <BriefingBlockView key={index} block={block}
      attachments={attachments}/>)}
  </div>;
}

function BriefingBlockView({block, attachments}: {
  block: BriefingBlock; attachments: Record<string, BriefingAttachment>;
}) {
  switch (block.type) {
    case "markdown": {
      const content = text(block.content, 20000);
      if (!content.trim()) return <InvalidBlock label="Empty markdown block"/>;
      return <section className="br-block br-markdown" data-block="markdown">
        <MarkdownBrief markdown={content}/>
      </section>;
    }
    case "image": {
      const src = imageUrl(block.image_id);
      if (!src) return <section className="br-block" data-block="image">
        <InvalidBlock label="Image reference unavailable"/></section>;
      const alt = text(block.alt, 512).trim();
      const attachment = typeof block.image_id === "string" ? attachments[block.image_id] : undefined;
      return <section className="br-block br-figure" data-block="image">
        <figure>
          <img src={src} alt={alt || attachment?.filename || "Briefing image"} loading="lazy"/>
          <Caption value={block.caption}/>
        </figure>
      </section>;
    }
    case "media": {
      const id = mediaId(block.media_id);
      if (!id) return <section className="br-block" data-block="media">
        <InvalidBlock label="Media reference unavailable"/></section>;
      const attachment = attachments[id];
      return <section className="br-block br-media" data-block="media">
        <ChatMedia segment={{kind: "media", media_id: id,
          alt: text(block.caption, 280) || undefined}}
          mediaType={attachment?.media_type ?? null}/>
      </section>;
    }
    case "file": {
      const href = fileUrl(block.file_id);
      if (!href) return <section className="br-block" data-block="file">
        <InvalidBlock label="File reference unavailable"/></section>;
      const attachment = typeof block.file_id === "string" ? attachments[block.file_id] : undefined;
      const label = text(block.label, 120).trim() || attachment?.filename || "Download file";
      const size = attachment?.size_bytes;
      return <section className="br-block br-file" data-block="file">
        <a className="br-file-link" href={href}>
          <FileText className="ui-icon" aria-hidden="true"/>
          <span className="br-file-label">{label}</span>
          {typeof size === "number" && <span className="br-file-size">{size} B</span>}
          <Download className="ui-icon" aria-hidden="true"/>
        </a>
      </section>;
    }
    case "progress": {
      const label = text(block.label, 120).trim();
      const value = progressValue(block.value);
      if (!label || value === null) return <section className="br-block" data-block="progress">
        <InvalidBlock label="Progress block needs a label and a 0-100 value"/></section>;
      const note = text(block.note, 280).trim();
      return <section className="br-block br-progress" data-block="progress">
        <div className="br-progress-head">
          <span className="br-progress-label">{label}</span>
          <span className="br-progress-value">{value}% - agent-declared</span>
        </div>
        <div className="br-progress-track" role="progressbar" aria-label={label}
          aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
          <span className="br-progress-fill" style={{width: `${value}%`}}/>
        </div>
        {note && <p className="br-progress-note">{note}</p>}
      </section>;
    }
    case "checklist": {
      const items = Array.isArray(block.items) ? block.items : [];
      if (!items.length) return <section className="br-block" data-block="checklist">
        <InvalidBlock label="Checklist has no items"/></section>;
      const title = text(block.title, 120).trim();
      return <section className="br-block br-checklist" data-block="checklist">
        {title && <h3 className="br-block-title">{title}</h3>}
        <ul className="br-checklist-list">
          {items.map((raw, index) => {
            const item = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
            const done = item.done === true;
            return <li key={index} className="br-checklist-item" data-done={done ? "true" : "false"}>
              {done ? <Check className="ui-icon" aria-hidden="true"/>
                : <Square className="ui-icon" aria-hidden="true"/>}
              <span>{text(item.text, 200)}</span>
              <span className="br-sr-only">{done ? " (done)" : " (open)"}</span>
            </li>;
          })}
        </ul>
      </section>;
    }
    case "links": {
      const items = Array.isArray(block.items) ? block.items : [];
      if (!items.length) return <section className="br-block" data-block="links">
        <InvalidBlock label="Links block has no items"/></section>;
      const title = text(block.title, 120).trim();
      return <section className="br-block br-links" data-block="links">
        {title && <h3 className="br-block-title">{title}</h3>}
        <ul className="br-links-list">
          {items.map((raw, index) => {
            const item = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
            const label = text(item.label, 120).trim() || "Link";
            const href = httpUrl(item.url);
            return <li key={index}>
              {href ? <a href={href} target="_blank" rel="noreferrer noopener">{label}</a>
                : <span className="br-invalid-link">{label} (link unavailable)</span>}
            </li>;
          })}
        </ul>
      </section>;
    }
    case "code": {
      const content = text(block.content, 8000);
      if (!content) return <section className="br-block" data-block="code">
        <InvalidBlock label="Empty code block"/></section>;
      const language = text(block.language, 32);
      return <section className="br-block br-code" data-block="code">
        <pre data-lang={language}><code>{content}</code></pre>
      </section>;
    }
    default:
      return <section className="br-block br-unsupported" data-block="unsupported">
        <p className="br-invalid" role="note">Unsupported block type "{text(block.type, 40)}"</p>
      </section>;
  }
}
