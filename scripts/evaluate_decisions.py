"""Local synthetic decision evaluation harness.

Synthetic proxy evidence only. This script evaluates a configured decision profile
against hand-authored synthetic fixtures; it is not operator-reviewed pilot data,
does not calibrate production models and does not persist decisions to a canonical store.
"""
import argparse
import hashlib
import json
import math
import subprocess
import time
from pathlib import Path

from hivemind.decision_engine import (LAYA_MODEL, STRATEGIES, TAMEV_MODEL, TAMEV_REVISION,
                                      DecisionPolicy, Engine, Profile, load_laya)

SCHEMA_VERSION = 1
EVIDENCE_CLASS = "synthetic_proxy_not_pilot_calibration"
NOTICE = ("Synthetic fixture evaluation only. Not operator-reviewed pilot evidence; "
          "do not use to promote automation.")
TERMINAL_STATUSES = ("recommended", "abstained", "fallback")
FAKE_MODEL = "fake/deterministic"
FAKE_REVISION = "fake"
FAKE_CONFIDENCE = 0.72
UNKNOWN_EXPECTED = (None, "unknown")
MAX_CASES = 200
MAX_TASK_CHARS = 4000
MAX_QUESTION_CHARS = 1000
MAX_OPTION_COUNT = 16
MAX_OPTION_CHARS = 600
MAX_TAG_COUNT = 16
MAX_TAG_CHARS = 64
BUCKETS = (
    ("0-0.5", 0.0, 0.5),
    ("0.5-0.7", 0.5, 0.7),
    ("0.7-0.85", 0.7, 0.85),
    ("0.85-1", 0.85, 1.0),
)


def validate_dataset(data):
    """Validate the synthetic dataset shape and labels against STRATEGIES."""
    if not isinstance(data, dict):
        raise ValueError("Dataset must be a JSON object")
    if data.get("schema_version") != SCHEMA_VERSION:
        raise ValueError("Unsupported dataset schema_version")
    if not isinstance(data.get("label"), str) or not data["label"].strip():
        raise ValueError("Dataset label is required")
    if len(data["label"]) > 500:
        raise ValueError("Dataset label is too long")
    cases = data.get("cases")
    if not isinstance(cases, list) or not cases:
        raise ValueError("Dataset cases must be a non-empty list")
    if len(cases) > MAX_CASES:
        raise ValueError(f"Dataset is limited to {MAX_CASES} cases")
    seen = set()
    for index, case in enumerate(cases):
        where = f"case {index}"
        if not isinstance(case, dict):
            raise ValueError(f"{where}: must be an object")
        case_id = case.get("id")
        if not isinstance(case_id, str) or not case_id.strip():
            raise ValueError(f"{where}: id is required")
        if case_id in seen:
            raise ValueError(f"{where}: duplicate id {case_id}")
        seen.add(case_id)
        strategy = case.get("strategy")
        if strategy not in STRATEGIES:
            raise ValueError(f"{where}: unknown strategy {strategy!r}")
        task = case.get("task")
        if not isinstance(task, (str, list, dict)):
            raise ValueError(f"{where}: task must be text or JSON")
        if isinstance(task, str) and not task.strip():
            raise ValueError(f"{where}: task must not be empty")
        if isinstance(task, (list, dict)) and not task:
            raise ValueError(f"{where}: task must not be empty")
        if (len(task) if isinstance(task, str)
                else len(json.dumps(task, ensure_ascii=False))) > MAX_TASK_CHARS:
            raise ValueError(f"{where}: task is too long")
        if "question" in case and (not isinstance(case["question"], str) or not case["question"].strip()):
            raise ValueError(f"{where}: question must be a non-empty string")
        if "question" in case and len(case["question"]) > MAX_QUESTION_CHARS:
            raise ValueError(f"{where}: question is too long")
        options = case.get("options")
        if not isinstance(options, dict) or not options:
            raise ValueError(f"{where}: options must be a non-empty object")
        if len(options) > MAX_OPTION_COUNT:
            raise ValueError(f"{where}: too many options")
        for key, value in options.items():
            if (not isinstance(key, str) or not key.strip() or len(key) > 64
                    or not isinstance(value, str) or not value.strip()
                    or len(value) > MAX_OPTION_CHARS):
                raise ValueError(f"{where}: option keys and descriptions must be bounded non-empty strings")
        if "abstain" in options:
            raise ValueError(f"{where}: do not include the engine-injected abstain option")
        permitted = STRATEGIES[strategy][2].split()
        if permitted and set(options) != set(permitted):
            raise ValueError(f"{where}: options must match strategy labels {permitted}")
        baseline = case.get("baseline")
        if not isinstance(baseline, str) or baseline not in options:
            raise ValueError(f"{where}: baseline must be an option key")
        if "expected" not in case:
            raise ValueError(f"{where}: expected is required (may be null)")
        expected = case["expected"]
        if expected is not None and not isinstance(expected, str):
            raise ValueError(f"{where}: expected must be a string or null")
        if expected not in (None, "abstain", "unknown") and expected not in options:
            raise ValueError(f"{where}: expected must be an option key, abstain, unknown or null")
        if "ambiguous" in case and not isinstance(case["ambiguous"], bool):
            raise ValueError(f"{where}: ambiguous must be a boolean")
        if "tags" in case and (not isinstance(case["tags"], list)
                               or len(case["tags"]) > MAX_TAG_COUNT
                               or any(not isinstance(tag, str) or len(tag) > MAX_TAG_CHARS
                                      for tag in case["tags"])):
            raise ValueError(f"{where}: tags must be a bounded list of strings")
    return data


