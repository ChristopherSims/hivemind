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

import asyncio
import hashlib
import hmac
import ipaddress
import json
import math
import socket
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import Depends, Header, Query, Request
from pydantic import Field, StrictBool, field_validator, model_validator

from . import cron
from .models import ID, Model, Revision, UTCDateTime
from .storage import Problem, digest, uid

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
_WEBHOOK_LOCK = threading.Lock()
MAX_CRON = 128
MAX_TIMEZONE = 64
MAX_WEBHOOK_URL = 2048
DEFAULT_TIMEZONE = "UTC"
WEBHOOK_TIMEOUT = 3.0
DEFAULT_DIGEST_LIMIT = 20
MAX_DIGEST_LIMIT = 50
MAX_DIGEST_TASKS = 50
FIRE_SCAN_LIMIT = 200
TERMINAL_TASK_STATUSES = ("completed", "failed", "cancelled")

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


def next_timer_fire_iso(timer_body, after_epoch: float) -> str:
    """Next scheduled slot for a stored timer body: cron when set, interval otherwise."""
    if timer_body.get("cron"):
        try:
            return _epoch_iso(cron.next_fire(
                timer_body["cron"], timer_body.get("timezone") or DEFAULT_TIMEZONE, after_epoch))
        except (ValueError, OSError, OverflowError) as exc:
            raise Problem("invalid_request", 422) from exc
    anchor = timer_body.get("anchor_at") or _epoch_iso(after_epoch)
    interval = timer_body.get("interval_minutes") or DEFAULT_INTERVAL_MINUTES
    return next_fire_iso(anchor, interval, after_epoch)


def _clean_title(value):
    return value.strip() if isinstance(value, str) else value


def _normalize_markdown(value):
    if not isinstance(value, str):
        return value
    return value.replace("\r\n", "\n").replace("\r", "\n").strip()


class TimerConditions(Model):
    """Optional fire preconditions for a timer."""

    skip_if_agent_busy: bool = False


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
    cron: Annotated[str, Field(max_length=MAX_CRON)] | None = None
    timezone: Annotated[str, Field(max_length=MAX_TIMEZONE)] | None = None
    conditions: TimerConditions | None = None
    webhook_url: Annotated[str, Field(max_length=MAX_WEBHOOK_URL)] | None = None

    _clean = field_validator("title", mode="before")(_clean_title)
    _markdown = field_validator("instructions", mode="before")(_normalize_markdown)

    @field_validator("anchor_at")
    @classmethod
    def validate_anchor(cls, value):
        return _check_anchor(value)

    @field_validator("timezone")
    @classmethod
    def validate_timezone(cls, value):
        if value is not None:
            try:
                cron.validate_timezone(value)
            except ValueError as exc:
                raise ValueError("unknown timezone") from exc
        return value

    @model_validator(mode="after")
    def targets(self):
        if "timezone" in self.model_fields_set and self.timezone is None:
            raise ValueError("timezone cannot be null")
        if len(set(self.agent_ids)) != len(self.agent_ids):
            raise ValueError("agent_ids must be unique")
        if self.target_mode == "agents" and not self.agent_ids:
            raise ValueError("agent_ids is required when target_mode is agents")
        if self.target_mode == "all" and self.agent_ids:
            raise ValueError("agent_ids must be empty when target_mode is all")
        if self.cron is not None:
            try:
                cron.validate_cron(self.cron)
                cron.validate_timezone(self.timezone if self.timezone is not None
                                       else DEFAULT_TIMEZONE)
            except ValueError as exc:
                raise ValueError("invalid cron expression or timezone") from exc
            if self.interval_minutes != DEFAULT_INTERVAL_MINUTES:
                raise ValueError("interval_minutes and cron are mutually exclusive")
        elif self.timezone is not None:
            raise ValueError("timezone requires cron")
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
    cron: Annotated[str, Field(max_length=MAX_CRON)] | None = None
    timezone: Annotated[str, Field(max_length=MAX_TIMEZONE)] | None = None
    conditions: TimerConditions | None = None
    webhook_url: Annotated[str, Field(max_length=MAX_WEBHOOK_URL)] | None = None

    _clean = field_validator("title", mode="before")(_clean_title)
    _markdown = field_validator("instructions", mode="before")(_normalize_markdown)

    @field_validator("anchor_at")
    @classmethod
    def validate_anchor(cls, value):
        return _check_anchor(value)

    @field_validator("timezone")
    @classmethod
    def validate_timezone(cls, value):
        if value is not None:
            try:
                cron.validate_timezone(value)
            except ValueError as exc:
                raise ValueError("unknown timezone") from exc
        return value

    @field_validator("agent_ids")
    @classmethod
    def unique_agents(cls, value):
        if value is not None and len(set(value)) != len(value):
            raise ValueError("agent_ids must be unique")
        return value

    @model_validator(mode="after")
    def check_schedule(self):
        if "timezone" in self.model_fields_set and self.timezone is None:
            raise ValueError("timezone cannot be null")
        if self.cron:
            try:
                cron.validate_cron(self.cron)
                if self.timezone is not None:
                    cron.validate_timezone(self.timezone)
            except ValueError as exc:
                raise ValueError("invalid cron expression or timezone") from exc
            if (self.interval_minutes is not None
                    and self.interval_minutes != DEFAULT_INTERVAL_MINUTES):
                raise ValueError("interval_minutes and cron are mutually exclusive")
        elif self.timezone is not None:
            try:
                cron.validate_timezone(self.timezone)
            except ValueError as exc:
                raise ValueError("unknown timezone") from exc
        return self


class TimerFireNow(Model):
    """Empty body for POST /v1/timers/{timer_id}:fire."""


def resolve_targets(timer_body, agents):
    """Resolve target agents for a timer body; returns (targets, skipped_agents)."""
    if timer_body.get("target_mode") == "all":
        targets = sorted(
            (agent for agent in agents if agent.get("demo_ephemeral") is not True),
            key=lambda agent: ((agent.get("display_name") or ""), agent.get("id") or ""))
        return targets[:MAX_TARGETS], []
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


