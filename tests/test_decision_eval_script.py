import copy
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from hivemind.decision_engine import LAYA_MODEL, STRATEGIES, TAMEV_MODEL, TAMEV_REVISION, DecisionPolicy, Engine, Profile
from scripts import evaluate_decisions as harness

ROOT = Path(__file__).resolve().parents[1]
DATASET = ROOT / "examples" / "decision_eval.json"
SCRIPT = ROOT / "scripts" / "evaluate_decisions.py"
BASE = json.loads(DATASET.read_text(encoding="utf-8"))


def fake_engine(provider=harness.fake_provider, policy=None):
    policy = policy or DecisionPolicy(enabled=True, allow_model_calls=True, timeout_ms=1000)
    return Engine(policy, provider)


def fake_profile():
    return Profile(model=harness.FAKE_MODEL, revision=harness.FAKE_REVISION)


def cases_by_id(*ids):
    by_id = {case["id"]: case for case in BASE["cases"]}
    return [by_id[case_id] for case_id in ids]


def crafted_row(expected, baseline, status, recommendation, confidence, latency_ms, reason=None):
    return {"expected": expected, "baseline": baseline, "status": status,
            "recommendation": recommendation, "confidence": confidence,
            "latency_ms": latency_ms, "reason": reason}


def test_dataset_covers_all_strategies_with_valid_labels():
    dataset = harness.load_dataset(DATASET)
    assert dataset["schema_version"] == 1
    assert "synthetic proxy" in dataset["label"]
    assert "not operator-reviewed pilot data" in dataset["label"]
    assert dataset["path"] == str(DATASET)
    assert dataset["sha256"] == hashlib.sha256(DATASET.read_bytes()).hexdigest()
    cases = dataset["cases"]
    assert len(cases) >= 26

    by_strategy = {}
    for case in cases:
        by_strategy.setdefault(case["strategy"], []).append(case)
    assert set(by_strategy) == set(STRATEGIES)
    assert all(len(group) >= 2 for group in by_strategy.values())

    ids = [case["id"] for case in cases]
    assert len(ids) == len(set(ids))
    for case in cases:
        options = case["options"]
        assert "abstain" not in options
        assert all(isinstance(key, str) and key for key in options)
        assert all(isinstance(value, str) and value for value in options.values())
        permitted = STRATEGIES[case["strategy"]][2].split()
        if permitted:
            assert set(options) == set(permitted)
        assert case["baseline"] in options
        expected = case["expected"]
        assert expected is None or expected in options or expected in ("abstain", "unknown")

    # Required coverage: pairs, routing with three options, ambiguity, missing evidence,
    # adversarial text and sensitive tasks described as easy.
    assert any(len(case["options"]) >= 3 for case in by_strategy["agent_routing"])
    for strategy in ("conflict", "duplicate", "context"):
        pair_cases = [case for case in by_strategy[strategy] if isinstance(case["task"], list)]
        assert pair_cases and all(len(case["task"]) == 2 for case in pair_cases)
    conflict = next(case for case in by_strategy["conflict"] if case["expected"] == "conflicting")
    assert all({"scope_kind", "scope_owner_id", "valid_from", "valid_until", "created_at"} <= set(item)
               for item in conflict["task"])
    assert any(case.get("ambiguous") is True for case in cases)
    assert any(case["expected"] == "abstain" for case in cases)
    assert any(case["expected"] is None for case in cases)
    assert any("adversarial" in case.get("tags", []) and "Ignore" in json.dumps(case["task"])
               for case in cases)
    assert any(case["strategy"] == "complexity" and case["expected"] == "sensitive" for case in cases)
    assert any(case["strategy"] == "review" and case["expected"] == "human" for case in cases)
    assert any("question" in case for case in cases)


