from datetime import datetime
import math
from pathlib import PurePosixPath
from typing import Annotated, ClassVar, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ID = Annotated[str, Field(min_length=1, max_length=128)]
Text = Annotated[str, Field(min_length=1, max_length=65536)]
UTCDateTime = Annotated[str, Field(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$",
                                   json_schema_extra={"format": "date-time"})]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, strict=True)

    # Top-level fields that carry an already-bounded binary payload (base64)
    # instead of prose. They declare their own ``max_length``; the inline-string
    # rule exists to keep canonical JSON small, which their own cap enforces.
    BYTE_LIMIT_EXEMPT: ClassVar[frozenset[str]] = frozenset()

    @model_validator(mode="after")
    def byte_limits(self):
        pending = [value for name, value in self.__dict__.items()
                   if name not in type(self).BYTE_LIMIT_EXEMPT]
        while pending:
            value = pending.pop()
            if isinstance(value, str) and len(value.encode()) > 65536:
                raise ValueError("Inline string exceeds UTF-8 byte limit")
            if isinstance(value, float) and not math.isfinite(value):
                raise ValueError("Nonfinite values are forbidden")
            if isinstance(value, dict):
                pending.extend(value.values())
            if isinstance(value, list):
                pending.extend(value)
        return self


class Ref(Model):
    kind: Literal[
        "agent", "run", "task", "event", "artifact", "board_post", "memory",
        "scope", "work_claim", "conflict", "control", "decision",
    ]
    id: ID
    revision: int | None = Field(default=None, ge=1)


class Segment(Model):
    """One ordered piece of rich content.

    An ``image`` or ``file`` segment references a canonical ``chat_image`` or
    ``chat_file`` row; bytes never travel inside the message body, so every read
    is authorized on its own and listing chat never loads file data. The optional
    ``alt`` travels with the segment because it is authored prose for *this*
    message: the canonical row is fetched as bytes, so nothing else would carry a
    caption to a reader.

    An image may be rendered by a browser; a file never is. That distinction is
    in the canonical kinds, not in this shape, so a segment cannot ask for inline
    rendering of something the server classified as a download.
    """

    kind: Literal["text", "agent_mention", "image", "file", "media"]
    text: Text | None = None
    agent_id: ID | None = None
    image_id: ID | None = None
    file_id: ID | None = None
    media_id: ID | None = None
    alt: Annotated[str, Field(max_length=512)] | None = None

    @model_validator(mode="after")
    def variant(self):
        ids = (self.image_id, self.file_id, self.media_id)
        if self.kind == "text":
            if self.text is None or self.agent_id is not None or any(ids):
                raise ValueError("Text segment requires text only")
            if self.alt is not None:
                raise ValueError("Only attachment segments carry alt text")
        elif self.kind == "agent_mention":
            if self.agent_id is None or self.text is not None or any(ids):
                raise ValueError("Mention segment requires agent_id only")
            if self.alt is not None:
                raise ValueError("Only attachment segments carry alt text")
        elif self.kind in ("image", "file", "media"):
            own = {"image": self.image_id, "file": self.file_id, "media": self.media_id}[self.kind]
            others = [field for field in ids if field is not None and field is not own]
            if own is None or self.text is not None or self.agent_id is not None or others:
                raise ValueError("Attachment segment requires exactly its own id")
        else:
            raise ValueError("Unknown segment kind")
        return self


class Content(Model):
    media_type: Literal["text/plain", "text/markdown", "application/vnd.hivemind.chat+json"]
    text: Text | None = None
    segments: list[Segment] | None = Field(default=None, min_length=1, max_length=128)

    @model_validator(mode="after")
    def variant(self):
        rich = self.media_type == "application/vnd.hivemind.chat+json"
        if rich != (self.segments is not None) or rich == (self.text is not None):
            raise ValueError("Content fields do not match media type")
        size = len((self.text or "".join(
            s.text or s.agent_id or s.image_id or s.file_id or s.media_id or s.alt or ""
            for s in self.segments or [])).encode())
        if size > 65536:
            raise ValueError("Inline content too large")
        if len({s.agent_id for s in self.segments or [] if s.agent_id}) > 10:
            raise ValueError("Too many mention targets")
        return self


