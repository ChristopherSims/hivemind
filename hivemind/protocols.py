"""Explicit ``typing.Protocol`` interfaces for subsystems composed onto ``Service``.

Replaces ad-hoc ``getattr`` monkey-patch probing with runtime-checkable,
statically type-checkable contracts so ``Service`` composition can be verified
by ``pyright``/``mypy`` and tested in isolation.
"""
from __future__ import annotations

from typing import Any, Protocol, runtime_checkable


@runtime_checkable
class IndexesProtocol(Protocol):
    def drain(self, limit: int = 10000) -> None: ...
    def search(self, principal: dict[str, Any], request: Any, scan_limit: int | None = None) -> dict[str, Any]: ...
    def search_page(self, principal: dict[str, Any], request: Any, cursor: str | None = None,
                    scan_limit: int | None = None, rank_depth: int | None = None,
                    time_budget_ms: int | None = None) -> dict[str, Any]: ...
    def query_graph(self, principal: dict[str, Any], request: Any) -> dict[str, Any]: ...
    def metrics(self) -> dict[str, Any]: ...
    def close(self) -> None: ...


@runtime_checkable
class TaskBudgetsProtocol(Protocol):
    def close(self) -> None: ...


@runtime_checkable
class StructuredHandoffsProtocol(Protocol):
    pass


@runtime_checkable
class CoordinationGateProtocol(Protocol):
    pass


@runtime_checkable
class ArtifactContractsProtocol(Protocol):
    pass


@runtime_checkable
class CapabilityRoutingProtocol(Protocol):
    pass


@runtime_checkable
class GitCollaborationProtocol(Protocol):
    pass


@runtime_checkable
class SignalHubProtocol(Protocol):
    def close(self) -> None: ...