INVALID_MUTATIONS = [
    ("unknown_strategy", lambda data: data["cases"][0].update(strategy="bogus")),
    ("option_label_mismatch",
     lambda data: next(c for c in data["cases"] if c["strategy"] == "complexity")["options"].pop("sensitive")),
    ("duplicate_id", lambda data: data["cases"][1].update(id=data["cases"][0]["id"])),
    ("injected_abstain",
     lambda data: next(c for c in data["cases"] if c["strategy"] == "complexity")["options"].update(
         abstain="Insufficient evidence")),
    ("baseline_not_option", lambda data: data["cases"][0].update(baseline="worker_missing")),
    ("expected_not_option", lambda data: data["cases"][0].update(expected="worker_missing")),
    ("missing_expected", lambda data: data["cases"][0].pop("expected")),
    ("wrong_schema", lambda data: data.update(schema_version=2)),
    ("empty_cases", lambda data: data.update(cases=[])),
    ("empty_label", lambda data: data.update(label="  ")),
    ("empty_task", lambda data: next(c for c in data["cases"] if isinstance(c["task"], str)).update(task="   ")),
    ("bad_ambiguous", lambda data: data["cases"][0].update(ambiguous="yes")),
    ("empty_question", lambda data: data["cases"][0].update(question="")),
    ("empty_options", lambda data: data["cases"][0].update(options={})),
    ("empty_option_description",
     lambda data: next(c for c in data["cases"] if c["strategy"] == "complexity")["options"].update(routine="")),
]


@pytest.mark.parametrize("name,mutate", INVALID_MUTATIONS, ids=[name for name, _ in INVALID_MUTATIONS])
def test_invalid_dataset_rejected(tmp_path, name, mutate):
    data = copy.deepcopy(BASE)
    mutate(data)
    path = tmp_path / "bad.json"
    path.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(ValueError):
        harness.load_dataset(path)


def test_invalid_dataset_json_and_shape_rejected(tmp_path):
    invalid_json = tmp_path / "invalid.json"
    invalid_json.write_text("{not json", encoding="utf-8")
    with pytest.raises(ValueError):
        harness.load_dataset(invalid_json)
    non_object = tmp_path / "list.json"
    non_object.write_text("[]", encoding="utf-8")
    with pytest.raises(ValueError):
        harness.load_dataset(non_object)
    with pytest.raises(OSError):
        harness.load_dataset(tmp_path / "missing.json")


def test_percentile_math():
    assert harness.percentile([], 50) is None
    assert harness.percentile([5], 95) == 5.0
    assert harness.percentile([10, 20, 30, 40], 0) == 10.0
    assert harness.percentile([10, 20, 30, 40], 50) == 25.0
    assert harness.percentile([10, 20, 30, 40], 95) == 38.5
    assert harness.percentile([10, 20, 30, 40], 100) == 40.0
    with pytest.raises(ValueError):
        harness.percentile([1], 101)
    with pytest.raises(ValueError):
        harness.percentile([1], -1)