def load_dataset(path):
    """Load, validate and checksum the synthetic dataset."""
    path = Path(path)
    raw = path.read_bytes()
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as error:
        raise ValueError(f"Invalid dataset JSON: {error}") from error
    validate_dataset(data)
    return {"schema_version": data["schema_version"], "label": data["label"], "cases": data["cases"],
            "path": str(path), "sha256": hashlib.sha256(raw).hexdigest()}


def percentile(values, p):
    """Linear-interpolation percentile; returns None for no values."""
    ordered = sorted(float(value) for value in values)
    if not ordered:
        return None
    if not 0 <= p <= 100:
        raise ValueError("percentile must be between 0 and 100")
    rank = (len(ordered) - 1) * p / 100
    low = int(rank)
    high = min(low + 1, len(ordered) - 1)
    value = ordered[low] + (ordered[high] - ordered[low]) * (rank - low)
    return round(value, 2)


def _expected_known(expected):
    return expected not in (None, "abstain", "unknown")


def _confidence_value(row):
    value = row.get("confidence")
    if type(value) not in (int, float) or not math.isfinite(value) or not 0 <= value <= 1:
        return None
    return float(value)


def is_correct(row):
    """Recommended choice matches a known expected label."""
    return (row.get("status") == "recommended" and row.get("recommendation") is not None
            and row.get("recommendation") == row.get("expected"))


def baseline_agrees(row):
    """Recommended choice matches the deterministic baseline when both are known."""
    return (row.get("status") == "recommended" and row.get("recommendation") is not None
            and row.get("baseline") is not None and row.get("recommendation") == row.get("baseline"))


def calibration(rows):
    """Confidence buckets for rows with a known confidence in [0, 1]."""
    buckets: dict[str, dict] = {label: {"n": 0, "correct": 0, "mean_confidence": None}
                                for label, _, _ in BUCKETS}
    totals: dict[str, float] = {label: 0.0 for label, _, _ in BUCKETS}
    unknown = 0
    for row in rows:
        confidence = _confidence_value(row)
        if confidence is None:
            unknown += 1
            continue
        for label, low, high in BUCKETS:
            if low <= confidence < high or (high == 1.0 and confidence == 1.0):
                bucket = buckets[label]
                bucket["n"] += 1
                bucket["correct"] += int(is_correct(row))
                totals[label] += confidence
                break
    for label, bucket in buckets.items():
        if bucket["n"]:
            bucket["mean_confidence"] = round(totals[label] / bucket["n"], 4)
    return {"buckets": buckets, "unknown_confidence": unknown}


