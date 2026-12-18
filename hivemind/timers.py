"""Scheduled check-in timers for project agents.

Timers are canonical ``timer`` resources owned by an operator or an agent. A
background ``TimerAutomation`` tick fires due timers: each fire creates one
canonical queued ``task`` per resolved target agent with
``scheduling.assigned_agent_id`` set, so the agent's own polling worker picks it
up through the ordinary ``tasks:dispatch`` route and executes it with its own
credentials and runtime. Task descriptions carry the timer's markdown
instructions verbatim; they are untrusted evidence, never code.

No SQLite table or migration is added: timers and their fire history are
resource kinds ``timer`` and ``timer_fire``.

Routes
------
- ``GET /v1/projects/{project_id}/timers`` -- timers, recent fires, agents and
  preset instructions for the project.
- ``POST /v1/projects/{project_id}/timers`` -- operator creates a timer.
- ``POST /v1/agents/{agent_id}/timers`` -- the represented agent creates its
  own timer.
- ``PATCH /v1/timers/{timer_id}`` -- operator or owner agent edits a timer.
- ``POST /v1/timers/{timer_id}:fire`` -- manual fire now (no schedule shift).
- ``DELETE /v1/timers/{timer_id}`` -- canonical tombstone (owner or admin).
"""
from __future__ import annotations

import math
import time
from datetime import datetime, timezone
from typing import Annotated, Literal

from pydantic import Field, StrictBool, field_validator, model_validator

from .models import ID, Model, UTCDateTime
from .storage import Problem

TIMER_KIND = "timer"
FIRE_KIND = "timer_fire"
DEFAULT_INTERVAL_MINUTES = 60
MIN_INTERVAL_MINUTES = 1
MAX_INTERVAL_MINUTES = 43200
MAX_TITLE = 200
MAX_MARKDOWN = 8000
MAX_TARGETS = 64
MAX_TIMERS = 200
DEFAULT_LIMIT = 50
MAX_LIMIT = 200
DEFAULT_FIRE_LIMIT = 20
MAX_FIRE_LIMIT = 100
SCAN_LIMIT = 1000
MIN_ANCHOR_EPOCH = 0.0
MAX_ANCHOR_EPOCH = datetime(2100, 1, 1, tzinfo=timezone.utc).timestamp()
OPERATOR_ROLES = ("admin", "human")

TIMER_PRESETS = (
    {
        "id": "status-checkin",
        "label": "Status check-in",
        "description": "Ask each agent for a short progress note.",
        "title": "Status check-in",
        "interval_minutes": 60,
        "instructions": (
            "Check in with a short status report:\n\n"
            "1. What you finished since the last check-in.\n"
            "2. What you are working on now.\n"
            "3. Anything blocked or waiting on someone.\n\n"
            "Keep it short (under 150 words). Post it as a standup brief with "
            "`POST /v1/agents/<your agent id>/standups` using a markdown body, then "
            "complete this task with a one-line summary."
        ),
    },
    {
        "id": "standup-nudge",
        "label": "Standup nudge",
        "description": "Ask each agent to write its standup brief now.",
        "title": "Write your standup",
        "interval_minutes": 1440,
        "instructions": (
            "Write your standup brief now in markdown with these sections: Done, Next, "
            "Blockers. Post it with `POST /v1/agents/<your agent id>/standups` and body "
            "`{\"markdown\": \"<your brief>\"}`. Then complete this task with a one-line "
            "summary of what you posted."
        ),
    },
    {
        "id": "blocker-sweep",
        "label": "Blocker sweep",
        "description": "Ask each agent to list blockers and risks.",
        "title": "Blocker sweep",
        "interval_minutes": 240,
        "instructions": (
            "List every blocker, risk or open question you have right now. For each one, "
            "say what you need from another agent or the operator. If nothing is blocked, "
            "say so explicitly. Record the list in your task checkpoint summary and, when "
            "it is useful to the team, also post a standup brief with "
            "`POST /v1/agents/<your agent id>/standups`."
        ),
    },
    {
        "id": "project-pulse",
        "label": "Project pulse report",
        "description": "Ask each agent for a one-paragraph report on its area.",
        "title": "Project pulse",
        "interval_minutes": 480,
        "instructions": (
            "Write a one-paragraph report on the state of your area of the project: what "
            "changed since last time, what is next, and what needs attention. Post it as a "
            "standup brief with `POST /v1/agents/<your agent id>/standups` so the operator "
            "can read it on the Standup page."
        ),
    },
)


def _now() -> float:
    """Patchable clock seam for deterministic schedule tests."""
    return time.time()