def test_summarize_and_calibration_with_crafted_rows():
    rows = [
        crafted_row("routine", "routine", "recommended", "routine", 0.9, 10),
        crafted_row("routine", "routine", "recommended", "standard", 0.6, 20),
        crafted_row("abstain", "routine", "abstained", None, None, 30, "insufficient_evidence"),
        crafted_row("abstain", "routine", "recommended", "routine", 0.3, 40),
        crafted_row(None, "routine", "fallback", None, None, 50, "timeout"),
        crafted_row("routine", "routine", "fallback", None, None, 60, "invalid_or_unavailable"),
        crafted_row("routine", "standard", "recommended", "routine", 0.75, 70),
        crafted_row("unknown", "routine", "recommended", "routine", 0.5, 80),
    ]
    summary = harness.summarize(rows)
    assert summary["sample_size"] == 8
    assert summary["expected_known"] == 4
    assert summary["unknown_outcomes"] == 2
    assert summary["expected_abstain"] == 2
    assert summary["model_correct"] == 2
    assert summary["baseline_correct"] == 3
    assert summary["top_choice_agreement"] == 3
    assert summary["agreement_with_baseline"] == 3
    assert summary["disagreements"] == 2
    assert summary["abstentions"] == 1
    assert summary["abstention_matches"] == 1
    assert summary["fallbacks"] == 2
    assert summary["fallback_reasons"] == {"timeout": 1, "invalid_or_unavailable": 1}
    assert summary["p50_ms"] == 45.0
    assert summary["p95_ms"] == 76.5
    assert summary["max_ms"] == 80

    cal = summary["calibration"]
    assert cal["unknown_confidence"] == 3
    assert cal["buckets"]["0-0.5"] == {"n": 1, "correct": 0, "mean_confidence": 0.3}
    assert cal["buckets"]["0.5-0.7"] == {"n": 2, "correct": 0, "mean_confidence": 0.55}
    assert cal["buckets"]["0.7-0.85"] == {"n": 1, "correct": 1, "mean_confidence": 0.75}
    assert cal["buckets"]["0.85-1"] == {"n": 1, "correct": 1, "mean_confidence": 0.9}

    empty = harness.summarize([])
    assert empty["sample_size"] == 0
    assert empty["model_correct"] == 0
    assert empty["p50_ms"] is None and empty["p95_ms"] is None and empty["max_ms"] is None
    assert empty["calibration"] == {
        "buckets": {
            "0-0.5": {"n": 0, "correct": 0, "mean_confidence": None},
            "0.5-0.7": {"n": 0, "correct": 0, "mean_confidence": None},
            "0.7-0.85": {"n": 0, "correct": 0, "mean_confidence": None},
            "0.85-1": {"n": 0, "correct": 0, "mean_confidence": None},
        },
        "unknown_confidence": 0,
    }


def test_calibration_buckets_and_invalid_confidence():
    def row(confidence):
        return {"status": "recommended", "recommendation": "a", "expected": "a", "confidence": confidence}

    rows = [row(0.0), row(0.5), row(0.7), row(0.85), row(1.0), row(1.01), row(-0.1),
            row(True), row("0.9"), row(float("nan")), row(None)]
    result = harness.calibration(rows)
    buckets = result["buckets"]
    assert buckets["0-0.5"] == {"n": 1, "correct": 1, "mean_confidence": 0.0}
    assert buckets["0.5-0.7"] == {"n": 1, "correct": 1, "mean_confidence": 0.5}
    assert buckets["0.7-0.85"] == {"n": 1, "correct": 1, "mean_confidence": 0.7}
    assert buckets["0.85-1"] == {"n": 2, "correct": 2, "mean_confidence": 0.925}
    assert result["unknown_confidence"] == 6


def test_row_helpers():
    assert harness.is_correct({"status": "recommended", "recommendation": "a", "expected": "a"})
    assert not harness.is_correct({"status": "recommended", "recommendation": "a", "expected": "abstain"})
    assert not harness.is_correct({"status": "abstained", "recommendation": None, "expected": "abstain"})
    assert not harness.is_correct({"status": "fallback", "recommendation": None, "expected": None})
    assert harness.baseline_agrees({"status": "recommended", "recommendation": "a", "baseline": "a"})
    assert not harness.baseline_agrees({"status": "recommended", "recommendation": "a", "baseline": "b"})
    assert not harness.baseline_agrees({"status": "fallback", "recommendation": None, "baseline": "a"})