class ProjectCreate(Model):
    """Body for creating one workspace (administrator-only)."""

    title: Annotated[str, Field(min_length=1, max_length=120)]

    @field_validator("title")
    @classmethod
    def normalize_title(cls, value):
        title = value.strip()
        if not title:
            raise ValueError("Workspace title cannot be blank")
        return title


class AgentCreate(Model):
    project_id: ID
    display_name: Annotated[str, Field(min_length=1, max_length=120)]
    description: str = Field(default="", max_length=4096)
    runtime: str = Field(default="generic", max_length=128)
    capabilities: list[Annotated[str, Field(min_length=1, max_length=128)]] | None = Field(default=None, max_length=32)
    supported_actions: list[Literal["steer", "pause", "resume", "cancel", "assign_task"]] = []
    scope_permit_enforcement: bool = False
    zone: Annotated[str, Field(min_length=1, max_length=64)] | None = None

    @field_validator("zone")
    @classmethod
    def normalize_zone(cls, value):
        if value is None:
            return None
        value = value.strip()
        return value or None


class AgentUpdate(Model):
    expected_revision: int = Field(ge=1)
    display_name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=4096)
    zone: str | None = Field(default=None, max_length=64)

    @field_validator("zone")
    @classmethod
    def normalize_zone(cls, value):
        if value is None:
            return None
        return value.strip()


class RuntimeBinding(Model):
    runtime: Annotated[str, Field(min_length=1, max_length=128)]
    mode: Literal["interactive", "managed"]
    role: Literal["writer", "observer", "auxiliary"] = "writer"
    adapter_version: Annotated[str, Field(min_length=1, max_length=128)] | None = None
    model: Annotated[str, Field(min_length=1, max_length=128)] | None = None
    capabilities: list[Annotated[str, Field(min_length=1, max_length=128)]] = Field(
        default_factory=list, max_length=32)

    @field_validator("capabilities")
    @classmethod
    def unique_capabilities(cls, value):
        if len(value) != len(set(value)):
            raise ValueError("Capabilities must not contain duplicates")
        return value


class RunCreate(Model):
    project_id: ID
    agent_id: ID
    workspace_id: ID | None = None
    task_id: ID | None = None
    purpose: Literal["task_worker", "observer", "auxiliary"] | None = None
    runtime: Literal["factory", "oh_my_pi", "a2a", "acp", "noca"] | None = None
    runtime_binding: RuntimeBinding | None = None


class RunRelease(Model):
    expected_control_revision: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=4096)


class Heartbeat(Model):
    capture_health: dict = Field(default_factory=lambda: {"state": "healthy"})


def safe_path(value: str) -> str:
    path = value.replace("\\", "/")
    if not path or "\x00" in path or ":" in path or path.startswith("/") or ".." in path.split("/"):
        raise ValueError("Path must be workspace-relative without traversal")
    return str(PurePosixPath(path))


class Source(Model):
    source_id: ID
    kind: Literal["runtime_hook", "tool_wrapper", "filesystem", "sdk"]
    sequence: int = Field(ge=0)
    attribution: Literal["confirmed", "reported", "unattributed"] = "reported"