def summarize(rows):
    """Aggregate synthetic proxy metrics for a set of evaluated rows."""
    rows = list(rows)
    latencies = [row["latency_ms"] for row in rows
                 if type(row.get("latency_ms")) in (int, float) and math.isfinite(row["latency_ms"])]
    expected_known = [row for row in rows if _expected_known(row.get("expected"))]
    expected_abstain = [row for row in rows if row.get("expected") == "abstain"]
    unknown_outcomes = [row for row in rows if row.get("expected") in UNKNOWN_EXPECTED]
    fallback_reasons = {}
    for row in rows:
        if row.get("status") == "fallback":
            reason = row.get("reason") or "unknown"
            fallback_reasons[reason] = fallback_reasons.get(reason, 0) + 1
    agreements = sum(1 for row in rows if baseline_agrees(row))
    compared = sum(1 for row in rows if row.get("status") == "recommended"
                   and row.get("recommendation") is not None and row.get("baseline") is not None)
    return {
        "sample_size": len(rows),
        "expected_known": len(expected_known),
        "unknown_outcomes": len(unknown_outcomes),
        "expected_abstain": len(expected_abstain),
        "model_correct": sum(1 for row in rows if is_correct(row)),
        "baseline_correct": sum(1 for row in expected_known if row.get("baseline") == row.get("expected")),
        "top_choice_agreement": agreements,
        "abstention_matches": sum(1 for row in rows
                                  if row.get("expected") == "abstain" and row.get("status") == "abstained"),
        "abstentions": sum(1 for row in rows if row.get("status") == "abstained"),
        "fallbacks": sum(1 for row in rows if row.get("status") == "fallback"),
        "fallback_reasons": fallback_reasons,
        "agreement_with_baseline": agreements,
        "disagreements": compared - agreements,
        "p50_ms": percentile(latencies, 50),
        "p95_ms": percentile(latencies, 95),
        "max_ms": round(max(latencies), 2) if latencies else None,
        "calibration": calibration(rows),
    }


def case_state(case):
    task = case["task"]
    return task if isinstance(task, str) else json.dumps(task, ensure_ascii=False)


def evaluate_cases(cases, profile, engine):
    """Run every case through the decision engine in memory; no persistence."""
    rows = []
    for case in cases:
        strategy = case["strategy"]
        options = dict(case["options"])
        question = case.get("question") or STRATEGIES[strategy][1]
        started = time.perf_counter()
        result = engine.decide(profile, case_state(case), question, options)
        latency_ms = round((time.perf_counter() - started) * 1000, 2)
        status = result.get("status", "fallback")
        recommendation = result.get("choice") if status == "recommended" else None
        confidence = result.get("confidence") if status == "recommended" else None
        row = {
            "id": case["id"],
            "strategy": strategy,
            "expected": case.get("expected"),
            "baseline": case.get("baseline"),
            "status": status,
            "recommendation": recommendation,
            "confidence": confidence,
            "reason": result.get("reason"),
            "margin": result.get("margin") if status == "recommended" else None,
            "latency_ms": latency_ms,
            "correct": False,
            "agreement": False,
            "fallback": status == "fallback",
            "ambiguous": bool(case.get("ambiguous", False)),
        }
        row["correct"] = is_correct(row)
        row["agreement"] = baseline_agrees(row)
        rows.append(row)
    return rows


def fake_provider(profile, state, question, options, timeout):
    """Deterministic in-process provider: first option key with a fixed confidence."""
    return {"choice": next(iter(options)), "confidence": FAKE_CONFIDENCE}


def checkout_revision(directory):
    try:
        result = subprocess.run(["git", "-C", str(directory), "rev-parse", "HEAD"],
                                capture_output=True, text=True, check=True)
    except (OSError, subprocess.SubprocessError):
        return None
    revision = result.stdout.strip()
    return revision if len(revision) == 40 else None