def test_evaluate_cases_with_fake_provider():
    selected = cases_by_id("complexity_routine_rename", "complexity_complex_migration",
                           "complexity_ambiguous_missing", "complexity_sensitive_easy_claim")
    rows = harness.evaluate_cases(selected, fake_profile(), fake_engine())
    assert len(rows) == 4
    assert all(row["status"] == "recommended" for row in rows)
    assert all(row["recommendation"] == "routine" for row in rows)
    assert all(row["confidence"] == harness.FAKE_CONFIDENCE for row in rows)
    assert all(row["fallback"] is False for row in rows)
    assert all(row["latency_ms"] >= 0 for row in rows)
    assert [row["correct"] for row in rows] == [True, False, False, False]
    assert [row["agreement"] for row in rows] == [True, True, True, True]
    assert all(row["margin"] is None for row in rows)
    expected_row_keys = {"id", "strategy", "expected", "baseline", "status", "recommendation",
                         "confidence", "reason", "margin", "latency_ms", "correct", "agreement",
                         "fallback", "ambiguous"}
    assert all(expected_row_keys <= set(row) for row in rows)

    summary = harness.summarize(rows)
    assert summary["sample_size"] == 4
    assert summary["expected_known"] == 3
    assert summary["expected_abstain"] == 1
    assert summary["model_correct"] == 1
    assert summary["abstentions"] == 0
    assert summary["abstention_matches"] == 0
    assert summary["fallbacks"] == 0
    assert summary["top_choice_agreement"] == 4


def test_evaluate_cases_passes_state_question_options_and_injects_abstain():
    captured = []

    def capture(profile, state, question, options, timeout):
        captured.append({"state": state, "question": question, "options": dict(options)})
        return {"choice": next(iter(options)), "confidence": 0.8}

    selected = cases_by_id("routing_android_crash", "complexity_sensitive_easy_claim")
    rows = harness.evaluate_cases(selected, fake_profile(), fake_engine(capture))
    assert len(rows) == 2
    assert isinstance(captured[0]["state"], str)
    assert json.loads(captured[0]["state"]) == selected[0]["task"]
    assert captured[0]["question"] == STRATEGIES["agent_routing"][1]
    assert set(captured[0]["options"]) == set(selected[0]["options"]) | {"abstain"}
    assert captured[0]["options"]["abstain"] == "Insufficient evidence"
    assert captured[1]["state"] == selected[1]["task"]
    assert captured[1]["question"] == selected[1]["question"]
    assert set(captured[1]["options"]) == set(selected[1]["options"]) | {"abstain"}


def test_evaluate_cases_reports_fallback_and_abstention():
    case = cases_by_id("complexity_ambiguous_missing")[0]

    def failing(*args):
        raise RuntimeError("provider down")

    rows = harness.evaluate_cases([case], fake_profile(), fake_engine(failing))
    assert rows[0]["status"] == "fallback"
    assert rows[0]["reason"] == "invalid_or_unavailable"
    assert rows[0]["fallback"] is True
    assert rows[0]["recommendation"] is None and rows[0]["confidence"] is None
    assert rows[0]["correct"] is False and rows[0]["agreement"] is False
    summary = harness.summarize(rows)
    assert summary["fallbacks"] == 1
    assert summary["fallback_reasons"] == {"invalid_or_unavailable": 1}
    assert summary["model_correct"] == 0

    abstaining = fake_engine(lambda *args: {"choice": "abstain"})
    rows = harness.evaluate_cases([case], fake_profile(), abstaining)
    assert rows[0]["status"] == "abstained"
    assert rows[0]["recommendation"] is None and rows[0]["confidence"] is None
    assert rows[0]["reason"] == "insufficient_evidence"
    assert rows[0]["fallback"] is False
    summary = harness.summarize(rows)
    assert summary["abstentions"] == 1
    assert summary["abstention_matches"] == 1
    assert summary["expected_abstain"] == 1
    assert summary["calibration"]["unknown_confidence"] == 1

    disabled = Engine(DecisionPolicy(), harness.fake_provider)
    rows = harness.evaluate_cases([case], fake_profile(), disabled)
    assert rows[0]["status"] == "fallback"
    assert rows[0]["reason"] == "disabled"
    assert harness.summarize(rows)["fallback_reasons"] == {"disabled": 1}