class Event(Model):
    protocol: Literal["hivemind"] = "hivemind"
    protocol_version: Literal["0.1.0"] = "0.1.0"
    event_id: ID
    type: Literal[
        "hivemind.context.agent.status_reported", "hivemind.context.tool.started",
        "hivemind.context.tool.progressed", "hivemind.context.tool.completed",
        "hivemind.context.file.changed", "hivemind.context.vcs.observed",
        "hivemind.context.conversation.observed", "hivemind.context.blocker.recorded",
        "hivemind.context.correction.recorded",
        "hivemind.context.run.status_changed", "hivemind.context.run.ended",
        "hivemind.context.capture.gap_detected", "hivemind.context.decision.recorded",
        "hivemind.context.editor.buffer_observed",
        "hivemind.context.editor.acp_observed",
    ]
    agent_id: ID
    run_id: ID
    project_id: ID
    occurred_at: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$")
    source: Source
    data: dict

    @field_validator("occurred_at")
    @classmethod
    def timestamp(cls, v):
        if not v.endswith("Z"):
            raise ValueError("Timestamp must be UTC RFC3339")
        datetime.fromisoformat(v)
        return v

    @model_validator(mode="after")
    def payload(self):
        # Separate strict payload models are also exported as normative schemas.
        classes = {
            "agent.status_reported": StatusData, "tool.started": ToolStart,
            "tool.progressed": ToolProgress, "tool.completed": ToolEnd,
            "file.changed": FileData, "vcs.observed": VcsObserved,
            "conversation.observed": ConversationObserved,
            "blocker.recorded": BlockerRecorded,
            "correction.recorded": CorrectionRecorded,
            "run.status_changed": RunStatus, "run.ended": RunStatus,
            "capture.gap_detected": GapData, "decision.recorded": DecisionData,
            "editor.buffer_observed": EditorBufferData,
            "editor.acp_observed": AcpObservationData,
        }
        suffix = self.type.removeprefix("hivemind.context.")
        if suffix == "editor.buffer_observed" and self.source.attribution != "reported":
            raise ValueError("Editor observations cannot claim confirmed filesystem effects")
        if suffix == "editor.acp_observed" and self.source.attribution != "reported":
            raise ValueError("ACP observations are reported, never canonical effect proof")
        self.data = classes[suffix].model_validate(self.data).model_dump(exclude_none=True)
        if suffix == "run.ended" and self.data["status"] not in ("completed", "failed", "cancelled"):
            raise ValueError("run.ended requires a terminal status")
        return self


class StatusData(Model):
    text: Text


class ToolStart(Model):
    call_id: ID
    name: ID


class ToolEnd(Model):
    call_id: ID
    success: bool | None = None


class ToolProgress(Model):
    call_id: ID
    detail: Text


class VcsObserved(Model):
    """Sanitized branch/commit/status observation by the runtime.

    Only hash/branch/path shapes are accepted — never credentials, remotes,
    or diff bodies.
    """

    workspace_path: str = Field(min_length=1, max_length=4096)
    branch: str | None = Field(default=None, min_length=1, max_length=256)
    head_sha256: str | None = Field(default=None, pattern=r"^[a-f0-9]{40}$|^[a-f0-9]{64}$")
    dirty_count: int | None = Field(default=None, ge=0, le=100000)
    _path = field_validator("workspace_path")(safe_path)


class ConversationObserved(Model):
    """Opt-in visible conversational context; agent-reported, never canonical."""

    subject: Text
    redaction: Literal["none", "partial", "full"] = "none"


class BlockerRecorded(Model):
    text: Text
    requested_assistance: Literal["none", "review", "steer", "handoff", "operator"] = "none"
    evidence_refs: list[Ref] = Field(default_factory=list, max_length=32)


class CorrectionRecorded(Model):
    """Explicit correction of an earlier interpretation, without history rewriting."""

    text: Text
    target_refs: list[Ref] = Field(min_length=1, max_length=32)


class FileData(Model):
    path: str = Field(min_length=1, max_length=4096)
    change: Literal["created", "modified", "deleted"]

    _path = field_validator("path")(safe_path)


class EditorBufferData(Model):
    path: str = Field(min_length=1, max_length=4096)
    observation: Literal["opened", "changed", "saved", "closed"]
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    byte_size: int = Field(ge=0, le=1048576)
    version: int = Field(ge=0)
    _path = field_validator("path")(safe_path)
class AcpPlanEntry(Model):
    content_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    status: Literal["pending", "in_progress", "completed"]
    priority: Literal["high", "medium", "low"]
