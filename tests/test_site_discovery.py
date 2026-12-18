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
        if not ref.startswith(("http", "mailto", "#", "data:")) and ref != "./"
    }
    assert "assets/banner.webp" in relative
    assert "llms.txt" in relative
    for ref in relative:
        assert (SITE / ref).is_file(), f"missing site asset: {ref}"


def test_robots_and_sitemap_point_at_canonical_site():
    robots = (SITE / "robots.txt").read_text(encoding="utf-8")
    assert "User-agent: *" in robots
    assert "Sitemap: " + CANONICAL + "sitemap.xml" in robots

    root = ET.fromstring((SITE / "sitemap.xml").read_text(encoding="utf-8"))
    ns = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}
    locs = [node.text for node in root.findall("sm:url/sm:loc", ns)]
    assert locs == [CANONICAL]


def test_llms_txt_is_indexed_in_repo_and_site():
    root = (REPO / "llms.txt").read_text(encoding="utf-8")
    site_copy = (SITE / "llms.txt").read_text(encoding="utf-8")
    assert root == site_copy
    assert root.startswith("# Hivemind\n")
    assert "> Hivemind is an open-source" in root
    assert "github.com/ChristopherSims/hivemind" in root
    assert "docs/adapters.md" in root
    assert CANONICAL in root


def test_app_pages_are_noindex_and_pages_workflow_deploys_site():
    for page in ("index.html", "workfloor.html"):
        html = (REPO / "dashboard" / page).read_text(encoding="utf-8")
        assert 'name="robots" content="noindex, nofollow"' in html
        assert 'name="description"' in html

    workflow = (REPO / ".github" / "workflows" / "pages.yml").read_text(encoding="utf-8")
    assert "cp llms.txt site/llms.txt" in workflow
    assert "path: site" in workflow
    assert "actions/deploy-pages@v4" in workflow


def test_new_discovery_files_have_no_em_or_en_dashes():
    for relative in (
        "site/index.html",
        "site/llms.txt",
        "site/robots.txt",
        "site/sitemap.xml",
        "llms.txt",
        "README.md",
    ):
        text = (REPO / relative).read_text(encoding="utf-8")
        assert "\u2014" not in text and "\u2013" not in text, relative