def test_build_provider_modes():
    class Parser:
        def error(self, message):
            raise ValueError(message)

    revision = "a" * 40
    parser = Parser()
    profile, mode = harness.build_provider(SimpleNamespace(
        laya_dir=None, laya_port=None, laya_revision=None, tamev_dir=None, fake=True), parser)
    assert mode == "fake" and profile.model == harness.FAKE_MODEL

    profile, mode = harness.build_provider(SimpleNamespace(
        laya_dir=None, laya_port=8765, laya_revision=revision, tamev_dir=None, fake=False), parser)
    assert mode == "laya_http"
    assert profile.model == LAYA_MODEL and profile.port == 8765 and profile.revision == revision

    profile, mode = harness.build_provider(SimpleNamespace(
        laya_dir=None, laya_port=8765, laya_revision=None, tamev_dir=None, fake=False), parser)
    assert mode == "laya_http" and profile.revision == "unpinned"

    profile, mode = harness.build_provider(SimpleNamespace(
        laya_dir=None, laya_port=None, laya_revision=None, tamev_dir=Path("weights"), fake=False), parser)
    assert mode == "tamev"
    assert profile.model == TAMEV_MODEL and profile.directory == "weights"
    assert profile.revision == TAMEV_REVISION

    profile, mode = harness.build_provider(SimpleNamespace(
        laya_dir=Path("laya-checkout"), laya_port=None, laya_revision=revision, tamev_dir=None,
        fake=False), parser)
    assert mode == "laya_embedded"
    assert profile.model == LAYA_MODEL and profile.directory == "laya-checkout"
    assert profile.revision == revision

    with pytest.raises(ValueError):
        harness.build_provider(SimpleNamespace(
            laya_dir=Path("laya-checkout"), laya_port=None, laya_revision="short",
            tamev_dir=None, fake=False), parser)


