"""Administrator-only workspace deletion (``DELETE /v1/projects/{project_id}``).

Deleting a workspace removes the project row and every canonical and derived row
that belongs to it in one ``Store.transaction``, then purges the project-keyed
rows of the sidecar SQLite stores and the optional telemetry queue. The route is
administrator-only and deliberately two-step:

* ``confirm`` must be ``true`` (else 400 ``project_delete_confirmation_required``).
* ``expected_title``, when supplied, must equal the current project title (else
  409 ``project_title_mismatch``), so a client cannot delete the wrong workspace
  after the project list changed underneath it.
* The last remaining workspace is refused with 409
  ``last_project_requires_reinit``: a data directory always keeps at least one
  workspace; reset by re-initializing the data directory instead.

Canonical cascade (each step checks that the table and referenced columns exist,
so an older or partial schema is skipped with a zero count; a real SQL error is
never swallowed: it propagates out of ``Store.transaction`` so the whole
transaction rolls back, and the route translates it into 500
``project_delete_failed``):

* resources of the project and their ``versions``; ``relationships``
  (``relations``) and ``run_task_access``; ``lexical`` rows; ``events``;
  ``jobs``; ``agent_state_history``; chat attachment bytes
  (``image_data``/``file_data``/``media_data``); ``conversation_reads``;
  ``memory_extractions``, ``memory_mirrors`` (by project or memory resource),
  ``memory_provider_imports`` (by memory resource) and the memory
  pipeline/lifecycle/bridge tables keyed by project, memory/agent resource id, or
  project principal.
* principals of the project and their ``sessions``, ``commands``,
  ``board_reads``, ``credential_records`` and ``credential_operations``;
  ``nexus_restrictions`` for the project and its agents.
* derived vector rows: the project's ``vector_chunks`` rows and the matching
  ``vectors`` rowids (deleted per ``chunk_id`` exactly like
  ``hivemind.indexes`` does, because ``vectors`` is a sqlite-vec ``vec0``
  virtual table).
* the SQL projection shadow tables (``projection_shadow_resources``,
  ``_versions``, ``_relations``, ``_run_task_access``, ``_lexical``,
  ``_projects``) of the project. The append-only ``projection_events`` journal is
  never rewritten: SQLite triggers on the canonical tables keep recording every
  delete; journal rows for the deleted project are retained.
* one ``audit`` row is appended (``operation='delete_project'``, principal =
  calling admin, resource = project id); historical audit rows are retained.
* finally the ``projects`` row itself; the cascade requires exactly one deleted
  ``projects`` row, otherwise it raises (rolling the transaction back).

Sidecar stores (separate SQLite files in the data directory, purged after the
canonical transaction commits, each in its own transaction; a missing file is
skipped, and a failure is logged and reported in ``sidecar_errors``):

* ``activity-stream.sqlite``: ``activity_events``, ``scope_cursors``,
  ``project_log``, ``catchup_watermarks``, ``resource_scopes`` (all keyed by
  ``project_id``).
* ``message-push.sqlite``: ``push_events``, ``agent_cursors``,
  ``catchup_watermarks`` (all keyed by ``project_id``).

Telemetry: when the process telemetry queue is enabled its local
``telemetry.sqlite`` ``spans`` rows for the project are deleted under the
telemetry lock (``wiped["telemetry_spans"]``). Spans already exported to an
external collector are retained.

Graph: the LadybugDB projection (``hivemind.indexes.Indexes.graph``) stores each
projected resource as an ``Entity`` node carrying its ``project`` property. When
the graph connection is available the cascade issues one parameterized
project-scoped ``MATCH (n:Entity {project: $project}) DETACH DELETE n`` under
``indexes.lock`` after the canonical transaction commits ("graph": "purged").
With no graph connection the result is ``"none"``. A purge failure is logged with
the project id and reported as ``"failed: <ExceptionType>"``: the canonical rows
are already gone and graph reads recheck canonical state, so a failed graph purge
never resurrects readable workspace data.

The response reports per-table counts so the operator sees exactly what the
cascade wiped: ``{"deleted": True, "project_id": ..., "title": ...,
"wiped": {...}, "graph": "purged" | "none" | "failed: <type>",
"caller_removed": bool, "sidecar_errors": [...]}``. ``caller_removed`` is true
when the acting principal belonged to the deleted project, so a UI can ask for
sign-in again instead of waiting for a 401. Retained on purpose: historical
``audit`` rows, the append-only ``projection_events`` journal rows, and
telemetry already exported to an external collector.
"""
from __future__ import annotations

