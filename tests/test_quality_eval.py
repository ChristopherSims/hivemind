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
