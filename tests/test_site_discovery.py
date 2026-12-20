"""Discovery metadata checks for the public landing site and llms.txt."""

from __future__ import annotations

import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
SITE = REPO / "site"
CANONICAL = "https://christophersims.github.io/hivemind/"


def _attrs(html: str) -> dict[str, str]:
    found: dict[str, str] = {}
    for tag in re.findall(r"<meta\b[^>]*>", html):
        name = re.search(r'(?:name|property)="([^"]+)"', tag)
        content = re.search(r'content="([^"]*)"', tag)
        if name and content and name.group(1) not in found:
            found[name.group(1)] = content.group(1)
    return found


def test_site_head_metadata_is_complete():
    html = (SITE / "index.html").read_text(encoding="utf-8")
    meta = _attrs(html)
    title_match = re.search(r"<title>([^<]+)</title>", html)
    assert title_match is not None
    title = title_match.group(1)

    assert 20 <= len(title) <= 65, title
    assert 70 <= len(meta["description"]) <= 165, len(meta["description"])
    assert meta["robots"] == "index, follow"
    assert meta["og:type"] == "website"
    assert meta["og:url"] == CANONICAL
    assert meta["og:image"].startswith(CANONICAL)
    assert meta["og:image"].endswith(".webp")
    assert meta["twitter:card"] == "summary_large_image"
    assert meta["twitter:image"] == meta["og:image"]
    assert f'<link rel="canonical" href="{CANONICAL}">' in html

    assert html.count("<h1") == 1
    assert html.count("<h2") >= 4
    assert html.count("<main") == 1 and html.count("</main>") == 1


def test_site_json_ld_graph_parses():
    html = (SITE / "index.html").read_text(encoding="utf-8")
    blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', html, re.S)
    assert len(blocks) == 1
    graph = json.loads(blocks[0])["@graph"]
    by_type = {node["@type"]: node for node in graph}

    app = by_type["SoftwareApplication"]
    assert app["name"] == "Hivemind"
    assert app["url"] == CANONICAL
    assert app["offers"]["price"] == "0"
    assert "github.com/ChristopherSims/hivemind" in app["codeRepository"]
    assert len(app["featureList"]) >= 5

    faq = by_type["FAQPage"]["mainEntity"]
    assert len(faq) >= 5
    for entry in faq:
        assert entry["name"].endswith("?")
        assert len(entry["acceptedAnswer"]["text"]) > 60


def test_site_local_assets_exist():
    html = (SITE / "index.html").read_text(encoding="utf-8")
    refs = set(re.findall(r'(?:src|href)="([^"]+)"', html))
    relative = {
        ref
        for ref in refs
        # docs/ links point at the generated MkDocs build (not committed).
        if not ref.startswith(("http", "mailto", "#", "data:", "docs/")) and ref != "./"
    }
    assert "assets/banner.webp" in relative
    assert "llms.txt" in relative
    for ref in relative:
        assert (SITE / ref).is_file(), f"missing site asset: {ref}"
    assert any(ref.startswith("docs/") for ref in refs), "landing page should link to docs/"


def test_robots_and_sitemap_point_at_canonical_site():
    robots = (SITE / "robots.txt").read_text(encoding="utf-8")
    assert "User-agent: *" in robots
    assert "Sitemap: " + CANONICAL + "sitemap.xml" in robots

    root = ET.fromstring((SITE / "sitemap.xml").read_text(encoding="utf-8"))
    ns = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    locs = [node.text for node in root.findall("sm:url/sm:loc", ns)]
    docs = sorted(path.stem for path in (REPO / "docs").glob("*.md"))
    assert locs[0] == CANONICAL
    assert locs[1] == CANONICAL + "docs/"
    assert len(locs) == len(docs) + 2
    for stem in docs:
        assert f"{CANONICAL}docs/{stem}/" in locs
    for page in (CANONICAL + "docs/", CANONICAL + "docs/adapters/"):
        assert page in locs


