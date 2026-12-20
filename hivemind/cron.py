"""Pure 5-field cron expression parsing and next-slot computation (stdlib only).

Fields: minute hour day-of-month month day-of-week. Supports '*', '*/n', 'a', 'a-b',
'a-b/n' and comma lists. Only ASCII digits are accepted in numeric tokens.
Day-of-week 0-7 with 7 aliasing Sunday 0. No names, seconds, 'L', 'W' or '#'.

All five fields are combined with AND. In particular, when both day-of-month and
day-of-week are restricted (neither matches every value), a local date must match
BOTH fields, unlike Vixie cron's OR behavior for that pair.

Times are evaluated in an IANA zone via zoneinfo. Timezone names are validated
before any zone data is loaded: they must be strict ASCII IANA-like names of at
most 64 characters, and Windows reserved device names are rejected. Windows needs
the optional tzdata package for non-UTC zones, otherwise the zone fails closed.
UTC and Etc/UTC are always available without external zone data.
"""
from __future__ import annotations

import re
from datetime import datetime, timezone as dt_timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

BOUNDS = ((0, 59), (0, 23), (1, 31), (1, 12), (0, 6))
MAX_SEARCH_MINUTES = 366 * 24 * 60
MAX_TIMEZONE_LENGTH = 64
_TIMEZONE_PATTERN = re.compile(r"^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$")
_RESERVED_WINDOWS_NAMES = frozenset(
    {"CON", "PRN", "AUX", "NUL",
     *(f"COM{index}" for index in range(1, 10)),
     *(f"LPT{index}" for index in range(1, 10))}
)
_DIGITS = "0123456789"


def _ascii_digits(value):
    return bool(value) and all(char in _DIGITS for char in value)


def _field(expr, low, high):
    values = set()
    for part in expr.split(","):
        if not part:
            raise ValueError("empty cron field part")
        step = 1
        if "/" in part:
            base, _, raw_step = part.partition("/")
            if not _ascii_digits(raw_step) or int(raw_step) < 1:
                raise ValueError("invalid cron step")
            step = int(raw_step)
        else:
            base = part
        if base == "*":
            start, end = low, high
        elif "-" in base:
            raw_start, _, raw_end = base.partition("-")
            if not _ascii_digits(raw_start) or not _ascii_digits(raw_end):
                raise ValueError("invalid cron range")
            start, end = int(raw_start), int(raw_end)
        elif _ascii_digits(base):
            value = int(base)
            start, end = (value, high) if step > 1 else (value, value)
        else:
            raise ValueError("invalid cron field")
        if start < low or end > high or start > end:
            raise ValueError("cron field out of range")
        values.update(range(start, end + 1, step))
    return values


def _fields(expr):
    if not isinstance(expr, str) or len(expr) > 128:
        raise ValueError("invalid cron expression")
    parts = expr.split()
    if len(parts) != 5:
        raise ValueError("cron expression requires 5 fields")
    minute = _field(parts[0], 0, 59)
    hour = _field(parts[1], 0, 23)
    dom = _field(parts[2], 1, 31)
    month = _field(parts[3], 1, 12)
    dow = {0 if value == 7 else value for value in _field(parts[4], 0, 7)}
    return minute, hour, dom, month, dow


def validate_cron(expr):
    if not isinstance(expr, str) or len(expr) > 128:
        raise ValueError("invalid cron expression")
    _fields(expr)
    return True


def validate_timezone(timezone_name):
    """Raise ValueError('unknown_timezone') for any invalid or unavailable zone."""
    _zone(timezone_name)
    return True


def _zone(timezone_name):
    if not isinstance(timezone_name, str):
        raise ValueError("unknown_timezone")
    if not timezone_name or len(timezone_name) > MAX_TIMEZONE_LENGTH:
        raise ValueError("unknown_timezone")
    if timezone_name != timezone_name.strip():
        raise ValueError("unknown_timezone")
    if not _TIMEZONE_PATTERN.fullmatch(timezone_name):
        raise ValueError("unknown_timezone")
    if any(part.upper() in _RESERVED_WINDOWS_NAMES for part in timezone_name.split("/")):
        raise ValueError("unknown_timezone")
    if timezone_name in ("UTC", "Etc/UTC"):
        return dt_timezone.utc
    try:
        return ZoneInfo(timezone_name)
    except (ZoneInfoNotFoundError, ValueError, OSError, PermissionError, KeyError, TypeError):
        raise ValueError("unknown_timezone") from None


def next_fire(expr, timezone_name, after_epoch):
    minute, hour, dom, month, dow = _fields(expr)
    zone = _zone(timezone_name)
    candidate = (int(after_epoch) // 60 + 1) * 60
    limit = candidate + MAX_SEARCH_MINUTES * 60
    while candidate <= limit:
        local = datetime.fromtimestamp(candidate, dt_timezone.utc).astimezone(zone)
        if (local.minute in minute and local.hour in hour and local.month in month
                and local.day in dom and ((local.weekday() + 1) % 7) in dow):
            return candidate
        candidate += 60
    raise ValueError("no next fire within 366 days")