def _require_operator(principal):
    if principal.get("role") not in OPERATOR_ROLES:
        raise Problem("forbidden", 403)


def _require_manager(principal, timer):
    if principal.get("role") in OPERATOR_ROLES:
        return
    if (principal.get("role") == "agent" and principal.get("agent")
            and principal["agent"] == timer.get("owner_agent_id")):
        return
    raise Problem("forbidden", 403)


def _live_agents(store, principal, project_id):
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind='agent' AND project=? AND deleted=0 "
        "ORDER BY seq LIMIT ?", (project_id, SCAN_LIMIT)).fetchall()
    agents = []
    for row in rows:
        if not store.visible(row, principal):
            continue
        body = json.loads(row["body"])
        if body.get("id"):
            agents.append(body)
    agents.sort(key=lambda agent: ((agent.get("display_name") or ""), agent["id"]))
    return agents


def _agent_lookup(agents):
    return {agent["id"]: agent for agent in agents}


def _agent_view(agent):
    return {"id": agent["id"], "display_name": agent.get("display_name"),
            "zone": agent.get("zone")}


def _validate_targets(store, principal, project_id, target_mode, agent_ids):
    if target_mode != "agents":
        return
    for agent_id in agent_ids:
        try:
            agent = store.get(agent_id, principal, "agent")
        except Problem:
            raise Problem("not_found", 404) from None
        if agent.get("project_id") != project_id:
            raise Problem("not_found", 404)


def _clean_timer_body(body):
    keys = ("id", "project_id", "title", "instructions", "interval_minutes", "anchor_at",
            "target_mode", "agent_ids", "enabled", "next_fire_at", "last_fire",
            "last_fired_at", "owner_principal_id", "owner_agent_id", "created_at")
    cleaned = {key: body.get(key) for key in keys}
    for key in ("cron", "timezone", "conditions", "webhook_url", "schedule_kind"):
        if body.get(key) is not None:
            cleaned[key] = body.get(key)
    return cleaned


def _fire_view(body):
    view = {
        "id": body.get("id"),
        "timer_id": body.get("timer_id"),
        "project_id": body.get("project_id"),
        "trigger": body.get("trigger"),
        "scheduled_for": body.get("scheduled_for"),
        "fired_at": body.get("fired_at"),
        "status": body.get("status"),
        "reason": body.get("reason"),
        "task_ids": list(body.get("task_ids") or []),
        "targets": list(body.get("targets") or []),
        "skipped_agents": list(body.get("skipped_agents") or []),
        "instructions_sha256": body.get("instructions_sha256"),
    }
    if body.get("webhook_result") is not None:
        view["webhook_result"] = body["webhook_result"]
    return view


def _timer_view(saved, principal, agents_by_id, owner_principal_id=None):
    owner_agent_id = saved.get("owner_agent_id")
    if owner_agent_id:
        owner = {
            "kind": "agent",
            "agent_id": owner_agent_id,
            "agent_name": (agents_by_id.get(owner_agent_id) or {}).get("display_name")
            or owner_agent_id,
        }
    else:
        owner = {"kind": "operator"}
    role = principal.get("role")
    can_manage = role in OPERATOR_ROLES or (
        role == "agent" and principal.get("agent") == owner_agent_id
        and owner_agent_id is not None)
    row_owner = owner_principal_id if owner_principal_id is not None else saved.get(
        "owner_principal_id")
    can_delete = role == "admin" or (
        row_owner is not None and principal.get("id") == row_owner)
    view = {
        "id": saved.get("id"),
        "project_id": saved.get("project_id"),
        "title": saved.get("title"),
        "instructions": saved.get("instructions"),
        "interval_minutes": saved.get("interval_minutes"),
        "anchor_at": saved.get("anchor_at"),
        "target_mode": saved.get("target_mode"),
        "agent_ids": list(saved.get("agent_ids") or []),
        "enabled": bool(saved.get("enabled", True)),
        "next_fire_at": saved.get("next_fire_at"),
        "last_fire": saved.get("last_fire"),
        "last_fired_at": saved.get("last_fired_at"),
        "owner": owner,
        "can_manage": can_manage,
        "can_delete": can_delete,
        "created_at": saved.get("created_at"),
        "updated_at": saved.get("updated_at"),
        "revision": saved.get("revision"),
    }
    for key in ("cron", "timezone", "conditions", "webhook_url"):
        if saved.get(key) is not None:
            view[key] = saved[key]
    return view


def _fire_sort_key(fire):
    try:
        moment = _iso_epoch(fire.get("fired_at") or "")
    except (ValueError, OSError, OverflowError):
        moment = float("-inf")
    return (moment, fire.get("id") or "")


def _timers_payload(store, principal, project_id, *, limit, fire_limit, snapshot_cursor=None):
    timer_rows = store.db.execute(
        "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0 "
        "ORDER BY seq DESC LIMIT ?", (TIMER_KIND, project_id, SCAN_LIMIT + 1)).fetchall()
    timer_scan_truncated = len(timer_rows) > SCAN_LIMIT
    timers = []
    for row in timer_rows[:SCAN_LIMIT]:
        if not store.visible(row, principal):
            continue
        timers.append((row, json.loads(row["body"])))
    truncated = bool(timer_scan_truncated or len(timers) > limit)
    timers = timers[:limit]
    agents_list = _live_agents(store, principal, project_id)
    agents_by_id = _agent_lookup(agents_list)

    fire_rows = store.db.execute(
        "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0 "
        "ORDER BY seq DESC LIMIT ?", (FIRE_KIND, project_id, SCAN_LIMIT + 1)).fetchall()
    fire_scan_truncated = len(fire_rows) > SCAN_LIMIT
    fires = []
    for row in fire_rows[:SCAN_LIMIT]:
        if not store.visible(row, principal):
            continue
        fires.append(json.loads(row["body"]))
    fires.sort(key=_fire_sort_key, reverse=True)
    fires_truncated = bool(fire_scan_truncated or len(fires) > fire_limit)
    fires = [_fire_view(fire) for fire in fires[:fire_limit]]

    at_epoch = _now()
    payload = {
        "project_id": project_id,
        "timers": [_timer_view(body, principal, agents_by_id, row["owner"])
                   for row, body in timers],
        "fires": fires,
        "agents": [_agent_view(agent) for agent in agents_list],
        "presets": [dict(preset) for preset in TIMER_PRESETS],
        "limits": {
            "timers": limit,
            "fires": fire_limit,
            "targets": MAX_TARGETS,
            "instructions": MAX_MARKDOWN,
            "interval_minutes": {"min": MIN_INTERVAL_MINUTES, "max": MAX_INTERVAL_MINUTES},
        },
        "truncated": truncated,
        "fires_truncated": fires_truncated,
        "server_time": at_epoch,
        "generated_at": at_epoch,
    }
    if snapshot_cursor is not None:
        payload["snapshot_cursor"] = snapshot_cursor
    return payload


