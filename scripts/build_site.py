"""Build the GitHub Pages site into ``site/``.

The output combines three things:

1. the hand-written landing page in ``site/`` (left untouched),
2. an MkDocs Material build of ``docs/`` at ``site/docs/``, staged through
   ``.site-build/docs`` so links that escape ``docs/`` point at GitHub instead
   of producing dead relative links,
3. a combined ``site/sitemap.xml`` covering the landing page and every docs page.

Run it with mkdocs-material available in the interpreter, for example::

    uvx --from mkdocs-material==9.8.3 python scripts/build_site.py
"""

from __future__ import annotations

import datetime as dt
import json
import posixpath
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "site"
DOCS = ROOT / "docs"
STAGE = ROOT / ".site-build" / "docs"
CONFIG = ROOT / "mkdocs.yml"
CANONICAL = "https://christophersims.github.io/hivemind/"
REPO_URL = "https://github.com/ChristopherSims/hivemind"
LINK = re.compile(r"\]\(([^)\s]+)((?:\s+\"[^\"]*\")?)\)")
NAV_LEAF = re.compile(r'^\s+-\s+"([^"]+)":\s+(\S+\.md)\s*$')


def parse_nav() -> list[tuple[str, list[tuple[str, str]]]]:
    """Read the section/leaf nav out of mkdocs.yml without a YAML dependency."""
    sections: list[tuple[str, list[tuple[str, str]]]] = []
    current: list[tuple[str, str]] | None = None
    in_nav = False
    for raw in CONFIG.read_text(encoding="utf-8").splitlines():
        if raw.startswith("nav:"):
            in_nav = True
            continue
        if in_nav and raw and not raw[0].isspace():
            break
        if not in_nav:
            continue
        section = re.match(r'^\s{2}-\s+"?([^":]+)"?:\s*$', raw)
        if section:
            current = []
            sections.append((section.group(1), current))
            continue
        leaf = NAV_LEAF.match(raw)
        if leaf and current is not None:
            current.append((leaf.group(1), leaf.group(2)))
    return sections


def github_url(repo_path: str) -> str:
    clean = repo_path.removeprefix("./").rstrip("/")
    name = posixpath.basename(clean)
    if "." in name:
        return f"{REPO_URL}/blob/main/{clean}"
    return f"{REPO_URL}/tree/main/{clean}"


def rewrite_link(target: str, rel_dir: str) -> str:
    """Keep links inside docs/ relative; send escaping links to GitHub."""
    if target.startswith(("http://", "https://", "mailto:", "#", "data:", "/")):
        return target
    path, sep, anchor = target.partition("#")
    if not path:
        return target
    resolved = posixpath.normpath(posixpath.join("docs", rel_dir, path))
    if resolved.startswith("docs/"):
        return target
    suffix = sep + anchor if sep else ""
    return github_url(resolved) + suffix


def extract_description(text: str, fallback_title: str) -> str:
    """Return a meta description from the first prose paragraph after the H1."""
    lines = text.splitlines()
    start = 0
    for index, line in enumerate(lines):
        if line.startswith("# "):
            start = index + 1
            break
    paragraph = ""
    for block in re.split(r"\n\s*\n", "\n".join(lines[start:])):
        cleaned = " ".join(block.split())
        if not cleaned or cleaned.startswith(("#", "```", "|", ">", "-", "*", "<", "!", "1.", ".", "$")):
            continue
        if len(cleaned) < 60 or not cleaned[0].isalpha():
            continue
        paragraph = cleaned
        break
    if not paragraph:
        return (
            f"{fallback_title}: Hivemind documentation for a source-available, "
            "local-first coordination plane for AI coding agents."
        )
    paragraph = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", paragraph)
    paragraph = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", paragraph)
    # Strip inline code ticks and emphasis markers, keeping snake_case identifiers.
    paragraph = re.sub(r"`", "", paragraph)
    paragraph = re.sub(r"\*\*|__|\*|(?<!\w)_|_(?!\w)", "", paragraph).strip()
    if len(paragraph) > 158:
        paragraph = paragraph[:155].rsplit(" ", 1)[0].rstrip(",;:.") + "..."
    return paragraph