import logging
import sqlite3
from pathlib import Path

from fastapi import Depends, Header

from . import models as m
from .storage import Problem, now as iso_now, uid

logger = logging.getLogger(__name__)

#: Every key reported in ``wiped`` (in this order) for the canonical store;
#: each maps to one table.
WIPED_KEYS = (
    "resources",
    "versions",
    "events",
    "jobs",
    "relations",
    "run_task_access",
    "conversation_reads",
    "memory_extractions",
    "memory_mirrors",
    "memory_provider_imports",
    "lexical",
    "board_reads",
    "commands",
    "credential_records",
    "credential_operations",
    "nexus_restrictions",
    "memory_pipeline_fingerprints",
    "memory_lifecycle_fingerprints",
    "memory_lifecycle_intents",
    "memory_event_bridge_watermarks",
    "memory_event_bridge_intents",
    "memory_event_bridge_decisions",
    "vector_chunks",
    "vectors",
    "projection_shadow_resources",
    "projection_shadow_versions",
    "projection_shadow_relations",
    "projection_shadow_run_task_access",
    "projection_shadow_lexical",
    "projection_shadow_projects",
    "sessions",
    "principals",
    "agent_state_history",
    "image_data",
    "file_data",
    "media_data",
    "projects",
)

#: Sidecar SQLite files (relative to the data directory) and the project-keyed
#: tables purged from each: ``(wiped key, table name)``. Every table is keyed
#: by its ``project_id`` column.
SIDECARS = (
    ("activity-stream.sqlite", (
        ("activity_stream_events", "activity_events"),
        ("activity_stream_cursors", "scope_cursors"),
        ("activity_stream_log", "project_log"),
        ("activity_stream_watermarks", "catchup_watermarks"),
        ("activity_stream_scopes", "resource_scopes"),
    )),
    ("message-push.sqlite", (
        ("message_push_events", "push_events"),
        ("message_push_cursors", "agent_cursors"),
        ("message_push_watermarks", "catchup_watermarks"),
    )),
)


class ProjectDelete(m.Model):
    """Confirmation body for deleting one workspace."""

    confirm: bool = False
    expected_title: str | None = None


def _table_exists(db, table: str) -> bool:
    try:
        return db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone() is not None
    except sqlite3.Error:
        return False


def _table_columns(db, table: str) -> set[str]:
    try:
        return {row[1] for row in db.execute(f'PRAGMA table_info("{table}")')}
    except sqlite3.Error:
        return set()


def _delete(db, wiped, key, table, where, args=(), columns=()):
    """Delete matching rows from ``table`` and record the count under ``key``.

    Table and column existence are preconditions only: a missing table or a
    schema that lacks one of the referenced columns is skipped with a zero
    count. Any ``sqlite3.Error`` from the ``DELETE`` itself propagates so the
    caller's transaction rolls back instead of committing a partial wipe.
    """
    wiped[key] = 0
    if not _table_exists(db, table):
        return 0
    if columns:
        present = _table_columns(db, table)
        if not set(columns).issubset(present):
            return 0
    cursor = db.execute(f'DELETE FROM "{table}" WHERE {where}', args)
    count = cursor.rowcount
    wiped[key] = count if isinstance(count, int) and count > 0 else 0
    return wiped[key]


def _delete_vectors(db, wiped, project_id):
    """Remove the project's chunk rows and their sqlite-vec ``vectors`` rows."""
    wiped["vector_chunks"] = 0
    wiped["vectors"] = 0
    if not _table_exists(db, "vector_chunks"):
        return
    chunk_columns = _table_columns(db, "vector_chunks")
    if "project" not in chunk_columns or "id" not in chunk_columns:
        return
    if _table_exists(db, "vectors") and "chunk_id" in _table_columns(db, "vectors"):
        chunk_ids = [row[0] for row in db.execute(
            "SELECT id FROM vector_chunks WHERE project=?", (project_id,)).fetchall()]
        for chunk_id in chunk_ids:
            existing = db.execute(
                "SELECT 1 FROM vectors WHERE chunk_id=?", (chunk_id,)).fetchone()
            if existing is None:
                continue
            db.execute("DELETE FROM vectors WHERE chunk_id=?", (chunk_id,))
            wiped["vectors"] += 1
    cursor = db.execute("DELETE FROM vector_chunks WHERE project=?", (project_id,))
    wiped["vector_chunks"] = cursor.rowcount if cursor.rowcount and cursor.rowcount > 0 else 0