MAX_WEBHOOK_ALLOWLIST = 16
WEBHOOK_TIMEOUT_MIN = 1.0
WEBHOOK_TIMEOUT_MAX = 15.0
LOOPBACK_WEBHOOK_HOSTS = ("127.0.0.1", "localhost", "::1")


@dataclass(frozen=True)
class WebhookPolicy:
    """Operator allowlist for non-loopback timer webhooks (loopback http stays default)."""
    enabled: bool = False
    allowed_urls: tuple[str, ...] = ()
    timeout_seconds: float = 5.0
    signing_secret_file: str | None = field(default=None, repr=False)

    def __post_init__(self):
        if type(self.enabled) is not bool:
            raise ValueError("enabled must be a boolean")
        if not isinstance(self.allowed_urls, tuple) or len(self.allowed_urls) > MAX_WEBHOOK_ALLOWLIST:
            raise ValueError("allowed_urls must be a bounded tuple of up to 16 urls")
        for entry in self.allowed_urls:
            _remote_entry(entry)
        timeout = self.timeout_seconds
        if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) \
                or not (WEBHOOK_TIMEOUT_MIN <= float(timeout) <= WEBHOOK_TIMEOUT_MAX):
            raise ValueError("timeout_seconds must be between 1 and 15")
        if self.signing_secret_file is not None and (
                not isinstance(self.signing_secret_file, str) or not self.signing_secret_file.strip()
                or len(self.signing_secret_file) > 1024):
            raise ValueError("signing_secret_file must be a non-empty path string")


@dataclass(frozen=True)
class WebhookRuntime:
    policy: WebhookPolicy
    secret: bytes | None = field(default=None, repr=False)


def load_webhook_runtime(policy=None):
    policy = policy or WebhookPolicy()
    secret = None
    if policy.signing_secret_file:
        try:
            with open(policy.signing_secret_file, "rb") as handle:
                secret = handle.read(4097).strip()
        except OSError:
            raise ValueError("webhook signing secret file is unreadable") from None
        if not 1 <= len(secret) <= 256:
            raise ValueError("webhook signing secret must be 1..256 bytes")
    return WebhookRuntime(policy=policy, secret=secret)


_REMOTE_PATH_CHARS = frozenset(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
    "-_.~/:@+,;=!$&()*'")
_REMOTE_LABEL_CHARS = frozenset("abcdefghijklmnopqrstuvwxyz0123456789-")


def _dns_hostname(host):
    """True for a plain lowercase DNS hostname (no IP literal, wildcard, underscore)."""
    if not 1 <= len(host) <= 253 or host.endswith("."):
        return False
    labels = host.split(".")
    if len(labels) < 2:
        return False
    for label in labels:
        if not 1 <= len(label) <= 63:
            return False
        if label.startswith("-") or label.endswith("-"):
            return False
        if any(ch not in _REMOTE_LABEL_CHARS for ch in label):
            return False
    return not labels[-1].isdigit()


def _remote_entry(entry):
    """Validate one allowlisted https base prefix; returns (host, port, path)."""
    if not isinstance(entry, str) or not entry or len(entry) > MAX_WEBHOOK_URL:
        raise ValueError("invalid allowed webhook url")
    if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in entry) \
            or "?" in entry or "#" in entry or "%" in entry or "\\" in entry:
        raise ValueError("invalid allowed webhook url")
    try:
        parsed = urlsplit(entry)
        port = 443 if parsed.port is None else parsed.port
    except ValueError:
        raise ValueError("invalid allowed webhook url") from None
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host or parsed.username is not None \
            or parsed.password is not None or parsed.query or parsed.fragment:
        raise ValueError("allowed webhook urls must be https with no credentials/query/fragment")
    if host in LOOPBACK_WEBHOOK_HOSTS:
        raise ValueError("allowed webhook urls must be remote hosts, not loopback")
    if not _dns_hostname(host):
        raise ValueError("allowed webhook urls must use a DNS hostname, not an IP literal")
    path = parsed.path or "/"
    if any(ch not in _REMOTE_PATH_CHARS for ch in path):
        raise ValueError("allowed webhook url path must be plain ASCII without percent-escapes")
    if any(segment in (".", "..") for segment in path.split("/")):
        raise ValueError("allowed webhook url path must not contain '.' or '..' segments")
    if not 1 <= port <= 65535:
        raise ValueError("invalid allowed webhook port")
    return host, port, path


def _remote_allowed(url, policy):
    """Validate one remote url against the policy allowlist; returns True when allowed."""
    host, port, path = _remote_entry(url)
    if not policy.enabled:
        return False
    for entry in policy.allowed_urls:
        ehost, eport, epath = _remote_entry(entry)
        if host != ehost or port != eport:
            continue
        prefix = epath.rstrip("/")
        if path == epath or path == prefix or path.startswith(prefix + "/"):
            return True
    return False


