"""Offline proxy quality evaluation for extraction parsing, suggestions and context ranking.

Fixed synthetic corpora are deliberately tiny and deterministic. Results are proxy metrics
for regression detection, not quality guarantees; no model, provider or network is used.
"""
import argparse
import json

from .memory_pipeline import (ModelOutputInvalid, PipelineConfig, contradiction_signals,
                              parse_model_output)

PROXY_NOTICE = "proxy_metrics_not_quality_guarantees"
JOB = {"max_candidates": 2, "max_source_bytes": 4096,
       "source_refs": [{"id": "post_a", "kind": "board_post", "revision": 1},
                       {"id": "post_b", "kind": "board_post", "revision": 1}]}
EXTRACTION_CASES = (
    ("accept_single",
     '{"proposals": [{"title": "Header uses nav", "text": "Header nav is shared", '
     '"category": "semantic", "source_ref_ids": ["post_a"], "confidence": 0.8}]}', 1),
    ("reject_unpinned",
     '{"proposals": [{"title": "T", "text": "text", "category": "semantic", '
     '"source_ref_ids": ["post_unknown"]}]}', -1),
    ("reject_extra_keys",
     '{"proposals": [{"title": "T", "text": "text", "source_ref_ids": ["post_a"], '
     '"status": "verified"}]}', -1),
)
SUGGESTION_CASES = (
    ("Header navigation is enabled", "Header navigation is disabled", True),
    ("Header navigation is enabled", "Footer color uses teal", False),
)


def extraction_proxy():
    config = PipelineConfig(enabled=True)
    rows, accepted_total = [], 0
    for name, raw, expected in EXTRACTION_CASES:
        try:
            count = len(parse_model_output(raw, job=JOB, config=config))
        except ModelOutputInvalid as error:
            rows.append({"case": name, "result": -1, "error": error.reason,
                         "expected": expected, "match": expected == -1})
            continue
        rows.append({"case": name, "result": count, "expected": expected,
                     "match": count == expected})
        accepted_total += count
    return {"proxy": PROXY_NOTICE, "cases": rows, "accepted_total": accepted_total,
            "matched": sum(1 for row in rows if row["match"]), "total": len(rows)}


def suggestion_proxy():
    rows = []
    for left, right, expected in SUGGESTION_CASES:
        signals = contradiction_signals(left, right)
        flagged = bool(signals)
        rows.append({"left": left, "right": right, "flag": flagged, "signals": signals,
                     "expected": expected, "match": flagged == expected})
    return {"proxy": PROXY_NOTICE, "cases": rows,
            "matched": sum(1 for row in rows if row["match"]), "total": len(rows)}


def context_ranking_proxy(token_budget=6000):
    import tempfile
    from pathlib import Path
    from fastapi.testclient import TestClient
    from .api import create_app
    from .cli import initialize
    from .storage import uid

    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        config = json.loads(initialize(root).read_text())
        app = create_app(root, workers=False)
        try:
            with TestClient(app) as client:
                headers = {"Authorization": "Bearer " + config["token"],
                           "Idempotency-Key": uid("key")}
                project = config["project_id"]
                agent = client.post("/v1/agents", json={
                    "project_id": project, "display_name": "Quality Evaluator"},
                    headers=headers).json()["data"]
                board = client.get(f"/v1/boards?project_id={project}",
                                   headers=headers).json()["data"][0]
                post = client.post(f"/v1/boards/{board['id']}/posts", json={
                    "client_post_id": uid("client"), "kind": "finding",
                    "content": {"media_type": "text/plain",
                                "text": "Zebra navigation evidence is shared"}},
                    headers=headers).json()["data"]
                memory = client.post("/v1/memories", json={
                    "project_id": project, "title": "Zebra navigation memory",
                    "content": {"media_type": "text/plain", "text": "zebra navigation memory"},
                    "evidence_refs": [{"kind": "board_post", "id": post["id"]}],
                    "scope_kind": "project", "scope_owner_id": project},
                    headers=headers).json()["data"]
                client.post(f"/v1/memories/{memory['id']}:review", json={
                    "expected_revision": memory["revision"], "decision": "verify",
                    "reason": "Quality eval corpus review"}, headers=headers).json()["data"]
                packet = client.post("/v1/context:assemble", json={
                    "project_id": project, "agent_selector": {"agent_ids": [agent["id"]]},
                    "query": "zebra navigation", "token_budget": token_budget},
                    headers=headers).json()["data"]
        finally:
            app.state.indexes.close()
            app.state.store.close()
    ranked = [item["resource_id"] for item in packet["items"]]
    expected = [memory["id"], post["id"]]
    hits = [index for index, identity in enumerate(ranked, 1) if identity in expected]
    return {"proxy": PROXY_NOTICE, "token_budget": token_budget,
            "token_count": packet["token_count"],
            "within_budget": packet["token_count"] <= token_budget,
            "ranked": ranked, "expected": expected,
            "recall": len([identity for identity in expected if identity in ranked]) / len(expected),
            "reciprocal_rank": (1 / hits[0]) if hits else 0}


def report():
    return {"proxy_notice": PROXY_NOTICE, "extraction": extraction_proxy(),
            "suggestions": suggestion_proxy(),
            "context_ranking": context_ranking_proxy()}


def main(argv=None):
    argparse.ArgumentParser(description=__doc__).parse_args(argv)
    print(json.dumps(report(), sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