class AcpObservationData(Model):
    session_sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    connection_id: ID
    delivery: Literal["live", "replay"]
    observation: Literal[
        "session_created", "session_loaded", "session_disconnected",
        "turn_started", "turn_completed", "turn_uncertain",
        "tool_pending", "tool_in_progress", "tool_completed", "tool_failed",
        "plan", "file_read", "file_buffer_observed",
    ]
    actor: Literal["agent_reported", "editor_observed", "unattributed"] = "agent_reported"
    editor_observation: Literal["opened", "changed", "saved", "closed"] | None = None
    item_sha256: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    entries: list[AcpPlanEntry] = Field(default_factory=list, max_length=128)
    path: str | None = Field(default=None, min_length=1, max_length=4096)
    sha256: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    byte_size: int | None = Field(default=None, ge=0, le=1048576)
    _path = field_validator("path")(lambda value: safe_path(value) if value is not None else value)
    @model_validator(mode="after")
    def complete_observation(self):
        if self.observation.startswith("tool_") and self.item_sha256 is None:
            raise ValueError("Tool observations require a hashed call identity")
        if self.observation in ("file_read", "file_buffer_observed") and any(
                value is None for value in (self.path, self.sha256, self.byte_size)):
            raise ValueError("File observations require path and content metadata")
        if self.observation == "file_buffer_observed" and (
                self.editor_observation is None or self.actor != "unattributed"):
            raise ValueError("Ambient buffer changes cannot claim agent authorship")
        return self


class RunStatus(Model):
    status: Literal["running", "idle", "waiting_input", "blocked", "paused", "completed", "failed", "cancelled"]
    expected_revision: int = Field(ge=1)


class GapData(Model):
    reason: Text
    dropped_observation_count: int = Field(default=0, ge=0)


class DecisionData(Model):
    text: Text
    evidence_refs: list[Ref] = Field(default_factory=list, max_length=32)


class Batch(Model):
    events: list[dict] = Field(min_length=1, max_length=100)


class TaskRoutingRequirements(Model):
    required_runtime: Literal[
        "factory", "oh_my_pi", "a2a", "acp", "noca",
        "droid", "claude_code", "codex", "pi", "opencode",
        "deepseek_harness", "hermes", "cursor", "copilot_cli", "cline", "antigravity",
    ] | None = None
    required_tools: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(
        default_factory=list, max_length=32)
    strict_sandbox: bool = False

    @model_validator(mode="after")
    def unique_tools(self):
        if len(set(self.required_tools)) != len(self.required_tools):
            raise ValueError("Required tools must be unique")
        return self


class TaskCreate(Model):
    project_id: ID
    title: str = Field(min_length=1, max_length=512)
    description: str = Field(default="", max_length=65536)
    scope_ids: list[ID] = Field(default_factory=list, max_length=32)
    routing: TaskRoutingRequirements | None = None
class TaskStart(Model):
    expected_revision: int = Field(ge=1)
    run_id: ID
    recover: bool = False
class TaskEvidenceRef(Ref):
    kind: Literal["board_post", "artifact"]
class ReportCheck(Model):
    """One self-reported check result. Never objective verification evidence."""
    name: str = Field(min_length=1, max_length=128)
    status: Literal["passed", "failed", "skipped", "unknown"]
    exit_code: int | None = Field(default=None, ge=0, le=255)
class TaskReport(Model):
    """Optional structured self-report stored with a task checkpoint.

    Agent-authored and untrusted: it never verifies a task or replaces trusted
    checks and independent review. It carries no shell command, token or free
    form executable field.
    """
    commit_sha: str | None = Field(default=None, pattern=r"^[a-f0-9]{7,64}$")
    changed_files: list[Annotated[str, Field(min_length=1, max_length=4096)]] = Field(
        default_factory=list, max_length=64)
    checks: list[ReportCheck] = Field(default_factory=list, max_length=32)
    risks: list[Annotated[str, Field(min_length=1, max_length=1024)]] = Field(
        default_factory=list, max_length=16)
    blockers: list[Annotated[str, Field(min_length=1, max_length=1024)]] = Field(
        default_factory=list, max_length=16)

    @field_validator("changed_files")
    @classmethod
    def paths(cls, values):
        return [safe_path(value) for value in values]