def check_webhook_url(url, policy=None):
    """Loopback plain HTTP by default; allowlisted https only with an operator policy."""
    if not isinstance(url, str) or not url or len(url) > MAX_WEBHOOK_URL:
        raise Problem("invalid_webhook_url", 422)
    if any(ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in url):
        raise Problem("invalid_webhook_url", 422)
    if "?" in url or "#" in url:
        raise Problem("invalid_webhook_url", 422)
    try:
        parsed = urlsplit(url)
        port = 443 if parsed.port is None else parsed.port
    except ValueError:
        raise Problem("invalid_webhook_url", 422) from None
    host = (parsed.hostname or "").lower()
    if parsed.username is not None or parsed.password is not None:
        raise Problem("invalid_webhook_url", 422)
    if parsed.query or parsed.fragment:
        raise Problem("invalid_webhook_url", 422)
    if parsed.scheme == "http" and host in LOOPBACK_WEBHOOK_HOSTS:
        if parsed.port is None or not (1 <= port <= 65535):
            raise Problem("invalid_webhook_url", 422)
        return url
    if not (1 <= port <= 65535):
        raise Problem("invalid_webhook_url", 422)
    if host in LOOPBACK_WEBHOOK_HOSTS or policy is None:
        raise Problem("invalid_webhook_url", 422)
    try:
        allowed = _remote_allowed(url, policy)
    except ValueError:
        allowed = False
    if not allowed:
        raise Problem("invalid_webhook_url", 422)
    return url


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Reject redirects so a 3xx fails instead of following to another endpoint."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _webhook_transport(url, data, headers, timeout):
    """Single POST through the stdlib opener: no proxies, no redirects, TLS verified."""
    request = urllib.request.Request(url, data=data, method="POST", headers=headers)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirectHandler())
    with opener.open(request, timeout=timeout) as response:
        status = getattr(response, "status", None)
        if not isinstance(status, int):
            status = response.getcode()
        try:
            response.read(65536)
        except OSError:
            pass
    return status


_NON_PUBLIC_NETWORKS = tuple(ipaddress.ip_network(cidr) for cidr in (
    "0.0.0.0/8",
    "10.0.0.0/8",
    "100.64.0.0/10",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.0.0.0/24",
    "192.0.2.0/24",
    "192.88.99.0/24",
    "192.168.0.0/16",
    "198.18.0.0/15",
    "198.51.100.0/24",
    "203.0.113.0/24",
    "224.0.0.0/4",
    "240.0.0.0/4",
    "255.255.255.255/32",
    "::/128",
    "::1/128",
    "::ffff:0:0/96",
    "64:ff9b::/96",
    "64:ff9b:1::/48",
    "100::/64",
    "2001::/32",
    "2001:2::/48",
    "2001:10::/28",
    "2001:20::/28",
    "2001:db8::/32",
    "2002::/16",
    "fc00::/7",
    "fe80::/10",
    "fec0::/10",
    "ff00::/8",
))


def _is_public_address(address):
    """True only for globally routable unicast addresses in public ranges."""
    if not address.is_global:
        return False
    if (address.is_multicast or address.is_reserved or address.is_private
            or address.is_loopback or address.is_link_local or address.is_unspecified):
        return False
    if isinstance(address, ipaddress.IPv6Address) and (
            address.is_site_local or address.ipv4_mapped is not None
            or address.sixtofour is not None or address.teredo is not None):
        return False
    return not any(address.version == network.version and address in network
                   for network in _NON_PUBLIC_NETWORKS)


def _public_addresses(host, port):
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError:
        return None
    if not infos:
        return None
    for info in infos:
        try:
            address = ipaddress.ip_address(info[4][0])
        except ValueError:
            return None
        if not _is_public_address(address):
            return None
    return True


def send_webhook(descriptor, timeout=WEBHOOK_TIMEOUT, runtime=None):
    """Best-effort single POST to a timer webhook; never raises."""
    runtime = runtime or WebhookRuntime(WebhookPolicy())
    try:
        url = check_webhook_url(descriptor.get("url"), runtime.policy)
    except (Problem, AttributeError):
        return {"status": "failed", "http_status": None}
    payload = descriptor.get("payload")
    if not isinstance(payload, dict):
        payload = {}
    try:
        parsed = urlsplit(url)
        host = (parsed.hostname or "").lower()
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        if host not in LOOPBACK_WEBHOOK_HOSTS and _public_addresses(host, port) is not True:
            return {"status": "failed", "http_status": None}
        data = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
        headers = {"Content-Type": "application/json",
                   "User-Agent": "hivemind-timer-webhook/1",
                   "X-Hivemind-Event": "timer.fire"}
        if runtime.secret:
            headers["X-Hivemind-Signature"] = "sha256=" + hmac.new(
                runtime.secret, data, hashlib.sha256).hexdigest()
        effective_timeout = (runtime.policy.timeout_seconds
                             if runtime.policy.enabled else timeout)
    except Exception:
        return {"status": "failed", "http_status": None}
    try:
        status = _webhook_transport(url, data, headers, effective_timeout)
    except urllib.error.HTTPError as error:
        status = error.code
        try:
            error.read(65536)
        except OSError:
            pass
        return {"status": "failed", "http_status": status}
    except Exception:
        return {"status": "failed", "http_status": None}
    if isinstance(status, int) and 200 <= status < 300:
        return {"status": "sent", "http_status": status}
    return {"status": "failed", "http_status": status if isinstance(status, int) else None}


def _deliver_webhook(store, descriptor, runtime=None):
    """Deliver once after the fire transaction committed and record the result.

    A durable ``attempted`` marker is persisted with CAS before any network send;
    if that marker cannot be saved the webhook is not sent. Replays see any
    existing ``webhook_result`` (attempted, sent or failed) and never resend.
    """
    try:
        if not isinstance(descriptor, dict):
            return None
        fire_id = descriptor.get("fire_id")
        if not isinstance(fire_id, str) or not fire_id:
            return None
        with _WEBHOOK_LOCK:
            try:
                with store.lock:
                    row = store.raw(fire_id, FIRE_KIND)
                    body = json.loads(row["body"])
            except Exception:
                return None
            if not isinstance(body, dict):
                return None
            existing = body.get("webhook_result")
            if existing is not None:
                return existing
            intent_body = {**body, "webhook_result": {
                "status": "attempted", "http_status": None}}
            try:
                saved = store.save(FIRE_KIND, row["project"], row["owner"], intent_body,
                                   history=False, index=False, expected=row["revision"])
            except Exception:
                return None
            try:
                if runtime is None or (runtime.secret is None
                                       and runtime.policy == WebhookPolicy()):
                    result = send_webhook(descriptor)
                else:
                    result = send_webhook(descriptor, runtime=runtime)
            except Exception:
                result = {"status": "failed", "http_status": None}
            final_body = {**saved, "webhook_result": result}
            try:
                store.save(FIRE_KIND, row["project"], row["owner"], final_body,
                           history=False, index=False, expected=saved["revision"])
            except Exception:
                pass
            return result
    except Exception:
        return None


