"""Zero-dependency Prometheus text-format (0.0.4) operational metrics for Hivemind.

Exposes ``GET /metrics`` (detached from the global request lock) with strictly
content-free operational counters and gauges: HTTP volume/latency, commit
listener failures, index backlog, embedding cache hit rate, stream cursor cache
hit rate, and telemetry queue health.
"""
from __future__ import annotations

import threading
from fastapi.responses import PlainTextResponse


class MetricsRegistry:
    """Thread-safe in-process operational metrics registry."""

    def __init__(self):
        self._lock = threading.Lock()
        self.http_requests_total = 0
        self.http_errors_total = 0
        self.http_duration_seconds_sum = 0.0
        self.stream_cursor_cache_hits = 0
        self.stream_cursor_cache_misses = 0

    def observe_request(self, status_code: int, duration_seconds: float) -> None:
        with self._lock:
            self.http_requests_total += 1
            if status_code >= 500:
                self.http_errors_total += 1
            self.http_duration_seconds_sum += max(0.0, float(duration_seconds))

    def record_cursor_cache(self, hit: bool) -> None:
        with self._lock:
            if hit:
                self.stream_cursor_cache_hits += 1
            else:
                self.stream_cursor_cache_misses += 1

    def snapshot(self, store, indexes, telemetry=None) -> dict:
        """The same numbers the Prometheus text exposes, as structured data.

        Process-global, not project-scoped: HTTP volume, request time, cache
        counters, telemetry queue health, and index-job backlogs are counted for
        the whole node. Callers must label them as such — a project dashboard may
        not present these as project measurements.
        """
        with self._lock:
            snapshot = {
                "http_requests_total": self.http_requests_total,
                "http_errors_total": self.http_errors_total,
                "http_duration_seconds_sum": self.http_duration_seconds_sum,
                "stream_cursor_cache_hits": self.stream_cursor_cache_hits,
                "stream_cursor_cache_misses": self.stream_cursor_cache_misses,
            }
        snapshot["pending_index_jobs"] = self._pending_jobs(store)
        indexes_metrics = indexes.metrics() if hasattr(indexes, "metrics") else {}
        snapshot["embed_cache_hits"] = indexes_metrics.get("embed_cache_hits", 0)
        snapshot["embed_cache_misses"] = indexes_metrics.get("embed_cache_misses", 0)
        snapshot["telemetry_queued_spans"] = getattr(telemetry, "_queued_count", 0) if telemetry else 0
        snapshot["telemetry_dropped_spans_total"] = getattr(telemetry, "dropped", 0) if telemetry else 0
        snapshot["commit_listener_failures_total"] = getattr(
            store, "commit_listener_failures", 0)
        return snapshot

    @staticmethod
    def _pending_jobs(store) -> dict:
        pending = {"embedding": 0, "graph": 0}
        try:
            with store.read_tx() as conn:
                rows = conn.execute(
                    "SELECT kind, COUNT(*) FROM jobs WHERE state!='done' GROUP BY kind"
                ).fetchall()
                for kind, count in rows:
                    if kind in pending:
                        pending[kind] = count
        except Exception:
            # An unreadable queue is reported as unknown by the caller, never as zero.
            return {"embedding": None, "graph": None}
        return pending

    def render(self, store, indexes, telemetry=None) -> str:
        with self._lock:
            reqs = self.http_requests_total
            errs = self.http_errors_total
            dur_sum = self.http_duration_seconds_sum
            cur_hits = self.stream_cursor_cache_hits
            cur_misses = self.stream_cursor_cache_misses

        pending_embedding = 0
        pending_graph = 0
        try:
            with store.read_tx() as conn:
                rows = conn.execute(
                    "SELECT kind, COUNT(*) FROM jobs WHERE state!='done' GROUP BY kind"
                ).fetchall()
                for kind, count in rows:
                    if kind == "embedding":
                        pending_embedding = count
                    elif kind == "graph":
                        pending_graph = count
        except Exception:
            pass

        idx_metrics = indexes.metrics() if hasattr(indexes, "metrics") else {}
        t_queued = getattr(telemetry, "_queued_count", 0) if telemetry else 0
        t_dropped = getattr(telemetry, "dropped", 0) if telemetry else 0
        listener_failures = getattr(store, "commit_listener_failures", 0)

        lines = [
            "# HELP hivemind_http_requests_total Total HTTP requests served.",
            "# TYPE hivemind_http_requests_total counter",
            f"hivemind_http_requests_total {reqs}",
            "# HELP hivemind_http_errors_total Total HTTP 5xx responses.",
            "# TYPE hivemind_http_errors_total counter",
            f"hivemind_http_errors_total {errs}",
            "# HELP hivemind_http_request_duration_seconds_sum Total HTTP request handling time in seconds.",
            "# TYPE hivemind_http_request_duration_seconds_sum counter",
            f"hivemind_http_request_duration_seconds_sum {dur_sum:.6f}",
            "# HELP hivemind_commit_listener_failures_total Failed canonical commit listener callbacks.",
            "# TYPE hivemind_commit_listener_failures_total counter",
            f"hivemind_commit_listener_failures_total {listener_failures}",
            "# HELP hivemind_index_pending_jobs Pending index jobs by kind.",
            "# TYPE hivemind_index_pending_jobs gauge",
            f'hivemind_index_pending_jobs{{kind="embedding"}} {pending_embedding}',
            f'hivemind_index_pending_jobs{{kind="graph"}} {pending_graph}',
            "# HELP hivemind_embed_cache_hits_total Content-hash embedding cache hits.",
            "# TYPE hivemind_embed_cache_hits_total counter",
            f"hivemind_embed_cache_hits_total {idx_metrics.get('embed_cache_hits', 0)}",
            "# HELP hivemind_embed_cache_misses_total Content-hash embedding cache misses.",
            "# TYPE hivemind_embed_cache_misses_total counter",
            f"hivemind_embed_cache_misses_total {idx_metrics.get('embed_cache_misses', 0)}",
            "# HELP hivemind_stream_cursor_cache_hits_total Stream cursor cache hits.",
            "# TYPE hivemind_stream_cursor_cache_hits_total counter",
            f"hivemind_stream_cursor_cache_hits_total {cur_hits}",
            "# HELP hivemind_stream_cursor_cache_misses_total Stream cursor cache misses.",
            "# TYPE hivemind_stream_cursor_cache_misses_total counter",
            f"hivemind_stream_cursor_cache_misses_total {cur_misses}",
            "# HELP hivemind_telemetry_queued_spans Currently queued diagnostic spans.",
            "# TYPE hivemind_telemetry_queued_spans gauge",
            f"hivemind_telemetry_queued_spans {t_queued}",
            "# HELP hivemind_telemetry_dropped_spans_total Dropped diagnostic spans.",
            "# TYPE hivemind_telemetry_dropped_spans_total counter",
            f"hivemind_telemetry_dropped_spans_total {t_dropped}",
            "",
        ]
        return "\n".join(lines)


def install(app, store, indexes):
    registry = MetricsRegistry()
    app.state.metrics = registry

    @app.get("/metrics", include_in_schema=False)
    async def metrics_endpoint():
        telemetry = getattr(app.state, "telemetry", None)
        body = registry.render(store, indexes, telemetry)
        return PlainTextResponse(body, media_type="text/plain; version=0.0.4; charset=utf-8")

    metrics_endpoint.hivemind_detached_work = True
    return registry