def stage_docs(titles: dict[str, str]) -> None:
    if STAGE.exists():
        shutil.rmtree(STAGE)
    STAGE.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(DOCS, STAGE)
    for path in sorted(STAGE.rglob("*.md")):
        rel_dir = path.parent.relative_to(STAGE).as_posix()
        if rel_dir == ".":
            rel_dir = ""
        text = path.read_text(encoding="utf-8")
        rewritten = LINK.sub(
            lambda m, rel_dir=rel_dir: f"]({rewrite_link(m.group(1), rel_dir)}{m.group(2)})",
            text,
        )
        if rewritten != text:
            text = rewritten
        if not text.startswith("---\n"):
            fallback = titles.get(path.name, path.stem.replace("-", " "))
            description = extract_description(text, fallback)
            text = f'---\ndescription: {json.dumps(description)}\n---\n\n' + text
        path.write_text(text, encoding="utf-8", newline="\n")


def write_index(sections: list[tuple[str, list[tuple[str, str]]]]) -> None:
    description = (
        "Hivemind documentation: install, operate, and integrate a source-available, "
        "local-first coordination plane for AI coding agents."
    )
    lines = [
        "---",
        'title: "Hivemind documentation"',
        f"description: {json.dumps(description)}",
        "---",
        "",
        "# Hivemind documentation",
        "",
        "Guides for installing, operating, and integrating Hivemind, a source-available,",
        "local-first coordination plane for AI coding agents: governed shared memory,",
        "task coordination, messaging, Git collaboration, a leased Nexus coordinator,",
        "MCP servers, and the Workfloor dashboard.",
        "",
        f"New here? Start with the [project site]({CANONICAL}), the",
        f"[repository]({REPO_URL}), or [the quick start]({CANONICAL}#quick-start).",
        "",
    ]
    for title, leaves in sections:
        lines.append(f"## {title}")
        lines.append("")
        for name, target in leaves:
            lines.append(f"- [{name}]({target})")
        lines.append("")
    (STAGE / "index.md").write_text("\n".join(lines), encoding="utf-8", newline="\n")


def build_mkdocs() -> None:
    import importlib.util

    if importlib.util.find_spec("mkdocs") is None:
        raise SystemExit(
            "mkdocs is not installed in this interpreter. Run with "
            "`uvx --from mkdocs-material==9.8.3 python scripts/build_site.py`."
        )
    subprocess.run(
        [sys.executable, "-m", "mkdocs", "build", "--clean"],
        cwd=ROOT,
        check=True,
    )


def write_sitemap() -> int:
    entries: list[tuple[str, str]] = [(CANONICAL, dt.date.today().isoformat())]
    docs_index = STAGE / "index.md"
    newest = max(
        [p.stat().st_mtime for p in DOCS.rglob("*.md")] + [docs_index.stat().st_mtime]
    )
    lastmod = dt.date.fromtimestamp(newest).isoformat()
    entries.append((CANONICAL + "docs/", lastmod))
    for path in sorted(DOCS.glob("*.md")):
        if path.stem == "index":
            continue
        entries.append((CANONICAL + f"docs/{path.stem}/", lastmod))

    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ]
    for loc, mod in entries:
        lines.extend(
            [
                "  <url>",
                f"    <loc>{loc}</loc>",
                f"    <lastmod>{mod}</lastmod>",
                "  </url>",
            ]
        )
    lines.append("</urlset>")
    (SITE / "sitemap.xml").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    return len(entries)


def main() -> None:
    sections = parse_nav()
    titles = {path: title for _, leaves in sections for title, path in leaves}
    stage_docs(titles)
    write_index(sections)
    build_mkdocs()
    shutil.copy2(ROOT / "llms.txt", SITE / "llms.txt")
    count = write_sitemap()
    print(f"site built: {count} sitemap urls, docs at {SITE / 'docs' / 'index.html'}")


if __name__ == "__main__":
    main()