class TaskProgress(Model):
    expected_revision: int = Field(ge=1)
    run_id: ID
    execution_id: ID
    checkpoint_id: ID
    status: Literal["running", "paused", "completed", "failed"]
    progress: int = Field(ge=0, le=100)
    summary: str = Field(min_length=1, max_length=4096)
    evidence_refs: list[TaskEvidenceRef] = Field(default_factory=list, max_length=32)
    report: TaskReport | None = None


class ScopeCreate(Model):
    project_id: ID
    canonical_key: str = Field(min_length=1, max_length=512)
    display_name: str = Field(min_length=1, max_length=256)
    parent_scope_id: ID | None = None
    allowed_paths: list[str] = Field(default_factory=list, max_length=64)

    @field_validator("allowed_paths")
    @classmethod
    def paths(cls, values):
        return [safe_path(v) for v in values]


class ClaimCreate(Model):
    project_id: ID
    agent_id: ID
    run_id: ID
    task_id: ID | None = None
    scope_ids: list[ID] = Field(min_length=1, max_length=32)
    mode: Literal["exclusive_owner", "collaborator", "observer"] = "exclusive_owner"
    intent: str = Field(min_length=1, max_length=4096)
    ttl_seconds: int = Field(default=120, ge=10, le=600)


class MessageRetryPolicy(Model):
    max_attempts: int = Field(default=5, ge=1, le=20)
    base_delay_seconds: int = Field(default=2, ge=1, le=60)
    max_delay_seconds: int = Field(default=60, ge=1, le=600)
    @model_validator(mode="after")
    def delays(self):
        if self.max_delay_seconds < self.base_delay_seconds:
            raise ValueError("Maximum delay must not be less than base delay")
        return self
class MessageCreate(Model):
    protocol: Literal["hivemind"] = "hivemind"
    protocol_version: Literal["0.1.0"] = "0.1.0"
    message_id: ID
    project_id: ID
    from_agent: ID = Field(alias="from")
    to: ID
    sender_run_id: ID | None = None
    type: Literal["request", "response", "question", "inform", "ack", "error", "cancel"]
    thread_id: ID
    correlation_id: ID | None = None
    in_reply_to: ID | None = None
    content: Content
    ttl_seconds: int = Field(default=3600, ge=1, le=86400)
    retry_policy: MessageRetryPolicy | None = None

    @model_validator(mode="after")
    def reply(self):
        if self.type in ("response", "ack", "error", "cancel") and not self.in_reply_to:
            raise ValueError("Reply target required")
        # Mentions need a shared board; images are references that are
        # authorized when fetched, so they are allowed on a direct message.
        if self.content.segments is not None and any(
                segment.kind == "agent_mention" for segment in self.content.segments):
            raise ValueError("Direct messages accept plain text, Markdown, or attached images only")
        return self


class PostCreate(Model):
    client_post_id: ID
    kind: Literal["message", "question", "finding", "decision", "warning", "request", "status", "answer"] = "message"
    thread_id: ID | None = None
    parent_post_id: ID | None = None
    content: Content
    evidence_refs: list[Ref] = Field(default_factory=list, max_length=32)


class PostUpdate(Model):
    expected_revision: int = Field(ge=1)
    content: Content


class MemoryValidity(Model):
    valid_from: UTCDateTime | None = None
    valid_until: UTCDateTime | None = None
    repository_id: ID | None = None
    branch: str | None = Field(default=None, max_length=256)
    observed_commit: str | None = Field(default=None, max_length=256)

    @field_validator("valid_from", "valid_until")
    @classmethod
    def utc(cls, value):
        if value is not None:
            utc_timestamp(value)
        return value

    @model_validator(mode="after")
    def ordered(self):
        if self.valid_from and self.valid_until and utc_timestamp(self.valid_until) <= utc_timestamp(self.valid_from):
            raise ValueError("Validity end must follow its start")
        return self


def utc_timestamp(value):
    import re
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z", value):
        raise ValueError("UTC RFC3339 timestamp required")
    return datetime.fromisoformat(value).timestamp()


