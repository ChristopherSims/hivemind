"""Versioned SQLite schema migration registry for Hivemind canonical storage.

Replaces ad-hoc inline schema checks in ``Store._initialize_schema`` with an
explicit, testable, monotonically versioned migration list synchronized with
both the ``migrations`` table and SQLite's ``PRAGMA user_version``.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Callable

from .storage import Problem

SCHEMA_VERSION = 11


@dataclass(frozen=True)
class Migration:
    version: int
    name: str
    upgrade: Callable[[object], None]


def _m1_base_schema(db) -> None:
    db.executescript("""
    BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY);
    INSERT OR IGNORE INTO migrations VALUES(1);
    CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, title TEXT NOT NULL, seq INTEGER NOT NULL DEFAULT 0,
      epoch INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS principals(id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, role TEXT NOT NULL,
      project TEXT REFERENCES projects(id), agent TEXT, coordinator INTEGER DEFAULT 0,
      capture_authority INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS resources(id TEXT PRIMARY KEY, kind TEXT NOT NULL,
      project TEXT NOT NULL REFERENCES projects(id), owner TEXT NOT NULL, private_agent TEXT,
      revision INTEGER NOT NULL, seq INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS resources_project_kind ON resources(project,kind,deleted);
    CREATE TABLE IF NOT EXISTS versions(id TEXT, revision INTEGER, body TEXT NOT NULL,
      PRIMARY KEY(id, revision));
    CREATE TABLE IF NOT EXISTS events(project TEXT REFERENCES projects(id), id TEXT,
      seq INTEGER, source TEXT, source_seq INTEGER, hash TEXT, body TEXT, result TEXT,
      PRIMARY KEY(project,id), UNIQUE(project,source,source_seq));
    CREATE TABLE IF NOT EXISTS commands(principal TEXT, operation TEXT, key TEXT, hash TEXT, response TEXT,
      PRIMARY KEY(principal,operation,key));
    CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT, seq INTEGER,
      resource TEXT, revision INTEGER, kind TEXT, state TEXT DEFAULT 'pending', attempts INTEGER DEFAULT 0,
      error TEXT, UNIQUE(resource,revision,kind));
    CREATE TABLE IF NOT EXISTS relations(project TEXT, source TEXT, target TEXT, kind TEXT,
      PRIMARY KEY(project,source,target,kind));
    CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, principal TEXT REFERENCES principals(id),
      csrf_hash TEXT, expires REAL);
    CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY, principal TEXT, operation TEXT, resource TEXT, time TEXT);
    CREATE TABLE IF NOT EXISTS run_task_access(run TEXT,task TEXT,PRIMARY KEY(run,task));
    CREATE TABLE IF NOT EXISTS conversation_reads(principal TEXT REFERENCES principals(id),
      project TEXT REFERENCES projects(id), message TEXT REFERENCES resources(id), read_at TEXT NOT NULL,
      PRIMARY KEY(principal,message));
    CREATE TABLE IF NOT EXISTS memory_extractions(fingerprint TEXT PRIMARY KEY,
      memory TEXT REFERENCES resources(id), agent TEXT NOT NULL);
    CREATE VIRTUAL TABLE IF NOT EXISTS lexical USING fts5(id UNINDEXED, project UNINDEXED, text);
    CREATE TABLE IF NOT EXISTS vector_chunks(id INTEGER PRIMARY KEY, resource TEXT, revision INTEGER,
      project TEXT, chunk INTEGER, text TEXT, UNIQUE(resource,revision,chunk));
    CREATE VIRTUAL TABLE IF NOT EXISTS vectors USING vec0(
      chunk_id INTEGER PRIMARY KEY, embedding float[768], project TEXT partition key);
    """)


def _m2_project_case_sensitivity(db) -> None:
    columns = {row["name"] for row in db.execute("PRAGMA table_info(projects)").fetchall()}
    if "path_case_sensitive" not in columns:
        db.execute(
            f"ALTER TABLE projects ADD COLUMN path_case_sensitive INTEGER NOT NULL DEFAULT {int(os.name != 'nt')}")
        db.execute("UPDATE projects SET path_case_sensitive=?", (int(os.name != "nt"),))


def _m3_noop(db) -> None:
    return None


def _m4_noop(db) -> None:
    return None


def _m5_run_task_access_backfill(db) -> None:
    # Retained run observations/events can outlive an assignment. A later
    # move to a public task must not disclose observations from a private one.
    db.execute("""
        INSERT OR IGNORE INTO run_task_access(run,task)
        SELECT v.id,json_extract(v.body,'$.task_id') FROM versions v
        JOIN resources r ON r.id=v.id WHERE r.kind='run'
        AND json_type(v.body,'$.task_id')='text'
    """)


def _m6_projection_rebuild(db) -> None:
    from .projection_rebuild import install
    install(db)


def _m7_chat_image_bytes(db) -> None:
    # Chat images are their own resource kind so an upload can be authorized per
    # parent, but the bytes live beside the row instead of inside a JSON body
    # that every canonical scan would re-read and re-parse.
    db.execute("""
        CREATE TABLE IF NOT EXISTS image_data(id TEXT PRIMARY KEY,
          project TEXT NOT NULL, media_type TEXT NOT NULL, width INTEGER, height INTEGER,
          size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, bytes BLOB NOT NULL)
    """)


def _m8_chat_file_bytes(db) -> None:
    # Non-image attachments get their own byte table so the security boundary
    # stays explicit: every row in ``image_data`` passed image decoding, while
    # ``file_data`` rows are opaque downloads that are never rendered inline.
    db.execute("""
        CREATE TABLE IF NOT EXISTS file_data(id TEXT PRIMARY KEY,
          project TEXT NOT NULL, media_type TEXT NOT NULL, filename TEXT NOT NULL,
          size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, bytes BLOB NOT NULL)
    """)


def _m9_chat_media_bytes(db) -> None:
    # Audio/video are served inline so a player can use them, which is a wider
    # surface than an opaque download. They therefore get their own table and
    # kind: the allow list + container sniff gate every row here, and Range
    # responses are the only place bytes are ever streamed in slices.
    db.execute("""
        CREATE TABLE IF NOT EXISTS media_data(id TEXT PRIMARY KEY,
          project TEXT NOT NULL, media_type TEXT NOT NULL, filename TEXT NOT NULL,
          size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, bytes BLOB NOT NULL)
    """)


def _m10_agent_state_history(db) -> None:
    db.execute("""
        CREATE TABLE IF NOT EXISTS agent_state_history(
          id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, agent TEXT NOT NULL,
          state TEXT NOT NULL, reason TEXT NOT NULL, run_id TEXT, run_status TEXT, presence TEXT,
          task_id TEXT, progress INTEGER, observed_at REAL NOT NULL)
    """)
    db.execute("""
        CREATE INDEX IF NOT EXISTS agent_state_history_agent
        ON agent_state_history(project, agent, observed_at)
    """)
    db.execute("""
        CREATE INDEX IF NOT EXISTS agent_state_history_project
        ON agent_state_history(project, observed_at)
    """)


def _m11_agent_screens(db) -> None:
    # One latest frame per (project, agent): bounded latest-wins telemetry, never a
    # canonical resource revision and never evidence.
    db.execute("""
        CREATE TABLE IF NOT EXISTS agent_screens(project TEXT NOT NULL, agent TEXT NOT NULL,
          run_id TEXT, media_type TEXT NOT NULL, width INTEGER, height INTEGER,
          size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, alt_text TEXT NOT NULL DEFAULT '',
          updated_at REAL NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(project, agent))
    """)


MIGRATIONS: tuple[Migration, ...] = (
    Migration(1, "base_schema", _m1_base_schema),
    Migration(2, "project_case_sensitivity", _m2_project_case_sensitivity),
    Migration(3, "reserved_v3", _m3_noop),
    Migration(4, "reserved_v4", _m4_noop),
    Migration(5, "run_task_access_backfill", _m5_run_task_access_backfill),
    Migration(6, "projection_rebuild_tables", _m6_projection_rebuild),
    Migration(7, "chat_image_bytes", _m7_chat_image_bytes),
    Migration(8, "chat_file_bytes", _m8_chat_file_bytes),
    Migration(9, "chat_media_bytes", _m9_chat_media_bytes),
    Migration(10, "agent_state_history", _m10_agent_state_history),
    Migration(11, "agent_screens", _m11_agent_screens),
)


def apply_migrations(db) -> int:
    """Apply all pending migrations idempotently and return the current schema version."""
    existing = db.execute(
        "SELECT 1 FROM sqlite_master WHERE name='migrations' AND type='table'").fetchone()
    if existing and (db.execute("SELECT max(version) FROM migrations").fetchone()[0] or 0) > SCHEMA_VERSION:
        raise Problem("schema_version_unsupported")
    for migration in MIGRATIONS:
        migration.upgrade(db)
        db.execute("INSERT OR IGNORE INTO migrations VALUES(?)", (migration.version,))
    db.execute(f"PRAGMA user_version={SCHEMA_VERSION}")
    if db.in_transaction:
        db.execute("COMMIT")
    return SCHEMA_VERSION
