import React, {useState} from "react";

type Block =
  | {kind: "code"; lang: string; code: string}
  | {kind: "text"; text: string};

function parseBlocks(input: string): Block[] {
  const blocks: Block[] = [];
  const fence = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = fence.exec(input)) !== null) {
    if (match.index > lastIndex) {
      blocks.push({kind: "text", text: input.slice(lastIndex, match.index)});
    }
    blocks.push({kind: "code", lang: match[1] || "", code: match[2].replace(/\n$/, "")});
    lastIndex = fence.lastIndex;
  }
  if (lastIndex < input.length) {
    blocks.push({kind: "text", text: input.slice(lastIndex)});
  }
  return blocks.length ? blocks : [{kind: "text", text: input}];
}

function renderInline(text: string): React.ReactNode[] {
  // Strictly safe inline formatting (inline code + bold) without any raw HTML injection.
  const parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={idx} className="rt-inline-code">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function CodeBlock({lang, code}: {lang: string; code: string}) {
  const [copied, setCopied] = useState(false);
  const isDiff = lang.toLowerCase() === "diff" || lang.toLowerCase() === "patch";
  return (
    <div className="rt-code-block">
      <div className="rt-code-header">
        <span className="rt-code-lang">{lang || "text"}</span>
        <button
          type="button"
          className="rt-copy-btn"
          onClick={() => {
            void navigator.clipboard?.writeText(code).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="rt-pre">
        <code>
          {isDiff
            ? code.split("\n").map((line, i) => {
                const cls = line.startsWith("+") && !line.startsWith("+++")
                  ? "rt-diff-add"
                  : line.startsWith("-") && !line.startsWith("---")
                  ? "rt-diff-del"
                  : line.startsWith("@@")
                  ? "rt-diff-hunk"
                  : "";
                return <span key={i} className={`rt-diff-line ${cls}`}>{line}{"\n"}</span>;
              })
            : code}
        </code>
      </pre>
    </div>
  );
}

/**
 * Safe, untrusted-evidence-compliant rich text renderer.
 * Supports fenced code blocks, unified diffs, inline code, and bold text
 * without ever interpreting raw HTML.
 */
export function RichText({text}: {text: string}) {
  if (!text.includes("```") && !text.includes("`") && !text.includes("**")) {
    return <>{text}</>;
  }
  const blocks = parseBlocks(text);
  return (
    <div className="rt-root">
      {blocks.map((block, index) =>
        block.kind === "code"
          ? <CodeBlock key={index} lang={block.lang} code={block.code}/>
          : <span key={index} className="rt-text">{renderInline(block.text)}</span>,
      )}
    </div>
  );
}

export function SimpleLineDiff({before, after}: {before: string; after: string}) {
  const oldLines = before.split("\n");
  const newLines = after.split("\n");
  const oldSet = new Set(oldLines);
  const newSet = new Set(newLines);
  return (
    <pre className="rt-pre rt-diff-box" aria-label="Version diff">
      <code>
        {oldLines.map((line, i) =>
          !newSet.has(line)
            ? <span key={`d-${i}`} className="rt-diff-line rt-diff-del">- {line}{"\n"}</span>
            : null,
        )}
        {newLines.map((line, i) =>
          !oldSet.has(line)
            ? <span key={`a-${i}`} className="rt-diff-line rt-diff-add">+ {line}{"\n"}</span>
            : <span key={`k-${i}`} className="rt-diff-line">  {line}{"\n"}</span>,
        )}
      </code>
    </pre>
  );
}