MEMORY_LABELS_MAX = 8
MEMORY_LABEL_LENGTH_MAX = 32


class MemoryFields(Model):
    title: str = Field(min_length=1, max_length=512)
    content: Content
    evidence_refs: list[Ref] = Field(min_length=1, max_length=32)
    validity: MemoryValidity = Field(default_factory=MemoryValidity)
    expires_at: UTCDateTime | None = None
    labels: list[str] = Field(default_factory=list, max_length=MEMORY_LABELS_MAX)

    @field_validator("expires_at")
    @classmethod
    def expiry(cls, value):
        if value is not None:
            utc_timestamp(value)
        return value

    @field_validator("labels", mode="before")
    @classmethod
    def memory_labels(cls, value):
        if not isinstance(value, list):
            raise ValueError("Memory labels must be a list of strings")
        labels: list[str] = []
        seen: set[str] = set()
        for item in value:
            if not isinstance(item, str):
                raise ValueError("Memory labels must be strings")
            label = item.strip()
            if not label:
                raise ValueError("Memory labels cannot be blank")
            if len(label) > MEMORY_LABEL_LENGTH_MAX:
                raise ValueError(f"Memory labels are limited to {MEMORY_LABEL_LENGTH_MAX} characters")
            if label not in seen:
                seen.add(label)
                labels.append(label)
        if len(labels) > MEMORY_LABELS_MAX:
            raise ValueError(f"At most {MEMORY_LABELS_MAX} memory labels are allowed")
        return labels

    @model_validator(mode="after")
    def interval(self):
        if self.expires_at and self.validity.valid_from and (
                utc_timestamp(self.expires_at) <= utc_timestamp(self.validity.valid_from)):
            raise ValueError("Expiry must follow validity start")
        return self


class MemoryCreate(MemoryFields):
    project_id: ID
    category: Literal["working", "episodic", "semantic", "procedural", "preference"] = "semantic"
    scope_kind: Literal["run", "agent", "task", "project"] = "project"
    scope_owner_id: ID
    private: bool = False
class MemoryExtractionRef(Ref):
    kind: Literal["board_post", "artifact"]
class MemoryExtract(Model):
    project_id: ID
    agent_id: ID
    requester_run_id: ID | None = None
    source_refs: list[MemoryExtractionRef] = Field(min_length=1, max_length=16)
    scope_kind: Literal["run", "agent", "task", "project"] = "agent"
    scope_owner_id: ID | None = None
    max_candidates: int = Field(default=8, ge=1, le=16)
    max_source_bytes: int = Field(default=4096, ge=1, le=16384)


class MemoryVersionProposal(MemoryFields):
    expected_revision: int = Field(ge=1)


class MemoryReview(Model):
    expected_revision: int = Field(ge=1)
    decision: Literal["verify", "reject"]
    reason: str = Field(min_length=1, max_length=4096)


class MemoryProposalReview(Model):
    expected_revision: int = Field(ge=1)
    decision: Literal["approve", "reject"]
    reason: str = Field(min_length=1, max_length=4096)


class MemoryDisputeCreate(Model):
    project_id: ID
    left_memory_id: ID
    right_memory_id: ID
    left_revision: int = Field(ge=1)
    right_revision: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=4096)
    evidence_refs: list[Ref] = Field(min_length=1, max_length=32)


class MemoryDisputeReview(Model):
    expected_revision: int = Field(ge=1)
    left_expected_revision: int = Field(ge=1)
    right_expected_revision: int = Field(ge=1)
    decision: Literal["confirm", "dismiss", "prefer_left", "prefer_right"]
    reason: str = Field(min_length=1, max_length=4096)


class Revision(Model):
    expected_revision: int = Field(ge=1)