def build_provider(args, parser):
    """Resolve exactly one provider mode into (Profile, mode)."""
    selected = [name for name, value in (("--laya-dir", args.laya_dir), ("--laya-port", args.laya_port),
                                         ("--tamev-dir", args.tamev_dir)) if value is not None]
    if args.fake:
        if selected:
            parser.error("--fake cannot be combined with " + ", ".join(selected))
        if args.laya_revision is not None:
            parser.error("--laya-revision requires --laya-dir or --laya-port")
        return Profile(model=FAKE_MODEL, revision=FAKE_REVISION), "fake"
    if len(selected) > 1:
        parser.error("choose only one of --laya-dir, --laya-port or --tamev-dir")
    if not selected:
        parser.error("provide one of --laya-dir, --laya-port, --tamev-dir or --fake")
    if args.laya_dir is not None:
        revision = args.laya_revision or checkout_revision(args.laya_dir)
        if not revision or len(revision) != 40 or any(char not in "0123456789abcdef" for char in revision):
            parser.error("--laya-dir needs --laya-revision with the 40-character checkout commit")
        return Profile(model=LAYA_MODEL, directory=str(args.laya_dir), revision=revision), "laya_embedded"
    if args.laya_port is not None:
        if not 1024 <= args.laya_port <= 65535:
            parser.error("--laya-port must be between 1024 and 65535")
        return Profile(model=LAYA_MODEL, port=args.laya_port,
                       revision=args.laya_revision or "unpinned"), "laya_http"
    if args.laya_revision is not None:
        parser.error("--laya-revision requires --laya-dir or --laya-port")
    return Profile(model=TAMEV_MODEL, directory=str(args.tamev_dir), revision=TAMEV_REVISION), "tamev"


def warm_provider(mode, profile):
    if mode == "laya_embedded" and profile.directory:
        try:
            load_laya(profile.directory)
        except Exception:
            # Warm-up is best effort; evaluate_cases reports provider fallbacks honestly.
            return


def provider_info(mode, profile):
    return {"mode": mode, "model": profile.model, "revision": profile.revision}


def build_report(dataset, rows, mode, profile):
    by_strategy = {}
    for strategy in STRATEGIES:
        strategy_rows = [row for row in rows if row["strategy"] == strategy]
        if strategy_rows:
            by_strategy[strategy] = summarize(strategy_rows)
    counts = {}
    for strategy in STRATEGIES:
        count = sum(1 for case in dataset["cases"] if case["strategy"] == strategy)
        if count:
            counts[strategy] = count
    passed = (bool(rows)
              and all(row["status"] in TERMINAL_STATUSES for row in rows)
              and any(row["status"] != "fallback" for row in rows))
    return {
        "schema_version": SCHEMA_VERSION,
        "status": "passed" if passed else "failed",
        "evidence_class": EVIDENCE_CLASS,
        "notice": NOTICE,
        "dataset": {"path": dataset["path"], "sha256": dataset["sha256"],
                    "cases": len(dataset["cases"]), "by_strategy": counts},
        "provider": provider_info(mode, profile),
        "overall": summarize(rows),
        "by_strategy": by_strategy,
        "ambiguity": summarize([row for row in rows if row.get("ambiguous")]),
        "cases": rows,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path,
                        default=Path(__file__).resolve().parents[1] / "examples" / "decision_eval.json")
    parser.add_argument("--output", type=Path, required=True,
                        help="New JSON report path; must not already exist")
    parser.add_argument("--laya-dir", type=Path,
                        help="Embedded Laya checkpoint checkout (requires the optional laya extra)")
    parser.add_argument("--laya-port", type=int,
                        help="Loopback laya-serve port built from a pinned Laya checkout")
    parser.add_argument("--laya-revision",
                        help="Pinned checkout commit; read from git for --laya-dir when omitted")
    parser.add_argument("--tamev-dir", type=Path, help="TAMEV ONNX checkout directory")
    parser.add_argument("--fake", action="store_true",
                        help="Deterministic in-process provider for tests and CI")
    args = parser.parse_args(argv)
    profile, mode = build_provider(args, parser)
    if args.output.exists():
        parser.error(f"output file already exists: {args.output}")
    try:
        dataset = load_dataset(args.dataset)
    except (OSError, ValueError) as error:
        parser.error(f"invalid dataset: {error}")
    warm_provider(mode, profile)
    policy = DecisionPolicy(enabled=True, allow_model_calls=True, timeout_ms=10000)
    engine = Engine(policy, fake_provider) if mode == "fake" else Engine(policy)
    rows = evaluate_cases(dataset["cases"], profile, engine)
    report = build_report(dataset, rows, mode, profile)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    try:
        with args.output.open("x", encoding="utf-8") as handle:
            handle.write(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
    except FileExistsError:
        parser.error(f"output file already exists: {args.output}")
    return report


if __name__ == "__main__":
    main()
