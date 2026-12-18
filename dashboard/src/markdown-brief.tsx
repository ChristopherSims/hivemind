/**
 * Safe markdown renderer for short standup briefs.
 *
 * Brief text is untrusted content. This parser builds React nodes directly and
 * never uses dangerouslySetInnerHTML, raw HTML, or javascript: URLs. Supported:
 * headings, paragraphs, unordered/ordered lists, blockquotes, fenced code,
 * inline code, bold, italic and http(s) links.
 */
import React from "react";

type Block =
  | {kind: "heading"; level: number; text: string}
  | {kind: "code"; lang: string; code: string}
  | {kind: "list"; ordered: boolean; items: string[]}
  | {kind: "quote"; text: string}
  | {kind: "paragraph"; text: string};

function parseBlocks(input: string): Block[] {
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  let list: {ordered: boolean; items: string[]} | null = null;
  let quote: string[] = [];
  let index = 0;

  function flushParagraph() {
    if (paragraph.length) {
      blocks.push({kind: "paragraph", text: paragraph.join(" ").trim()});
      paragraph = [];
    }
  }
  function flushList() {
    if (list && list.items.length) blocks.push({kind: "list", ordered: list.ordered, items: list.items});
    list = null;
  }
  function flushQuote() {
    if (quote.length) {
      blocks.push({kind: "quote", text: quote.join(" ").trim()});
      quote = [];
    }
  }
  function flushAll() { flushParagraph(); flushList(); flushQuote(); }

  while (index < lines.length) {
    const line = lines[index];
    const fence = line.match(/^\s*```([A-Za-z0-9_+-]*)\s*$/);
    if (fence) {
      flushAll();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push({kind: "code", lang: fence[1] || "", code: code.join("\n")});
      continue;
    }
    if (!line.trim()) {
      flushAll();
      index += 1;
      continue;
    }
    const heading = line.match(/^\s*(#{1,4})\s+(.*)$/);
    if (heading) {
      flushAll();
      blocks.push({kind: "heading", level: heading[1].length, text: heading[2].trim()});
      index += 1;
      continue;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || numbered) {
      flushParagraph();
      flushQuote();
      const ordered = Boolean(numbered);
      if (!list || list.ordered !== ordered) {
        flushList();
        list = {ordered, items: []};
      }
      list.items.push((bullet?.[1] ?? numbered?.[1] ?? "").trim());
      index += 1;
      continue;
    }
    const quoted = line.match(/^\s*>\s?(.*)$/);
    if (quoted) {
      flushParagraph();
      flushList();
      quote.push(quoted[1]);
      index += 1;
      continue;
    }
    flushList();
    flushQuote();
    paragraph.push(line.trim());
    index += 1;
  }
  flushAll();
  return blocks;
}

const INLINE_SOURCE = "\\[([^\\]]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)|`([^`\\n]+)`|\\*\\*([^*\\n]+)\\*\\*|\\*([^*\\n]+)\\*|_([^_\\n]+)_";

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const matcher = new RegExp(INLINE_SOURCE, "g");
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    if (match[1] !== undefined) {
      nodes.push(<a key={`l-${nodes.length}`} href={match[2]} target="_blank"
        rel="noreferrer noopener">{renderInline(match[1])}</a>);
    } else if (match[3] !== undefined) {
      nodes.push(<code key={`c-${nodes.length}`} className="md-inline-code">{match[3]}</code>);
    } else if (match[4] !== undefined) {
      nodes.push(<strong key={`b-${nodes.length}`}>{renderInline(match[4])}</strong>);
    } else {
      nodes.push(<em key={`i-${nodes.length}`}>{renderInline(match[5] ?? match[6] ?? "")}</em>);
    }
    last = matcher.lastIndex;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function MarkdownBrief({markdown, className}: {markdown: string; className?: string}) {
  const blocks = parseBlocks(markdown || "");
  return <div className={`md-brief ${className ?? ""}`}>
    {blocks.map((block, index) => {
      if (block.kind === "heading") {
        const content = renderInline(block.text);
        if (block.level <= 1) return <h3 key={index} className="md-heading">{content}</h3>;
        if (block.level === 2) return <h4 key={index} className="md-heading">{content}</h4>;
        if (block.level === 3) return <h5 key={index} className="md-heading">{content}</h5>;
        return <h6 key={index} className="md-heading">{content}</h6>;
      }
      if (block.kind === "code") {
        return <pre key={index} className="md-code" data-lang={block.lang}><code>{block.code}</code></pre>;
      }
      if (block.kind === "list") {
        const ListTag = block.ordered ? "ol" : "ul";
        return <ListTag key={index} className="md-list">
          {block.items.map((item, itemIndex) => <li key={itemIndex}>{renderInline(item)}</li>)}
        </ListTag>;
      }
      if (block.kind === "quote") {
        return <blockquote key={index} className="md-quote">{renderInline(block.text)}</blockquote>;
      }
      return <p key={index} className="md-paragraph">{renderInline(block.text)}</p>;
    })}
  </div>;
}