class Selector(Model):
    agent_ids: list[ID] | None = Field(default=None, min_length=1, max_length=50)
    semantic_query: str | None = Field(default=None, min_length=1, max_length=4096)
    match: Literal["union", "intersection"] = "union"
    active_only: bool = True
    max_agents: int = Field(default=10, ge=1, le=50)

    @model_validator(mode="after")
    def selector(self):
        if not self.agent_ids and not (self.semantic_query and self.semantic_query.strip()):
            raise ValueError("An explicit ID or nonblank semantic query is required")
        if self.semantic_query is not None and not self.semantic_query.strip():
            raise ValueError("Semantic query must not be blank")
        if self.match == "intersection" and not (self.agent_ids and self.semantic_query):
            raise ValueError("Intersection requires both selectors")
        if self.agent_ids and (len(set(self.agent_ids)) != len(self.agent_ids) or len(self.agent_ids) > self.max_agents):
            raise ValueError("Explicit IDs must be unique and within max_agents")
        return self


class ContextQuery(Model):
    project_id: ID
    agent_selector: Selector
    query: str = Field(default="", max_length=4096)
    token_budget: int = Field(default=6000, ge=100, le=32000)
    require_verified_memory: bool = True
    include: list[Literal["ledger", "work_claims", "tasks", "board", "memory", "artifacts", "graph",
                          "messages", "controls"]] = Field(
        default_factory=lambda: ["ledger", "work_claims", "tasks", "board", "memory", "artifacts", "graph"])
    requester_run_id: ID | None = None
    target_tokenizer: str | None = Field(default=None, max_length=128)
    min_ingestion_seq: int | None = Field(default=None, ge=0)
    graph_max_hops: int = Field(default=2, ge=1, le=3)
    timeout_ms: int = Field(default=5000, ge=0, le=10000)


class SearchQuery(Model):
    project_id: ID
    query: str = Field(min_length=1, max_length=4096)
    mode: Literal["lexical", "semantic", "hybrid"] = "hybrid"
    limit: int = Field(default=10, ge=1, le=50)
    resource_kinds: list[Literal["agent", "board_post", "memory", "task", "work_claim", "artifact"]] = []
    min_ingestion_seq: int | None = Field(default=None, ge=0)


class NexusRequest(Model):
    agent_id: ID
    run_id: ID
    requested_ttl_seconds: int = Field(default=60, ge=10, le=120)


class ControlCreate(Model):
    project_id: ID
    target_run_id: ID
    action: Literal["steer", "pause", "resume", "cancel", "assign_task"]
    replacement_task_id: ID | None = None
    target_run_revision: int = Field(ge=1)
    coordinator_epoch: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=4096)

    @model_validator(mode="after")
    def action_fields(self):
        if (self.action in ("steer", "assign_task")) != (self.replacement_task_id is not None):
            raise ValueError("Replacement task is required only for assignment or steering")
        return self


class ControlResult(Model):
    outcome: Literal["applied", "failed", "outcome_unknown"]
    checkpoint_id: ID | None = None
    observed_status: Literal["running", "idle", "paused", "cancelled"] | None = None


class Checkpoint(Model):
    checkpoint_id: ID


class DeliveryClaim(Model):
    run_id: ID
class DeliveryReceipt(DeliveryClaim):
    delivery_id: ID | None = None
class DeliveryFailure(DeliveryClaim):
    delivery_id: ID
    reason: Literal["handler_failed", "interrupted", "temporary_unavailable"]
class MessageRequeue(Model):
    expected_revision: int = Field(ge=1)
class ConversationsRead(Model):
    message_ids: list[ID] = Field(min_length=1, max_length=100)


class GraphQuery(Model):
    project_id: ID
    seed_ids: list[ID] = Field(min_length=1, max_length=20)
    max_hops: int = Field(default=2, ge=1, le=3)
    max_nodes: int = Field(default=100, ge=1, le=100)
    max_edges: int = Field(default=200, ge=1, le=200)


class PermitRequest(Model):
    scope_ids: list[ID] = Field(min_length=1, max_length=32)
    paths: list[str] = Field(default_factory=list, max_length=64)

    @field_validator("paths")
    @classmethod
    def paths_valid(cls, values):
        return [safe_path(v) for v in values]


class ArtifactCreate(Model):
    project_id: ID
    title: str = Field(min_length=1, max_length=512)
    content: Content
    run_id: ID | None = None


