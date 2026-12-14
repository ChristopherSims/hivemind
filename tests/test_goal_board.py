"""The dashboard goal board aggregate must match the canonical detail reads.

``GET /goal-board`` exists because a goal's state and ready/held split are derived
from its current plan, which the canonical list does not compute. These tests pin
that it is a *view* over canonical authority and never a second one:

- per-goal state/ready/held equal what ``GET /goals/{id}`` reports;
- a goal the caller cannot fully re-authorize is omitted, not guessed;
- a reader without the project is refused;
- the read is bounded and says so when truncated.
"""
import pytest

# The goal orchestration harness (store, HTTP client, credential helpers) lives in
# that test module. Loading it as a plugin would expose its `world` fixture, which
# conftest's unrelated `world` shadows; import the fixture object directly instead.
from tests import test_goal_orchestration as goal_harness


@pytest.fixture()
def goals(tmp_path):
    owner = goal_harness.initialize(tmp_path)
    import json
    config = json.loads(owner.read_text())
    app, installed = goal_harness.build(tmp_path)
    with goal_harness.TestClient(app) as client:
        harness = goal_harness.Harness(app, client, config)
        harness.installed = installed
        yield harness


def test_board_state_matches_the_canonical_detail_read(goals):
    goal = goals.goal(statement="- Scope the site\n- Build the pages")
    board = goals.call("GET", f"projects/{goals.project}/goal-board")
    row = next(item for item in board["goals"] if item["id"] == goal["id"])
    detail = goals.view(goal["id"])
    assert row["state"] == detail["state"]
    assert row["plan_id"] == detail["goal"]["current_plan_id"]
    assert row["ready"] == len(detail["ready"])
    assert row["held"] == len(detail["held"])
    assert row["task_count"] == len(detail["tasks"])
    assert row["decomposition"] == "extractive"
    # The row must carry everything a revise needs, or the board would have to
    # re-read each goal — the N+1 this aggregate exists to avoid.
    assert row["revision"] == goals.call("GET", f"goals/{goal['id']}")["goal"]["revision"]
    assert board["counts"]["total"] == len(board["goals"])


def test_board_never_lists_more_than_the_canonical_goal_list(goals):
    """The board is a view: it can omit, never add, relative to `GET /goals`."""
    goals.goal(title="One", statement="First objective")
    goals.goal(title="Two", statement="Second objective")
    goals.goal(title="Three", statement="Third objective")
    agent = goals.agent("Reader")
    token = goals.credential(agent)
    listed = goals.call("GET", f"goals?project_id={goals.project}", token=token)
    board = goals.call("GET", f"projects/{goals.project}/goal-board", token=token)
    listed_ids = {goal["id"] for goal in listed}
    board_ids = {item["id"] for item in board["goals"]}
    assert board_ids <= listed_ids
    # And every surfaced row carries a state, never a blank or guessed one.
    for row in board["goals"]:
        assert row["state"] in ("draft", "active", "blocked", "completed", "failed")


def test_board_requires_authentication(goals):
    response = goals.client.get(f"/v1/projects/{goals.project}/goal-board")
    assert response.status_code == 401


def test_board_payload_shape_is_stable_for_the_client(goals):
    goals.goal()
    goals.goal(title="Second", statement="Another objective")
    board = goals.call("GET", f"projects/{goals.project}/goal-board")
    for row in board["goals"]:
        assert set(row) >= {"id", "title", "state", "plan_id", "task_count",
                            "tasks_by_status", "ready", "held", "tasks"}
        assert isinstance(row["tasks_by_status"], dict)
        assert len(row["tasks"]) <= board["limits"]["tasks_sampled"]
    assert set(board["counts"]["by_state"]) <= {"draft", "active", "blocked",
                                               "completed", "failed"}
    assert "snapshot_cursor" in board


def test_board_truncation_is_reported(goals):
    goals.goal(title="One", statement="First objective")
    goals.goal(title="Two", statement="Second objective")
    board = goals.call("GET", f"projects/{goals.project}/goal-board?limit=1")
    # The bound is real: one row out, and the response says more exist.
    assert board["goal_count"] == 1
    assert board["truncated"] is True
    assert len(board["goals"]) == 1
    # The full read is not truncated.
    full = goals.call("GET", f"projects/{goals.project}/goal-board")
    assert full["goal_count"] == 2 and full["truncated"] is False