def _epoch_iso(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat().replace("+00:00", "Z")


def _iso_epoch(value: str) -> float:
    if value.endswith("Z"):
        value = value[:-1] + "+00:00"
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    epoch = parsed.timestamp()
    if not math.isfinite(epoch):
        raise ValueError("timestamp is not finite")
    return epoch


def _check_anchor(value):
    if value is None:
        return None
    try:
        epoch = _iso_epoch(value)
        if epoch < MIN_ANCHOR_EPOCH or epoch > MAX_ANCHOR_EPOCH - MAX_INTERVAL_MINUTES * 60:
            raise ValueError("anchor_at out of supported range")
        _epoch_iso(epoch + MAX_INTERVAL_MINUTES * 60)
    except (ValueError, OSError, OverflowError) as exc:
        raise ValueError("anchor_at must be a valid UTC timestamp between 1970 and 2100") from exc
    return value


def next_fire_after(anchor_epoch: float, interval_minutes: int, after_epoch: float) -> float:
    """First scheduled slot anchored at anchor_epoch strictly after after_epoch."""
    interval = max(60, int(interval_minutes) * 60)
    if after_epoch < anchor_epoch:
        return anchor_epoch
    return anchor_epoch + (math.floor((after_epoch - anchor_epoch) / interval) + 1) * interval


def next_fire_iso(anchor_at: str, interval_minutes: int, after_epoch: float) -> str:
    try:
        return _epoch_iso(next_fire_after(_iso_epoch(anchor_at), interval_minutes, after_epoch))
    except (ValueError, OSError, OverflowError) as exc:
        raise Problem("invalid_request", 422) from exc


def _clean_title(value):
    return value.strip() if isinstance(value, str) else value


def _normalize_markdown(value):
    if not isinstance(value, str):
        return value
    return value.replace("\r\n", "\n").replace("\r", "\n").strip()


class TimerCreate(Model):
    """Timer creation body; explicit agent_ids are required only for target_mode agents."""

    title: Annotated[str, Field(min_length=1, max_length=MAX_TITLE)]
    instructions: Annotated[str, Field(min_length=1, max_length=MAX_MARKDOWN)]
    interval_minutes: int = Field(default=DEFAULT_INTERVAL_MINUTES, ge=MIN_INTERVAL_MINUTES,
                                  le=MAX_INTERVAL_MINUTES)
    anchor_at: UTCDateTime | None = None
    target_mode: Literal["all", "agents"] = "all"
    agent_ids: list[ID] = Field(default_factory=list, max_length=MAX_TARGETS)
    enabled: StrictBool = True

    _clean = field_validator("title", mode="before")(_clean_title)
    _markdown = field_validator("instructions", mode="before")(_normalize_markdown)

    @field_validator("anchor_at")
    @classmethod
    def validate_anchor(cls, value):
        return _check_anchor(value)

    @model_validator(mode="after")
    def targets(self):
        if len(set(self.agent_ids)) != len(self.agent_ids):
            raise ValueError("agent_ids must be unique")
        if self.target_mode == "agents" and not self.agent_ids:
            raise ValueError("agent_ids is required when target_mode is agents")
        if self.target_mode == "all" and self.agent_ids:
            raise ValueError("agent_ids must be empty when target_mode is all")
        return self


class TimerUpdate(Model):
    """Partial timer edit; omitted fields keep stored values, scalars cannot be null."""

    expected_revision: int = Field(ge=1)
    title: Annotated[str, Field(min_length=1, max_length=MAX_TITLE)] | None = None
    instructions: Annotated[str, Field(min_length=1, max_length=MAX_MARKDOWN)] | None = None
    interval_minutes: int | None = Field(default=None, ge=MIN_INTERVAL_MINUTES,
                                         le=MAX_INTERVAL_MINUTES)
    anchor_at: UTCDateTime | None = None
    target_mode: Literal["all", "agents"] | None = None
    agent_ids: list[ID] | None = Field(default=None, max_length=MAX_TARGETS)
    enabled: StrictBool | None = None

    _clean = field_validator("title", mode="before")(_clean_title)
    _markdown = field_validator("instructions", mode="before")(_normalize_markdown)

    @field_validator("anchor_at")
    @classmethod
    def validate_anchor(cls, value):
        return _check_anchor(value)

    @field_validator("agent_ids")
    @classmethod
    def unique_agents(cls, value):
        if value is not None and len(set(value)) != len(value):
            raise ValueError("agent_ids must be unique")
        return value


class TimerFireNow(Model):
    """Empty body for POST /v1/timers/{timer_id}:fire."""


def resolve_targets(timer_body, agents):
    """Resolve target agents for a timer body; returns (targets, skipped_agents)."""
    if timer_body.get("target_mode") == "all":
        targets = sorted(
            (agent for agent in agents if agent.get("demo_ephemeral") is not True),
            key=lambda agent: ((agent.get("display_name") or ""), agent.get("id") or ""))
        return targets, []
    order = list(timer_body.get("agent_ids") or [])
    live = {agent["id"]: agent for agent in agents if agent.get("id")}
    targets, skipped = [], []
    for agent_id in order:
        agent = live.get(agent_id)
        if agent is None:
            skipped.append({"agent_id": agent_id, "reason": "unavailable"})
        else:
            targets.append(agent)
    return targets, skipped
