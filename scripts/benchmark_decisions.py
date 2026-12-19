"""Offline routing smoke benchmark. Only synthetic task and skill descriptions."""
import argparse
import json
import statistics
import time
from pathlib import Path

from hivemind.decision_engine import STRATEGIES, DecisionPolicy, Engine, Profile

ROLES = {
    "android": "Android mobile Kotlin developer",
    "database": "SQL database administrator and query optimizer",
    "frontend": "React frontend CSS web developer",
    "docs": "Technical writer for documentation and help guides",
}
TASKS = [
    ("Debug an Android application crash", "android"),
    ("Fix Kotlin Android notification handling", "android"),
    ("Optimize a SQL database query", "database"),
    ("Investigate a database index regression", "database"),
    ("Fix CSS overflow in the React dashboard", "frontend"),
    ("Build a React web interface", "frontend"),
    ("Write documentation for the CLI", "docs"),
    ("Update the user help guide", "docs"),
]


def benchmark(directory):
    profile = Profile(model="Tamkimd/tamev-micro-minilm", directory=str(directory),
                      revision="c1b95679390911748aad57f634bed70e5f87a084")
    engine = Engine(DecisionPolicy(enabled=True, allow_model_calls=True, timeout_ms=10000))
    results, timings = [], []
    for task, expected in TASKS:
        answers, confidence = [], None
        for roles in (ROLES, dict(reversed(ROLES.items()))):
            choices = {f"worker{i}": json.dumps([role, [], 0, 0]) for i, role in enumerate(roles.values())}
            start = time.perf_counter()
            result = engine.decide(profile, json.dumps([{"title": task, "status": "queued"}]),
                                   STRATEGIES["agent_routing"][1], choices)
            timings.append(round((time.perf_counter() - start) * 1000, 2))
            if result["status"] == "fallback":
                raise RuntimeError(result["reason"])
            aliases = dict(zip(choices, roles, strict=True))
            if not answers:
                confidence = result.get("confidence")
            answers.append(aliases.get(result.get("choice"), "abstained"))
        results.append({"expected": expected, "selected": answers[0], "reversed": answers[1],
                        "confidence": confidence})
    # Equal workload and claim counts. Fixed agent-ID ordering picks the first role.
    baseline = next(iter(ROLES))
    above_threshold = [row for row in results if (row["confidence"] or 0) >= .85]
    return {"model": profile.model, "revision": profile.revision, "examples": len(results),
            "correct": sum(row["expected"] == row["selected"] for row in results),
            "equal_load_baseline_correct": sum(row["expected"] == baseline for row in results),
            "eligible_at_0.85": len(above_threshold),
            "correct_at_0.85": sum(row["expected"] == row["selected"] for row in above_threshold),
            "abstentions": sum(row["selected"] == "abstained" for row in results),
            "reordered_disagreements": sum(row["selected"] != row["reversed"] for row in results),
            "cold_ms": timings[0], "warm_median_ms": statistics.median(timings[1:]),
            "warm_max_ms": max(timings[1:]), "results": results}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    print(json.dumps(benchmark(parser.parse_args().directory), indent=2))