def _busy_agents(store, principal, project_id):
    """Agents with a live task execution (non-terminal status, no ended_at)."""
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind='task' AND project=? AND deleted=0 "
        "ORDER BY seq DESC LIMIT ?", (project_id, SCAN_LIMIT)).fetchall()
    busy = set()
    for row in rows:
        if not store.visible(row, principal):
            continue
        try:
            body = json.loads(row["body"])
        except (TypeError, ValueError):
            continue
        if not isinstance(body, dict) or body.get("status") in TERMINAL_TASK_STATUSES:
            continue
        execution = body.get("execution")
        if not isinstance(execution, dict) or not execution or execution.get("ended_at"):
            continue
        scheduling = body.get("scheduling") if isinstance(body.get("scheduling"), dict) else {}
        agent_id = scheduling.get("assigned_agent_id") or execution.get("agent_id")
        if isinstance(agent_id, str) and agent_id:
            busy.add(agent_id)
    return busy


def _digest_task(store, principal, task_id):
    if not isinstance(task_id, str) or not task_id:
        return {"task_id": task_id, "status": "missing"}
    try:
        task = store.get(task_id, principal, "task")
    except Problem:
        return {"task_id": task_id, "status": "missing"}
    entry = {"task_id": task_id, "status": task.get("status")}
    execution = task.get("execution")
    if isinstance(execution, dict) and execution:
        # Canonical task_progress checkpoints record no status; report one only
        # if a checkpoint actually carries it, otherwise omit the field.
        checkpoint = execution.get("checkpoint")
        checkpoint_status = checkpoint.get("status") if isinstance(checkpoint, dict) else None
        if isinstance(checkpoint_status, str) and checkpoint_status:
            entry["execution_status"] = checkpoint_status
    return entry


def _digest_payload(store, principal, project_id, timer_id, limit):
    rows = store.db.execute(
        "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0 "
        "ORDER BY seq DESC LIMIT ?", (FIRE_KIND, project_id, FIRE_SCAN_LIMIT + 1)).fetchall()
    scan_truncated = len(rows) > FIRE_SCAN_LIMIT
    all_fires = []
    for row in rows[:FIRE_SCAN_LIMIT]:
        if not store.visible(row, principal):
            continue
        try:
            body = json.loads(row["body"])
        except (TypeError, ValueError):
            continue
        if isinstance(body, dict):
            all_fires.append(body)
    matching = [fire for fire in all_fires if fire.get("timer_id") == timer_id]
    matching.sort(key=_fire_sort_key, reverse=True)
    truncated = bool(scan_truncated or len(matching) > limit)
    entries = []
    for fire in matching[:limit]:
        task_ids = list(fire.get("task_ids") or [])
        if len(task_ids) > MAX_DIGEST_TASKS:
            truncated = True
        entries.append({
            "fire_id": fire.get("id"),
            "fired_at": fire.get("fired_at"),
            "trigger": fire.get("trigger"),
            "status": fire.get("status"),
            "tasks": [_digest_task(store, principal, task_id)
                      for task_id in task_ids[:MAX_DIGEST_TASKS]],
        })
    return {"timer_id": timer_id, "fires": entries, "truncated": truncated}


def create_timer(service, principal, project_id, body, owner_agent_id=None,
                 webhook_policy=None):
    store = service.store
    service.project_access(principal, project_id)
    _validate_targets(store, principal, project_id, body.target_mode, body.agent_ids)
    if body.webhook_url is not None:
        check_webhook_url(body.webhook_url, webhook_policy)
    count = store.db.execute(
        "SELECT count(*) FROM resources WHERE kind=? AND project=? AND deleted=0",
        (TIMER_KIND, project_id)).fetchone()[0]
    if count >= MAX_TIMERS:
        raise Problem("timer_limit", 422)
    at = _now()
    anchor = body.anchor_at or _epoch_iso(at)
    extra = {}
    if body.cron is not None:
        if body.interval_minutes != DEFAULT_INTERVAL_MINUTES:
            raise Problem("invalid_request", 422)
        timezone_name = body.timezone if body.timezone is not None else DEFAULT_TIMEZONE
        try:
            cron.validate_cron(body.cron)
            next_fire = _epoch_iso(cron.next_fire(body.cron, timezone_name, at))
        except (ValueError, OSError, OverflowError) as exc:
            raise Problem("invalid_request", 422) from exc
        extra["cron"] = body.cron
        extra["timezone"] = timezone_name
        extra["schedule_kind"] = "cron"
    else:
        if body.timezone is not None:
            raise Problem("invalid_request", 422)
        next_fire = next_fire_iso(anchor, body.interval_minutes, at)
    if body.conditions is not None:
        extra["conditions"] = body.conditions.model_dump()
    if body.webhook_url is not None:
        extra["webhook_url"] = body.webhook_url
    saved = service.create(principal, TIMER_KIND, {
        "id": uid("timer"),
        "project_id": project_id,
        "title": body.title,
        "instructions": body.instructions,
        "interval_minutes": body.interval_minutes,
        "anchor_at": anchor,
        "target_mode": body.target_mode,
        "agent_ids": list(body.agent_ids),
        "enabled": body.enabled,
        "next_fire_at": next_fire,
        "last_fire": None,
        "last_fired_at": None,
        "owner_principal_id": principal["id"],
        "owner_agent_id": owner_agent_id,
        **extra,
    })
    agents_by_id = _agent_lookup(_live_agents(store, principal, project_id))
    return {**_timer_view(saved, principal, agents_by_id), "id": saved["id"]}