def _audit(db, principal, project_id, operation="delete_project"):
    if not _table_exists(db, "audit"):
        return
    if not {"id", "principal", "operation", "resource", "time"}.issubset(_table_columns(db, "audit")):
        return
    db.execute("INSERT INTO audit(id,principal,operation,resource,time) VALUES(?,?,?,?,?)",
               (uid("aud"), principal["id"], operation, project_id, iso_now()))


def cascade(db, principal, project_id):
    """Delete every row of one workspace inside the caller's transaction.

    Returns the ``wiped`` mapping of per-table integer counts. The ``projects``
    row is deleted last so foreign keys stay satisfied while children go away.
    Any SQL error propagates (rolling back the transaction), and the cascade
    raises when the ``projects`` row itself was not removed.
    """
    wiped = {key: 0 for key in WIPED_KEYS}

    def purge(key, table, where, args=(), columns=()):
        return _delete(db, wiped, key, table, where, args, columns)

    p = project_id
    purge("memory_extractions", "memory_extractions",
          "memory IN (SELECT id FROM resources WHERE project=?) "
          "OR agent IN (SELECT id FROM resources WHERE project=?)",
          (p, p), ("memory", "agent"))
    purge("memory_mirrors", "memory_mirrors",
          "project=? OR memory IN (SELECT id FROM resources WHERE project=?)",
          (p, p), ("project", "memory"))
    purge("memory_provider_imports", "memory_provider_imports",
          "memory IN (SELECT id FROM resources WHERE project=?)",
          (p,), ("memory",))
    purge("versions", "versions",
          "id IN (SELECT id FROM resources WHERE project=?)", (p,), ("id",))
    purge("conversation_reads", "conversation_reads",
          "project=? OR message IN (SELECT id FROM resources WHERE project=?) "
          "OR principal IN (SELECT id FROM principals WHERE project=?)",
          (p, p, p), ("project", "message", "principal"))
    purge("relations", "relations",
          "project=? OR source IN (SELECT id FROM resources WHERE project=?) "
          "OR target IN (SELECT id FROM resources WHERE project=?)",
          (p, p, p), ("project", "source", "target"))
    purge("run_task_access", "run_task_access",
          "run IN (SELECT id FROM resources WHERE project=?) "
          "OR task IN (SELECT id FROM resources WHERE project=?)",
          (p, p), ("run", "task"))
    purge("lexical", "lexical", "project=?", (p,), ("project",))
    purge("board_reads", "board_reads",
          "project=? OR principal IN (SELECT id FROM principals WHERE project=?) "
          "OR post IN (SELECT id FROM resources WHERE project=?)",
          (p, p, p), ("project", "principal", "post"))
    purge("commands", "commands",
          "principal IN (SELECT id FROM principals WHERE project=?)", (p,), ("principal",))
    purge("credential_records", "credential_records",
          "project=? OR principal IN (SELECT id FROM principals WHERE project=?)",
          (p, p), ("project", "principal"))
    purge("credential_operations", "credential_operations",
          "actor IN (SELECT id FROM principals WHERE project=?) "
          "OR credential IN (SELECT id FROM principals WHERE project=?)",
          (p, p), ("actor", "credential"))
    purge("nexus_restrictions", "nexus_restrictions",
          "project=? OR agent IN (SELECT id FROM resources WHERE project=?)",
          (p, p), ("project", "agent"))
    purge("memory_pipeline_fingerprints", "memory_pipeline_fingerprints",
          "resource IN (SELECT id FROM resources WHERE project=?)", (p,), ("resource",))
    purge("memory_lifecycle_fingerprints", "memory_lifecycle_fingerprints",
          "resource IN (SELECT id FROM resources WHERE project=?)", (p,), ("resource",))
    purge("memory_lifecycle_intents", "memory_lifecycle_intents",
          "principal IN (SELECT id FROM principals WHERE project=?)", (p,), ("principal",))
    purge("memory_event_bridge_watermarks", "memory_event_bridge_watermarks",
          "project=?", (p,), ("project",))
    purge("memory_event_bridge_intents", "memory_event_bridge_intents",
          "project=?", (p,), ("project",))
    purge("memory_event_bridge_decisions", "memory_event_bridge_decisions",
          "project=? OR resource IN (SELECT id FROM resources WHERE project=?)",
          (p, p), ("project", "resource"))
    purge("agent_state_history", "agent_state_history", "project=?", (p,), ("project",))
    purge("image_data", "image_data", "project=?", (p,), ("project",))
    purge("file_data", "file_data", "project=?", (p,), ("project",))
    purge("media_data", "media_data", "project=?", (p,), ("project",))
    purge("projection_shadow_resources", "projection_shadow_resources",
          "project=? OR id IN (SELECT id FROM resources WHERE project=?)",
          (p, p), ("project", "id"))
    purge("projection_shadow_versions", "projection_shadow_versions",
          "id IN (SELECT id FROM resources WHERE project=?)", (p,), ("id",))
    purge("projection_shadow_relations", "projection_shadow_relations",
          "project=?", (p,), ("project",))
    purge("projection_shadow_run_task_access", "projection_shadow_run_task_access",
          "run IN (SELECT id FROM resources WHERE project=?) "
          "OR task IN (SELECT id FROM resources WHERE project=?)",
          (p, p), ("run", "task"))
    purge("projection_shadow_lexical", "projection_shadow_lexical",
          "project=?", (p,), ("project",))
    purge("projection_shadow_projects", "projection_shadow_projects",
          "id=?", (p,), ("id",))
    _delete_vectors(db, wiped, p)
    purge("jobs", "jobs",
          "project=? OR resource IN (SELECT id FROM resources WHERE project=?)",
          (p, p), ("project", "resource"))
    purge("events", "events", "project=?", (p,), ("project",))
    purge("resources", "resources", "project=?", (p,), ("project",))
    purge("sessions", "sessions",
          "principal IN (SELECT id FROM principals WHERE project=?)", (p,), ("principal",))
    purge("principals", "principals", "project=?", (p,), ("project",))
    _audit(db, principal, project_id)
    purge("projects", "projects", "id=?", (p,), ("id",))
    if wiped["projects"] != 1:
        raise RuntimeError("workspace cascade did not delete the projects row")
    return wiped


