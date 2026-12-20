"""Pure 5-field cron expression parsing and next-slot computation (stdlib only).

Fields: minute hour day-of-month month day-of-week. Supports '*', '*/n', 'a', 'a-b',
'a-b/n' and comma lists. Day-of-week 0-7 with 7 aliasing Sunday 0. No names, seconds,
'L', 'W' or '#'. Times are evaluated in an IANA zone via zoneinfo; Windows needs the
optional tzdata package for non-UTC zones, otherwise the zone fails closed. UTC is
always available without external zone data.
"""
from __future__ import annotations

from datetime import datetime, timezone as dt_timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

BOUNDS = ((0, 59), (0, 23), (1, 31), (1, 12), (0, 6))
MAX_SEARCH_MINUTES = 366 * 24 * 60


def _field(expr, low, high):
    values = set()
    for part in expr.split(","):
        if not part:
            raise ValueError("empty cron field part")
        step = 1
        if "/" in part:
            base, _, raw_step = part.partition("/")
            if not raw_step.isdigit() or int(raw_step) < 1:
                raise ValueError("invalid cron step")
            step = int(raw_step)
        else:
            base = part
        if base == "*":
            start, end = low, high
        elif "-" in base:
            raw_start, _, raw_end = base.partition("-")
            if not raw_start.isdigit() or not raw_end.isdigit():
                raise ValueError("invalid cron range")
            start, end = int(raw_start), int(raw_end)
        elif base.isdigit():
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
    """Raise ValueError('unknown_timezone') when the IANA zone cannot be loaded."""
    _zone(timezone_name)
    return True


def _zone(timezone_name):
    name = timezone_name or "UTC"
    if not isinstance(name, str):
        raise ValueError("unknown_timezone")
    if name in ("UTC", "Etc/UTC"):
        return dt_timezone.utc
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, TypeError):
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
