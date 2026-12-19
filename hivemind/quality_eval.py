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


def report():
    return {"proxy_notice": PROXY_NOTICE, "extraction": extraction_proxy(),
            "suggestions": suggestion_proxy()}


def main(argv=None):
    argparse.ArgumentParser(description=__doc__).parse_args(argv)
    print(json.dumps(report(), sort_keys=True))
    return 0