def _purge_sidecar(path: Path, tables, project_id, wiped) -> str | None:
    """Delete one project's rows from one sidecar SQLite file.

    Returns an error description on failure (after logging a warning) so the
    caller can report it, or ``None`` on success (including a missing table).
    """
    connection = None
    try:
        connection = sqlite3.connect(str(path), timeout=5.0)
        connection.execute("PRAGMA busy_timeout=5000")
        with connection:
            for key, table in tables:
                wiped[key] = 0
                if not _table_exists(connection, table):
                    continue
                if "project_id" not in _table_columns(connection, table):
                    continue
                cursor = connection.execute(
                    f'DELETE FROM "{table}" WHERE project_id=?', (project_id,))
                count = cursor.rowcount
                wiped[key] = count if isinstance(count, int) and count > 0 else 0
    except sqlite3.Error as exc:
        message = f"{path.name}: {exc}"
        logger.warning("workspace delete sidecar purge failed project=%s file=%s: %s",
                       project_id, path.name, exc)
        return message
    finally:
        if connection is not None:
            connection.close()
    return None


def purge_sidecars(directory, project_id, wiped) -> list[str]:
    """Purge project-keyed rows from each existing sidecar store in ``directory``.

    Missing sidecar files are skipped (the feature was never enabled or never
    wrote there); SQL errors are logged and returned as error strings.
    """
    errors = []
    root = Path(directory)
    for filename, tables in SIDECARS:
        path = root / filename
        if not path.exists():
            continue
        failure = _purge_sidecar(path, tables, project_id, wiped)
        if failure is not None:
            errors.append(failure)
    return errors


def purge_telemetry(app, project_id, wiped) -> str | None:
    """Delete queued local telemetry spans for one project, if the queue exists.

    Spans already exported to an external collector cannot be recalled and are
    retained. Returns an error description on failure (after logging a warning)
    or ``None`` when there is no telemetry queue or the purge succeeded.
    """
    telemetry = getattr(app.state, "telemetry", None)
    if telemetry is None:
        return None
    db = getattr(telemetry, "db", None)
    if db is None:
        return None

    def _run():
        if not _table_exists(db, "spans") or "project" not in _table_columns(db, "spans"):
            return None
        cursor = db.execute("DELETE FROM spans WHERE project=?", (project_id,))
        removed = cursor.rowcount if isinstance(cursor.rowcount, int) and cursor.rowcount > 0 else 0
        current = getattr(telemetry, "_queued_count", None)
        if removed and isinstance(current, int):
            telemetry._queued_count = max(0, current - removed)
        return removed

    try:
        lock = getattr(telemetry, "lock", None)
        if lock is not None:
            with lock:
                removed = _run()
        else:
            removed = _run()
    except sqlite3.Error as exc:
        logger.warning("workspace delete telemetry purge failed project=%s: %s", project_id, exc)
        return f"telemetry.sqlite: {exc}"
    if removed is not None:
        wiped["telemetry_spans"] = removed
    return None