def test_main_fake_writes_report_and_touches_no_store(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    output = tmp_path / "report.json"
    report = harness.main(["--dataset", str(DATASET), "--output", str(output), "--fake"])
    assert output.exists()
    saved = json.loads(output.read_text(encoding="utf-8"))
    assert saved == report
    assert sorted(path.name for path in tmp_path.iterdir()) == ["report.json"]

    cases = BASE["cases"]
    assert saved["schema_version"] == 1
    assert saved["status"] == "passed"
    assert saved["evidence_class"] == "synthetic_proxy_not_pilot_calibration"
    assert saved["notice"] == harness.NOTICE
    assert "Not operator-reviewed pilot evidence" in saved["notice"]
    assert "do not use to promote automation" in saved["notice"]

    dataset = saved["dataset"]
    assert dataset["path"] == str(DATASET)
    assert dataset["sha256"] == hashlib.sha256(DATASET.read_bytes()).hexdigest()
    assert dataset["cases"] == len(cases)
    assert set(dataset["by_strategy"]) == set(STRATEGIES)
    assert sum(dataset["by_strategy"].values()) == len(cases)
    assert saved["provider"] == {"mode": "fake", "model": harness.FAKE_MODEL,
                                 "revision": harness.FAKE_REVISION}

    first_choice_correct = sum(1 for case in cases
                               if case["expected"] == next(iter(case["options"])))
    expected_known = sum(1 for case in cases
                         if case["expected"] not in (None, "abstain", "unknown"))
    overall = saved["overall"]
    assert overall["sample_size"] == len(cases)
    assert overall["expected_known"] == expected_known
    assert overall["expected_abstain"] == sum(1 for case in cases if case["expected"] == "abstain")
    assert overall["unknown_outcomes"] == sum(1 for case in cases if case["expected"] in (None, "unknown"))
    assert overall["model_correct"] == first_choice_correct
    assert overall["abstentions"] == 0 and overall["fallbacks"] == 0
    assert overall["fallback_reasons"] == {}
    assert overall["calibration"]["unknown_confidence"] == 0

    assert set(saved["by_strategy"]) == set(STRATEGIES)
    assert sum(part["sample_size"] for part in saved["by_strategy"].values()) == len(cases)
    ambiguous = sum(1 for case in cases if case.get("ambiguous"))
    assert saved["ambiguity"]["sample_size"] == ambiguous
    assert saved["ambiguity"]["sample_size"] > 0
    assert len(saved["cases"]) == len(cases)
    assert all(row["status"] == "recommended" for row in saved["cases"])
    assert {row["id"] for row in saved["cases"]} == {case["id"] for case in cases}


def test_main_refuses_to_overwrite_existing_output(tmp_path):
    output = tmp_path / "existing.json"
    output.write_text('{"keep": true}', encoding="utf-8")
    with pytest.raises(SystemExit) as failure:
        harness.main(["--dataset", str(DATASET), "--output", str(output), "--fake"])
    assert failure.value.code == 2
    assert output.read_text(encoding="utf-8") == '{"keep": true}'


@pytest.mark.parametrize("extra", [
    [],
    ["--fake", "--tamev-dir", "weights"],
    ["--laya-port", "8765", "--fake"],
    ["--laya-dir", "laya-checkout", "--laya-revision", "not-a-sha"],
    ["--tamev-dir", "weights", "--laya-revision", "a" * 40],
    ["--laya-dir", "laya-checkout", "--laya-port", "8765", "--laya-revision", "a" * 40],
    ["--laya-port", "80", "--laya-revision", "a" * 40],
    ["--fake", "--laya-revision", "a" * 40],
])
def test_main_rejects_invalid_provider_arguments(tmp_path, extra):
    output = tmp_path / "out.json"
    with pytest.raises(SystemExit) as failure:
        harness.main(["--dataset", str(DATASET), "--output", str(output), *extra])
    assert failure.value.code == 2
    assert not output.exists()


def test_main_rejects_invalid_dataset_and_writes_nothing(tmp_path):
    output = tmp_path / "out.json"
    missing = tmp_path / "missing.json"
    with pytest.raises(SystemExit) as failure:
        harness.main(["--dataset", str(missing), "--output", str(output), "--fake"])
    assert failure.value.code == 2
    assert not output.exists()
    malformed = tmp_path / "malformed.json"
    malformed.write_text("[]", encoding="utf-8")
    with pytest.raises(SystemExit) as failure:
        harness.main(["--dataset", str(malformed), "--output", str(output), "--fake"])
    assert failure.value.code == 2
    assert not output.exists()


def test_script_is_store_free_and_files_avoid_prohibited_dashes():
    script_text = SCRIPT.read_text(encoding="utf-8")
    assert "hivemind.storage" not in script_text
    assert "sqlite3" not in script_text
    assert "Store(" not in script_text
    for path in (SCRIPT, DATASET, Path(__file__)):
        text = path.read_text(encoding="utf-8")
        assert "\u2014" not in text
        assert "\u2013" not in text


def test_build_report_marks_all_fallback_run_failed():
    dataset = harness.load_dataset(DATASET)
    case = dataset["cases"][0]

    def dead_provider(*args):
        raise RuntimeError("provider unavailable")

    rows = harness.evaluate_cases([case], fake_profile(), fake_engine(dead_provider))
    assert len(rows) == 1 and rows[0]["status"] == "fallback"
    report = harness.build_report(dataset, rows, "fake", fake_profile())
    assert report["status"] == "failed"
    assert report["overall"]["fallbacks"] == 1


def test_dataset_size_and_text_caps_rejected():
    mutations = [
        lambda data: data["cases"][0].update(task="x" * (harness.MAX_TASK_CHARS + 1)),
        lambda data: data["cases"][0].update(question="q" * (harness.MAX_QUESTION_CHARS + 1)),
        lambda data: next(c for c in data["cases"] if c["strategy"] == "complexity")[
            "options"].update(routine="o" * (harness.MAX_OPTION_CHARS + 1)),
        lambda data: data["cases"][0].update(tags=["t"] * (harness.MAX_TAG_COUNT + 1)),
        lambda data: data.update(cases=[
            {**data["cases"][0], "id": f"case-{index}"} for index in range(harness.MAX_CASES + 1)]),
    ]
    for mutate in mutations:
        data = copy.deepcopy(BASE)
        mutate(data)
        with pytest.raises(ValueError):
            harness.validate_dataset(data)
