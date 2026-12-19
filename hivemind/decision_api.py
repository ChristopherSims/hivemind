"""Workspace decisions. Predictions never run in a store transaction."""
import json
import time
from collections import Counter
from threading import BoundedSemaphore
from typing import Literal

from fastapi import Depends, Header, Query
from pydantic import Field

from .capabilities import replace_routes
from .decision_engine import MODES, PAIR, STRATEGIES, DecisionPolicy, Engine, Limit, warm_embedded
from .models import ID, Model
from .storage import Problem, digest, uid


class DecisionSource(Model):
    kind: ID
    id: ID
    revision: int = Field(ge=1)


class EvaluateDecision(Model):
    strategy: ID
    source: DecisionSource
    other: DecisionSource | None = None


class DecisionSettings(Model):
    expected_revision: int = Field(ge=0)
    profile: ID
    mode: Literal["off", "shadow", "advisory", "automatic"]
    strategies: dict[str, str] = Field(default_factory=dict, max_length=13)
    background: bool = False


class ProfileTest(Model):
    profile: ID


class RecipientPreview(Model):
    text: str = Field(min_length=1, max_length=2000)


class Decisions:
    def __init__(self, service, engine, app):
        self.app = app
        self.service = service
        self.store = service.store
        self.engine = engine
        self.policy = engine.policy
        self.polling = BoundedSemaphore()

    def access(self, p, project):
        self.service.project_access(p, project)
        if p["role"] != "admin" or not self.store.db.execute(
                "SELECT 1 FROM principals WHERE id=? AND role='admin'", (p["id"],)).fetchone():
            raise Problem("administrator_required", 403)

    def settings(self, p, project):
        rows = self.store.list("decision_settings", project, p, 1)
        stored = rows[0] if rows else {"revision": 0, "profile": self.policy.default_profile,
                                       "mode": "off", "strategies": {}}
        return {**stored, "effective": self.effective(stored)}

    def effective(self, settings):
        """Report the clamped mode each selected strategy would actually run at."""
        stale = settings.get("policy_digest") != digest(self.policy.model_dump())
        strategies = {}
        best = None
        for strategy in settings.get("strategies") or {}:
            limit = self.policy.strategies.get(strategy, Limit())
            ceiling = 3 if strategy == "agent_routing" else 2
            if stale:
                ceiling = 1
            entry = {"mode": None, "max_mode": MODES[min(MODES.index(limit.max_mode), ceiling)],
                     "min_confidence": limit.min_confidence, "min_margin": limit.min_margin,
                     "available": False}
            if settings.get("mode") != "off" and limit.enabled and strategy in STRATEGIES:
                try:
                    mode = self.resolve(settings, strategy)[2]
                except Problem:
                    mode = None
                if mode is not None:
                    entry["mode"] = mode
                    entry["available"] = True
                    if best is None or MODES.index(mode) > MODES.index(best):
                        best = mode
            strategies[strategy] = entry
        return {"mode": best or "off", "strategies": strategies}

    def profile(self, name):
        if not self.policy.enabled or not self.policy.allow_model_calls:
            raise Problem("feature_disabled", 403)
        if name not in self.policy.profiles:
            raise Problem("decision_profile_unavailable", 409)
        return self.policy.profiles[name]

    def resolve(self, settings, strategy):
        limit = self.policy.strategies.get(strategy, Limit())
        mode = settings["mode"]
        if mode == "off" or not limit.enabled or strategy not in settings["strategies"]:
            raise Problem("strategy_disabled", 403)
        name = settings["strategies"][strategy] or settings["profile"]
        profile = self.profile(name)
        if strategy not in profile.strategies:
            raise Problem("unsupported_strategy", 422)
        ceiling = 3 if strategy == "agent_routing" else 2
        if settings.get("policy_digest") != digest(self.policy.model_dump()):
            ceiling = 1
        return name, profile, MODES[min(MODES.index(mode), MODES.index(limit.max_mode), ceiling)]

    def configure(self, p, project, body):
        old = self.settings(p, project)
        if body.expected_revision != old["revision"]:
            raise Problem("revision_conflict", 412)
        if set(body.strategies) - set(STRATEGIES):
            raise Problem("invalid_strategy", 422)
        data = body.model_dump(exclude={"expected_revision"})
        if body.mode != "off":
            self.profile(body.profile)
            if not body.strategies:
                raise Problem("missing_strategy", 422)
            for strategy in body.strategies:
                self.resolve(data, strategy)
            if (old["profile"] != body.profile or old["strategies"] != body.strategies
                    or old.get("policy_digest") != digest(self.policy.model_dump())):
                data["mode"] = "shadow"
        return self.store.save("decision_settings", project, p["id"], {
            "id": old.get("id") or uid("decision_settings"), "project_id": project,
            "policy_digest": digest(self.policy.model_dump()), **data},
            expected=old["revision"] or None, index=False)

    def read(self, p, project, ref):
        item = self.service.reference(p, project, ref.id, ref.kind)
        if ref.kind == "memory" and not self.store.valid_memory(item, p):
            raise Problem("not_found", 404)
        if item["revision"] != ref.revision:
            raise Problem("revision_conflict", 412)
        return item

    def runtime_hint(self, p, task, choice):
        from .task_budgets import budget_dispatch_gate
        if choice in ("sensitive", "ambiguous"):
            return {"review": "human" if choice == "sensitive" else "nexus"}
        name = self.policy.reasoning_profiles.get(choice)
        provisioner = getattr(self.app.state, "worker_provisioner", None)
        if not name or not provisioner or not provisioner.policy.enabled:
            return None
        profile = provisioner.profiles.get(name)
        if not profile or profile.project_id != task["project_id"] or not profile.allow_model_calls:
            return None
        requirements = task.get("routing") or {}
        if (requirements.get("required_runtime") not in (None, profile.runtime)
                or requirements.get("strict_sandbox")
                or not set(requirements.get("required_tools", ())).issubset(profile.permissions.allowed_tools)):
            return None
        ledger = getattr(self.service, "task_budgets", None)
        if ledger and budget_dispatch_gate(ledger)(p, task, None):
            return None
        return {"profile": name, "runtime": profile.runtime, "model": profile.model}

    def projection(self, p, project, row):
        source = row["source"]
        item = self.service.reference(p, project, source["id"], source["kind"])
        origin = item.get("from") if source["kind"] in ("message", "workfloor_message") else None
        if source["kind"] == "task":
            origin = (item.get("execution") or {}).get("agent_id")
        if origin:
            try:
                self.service.reference(p, project, origin, "agent")
                row = {**row, "origin_agent_id": origin}
            except Problem:
                pass
        if source["kind"] != "task":
            return row
        task = item
        if row["strategy"] == "complexity" and source["revision"] == task["revision"]:
            hint = self.runtime_hint(p, task, row["recommendation"])
            if hint:
                row = {**row, "reasoning": hint}
        if row["strategy"] == "agent_routing":
            attempts = (task.get("scheduling") or {}).get("attempt_history", [])
            match = next((a for a in attempts if (a.get("dispatched_at") or "") >= row["updated_at"]), None)
            if match:
                self.service.reference(p, project, match["agent_id"], "agent")
                self.service.reference(p, project, match["run_id"], "run")
                row = {**row, "actual": {k: match.get(k) for k in ("agent_id", "run_id", "outcome")}}
        return row

    def snapshot(self, p, project, body):
        strategy = body.strategy
        settings = self.settings(p, project)
        name, profile, mode = self.resolve(settings, strategy)
        kinds, question, labels = STRATEGIES[strategy]
        if body.source.kind not in kinds.split() or (strategy in PAIR) != bool(body.other):
            raise Problem("invalid_decision_source", 422)
        refs = [body.source]
        items = [self.read(p, project, body.source)]
        if body.other:
            allowed = ("memory", "artifact", "task") if strategy == "context" else (body.source.kind,)
            if body.other.kind not in allowed or body.other.id == body.source.id:
                raise Problem("invalid_comparison", 422)
            refs.append(body.other)
            items.append(self.read(p, project, body.other))
        fields = ("title", "description", "summary", "text", "objective", "statement",
                  "status", "deadline", "due_date", "expires_at")
        documents = []
        memory_strategies = {"conflict", "duplicate", "retention", "memory_classification"}
        for ref, item in zip(refs, items, strict=True):
            doc = {key: item[key][:1500] for key in fields if isinstance(item.get(key), str)}
            segments = item.get("content") or item.get("segments")
            if isinstance(segments, dict) and segments.get("segments"):
                segments = segments["segments"]
            if isinstance(segments, list):
                doc["text"] = " ".join(s.get("text", "") for s in segments
                                       if isinstance(s, dict) and s.get("type") == "text")[:1500]
            elif isinstance(segments, dict) and isinstance(segments.get("text"), str):
                doc["text"] = segments["text"][:1500]
            if strategy in memory_strategies and ref.kind == "memory":
                validity = item.get("validity") if isinstance(item.get("validity"), dict) else {}
                bounded = {
                    "scope_kind": item.get("scope_kind"), "scope_owner_id": item.get("scope_owner_id"),
                    "created_at": item.get("created_at"), "updated_at": item.get("updated_at"),
                    "valid_from": validity.get("valid_from"), "valid_until": validity.get("valid_until")}
                for key, value in bounded.items():
                    if isinstance(value, str) and value:
                        doc[key] = value[:64]
            documents.append(doc)
        if strategy == "handoff":
            execution = items[0].get("execution") or {}
            documents[0]["reported_progress"] = execution.get("progress")
            documents[0]["checkpoint_available"] = bool(execution.get("checkpoint"))
        if strategy == "priority":
            schedule = items[0].get("scheduling") or {}
            priority = items[0].get("priority")
            if priority is None:
                priority = schedule.get("priority")
            documents[0]["priority"] = 0 if priority is None else priority
            documents[0]["dependency_count"] = len(items[0].get("depends_on") or [])
            blocked = getattr(self.service, "blocked_tasks", None)
            if blocked is not None and getattr(blocked.policy, "explain_enabled", False):
                try:
                    facts = blocked.explain(p, project, body.source.id)
                    recorded = facts.get("blockers") or []
                    documents[0]["blocker_codes"] = sorted({
                        entry["code"] for entry in recorded
                        if isinstance(entry, dict) and isinstance(entry.get("code"), str)})[:32]
                    documents[0]["blocker_count"] = len(recorded)
                except Exception:
                    pass
        if strategy == "blocker":
            blocked = self.service.blocked_tasks
            if not blocked.policy.explain_enabled:
                raise Problem("blocked_status_disabled", 409)
            facts = blocked.explain(p, project, body.source.id)
            documents[0]["blockers"] = [b["code"] for b in facts["blockers"]]
            if not documents[0]["blockers"]:
                raise Problem("no_recorded_blocker", 409)
        choices = {label: label for label in labels.split()}
        pairs = {}
        if strategy == "agent_routing":
            router = getattr(self.service, "capability_routing", None)
            if not router or not router.policy.enabled:
                raise Problem("routing_disabled", 409)
            ranked = router.choose(p, items[0])
            if ranked.get("candidates_truncated") or len(ranked["eligible"]) < 2:
                raise Problem("insufficient_candidates", 409)
            for i, candidate in enumerate(ranked["eligible"]):
                agent = self.service.reference(p, project, candidate["agent_id"], "agent")
                alias = f"worker{i}"
                choices[alias] = json.dumps([agent.get("description") or agent.get("display_name"),
                                             agent.get("supported_actions"), candidate["workload"],
                                             candidate["active_claims"]])[:512]
                pairs[alias] = {key: candidate[key] for key in ("agent_id", "run_id")}
        state = json.dumps(documents, ensure_ascii=False)
        stamp = digest([settings["revision"], self.policy.model_dump(), state, choices, pairs])
        return name, profile, mode, state, question, choices, pairs, stamp

    def evaluate(self, p, project, body, key):
        with self.store.lock:
            self.access(p, project)
        ticket = uid("evaluation")
        payload = body.model_dump(exclude_none=True)

        pending = []

        def reserve():
            pending.append(self.snapshot(p, project, body))
            return {"ticket": ticket, "reserved_at": time.time()}

        cached = self.service.mutate(p, "decision-reserve:" + project, key, payload, reserve)
        if cached["ticket"] != ticket:
            with self.store.lock:
                try:
                    return self.authorized(p, project, cached["ticket"])
                except Problem:
                    if time.time() - cached["reserved_at"] < 15:
                        raise Problem("decision_pending", 409) from None
                    raise Problem("decision_expired", 409) from None
        name, profile, mode, state, question, choices, pairs, stamp = pending[0]
        started = time.monotonic()
        result = self.engine.decide(profile, state, question, choices)
        elapsed = round((time.monotonic() - started) * 1000)
        choice = result.pop("choice", None)
        if pairs:
            # Never return aliases or other candidates' IDs from a historical snapshot.
            result.pop("scores", None)
        if mode == "automatic" and result["status"] == "recommended":
            limit = self.policy.strategies[body.strategy]
            if (result.get("confidence") is None or
                    result["confidence"] < limit.min_confidence):
                result = {"status": "abstained", "reason": "low_confidence"}
                choice = None
            elif limit.min_margin and result.get("margin", -1) < limit.min_margin:
                result = {"status": "abstained", "reason": "insufficient_margin"}
                choice = None

        def finish():
            self.access(p, project)
            try:
                current = self.snapshot(p, project, body)[-1]
            except Problem:
                current = None
            valid = current == stamp
            record = {"id": ticket, "project_id": project, **payload, "profile": name,
                      "model": profile.model, "model_revision": profile.revision, "mode": mode,
                      "latency_ms": elapsed, "snapshot": stamp, "timestamp": time.time(),
                      "baseline": pairs.get("worker0") if valid else None,
                      "recommendation": pairs.get(choice, choice) if valid else None,
                      **(result if valid else {"status": "stale"})}
            saved = self.store.save("decision_evaluation", project, p["id"], record, index=False)
            expired = self.store.db.execute(
                "SELECT id,revision FROM resources WHERE project=? AND kind='decision_evaluation' "
                "AND deleted=0 ORDER BY seq DESC LIMIT 10 OFFSET ?", (project, self.policy.history_limit)).fetchall()
            for old in expired:
                self.store.delete(old["id"], p, old["revision"])
            return saved

        return self.service.mutate(p, "decision-finish:" + project, key, payload, finish)

    def authorized(self, p, project, identifier):
        row = self.service.reference(p, project, identifier, "decision_evaluation")
        for key in ("source", "other"):
            ref = row.get(key)
            if ref:
                self.service.reference(p, project, ref["id"], ref["kind"])
        for key in ("baseline", "recommendation"):
            pair = row.get(key)
            if isinstance(pair, dict):
                self.service.reference(p, project, pair["agent_id"], "agent")
                self.service.reference(p, project, pair["run_id"], "run")
        return self.projection(p, project, row)

    def recent(self, p, project, before=None, after=None, limit=200):
        self.access(p, project)
        rows = self.store.db.execute(
            "SELECT id FROM resources WHERE kind='decision_evaluation' AND project=? AND deleted=0 "
            "AND (? IS NULL OR seq < ?) AND (? IS NULL OR seq > ?) ORDER BY seq DESC LIMIT ?",
            (project, before, before, after, after, limit)).fetchall()
        visible = []
        for row in rows:
            try:
                visible.append(self.authorized(p, project, row["id"]))
            except Problem:
                continue
        return visible

    def background_request(self):
        """One bounded, explicitly enabled evaluation per pass. No implicit principal."""
        with self.store.lock:
            configs = self.store.db.execute(
                "SELECT project,owner,body FROM resources WHERE kind='decision_settings' AND deleted=0 "
                "AND json_extract(body,'$.background')=1 ORDER BY seq DESC LIMIT 64").fetchall()
            for row in configs:
                settings = json.loads(row["body"])
                if settings["mode"] == "off" or settings["policy_digest"] != digest(self.policy.model_dump()):
                    continue
                principal = self.store.db.execute(
                    "SELECT * FROM principals WHERE id=? AND role='admin'", (row["owner"],)).fetchone()
                if principal is None:
                    continue
                p, project = dict(principal), row["project"]
                for strategy in settings["strategies"]:
                    if strategy in PAIR or strategy not in STRATEGIES:
                        continue
                    for kind in STRATEGIES[strategy][0].split():
                        for item in self.store.list(kind, project, p, 12):
                            if item.get("demo") or (kind == "task" and item.get("status") != "queued"):
                                continue
                            request = EvaluateDecision(strategy=strategy, source=DecisionSource(
                                id=item["id"], kind=kind, revision=item["revision"]))
                            key = digest([project, settings["revision"], request.model_dump()])
                            if self.store.db.execute(
                                    "SELECT 1 FROM commands WHERE principal=? AND operation=? AND key=?",
                                    (p["id"], "decision-reserve:" + project, key)).fetchone():
                                continue
                            try:
                                self.snapshot(p, project, request)
                            except Problem:
                                continue
                            return p, project, request, key

    def scheduled_tick(self):
        if not self.polling.acquire(False):
            return
        try:
            request = self.background_request()
            if request:
                try:
                    self.evaluate(*request)
                except Problem:
                    pass
        finally:
            self.polling.release()

    def prepare_goal(self, p, goal_id, request, key, scheduled=False):
        """Preselect one ready task before the goal transaction, bounded by one deadline."""
        if not request.dispatch or p["role"] != "admin" or len(key or "") > 128:
            return
        if not key and not scheduled:
            return
        try:
            with self.store.lock:
                goal = self.store.get(goal_id, p, "goal")
                project = goal["project_id"]
                self.access(p, project)
                if not scheduled and self.store.db.execute(
                        "SELECT 1 FROM commands WHERE principal=? AND operation=? AND key=?",
                        (p["id"], "goals-tick:" + goal_id, key)).fetchone():
                    return
                if request.expected_epoch not in (None, goal["epoch"]) or goal.get("hold"):
                    return
                if request.coordinator_epoch is not None:
                    self.service.coordinator(p, project, request.coordinator_epoch)
                settings = self.settings(p, project)
                if self.resolve(settings, "agent_routing")[2] != "automatic":
                    return
                _, tasks = self.service.goal_orchestration._plan_view(p, goal)
                task = next((item for item in tasks if item["dependencies_met"] and item["dispatchable"]), None)
                if not task:
                    return
                if scheduled:
                    # Deterministic per-input tick key plus a 30s wall-clock bucket: an unchanged
                    # goal yields the same ticket, so evaluate() replays its decision-reserve
                    # ledger entry instead of calling the provider again.
                    key = digest(["goal-tick", project, goal_id, goal.get("plan_revision"),
                                  goal["revision"], goal.get("epoch"), settings["revision"],
                                  self.policy.model_dump(), task["id"], task["revision"],
                                  int(time.time() // 30)])
                source = DecisionSource(kind="task", id=task["id"], revision=task["revision"])
                evaluation = EvaluateDecision(strategy="agent_routing", source=source)
                ticket = digest(["goal", goal_id, key, request.model_dump()])
            self.evaluate(p, project, evaluation, ticket)
        except Exception:
            # Existing tick code independently enforces all command and dispatch gates.
            return

    def order(self, p, task, candidates):
        """Use a recent exact recommendation only inside existing dispatch gates."""
        if not self.policy.enabled or p["role"] != "admin":
            return candidates
        project = task["project_id"]
        try:
            self.access(p, project)
            rows = self.store.db.execute(
                "SELECT body FROM resources WHERE kind='decision_evaluation' AND project=? AND deleted=0 "
                "AND json_extract(body,'$.strategy')='agent_routing' "
                "AND json_extract(body,'$.source.id')=? ORDER BY seq DESC LIMIT 200",
                (project, task["id"])).fetchall()
        except Exception:
            return candidates
        now = time.time()
        for row in rows:
            try:
                evaluation = json.loads(row["body"])
            except Exception:
                continue
            source = evaluation.get("source")
            if not isinstance(source, dict) or source.get("id") != task["id"]:
                continue
            if evaluation.get("mode") != "automatic" or evaluation.get("status") != "recommended":
                # Newer manual/shadow/advisory decisions never suppress a fresh automatic one.
                continue
            timestamp = evaluation.get("timestamp")
            if not isinstance(timestamp, (int, float)) or not 0 <= now - timestamp < 30:
                return candidates
            try:
                request = EvaluateDecision(strategy="agent_routing", source=source)
                if self.snapshot(p, project, request)[-1] == evaluation.get("snapshot"):
                    recommendation = evaluation.get("recommendation")
                    run_id = recommendation.get("run_id") if isinstance(recommendation, dict) else None
                    if run_id:
                        return sorted(candidates, key=lambda c: c["run_id"] != run_id)
            except Exception:
                pass
            return candidates
        return candidates

    def event_cursor(self, p, project):
        """Seed cursor to the newest retained evaluation sequence (0 when none)."""
        self.access(p, project)
        row = self.store.db.execute(
            "SELECT MAX(seq) AS seq FROM resources WHERE kind='decision_evaluation' "
            "AND project=? AND deleted=0", (project,)).fetchone()
        return row["seq"] if row and row["seq"] is not None else 0

    def events_after(self, p, project, after, limit):
        """Oldest still-unseen visible evaluations after a cursor, in ascending order."""
        self.access(p, project)
        rows = self.store.db.execute(
            "SELECT id, seq FROM resources WHERE kind='decision_evaluation' AND project=? AND deleted=0 "
            "AND seq > ? ORDER BY seq ASC LIMIT ?", (project, after, limit)).fetchall()
        visible = []
        for row in rows:
            try:
                visible.append(self.authorized(p, project, row["id"]))
            except Problem:
                continue
        return visible, (rows[-1]["seq"] if rows else after)


def install(app, service, principal, command, envelope, policy=None, engine=None, **options):
    replace_routes(app, __name__)
    decisions = Decisions(service, engine or Engine(policy or DecisionPolicy()), app)
    service.decisions = decisions
    policy = decisions.policy
    app.state.decision_runner = decisions if policy.enabled and policy.allow_model_calls else None
    if policy.enabled and policy.allow_model_calls:
        warm_embedded(policy)
    base = "/v1/projects/{project_id}"

    @app.get("/v1/decision-engine/status")
    async def status(p=Depends(principal)):
        if p["role"] != "admin":
            raise Problem("administrator_required", 403)
        return envelope({"enabled": policy.enabled and policy.allow_model_calls,
                         "default_profile": policy.default_profile,
                         "profiles": {k: v.model_dump(exclude={"port", "directory"}) for k, v in policy.profiles.items()},
                         "strategies": {k: {"sources": STRATEGIES[k][0].split(), **v.model_dump()}
                                        for k, v in policy.strategies.items() if v.enabled}})

    @app.get(base + "/decision-settings")
    async def settings(project_id: str, p=Depends(principal)):
        decisions.access(p, project_id)
        settings = decisions.settings(p, project_id)
        if service.store.list("example_seed", project_id, p, 1):
            settings = {**settings, "demo_agents": [a["id"] for a in service.store.list("agent", project_id, p)
                                                   if a.get("demo") is True][:2]}
        return envelope(settings)

    @app.put(base + "/decision-settings")
    async def update(project_id: str, body: DecisionSettings, p=Depends(principal),
               idempotency_key: str | None = Header(None)):
        decisions.access(p, project_id)
        result = command(p, "decision-settings:" + project_id, idempotency_key, body,
                         lambda: decisions.configure(p, project_id, body))
        saved = result["data"]
        return {**result, "data": {**saved, "effective": decisions.effective(saved)}}

    @app.post(base + "/decision-settings:test")
    def probe(project_id: str, body: ProfileTest, p=Depends(principal)):
        with service.store.lock:
            decisions.access(p, project_id)
        start = time.monotonic()
        result = decisions.engine.decide(decisions.profile(body.profile), "A red apple",
                                         "What color is the apple?", {"red": "red", "blue": "blue"})
        return envelope({**result, "latency_ms": round((time.monotonic() - start) * 1000)})

    @app.post(base + "/decisions:evaluate")
    def evaluate(project_id: str, body: EvaluateDecision, p=Depends(principal),
                 idempotency_key: str | None = Header(None)):
        row = decisions.evaluate(p, project_id, body, idempotency_key)
        with service.store.lock:
            return envelope(decisions.authorized(p, project_id, row["id"]))

    @app.post(base + "/decisions:recipient")
    def recipient(project_id: str, body: RecipientPreview, p=Depends(principal)):
        with service.store.lock:
            decisions.access(p, project_id)
            settings = decisions.settings(p, project_id)
            _, profile, mode = decisions.resolve(settings, "chat")
            if mode != "advisory":
                raise Problem("advisory_required", 403)
            roster = {f"recipient{i}": item for i, item in enumerate(
                service.store.list("agent", project_id, p, 32))}
            if not roster:
                raise Problem("no_recipients", 409)
        options = {k: (v["display_name"] + " " + (v.get("description") or ""))[:450] for k, v in roster.items()}
        result = decisions.engine.decide(profile, body.text, "Choose the best recipient", options)
        with service.store.lock:
            if settings["revision"] != decisions.settings(p, project_id)["revision"]:
                raise Problem("revision_conflict", 412)
            if result["status"] == "recommended":
                agent = roster[result.pop("choice")]
                decisions.read(p, project_id, DecisionSource(kind="agent", id=agent["id"], revision=agent["revision"]))
                result["agent_id"] = agent["id"]
        return envelope(result)

    @app.get(base + "/decisions")
    async def listing(project_id: str, before: int | None = None, limit: int = Query(50, ge=1, le=200),
                p=Depends(principal)):
        return envelope(decisions.recent(p, project_id, before=before, limit=limit))

    @app.get(base + "/decisions:metrics")
    async def metrics(project_id: str, p=Depends(principal)):
        rows = decisions.recent(p, project_id)
        latencies = sorted(r["latency_ms"] for r in rows)
        outcomes = [r for r in rows if r.get("actual") and r.get("recommendation")]
        return envelope({"count": len(rows), "statuses": Counter(r["status"] for r in rows),
                         "by_strategy": Counter(r["strategy"] for r in rows),
                         "by_profile": Counter(r["profile"] for r in rows),
                         "observed_assignments": len(outcomes),
                         "matching_assignments": sum(r["actual"]["run_id"] == r["recommendation"]["run_id"]
                                                     for r in outcomes),
                         "p95_ms": latencies[(95 * len(rows) - 1) // 100] if rows else None,
                         "mean_latency_ms": sum(r["latency_ms"] for r in rows) / len(rows) if rows else None})

    @app.get(base + "/decisions:events")
    async def events(project_id: str, after: int | None = None, limit: int = Query(200, ge=1, le=200),
                     p=Depends(principal)):
        if after is None:
            return envelope({"cursor": decisions.event_cursor(p, project_id), "events": []})
        rows, last = decisions.events_after(p, project_id, after, limit)
        return envelope({"cursor": rows[-1]["ingestion_seq"] if rows else last, "events": [
            {"decision_id": r["id"], "strategy": r["strategy"], "status": r["status"], "mode": r["mode"],
             "origin_agent_id": r.get("origin_agent_id"),
             "agent_id": r["recommendation"]["agent_id"] if isinstance(r["recommendation"], dict) else None}
            for r in rows]})

    @app.get(base + "/decisions/{decision_id}")
    async def detail(project_id: str, decision_id: str, p=Depends(principal)):
        decisions.access(p, project_id)
        return envelope(decisions.authorized(p, project_id, decision_id))

    evaluate.hivemind_detached_work = True
    probe.hivemind_detached_work = True
    recipient.hivemind_detached_work = True
