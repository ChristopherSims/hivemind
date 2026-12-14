"""Capture health in the live run cockpit.

The cockpit used to show presence, tools and artifacts but nothing about whether
the run's own event stream was arriving intact. These tests pin the projection the
stream now carries: it is read from the run's canonical ``capture_health``, it is
bounded, it names structure only (source ids and sequence ranges, never content),
and an unmeasured run never reads as healthy.
"""
from __future__ import annotations

import json

from hivemind.run_stream import (
    MISSING_SOURCE_LIMIT,
    SOURCE_ID_MAX,
    _capture_view,
    diff_run_states,
)
from hivemind.storage import now, uid


def event(world, agent, run, sequence=0, suffix="file.changed", data=None, source="source"):
    return {"event_id": event_id(), "type": "hivemind.context." + suffix,
            "agent_id": agent["id"], "run_id": run["id"], "project_id": world.project,
            "occurred_at": now(),
            "source": {"source_id": source, "kind": "runtime_hook", "sequence": sequence,
                       "attribution": "confirmed"},
            "data": data or {"path": "src/header.ts", "change": "modified"}}


def event_id():
    return uid("evt")


def snapshot(**overrides):
    base = {
        "run_id": "run_1", "project_id": "proj_1", "revision": 1, "status": "running",
        "task_id": None, "summary": None, "tools": {}, "artifacts": {}, "seq": 10,
        "capture_health": {"state": "unknown", "basis": "run_capture_health",
                           "missing_source_sequences": [],
                           "missing_sequences_truncated": False,
                           "quarantined_event_count": None},
    }
    return {**base, **overrides}


# --------------------------------------------------------------- the projection
def test_capture_view_is_bounded_and_names_structure_only():
    gaps = [{"source_id": "s" * (SOURCE_ID_MAX + 50), "from": index, "to": index + 1}
            for index in range(MISSING_SOURCE_LIMIT + 4)]
    view = _capture_view({"capture_health": {"state": "gaps", "missing_source_sequences": gaps,
                                             "quarantined_event_count": 3}})
    assert view["state"] == "gaps"
    assert len(view["missing_source_sequences"]) == MISSING_SOURCE_LIMIT
    assert view["missing_sequences_truncated"] is True
    assert all(len(gap["source_id"]) == SOURCE_ID_MAX for gap in view["missing_source_sequences"])
    assert view["quarantined_event_count"] == 3
    # Structure only: a gap row carries ids and numbers, never source text.
    assert set(view["missing_source_sequences"][0]) == {"source_id", "from", "to"}


def test_capture_view_never_invents_health():
    # A run that never reported capture reads "not measured", never healthy.
    assert _capture_view({})["state"] == "unknown"
    assert _capture_view({"capture_health": None})["state"] == "unknown"
    assert _capture_view({"capture_health": {"state": "fine"}})["state"] == "unknown"
    assert _capture_view({"capture_health": {"state": "healthy"}})["state"] == "healthy"
    # Non-integer and malformed entries are dropped, not coerced.
    view = _capture_view({"capture_health": {
        "state": "gaps",
        "missing_source_sequences": [
            {"source_id": "ok", "from": 1, "to": 2},
            {"source_id": "", "from": 1, "to": 2},
            {"source_id": "x", "from": "1", "to": 2},
            "not-a-dict",
        ],
        "quarantined_event_count": -1,
    }})
    assert view["missing_source_sequences"] == [{"source_id": "ok", "from": 1, "to": 2}]
    assert view["quarantined_event_count"] is None


def test_a_real_gap_reaches_the_cockpit_projection(world):
    """End to end: the canonical gap detection is what the cockpit renders."""
    agent = world.agent()
    token = world.credential(agent)
    run = world.run(agent, token)
    first = event(world, agent, run, 0)
    skipped = event(world, agent, run, 3, "tool.started", {"call_id": "c", "name": "edit"})
    accepted = world.call("POST", "events:batch", {"events": [first, skipped]}, token)
    assert all(item["accepted"] for item in accepted)

    canonical = world.call("GET", f"runs/{run['id']}", token=token)
    assert canonical["capture_health"]["state"] == "gaps"
    view = _capture_view(canonical)
    assert view["state"] == "gaps"
    assert view["missing_source_sequences"] == [{"source_id": "source", "from": 1, "to": 2}]
    assert view["basis"] == "run_capture_health"


def test_an_unreported_run_stays_unknown_in_the_projection(world):
    agent = world.agent()
    token = world.credential(agent)
    run = world.run(agent, token)
    view = _capture_view(world.call("GET", f"runs/{run['id']}", token=token))
    assert view["state"] == "unknown"
    assert view["missing_source_sequences"] == []
    assert view["quarantined_event_count"] is None


# ------------------------------------------------------------------- the frames
def test_snapshot_frame_carries_capture_and_keeps_it_separate():
    first = diff_run_states(None, snapshot())
    assert len(first) == 1 and first[0]["event"] == "run.snapshot"
    payload = json.loads(first[0]["data"])
    assert payload["capture_health"]["state"] == "unknown"

    changed = snapshot(capture_health={
        "state": "gaps", "basis": "run_capture_health",
        "missing_source_sequences": [{"source_id": "source", "from": 1, "to": 2}],
        "missing_sequences_truncated": False, "quarantined_event_count": None,
    })
    frames = diff_run_states(snapshot(), changed)
    # Capture is a measurement, not a status change: it gets its own named frame.
    assert [frame["event"] for frame in frames] == ["capture.changed"]
    event = json.loads(frames[0]["data"])
    assert event["type"] == "CAPTURE_CHANGED"
    assert event["capture_health"]["state"] == "gaps"


def test_unchanged_capture_emits_nothing():
    assert diff_run_states(snapshot(), snapshot(revision=2, seq=11)) == []


def test_snapshots_without_capture_still_frame_cleanly():
    """Older/partial snapshots must not break the stream."""
    legacy = {key: value for key, value in snapshot().items() if key != "capture_health"}
    frames = diff_run_states(None, legacy)
    assert frames[0]["event"] == "run.snapshot"
    assert json.loads(frames[0]["data"])["capture_health"] is None
    assert diff_run_states(legacy, legacy) == []