def purge_graph(app, project_id):
    """Purge one workspace from the LadybugDB graph projection if it is available.

    Issues one parameterized project-scoped ``MATCH (n:Entity {project: $project})
    DETACH DELETE n`` under ``indexes.lock``. Returns ``"purged"`` after a
    successful delete, ``"none"`` when no graph connection exists, and
    ``"failed: <ExceptionType>"`` when a connection exists but the purge query
    raised (logged with the project id). Graph reads recheck canonical state, so
    a failed purge never resurrects readable workspace data.
    """
    indexes = getattr(app.state, "indexes", None)
    graph = getattr(indexes, "graph", None)
    if graph is None:
        return "none"
    query, params = "MATCH (n:Entity {project: $project}) DETACH DELETE n", {"project": project_id}
    try:
        lock = getattr(indexes, "lock", None)
        if lock is not None:
            with lock:
                graph.execute(query, params)
        else:
            graph.execute(query, params)
        return "purged"
    except Exception as exc:
        logger.warning("workspace delete graph purge failed project=%s: %r", project_id, exc)
        return f"failed: {type(exc).__name__}"


def install(app, service, principal, command, envelope, **options):
    """Register administrator workspace lifecycle routes: create and delete projects."""
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    store = service.store

    @app.post("/v1/projects")
    async def project_create(body: m.ProjectCreate, p=Depends(principal),
                             idempotency_key: str | None = Header(None)):
        if p["role"] != "admin":
            raise Problem("administrator_required", 403)

        def create_workspace():
            existing = store.db.execute(
                "SELECT id FROM projects WHERE lower(title)=lower(?)", (body.title,)).fetchone()
            if existing is not None:
                raise Problem("project_title_exists", 409)
            project_id = uid("project")
            store.db.execute("INSERT INTO projects(id,title) VALUES(?,?)", (project_id, body.title))
            board = store.save("board", project_id, p["id"], {
                "id": uid("board"), "project_id": project_id, "title": "Main board"})
            _audit(store.db, p, project_id, "create_project")
            return {"project_id": project_id, "title": body.title,
                    "board_id": board["id"], "created": True}

        return command(p, "workspace-create", idempotency_key, body, create_workspace)

    @app.delete("/v1/projects/{project_id}")
    async def project_delete(project_id: str, body: ProjectDelete, p=Depends(principal)):
        if p["role"] != "admin":
            raise Problem("administrator_required", 403)
        try:
            with store.transaction():
                row = store.db.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
                if row is None:
                    raise Problem("not_found", 404)
                project = dict(row)
                if body.confirm is not True:
                    raise Problem("project_delete_confirmation_required", 400)
                if body.expected_title is not None and body.expected_title != project["title"]:
                    raise Problem("project_title_mismatch", 409)
                total = store.db.execute("SELECT count(*) FROM projects").fetchone()[0]
                if total <= 1:
                    raise Problem("last_project_requires_reinit", 409)
                actor = store.db.execute(
                    "SELECT project FROM principals WHERE id=?", (p["id"],)).fetchone()
                caller_removed = bool(p.get("project") == project_id
                                      or (actor is not None and actor["project"] == project_id))
                wiped = cascade(store.db, p, project_id)
        except Problem:
            raise
        except (sqlite3.Error, RuntimeError) as exc:
            logger.warning("workspace delete failed project=%s: %r", project_id, exc)
            raise Problem("project_delete_failed", 500) from None
        graph_mode = purge_graph(app, project_id)
        sidecar_errors = purge_sidecars(store.directory, project_id, wiped)
        telemetry_error = purge_telemetry(app, project_id, wiped)
        if telemetry_error is not None:
            sidecar_errors.append(telemetry_error)
        return envelope({"deleted": True, "project_id": project_id, "title": project["title"],
                         "wiped": wiped, "graph": graph_mode, "caller_removed": caller_removed,
                         "sidecar_errors": sidecar_errors})