def fire_timer(service, principal, timer_row, *, trigger, scheduled_for=None, now_epoch=None):
    from .scheduling import scheduling_defaults

    store = service.store
    timer = json.loads(timer_row["body"])
    project_id = timer_row["project"]
    at = _now() if now_epoch is None else float(now_epoch)
    fired_at = _epoch_iso(at)
    fire_id = uid(FIRE_KIND)
    live_agents = _live_agents(store, principal, project_id)
    agents_by_id = _agent_lookup(live_agents)
    targets, skipped_agents = resolve_targets(timer, live_agents)
    if (timer.get("conditions") or {}).get("skip_if_agent_busy"):
        busy = _busy_agents(store, principal, project_id)
        if busy:
            remaining = []
            for agent in targets:
                if agent["id"] in busy:
                    skipped_agents.append({"agent_id": agent["id"], "reason": "busy"})
                else:
                    remaining.append(agent)
            targets = remaining

    tasks = []
    target_meta = []
    for agent in targets:
        task_id = uid("task")
        saved = service.create(principal, "task", {
            "id": task_id,
            "project_id": project_id,
            "title": timer["title"][:512],
            "description": timer["instructions"],
            "scope_ids": [],
            "required_capabilities": [],
            "status": "queued",
            "scheduling": {**scheduling_defaults(), "assigned_agent_id": agent["id"]},
            "timer": {
                "timer_id": timer["id"],
                "fire_id": fire_id,
                "agent_id": agent["id"],
                "scheduled_for": scheduled_for,
                "fired_at": fired_at,
            },
        })
        tasks.append(saved)
        target_meta.append({
            "task_id": saved["id"],
            "agent_id": agent["id"],
            "agent_name": agent.get("display_name") or agent["id"],
        })

    status = "fired" if targets else "skipped"
    reason = None if targets else "no_agents"
    fire_body = {
        "id": fire_id,
        "timer_id": timer["id"],
        "project_id": project_id,
        "trigger": trigger,
        "scheduled_for": scheduled_for,
        "fired_at": fired_at,
        "status": status,
        "reason": reason,
        "task_ids": [task["id"] for task in tasks],
        "targets": target_meta,
        "skipped_agents": skipped_agents,
        "instructions_sha256": digest(timer["instructions"]),
    }
    saved_fire = service.create(principal, FIRE_KIND, fire_body)

    last_fire = {
        "id": fire_id,
        "fired_at": fired_at,
        "trigger": trigger,
        "status": status,
        "reason": reason,
        "task_count": len(tasks),
    }
    updated = dict(timer)
    updated["last_fire"] = last_fire
    updated["last_fired_at"] = fired_at
    if trigger == "schedule":
        updated["next_fire_at"] = next_timer_fire_iso(timer, at)
    saved_timer = store.save(TIMER_KIND, project_id, timer_row["owner"],
                             _clean_timer_body(updated), expected=timer_row["revision"])
    response = {
        "id": fire_id,
        "timer_id": timer["id"],
        "timer": _timer_view(saved_timer, principal, agents_by_id, timer_row["owner"]),
        "fire": _fire_view(saved_fire),
        "tasks": tasks,
    }
    if timer.get("webhook_url"):
        response["webhook"] = {
            "url": timer["webhook_url"],
            "payload": {
                "timer_id": timer["id"],
                "fire_id": fire_id,
                "status": status,
                "task_count": len(tasks),
                "fired_at": fired_at,
            },
            "fire_id": fire_id,
        }
    return response


AUTOMATION_INTERVAL_SECONDS = 1.0
AUTOMATION_TICK_LIMIT = 50