def test_llms_txt_is_indexed_in_repo_and_site():
    root = (REPO / "llms.txt").read_text(encoding="utf-8")
    site_copy = (SITE / "llms.txt").read_text(encoding="utf-8")
    assert root == site_copy
    assert root.startswith("# Hivemind\n")
    assert "> Hivemind is a source-available" in root
    assert "github.com/ChristopherSims/hivemind" in root
    assert CANONICAL + "docs/" in root
    assert CANONICAL + "docs/adapters/" in root
    assert CANONICAL in root


def test_app_pages_are_noindex_and_pages_workflow_deploys_site():
    for page in ("index.html", "workfloor.html"):
        html = (REPO / "dashboard" / page).read_text(encoding="utf-8")
        assert 'name="robots" content="noindex, nofollow"' in html
        assert 'name="description"' in html

    workflow = (REPO / ".github" / "workflows" / "pages.yml").read_text(encoding="utf-8")
    assert "python scripts/build_site.py" in workflow
    assert "mkdocs-material==" in workflow
    assert "path: site" in workflow
    assert "actions/deploy-pages@v4" in workflow
    assert '"docs/**"' in workflow


def test_google_site_verification_file_sits_at_pages_root():
    candidates = sorted(SITE.glob("google*.html"))
    assert len(candidates) == 1, candidates
    verification = candidates[0]
    assert re.fullmatch(r"google[0-9a-f]+\.html", verification.name)
    body = verification.read_text(encoding="utf-8").strip()
    assert body == f"google-site-verification: {verification.name}"


def test_mkdocs_nav_covers_every_doc_and_builds_index():
    from scripts import build_site

    sections = build_site.parse_nav()
    leaves = {path for _, items in sections for _, path in items}
    docs = {path.name for path in (REPO / "docs").glob("*.md")}
    assert leaves - {"index.md"} == docs
    names = [name for name, _ in sections]
    assert "toc" not in names
    assert "Getting started" in names and "Memory" in names and "Dashboard" in names
    assert len(sections) >= 9
    config = (REPO / "mkdocs.yml").read_text(encoding="utf-8")
    assert "site_url: " + CANONICAL + "docs/" in config
    assert "custom_dir: overrides" in config
    assert (REPO / "overrides" / "main.html").is_file()
    assert (REPO / "docs" / "stylesheets" / "hivemind.css").is_file()


def test_build_site_rewrites_escaping_links_and_makes_descriptions():
    from scripts import build_site

    assert build_site.rewrite_link("containers.md", "") == "containers.md"
    assert build_site.rewrite_link("memory-lifecycle.md#facts", "") == "memory-lifecycle.md#facts"
    assert build_site.rewrite_link("https://example.com", "") == "https://example.com"
    escaped = build_site.rewrite_link("../adapters/claude_code/README.md", "")
    assert escaped == "https://github.com/ChristopherSims/hivemind/blob/main/adapters/claude_code/README.md"
    tree = build_site.rewrite_link("../spec/schemas", "")
    assert tree == "https://github.com/ChristopherSims/hivemind/tree/main/spec/schemas"

    text = "# Title\n\n- first bullet\n\nHivemind keeps `memory_version_id` stable and **links** [evidence](x.md) to facts in one place.\n"
    description = build_site.extract_description(text, "Title")
    assert description.startswith("Hivemind keeps memory_version_id stable and links evidence")
    assert len(description) <= 158
    fallback = build_site.extract_description("# Empty\n\n- only a list\n", "Empty")
    assert "Empty: Hivemind documentation" in fallback


def test_new_discovery_files_have_no_em_or_en_dashes():
    for relative in (
        "site/index.html",
        "site/llms.txt",
        "site/robots.txt",
        "site/sitemap.xml",
        "llms.txt",
        "README.md",
        "mkdocs.yml",
        "scripts/build_site.py",
        "overrides/main.html",
        "docs/stylesheets/hivemind.css",
        "docs/assets/favicon.svg",
        ".github/workflows/pages.yml",
    ):
        text = (REPO / relative).read_text(encoding="utf-8")
        assert "\u2014" not in text and "\u2013" not in text, relative
