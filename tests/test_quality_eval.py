import json

from hivemind import quality_eval


def test_extraction_proxy_scores_fixed_cases():
    result = quality_eval.extraction_proxy()
    assert result["proxy"] == "proxy_metrics_not_quality_guarantees"
    assert result["total"] == 3 and result["matched"] == 3
    assert result["accepted_total"] == 1
    errors = {row["case"]: row.get("error") for row in result["cases"]}
    assert errors["reject_unpinned"] == "unpinned_source_ref"
    assert errors["reject_extra_keys"] == "proposal_unexpected_keys"


def test_suggestion_proxy_flags_contradiction_but_not_unrelated():
    result = quality_eval.suggestion_proxy()
    assert result["matched"] == result["total"] == 2
    assert result["cases"][0]["flag"] is True
    assert result["cases"][0]["match"] is True
    assert result["cases"][1]["flag"] is False


def test_context_ranking_proxy_uses_real_assembly_within_budget():
    result = quality_eval.context_ranking_proxy(token_budget=6000)
    assert result["proxy"] == "proxy_metrics_not_quality_guarantees"
    assert result["within_budget"] is True
    assert result["recall"] == 1
    assert result["reciprocal_rank"] > 0


def test_quality_eval_cli_prints_proxy_report(capsys):
    assert quality_eval.main([]) == 0
    payload = json.loads(capsys.readouterr().out)
    assert payload["proxy_notice"] == "proxy_metrics_not_quality_guarantees"
    assert "context_ranking" in payload


def test_quality_eval_is_documented_as_proxy():
    from pathlib import Path
    text = (Path(__file__).resolve().parents[1] / "docs" / "memory-pipeline.md").read_text(
        encoding="utf-8")
    assert "quality_eval" in text
    assert "proxy" in text.lower()