class TimerAutomation:
    """Background tick that fires due timers exactly once per slot.

    ``tick(now_epoch=None, limit=None)`` is deterministic and returns a report
    ``{scanned, fired: [{timer_id, fire_id, task_count}], skipped: [{timer_id, reason}],
    errors: [{timer_id, code}], truncated}``. ``scheduled_tick()`` throttles itself with
    ``time.monotonic()`` for the worker loop. Every fire runs under the owning principal
    loaded fresh from ``principals``; if that principal (or its agent row) is gone the
    timer is skipped with reason ``owner_unavailable`` and advanced without creating tasks.
    """

    def __init__(self, service, interval_seconds=AUTOMATION_INTERVAL_SECONDS,
                 limit=AUTOMATION_TICK_LIMIT):
        if (isinstance(interval_seconds, bool)
                or not isinstance(interval_seconds, (int, float))
                or not math.isfinite(interval_seconds) or interval_seconds <= 0):
            raise ValueError("interval_seconds must be a positive finite number")
        if isinstance(limit, bool) or not isinstance(limit, int) or limit < 1:
            raise ValueError("limit must be a positive integer")
        self.service = service
        self.store = service.store
        self.interval_seconds = float(interval_seconds)
        self.limit = limit
        self.webhook_runtime = WebhookRuntime(WebhookPolicy())
        self._next_tick = 0.0
        self.last_report = None

    def scheduled_tick(self):
        moment = time.monotonic()
        if moment < self._next_tick:
            return None
        self._next_tick = moment + self.interval_seconds
        return self.tick()

    def tick(self, now_epoch=None, limit=None):
        at = _now() if now_epoch is None else float(now_epoch)
        bound = self.limit if limit is None else int(limit)
        with self.store.lock:
            rows = self.store.db.execute(
                "SELECT * FROM resources WHERE kind=? AND deleted=0 ORDER BY seq LIMIT ?",
                (TIMER_KIND, SCAN_LIMIT + 1)).fetchall()
        report = {"scanned": 0, "fired": [], "skipped": [], "errors": [],
                  "truncated": len(rows) > SCAN_LIMIT}
        for row in rows[:SCAN_LIMIT]:
            report["scanned"] += 1
            try:
                body = json.loads(row["body"])
            except (TypeError, ValueError):
                continue
            if not isinstance(body, dict) or not body.get("id"):
                continue
            if not body.get("enabled") or not body.get("next_fire_at"):
                continue
            try:
                due = _iso_epoch(body["next_fire_at"])
            except (ValueError, OSError, OverflowError):
                continue
            if due > at:
                continue
            if len(report["fired"]) + len(report["skipped"]) >= bound:
                report["truncated"] = True
                break
            with self.store.lock:
                owner_row = self.store.db.execute(
                    "SELECT * FROM principals WHERE id=? AND project=?",
                    (body.get("owner_principal_id"), row["project"])).fetchone()
                if owner_row is None:
                    self._skip_owner_missing(row, body, at, report)
                    continue
                principal = dict(owner_row)
                if principal.get("role") == "agent" and self.store.db.execute(
                        "SELECT 1 FROM resources WHERE id=? AND kind='agent' AND deleted=0",
                        (principal.get("agent"),)).fetchone() is None:
                    self._skip_owner_missing(row, body, at, report)
                    continue
                try:
                    result = self.service.mutate(
                        principal, "timer-fire:" + body["id"], str(int(due)),
                        {"timer_id": body["id"], "scheduled_for": body["next_fire_at"]},
                        lambda principal=principal, row=row, body=body: fire_timer(
                            self.service, principal, row, trigger="schedule",
                            scheduled_for=body["next_fire_at"], now_epoch=at))
                except Problem as error:
                    report["errors"].append({"timer_id": body["id"], "code": error.code})
                    continue
                except Exception as error:
                    report["errors"].append({"timer_id": body["id"], "code": type(error).__name__})
                    continue
            if result.get("webhook"):
                webhook_result = _deliver_webhook(self.store, result["webhook"],
                                                  self.webhook_runtime)
                if webhook_result is not None and isinstance(result.get("fire"), dict):
                    result["fire"] = {**result["fire"], "webhook_result": webhook_result}
            report["fired"].append({"timer_id": body["id"], "fire_id": result["id"],
                                    "task_count": len(result["tasks"])})
        self.last_report = report
        return report

    def _skip_owner_missing(self, row, body, at, report):
        fired_at = _epoch_iso(at)
        try:
            updated = dict(body)
            updated["next_fire_at"] = next_timer_fire_iso(body, at)
            updated["last_fired_at"] = fired_at
            updated["last_fire"] = {
                "id": None, "fired_at": fired_at, "trigger": "schedule",
                "status": "skipped", "reason": "owner_unavailable", "task_count": 0}
            self.store.save(TIMER_KIND, row["project"], row["owner"],
                            _clean_timer_body(updated), expected=row["revision"])
        except Problem as error:
            report["errors"].append({"timer_id": body.get("id"), "code": error.code})
            return
        except Exception as error:
            report["errors"].append({"timer_id": body.get("id"), "code": type(error).__name__})
            return
        report["skipped"].append({"timer_id": body["id"], "reason": "owner_unavailable"})