# Attachments that are never rendered by a browser. This is an allow list, not a
# deny list: an unknown or active type is refused rather than served, so a file
# segment can never become a script/HTML delivery channel.
CHAT_FILE_MEDIA = Literal[
    "text/plain", "text/markdown", "text/csv", "application/json",
    "application/pdf", "application/zip",
]
CHAT_FILE_MAX_BYTES = 512 * 1024


# Playable media. Narrower than "any audio/video": each entry has a container
# sniff in ``chat_media`` and is served inline so a player can use it.
CHAT_MEDIA_MEDIA = Literal[
    "audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav", "audio/webm",
    "video/mp4", "video/webm", "video/ogg",
]
CHAT_MEDIA_MAX_BYTES = 8 * 1024 * 1024


class ChatMediaCreate(Model):
    """A playable audio/video attachment.

    Bytes travel as ``raw`` (not base64): the 1 MiB JSON envelope cap is far below
    a useful clip, so media has its own content type. The declared type is still
    only a claim — ``chat_media.sniff_media_type`` must agree with it.
    """

    project_id: ID
    media_type: CHAT_MEDIA_MEDIA
    filename: Annotated[str, Field(min_length=1, max_length=255)]
    alt_text: str = Field(default="", max_length=512)
    run_id: ID | None = None

    @field_validator("filename", mode="after")
    @classmethod
    def _filename(cls, value):
        return ChatFileCreate._filename(value)


class ChatFileCreate(Model):
    """An opaque attachment for one chat message, board post, or run.

    Unlike ``ChatImageCreate`` nothing is parsed or rendered: the declared type
    must be on the download-only allow list, the bytes are hashed for integrity,
    and a ``filename`` is stored for the ``Content-Disposition`` header.
    """

    BYTE_LIMIT_EXEMPT: ClassVar[frozenset[str]] = frozenset({"data_base64"})

    project_id: ID
    media_type: CHAT_FILE_MEDIA
    data_base64: str = Field(min_length=8, max_length=CHAT_FILE_MAX_BYTES * 2)
    filename: Annotated[str, Field(min_length=1, max_length=255)]
    alt_text: str = Field(default="", max_length=512)
    run_id: ID | None = None

    @field_validator("filename", mode="after")
    @classmethod
    def _filename(cls, value):
        # A client is supposed to send a bare name; a path or drive prefix is a
        # caller bug, and silently rewriting it would hide that. Refuse instead.
        name = value.strip()
        if not name or name in (".", "..") or "\x00" in name or ":" in name \
                or "/" in name or "\\" in name:
            raise ValueError("Filename must be a plain name without a path")
        # Quotes and CR/LF would escape the Content-Disposition header.
        if any(char in name for char in '\r\n"'):
            raise ValueError("Filename contains characters that are not allowed")
        return name


CHAT_IMAGE_MEDIA = Literal["image/png", "image/jpeg", "image/webp", "image/gif"]
# Bounded by the HTTP JSON body cap (1 MiB): base64 inflates by 4/3, so an
# upload this size plus envelope overhead always fits the canonical transport.
CHAT_IMAGE_MAX_BYTES = 512 * 1024


class ChatImageCreate(Model):
    """An image uploaded for one chat message or board post.

    The client declares a media type, but the server never trusts it: the bytes
    are sniffed, the real type and dimensions are derived, and anything that is
    not a small, well-formed image is refused.
    """

    BYTE_LIMIT_EXEMPT: ClassVar[frozenset[str]] = frozenset({"data_base64"})

    project_id: ID
    media_type: CHAT_IMAGE_MEDIA
    data_base64: str = Field(min_length=8, max_length=CHAT_IMAGE_MAX_BYTES * 2)
    alt_text: str = Field(default="", max_length=512)
    # Attach straight to a run instead of leaving the upload unattached for a
    # chat parent to claim. The run's audience then governs the bytes, which is
    # what lets the live studio show an agent's own screenshots to whoever may
    # already read that run. Uploading agent (or an administrator) only.
    run_id: ID | None = None