def install(app, service, principal, command, envelope, webhook_policy=None, **options):
    """Register the timer routes and mark the capability available."""
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    store = service.store
    runtime = load_webhook_runtime(webhook_policy)
    automation = TimerAutomation(service)
    automation.webhook_runtime = runtime
    app.state.timers = automation

    @app.get("/v1/projects/{project_id}/timers")
    async def timers_list(request: Request, project_id: str,
                           limit: int = Query(DEFAULT_LIMIT, ge=1, le=MAX_LIMIT),
                           fire_limit: int = Query(DEFAULT_FIRE_LIMIT, ge=1, le=MAX_FIRE_LIMIT),
                           snapshot_cursor: str | None = Query(None, pattern="^[0-9a-f]{64}$"),
                           p=Depends(principal)):
        """Read timers, recent fires, agents and presets; read-only."""
        with store.lock:
            p = app.state.authenticate_request(request)
            service.project_access(p, project_id)
            cursor = app.state.checked_snapshot(p, project_id, snapshot_cursor)
            return envelope(_timers_payload(store, p, project_id, limit=limit,
                                            fire_limit=fire_limit, snapshot_cursor=cursor))

    @app.post("/v1/projects/{project_id}/timers")
    async def timer_create_operator(project_id: str, body: TimerCreate,
                                    p=Depends(principal),
                                    idempotency_key: str | None = Header(None)):
        """Operator creates a timer; idempotent by Idempotency-Key."""
        def create():
            service.project_access(p, project_id)
            _require_operator(p)
            return create_timer(service, p, project_id, body,
                                webhook_policy=runtime.policy)
        return command(p, "timers:" + project_id, idempotency_key, body, create)

    @app.post("/v1/agents/{agent_id}/timers")
    async def timer_create_agent(agent_id: str, body: TimerCreate,
                                 p=Depends(principal),
                                 idempotency_key: str | None = Header(None)):
        """The represented agent creates its own timer; idempotent by Idempotency-Key."""
        def create():
            service.represent(p, agent_id)
            agent = store.get(agent_id, p, "agent")
            project_id = agent["project_id"]
            service.project_access(p, project_id)
            return create_timer(service, p, project_id, body, owner_agent_id=agent_id,
                                webhook_policy=runtime.policy)
        return command(p, "timers:" + agent_id, idempotency_key, body, create)

    @app.patch("/v1/timers/{timer_id}")
    async def timer_update(timer_id: str, body: TimerUpdate, p=Depends(principal),
                           idempotency_key: str | None = Header(None)):
        """Edit a timer with expected_revision; idempotent by Idempotency-Key."""
        def update():
            row = store.raw(timer_id, TIMER_KIND)
            project_id = row["project"]
            service.project_access(p, project_id)
            timer = json.loads(row["body"])
            _require_manager(p, timer)
            if row["revision"] != body.expected_revision:
                raise Problem("revision_conflict", 412)
            fields = body.model_fields_set
            updated = dict(timer)
            for name in ("title", "instructions", "interval_minutes", "anchor_at",
                         "target_mode", "enabled"):
                if name not in fields:
                    continue
                value = getattr(body, name)
                if value is None:
                    raise Problem("invalid_request", 422)
                updated[name] = value
            if "agent_ids" in fields:
                if body.agent_ids is None:
                    raise Problem("invalid_request", 422)
                updated["agent_ids"] = list(body.agent_ids)
            if "target_mode" in fields and updated["target_mode"] == "all":
                if "agent_ids" in fields and body.agent_ids:
                    raise Problem("invalid_request", 422)
                updated["agent_ids"] = []
            elif "agent_ids" in fields and updated["target_mode"] == "all" and body.agent_ids:
                raise Problem("invalid_request", 422)
            if updated["target_mode"] == "agents":
                if not updated.get("agent_ids"):
                    raise Problem("invalid_request", 422)
                if "agent_ids" in fields:
                    _validate_targets(store, p, project_id, "agents", updated["agent_ids"])
            if "cron" in fields:
                if body.cron is None:
                    raise Problem("invalid_request", 422)
                if body.cron == "":
                    updated.pop("cron", None)
                    updated.pop("timezone", None)
                    updated.pop("schedule_kind", None)
                else:
                    try:
                        cron.validate_cron(body.cron)
                    except ValueError as exc:
                        raise Problem("invalid_request", 422) from exc
                    updated["cron"] = body.cron
                    updated["schedule_kind"] = "cron"
            if "timezone" in fields:
                if body.timezone is None:
                    raise Problem("invalid_request", 422)
                if not updated.get("cron"):
                    raise Problem("invalid_request", 422)
                try:
                    cron.validate_timezone(body.timezone)
                except ValueError as exc:
                    raise Problem("invalid_request", 422) from exc
                updated["timezone"] = body.timezone
            if "conditions" in fields:
                if body.conditions is None:
                    raise Problem("invalid_request", 422)
                existing = updated.get("conditions")
                existing = existing if isinstance(existing, dict) else {}
                updated["conditions"] = {**existing, **body.conditions.model_dump()}
            if "webhook_url" in fields:
                if body.webhook_url is None:
                    raise Problem("invalid_request", 422)
                check_webhook_url(body.webhook_url, runtime.policy)
                updated["webhook_url"] = body.webhook_url
            if updated.get("cron"):
                if updated.get("interval_minutes", DEFAULT_INTERVAL_MINUTES) != DEFAULT_INTERVAL_MINUTES:
                    raise Problem("invalid_request", 422)
                if not updated.get("timezone"):
                    updated["timezone"] = DEFAULT_TIMEZONE
            schedule_changed = (
                "cron" in fields
                or ("timezone" in fields and bool(updated.get("cron")))
                or ("interval_minutes" in fields
                    and updated["interval_minutes"] != timer.get("interval_minutes"))
                or ("anchor_at" in fields and updated["anchor_at"] != timer.get("anchor_at"))
                or ("enabled" in fields and bool(updated["enabled"])
                    and not bool(timer.get("enabled", True)))
            )
            if schedule_changed:
                updated["next_fire_at"] = next_timer_fire_iso(updated, _now())
            saved = store.save(TIMER_KIND, project_id, row["owner"], _clean_timer_body(updated),
                               expected=body.expected_revision)
            agents_by_id = _agent_lookup(_live_agents(store, p, project_id))
            return {**_timer_view(saved, p, agents_by_id, row["owner"]), "id": saved["id"]}
        return command(p, "timer-update:" + timer_id, idempotency_key, body, update)

    @app.post("/v1/timers/{timer_id}:fire")
    async def timer_fire_now(timer_id: str, body: TimerFireNow, p=Depends(principal),
                             idempotency_key: str | None = Header(None)):
        """Manual fire now; creates assigned tasks, no schedule shift, idempotent."""
        def fire_manual():
            row = store.raw(timer_id, TIMER_KIND)
            service.project_access(p, row["project"])
            timer = json.loads(row["body"])
            _require_manager(p, timer)
            return fire_timer(service, p, row, trigger="manual", scheduled_for=None)
        with store.lock:
            response = command(p, "timer-fire:" + timer_id, idempotency_key, body, fire_manual)
            data = response.get("data") if isinstance(response, dict) else None
            descriptor = data.get("webhook") if isinstance(data, dict) else None
        if isinstance(descriptor, dict) and isinstance(data, dict):
            webhook_result = await asyncio.to_thread(_deliver_webhook, store, descriptor,
                                                     runtime)
            if webhook_result is not None and isinstance(data.get("fire"), dict):
                data["fire"] = {**data["fire"], "webhook_result": webhook_result}
        return response
    timer_fire_now.hivemind_detached_work = True

    @app.get("/v1/projects/{project_id}/timers/{timer_id}/digest")
    async def timer_digest(request: Request, project_id: str, timer_id: str,
                           limit: int = Query(DEFAULT_DIGEST_LIMIT, ge=1, le=MAX_DIGEST_LIMIT),
                           p=Depends(principal)):
        """Read-only digest of recent fires and task statuses for one timer."""
        with store.lock:
            p = app.state.authenticate_request(request)
            service.project_access(p, project_id)
            try:
                timer = store.get(timer_id, p, TIMER_KIND)
            except Problem:
                raise Problem("not_found", 404) from None
            if timer.get("project_id") != project_id:
                raise Problem("not_found", 404)
            return envelope(_digest_payload(store, p, project_id, timer_id, limit))

    @app.delete("/v1/timers/{timer_id}")
    async def timer_delete(request: Request, timer_id: str, body: Revision,
                           p=Depends(principal)):
        """Delete a timer with expected_revision; canonical owner or admin deletion."""
        with store.lock:
            p = app.state.authenticate_request(request)
            row = store.raw(timer_id, TIMER_KIND)
            service.project_access(p, row["project"])
            timer = json.loads(row["body"])
            _require_manager(p, timer)
            with store.transaction():
                store.delete(timer_id, p, body.expected_revision)
        return envelope({"id": timer_id, "deleted": True})

    return {"endpoints": [
        "GET /v1/projects/{project_id}/timers",
        "POST /v1/projects/{project_id}/timers",
        "POST /v1/agents/{agent_id}/timers",
        "PATCH /v1/timers/{timer_id}",
        "POST /v1/timers/{timer_id}:fire",
        "GET /v1/projects/{project_id}/timers/{timer_id}/digest",
        "DELETE /v1/timers/{timer_id}",
    ], "models": [TimerCreate, TimerUpdate, TimerConditions, TimerFireNow]}
