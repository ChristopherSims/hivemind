"""Opt-in independent review routing. Operator checks, never producer-reported passes."""
import json
from dataclasses import dataclass
import time

from fastapi import Depends, Header
from pydantic import Field

from . import models as m
from .storage import Problem, uid
from .verification import VERIFICATION_KIND, ReviewDecision, ReviewerAssignment, TrustedCheck

MAX_EXCLUDED_REVIEWERS = 128
MAX_REVIEWS_PER_REVIEWER_PER_TICK = 16
# Default per-tick workload cap per reviewer. Existing callers that omit the new
# fields keep the same single-review-per-verification semantics unless more than
# two pending reviews would be decided by the same reviewer in one tick.
DEFAULT_MAX_REVIEWS_PER_REVIEWER_PER_TICK = 2
REVIEWER_STATS_SCAN_LIMIT = 1000
REVIEWER_STATS_RAW_SCAN_LIMIT = REVIEWER_STATS_SCAN_LIMIT * 4
DECISION_BUCKETS = ("verified", "rejected", "needs_corrections", "pending")


@dataclass(frozen=True)
class ReviewPolicy:
    enabled: bool = False
    reviewer_principal_ids: tuple[str, ...] = ()
    checks: tuple[str, ...] = ()
    operator_principal_id: str | None = None
    interval_seconds: float = 30
    excluded_reviewer_agent_ids: tuple[str, ...] = ()
    max_reviews_per_reviewer_per_tick: int = DEFAULT_MAX_REVIEWS_PER_REVIEWER_PER_TICK

    def __post_init__(self):
        excluded = self.excluded_reviewer_agent_ids
        if not isinstance(excluded, tuple):
            raise ValueError("excluded_reviewer_agent_ids must be a tuple of agent ids")
        if len(excluded) > MAX_EXCLUDED_REVIEWERS:
            raise ValueError("excluded_reviewer_agent_ids exceeds the maximum of 128")
        if len(set(excluded)) != len(excluded):
            raise ValueError("excluded_reviewer_agent_ids must be unique")
        for item in excluded:
            if not isinstance(item, str) or not item or len(item) > 128:
                raise ValueError("excluded_reviewer_agent_ids must be non-empty strings under 128 characters")
        cap = self.max_reviews_per_reviewer_per_tick
        if (not isinstance(cap, int) or isinstance(cap, bool)
                or not 1 <= cap <= MAX_REVIEWS_PER_REVIEWER_PER_TICK):
            raise ValueError("max_reviews_per_reviewer_per_tick must be between 1 and 16")


class ReviewTick(m.Model):
    project_id: m.ID
    limit: int = Field(default=4, ge=1, le=16)


class ReviewPreview(m.Model):
    project_id: m.ID
    task_id: m.ID | None = None
    limit: int = Field(default=8, ge=1, le=16)


PREVIEW_ITEM_NOTE = ("Advisory preview only. No reviewer was assigned, no check run, "
                     "no decision recorded.")
PREVIEW_NOTE = "Preview only: reviewers, checks and triage suggestions were not applied."


class ReviewAutomation:
    def __init__(self, app, service, policy=None):
        self.app, self.service, self.store = app, service, service.store
        self.policy = policy or ReviewPolicy()
        if not 1 <= self.policy.interval_seconds <= 3600:
            raise ValueError("Invalid review interval")
        self._next_tick = 0

    def scheduled_tick(self):
        if not self.policy.enabled or not self.policy.operator_principal_id or time.monotonic() < self._next_tick:
            return
        self._next_tick = time.monotonic() + self.policy.interval_seconds
        with self.store.lock:
            row = self.store.db.execute("SELECT * FROM principals WHERE id=?",
                                        (self.policy.operator_principal_id,)).fetchone()
            if not row:
                return
            principal = dict(row)
            body = ReviewTick(project_id=principal["project"])
            return self.service.mutate(principal, "scheduled-review-tick", uid("review_tick"),
                                       body.model_dump(), lambda: self.tick(principal, body))

    def _reviewers(self, project, producer, verification=None):
        excluded = set(self.policy.excluded_reviewer_agent_ids)
        recused = set()
        if verification is not None:
            raw = verification.get("recused_reviewer_agent_ids")
            if isinstance(raw, list):
                recused = {item for item in raw if isinstance(item, str)}
        result = []
        for identifier in self.policy.reviewer_principal_ids:
            row = self.store.db.execute("SELECT * FROM principals WHERE id=?", (identifier,)).fetchone()
            if (row and row["role"] == "agent" and row["project"] == project and row["agent"] != producer
                    and row["agent"] not in excluded and row["agent"] not in recused):
                result.append(dict(row))
        return sorted(result, key=lambda item: item["agent"])

    def _eligible_reviewers(self, principal, project, producer, verification=None):
        """Reviewer principals with display names, never exposing token hashes."""
        eligible = []
        for row in self._reviewers(project, producer, verification):
            display_name = row["agent"]
            try:
                agent = self.store.get(row["agent"], principal, "agent")
                display_name = agent.get("display_name") or row["agent"]
            except Problem:
                display_name = row["agent"]
            eligible.append({"principal_id": row["id"], "agent_id": row["agent"],
                             "display_name": display_name})
        return eligible

    def _triage(self, principal, project, verification):
        """Advisory triage suggestion; never persisted and never required to answer."""
        if principal["role"] != "admin":
            return None
        decisions = getattr(self.service, "decisions", None)
        triage_review = getattr(decisions, "triage_review", None)
        if not callable(triage_review):
            return None
        try:
            result = triage_review(principal, project, verification)
        except Problem as error:
            return {"unavailable": True, "reason": error.code}
        except Exception:
            return {"unavailable": True, "reason": "triage_failed"}
        if not isinstance(result, dict):
            return {"unavailable": True, "reason": "triage_failed"}
        return result

    def _triage_budget(self):
        """Bound total admin triage work per preview to one model timeout plus a small margin."""
        decisions = getattr(self.service, "decisions", None)
        policy = getattr(decisions, "policy", None)
        timeout_ms = getattr(policy, "timeout_ms", None)
        timeout_s = (timeout_ms / 1000 if isinstance(timeout_ms, (int, float))
                     and not isinstance(timeout_ms, bool) and timeout_ms > 0 else 0.0)
        return max(0.1, min(5.0, timeout_s + 0.05))

    def preview(self, principal, request):
        """Read-only advisory preview of pending reviews, eligible reviewers and triage.

        Works whether or not the policy is enabled and whether or not a trusted verifier is
        available. It assigns no reviewer, runs no check, records no decision and writes nothing.
        Admin triage stops once the short overall budget is spent; remaining items report
        ``triage: {"unavailable": true, "reason": "preview_deadline"}``.
        """
        if principal["role"] not in ("admin", "human"):
            raise Problem("review_operator_required", 403)
        domain = getattr(self.app.state, "verification", None)
        if domain is None:
            raise Problem("verification_unavailable", 503)
        with self.store.lock:
            self.service.project_access(principal, request.project_id)
            pending = domain.list(principal, request.project_id, task_id=request.task_id,
                                  status="pending")["verifications"][:request.limit]
            prepared = [(original, self._eligible_reviewers(
                principal, request.project_id, original.get("agent_id"), original)) for original in pending]
        deadline = time.monotonic() + self._triage_budget()
        items = []
        for original, eligible in prepared:
            triage = None
            if principal["role"] == "admin":
                triage = ({"unavailable": True, "reason": "preview_deadline"}
                          if time.monotonic() >= deadline
                          else self._triage(principal, request.project_id, original))
            item = {
                "verification_id": original["id"], "task_id": original["task_id"],
                "title": original["title"], "status": original["status"],
                "producer_agent_id": original.get("agent_id"),
                "assigned_reviewer_agent_id": original.get("reviewer_agent_id"),
                "eligible_reviewers": eligible,
                "required_checks": list(self.policy.checks),
                "triage": triage,
                "evidence_available": original.get("evidence_available", True),
                "test_evidence": [{"name": item.get("name"), "outcome": item.get("outcome")}
                                  for item in (original.get("test_evidence") or [])[:16]],
                "note": PREVIEW_ITEM_NOTE,
            }
            required = domain._required(original)
            if required > 1:
                # Quorum snapshots are reported only when they differ from the single-review default.
                item["required_reviews"] = required
            items.append(item)
        return {
            "policy": {"enabled": bool(self.policy.enabled),
                       "required_checks": list(self.policy.checks),
                       "reviewer_pool_size": len(self.policy.reviewer_principal_ids),
                       "independent_review_required": True, "self_review_excluded": True},
            "items": items,
            "note": PREVIEW_NOTE,
        }

    def _record_checks(self, domain, principal, current, verifier):
        names = {item["name"] for item in current.get("checks", [])}
        for name in self.policy.checks:
            if name not in names:
                current = domain.record_check(principal, current["id"], TrustedCheck(
                    expected_revision=current["revision"], check_name=name), verifier=verifier)
        return current

    def tick(self, principal, request):
        if principal["role"] not in ("admin", "human"):
            raise Problem("review_operator_required", 403)
        self.service.project_access(principal, request.project_id)
        if not self.policy.enabled:
            raise Problem("review_automation_disabled")
        domain = self.app.state.verification
        verifier = getattr(self.app.state, "trusted_verifier", None) or domain.verifier
        if verifier is None or not self.policy.checks:
            raise Problem("trusted_verifier_unavailable", 503)
        results = []
        decided_by_reviewer = {}
        cap = self.policy.max_reviews_per_reviewer_per_tick
        for original in domain.list(principal, request.project_id, status="pending")["verifications"][:request.limit]:
            required = domain._required(original)
            reviewers = self._reviewers(request.project_id, original["agent_id"], original)
            if required <= 1:
                if not reviewers:
                    results.append({"id": original["id"], "state": "waiting_independent_reviewer"})
                    continue
                if original["evidence_unavailable"]:
                    results.append({"id": original["id"], "state": "evidence_unavailable"})
                    continue
                eligible = [item for item in reviewers
                            if decided_by_reviewer.get(item["agent"], 0) < cap]
                if not eligible:
                    results.append({"id": original["id"], "state": "waiting_independent_reviewer"})
                    continue
                reviewer = next((item for item in eligible if item["agent"] == original.get("reviewer_agent_id")),
                                eligible[0])
                current = original
                if current.get("reviewer_agent_id") != reviewer["agent"]:
                    current = domain.assign_reviewer(principal, current["id"], ReviewerAssignment(
                        expected_revision=current["revision"], reviewer_agent_id=reviewer["agent"]))
                current = self._record_checks(domain, principal, current, verifier)
                passing = (all(item["ok"] for item in current["checks"])
                           and not any(item["outcome"] == "fail" for item in current["test_evidence"]))
                decision = "verified" if passing else (
                    "rejected" if current["corrections"]["cycles"] >= domain.max_cycles else "needs_corrections")
                current = domain.decide(reviewer, current["id"], ReviewDecision(
                    expected_revision=current["revision"], decision=decision,
                    reason="Configured independent review and trusted local checks",
                    correction_items=[] if decision != "needs_corrections" else ["Resolve configured check failures"]))
                decided_by_reviewer[reviewer["agent"]] = decided_by_reviewer.get(reviewer["agent"], 0) + 1
                results.append({"id": current["id"], "state": current["status"],
                                "correction_ids": current["corrections"]["open_ids"]})
                continue
            if not reviewers:
                results.append({"id": original["id"], "state": "waiting_review_quorum",
                                "eligible": 0, "required": required})
                continue
            if original["evidence_unavailable"]:
                results.append({"id": original["id"], "state": "evidence_unavailable"})
                continue
            available = [item for item in reviewers
                         if decided_by_reviewer.get(item["agent"], 0) < cap]
            assigned = domain._assigned(original)
            ordered = ([item for item in available if item["agent"] in assigned]
                       + [item for item in available if item["agent"] not in assigned])
            candidates = ordered[:required]
            if len(candidates) < required:
                results.append({"id": original["id"], "state": "waiting_review_quorum",
                                "eligible": len(candidates), "required": required})
                continue
            current = original
            for candidate in candidates:
                assigned_now = domain._assigned(current)
                if candidate["agent"] in assigned_now or len(assigned_now) >= required:
                    continue
                current = domain.assign_reviewer(principal, current["id"], ReviewerAssignment(
                    expected_revision=current["revision"], reviewer_agent_id=candidate["agent"]))
            current_assigned = set(domain._assigned(current))
            voters = [item for item in candidates if item["agent"] in current_assigned]
            if len(voters) < required:
                results.append({"id": current["id"], "state": "waiting_review_quorum",
                                "eligible": len(voters), "required": required})
                continue
            # Recording a trusted check clears review_votes, so assign and check before voting.
            current = self._record_checks(domain, principal, current, verifier)
            passing = (all(item["ok"] for item in current["checks"])
                       and not any(item["outcome"] == "fail" for item in current["test_evidence"]))
            decision = "verified" if passing else (
                "rejected" if current["corrections"]["cycles"] >= domain.max_cycles else "needs_corrections")
            voted = {vote.get("reviewer_agent_id") for vote in domain._votes(current)}
            for reviewer in voters:
                if reviewer["agent"] in voted:
                    continue
                current = domain.decide(reviewer, current["id"], ReviewDecision(
                    expected_revision=current["revision"], decision=decision,
                    reason="Configured independent review and trusted local checks",
                    correction_items=[] if decision != "needs_corrections" else ["Resolve configured check failures"],
                    reviewer_agent_id=reviewer["agent"]))
                decided_by_reviewer[reviewer["agent"]] = decided_by_reviewer.get(reviewer["agent"], 0) + 1
                if current["status"] != "pending":
                    break
            results.append({"id": current["id"], "state": current["status"],
                            "votes": len(domain._votes(current)), "required": required,
                            "correction_ids": current["corrections"]["open_ids"]})
        return {"results": results}

    def reviewer_stats(self, principal, project_id):
        """Read-only per-reviewer workload counts for visible project verifications.

        Every row with a non-null reviewer_agent_id increments ``assigned`` and exactly one
        decision bucket: ``verified``, ``rejected``, ``needs_corrections``, or ``pending``
        (all non-decided and unexpected statuses). No score, ranking or model output.
        """
        self.service.project_access(principal, project_id)
        if principal["role"] not in ("admin", "human"):
            raise Problem("review_operator_required", 403)
        visible = []
        with self.store.lock:
            cursor = self.store.db.execute(
                "SELECT * FROM resources WHERE kind=? AND project=? AND deleted=0 "
                "ORDER BY seq DESC LIMIT ?",
                (VERIFICATION_KIND, project_id, REVIEWER_STATS_RAW_SCAN_LIMIT + 1))
            try:
                raw_rows = cursor.fetchall()
            finally:
                cursor.close()
        raw_truncated = len(raw_rows) > REVIEWER_STATS_RAW_SCAN_LIMIT
        for row in raw_rows[:REVIEWER_STATS_RAW_SCAN_LIMIT]:
            if not self.store.visible(row, principal):
                continue
            visible.append(json.loads(row["body"]))
            if len(visible) > REVIEWER_STATS_SCAN_LIMIT:
                break
        truncated = raw_truncated or len(visible) > REVIEWER_STATS_SCAN_LIMIT
        reviewers = {}
        for body in visible[:REVIEWER_STATS_SCAN_LIMIT]:
            agent_id = body.get("reviewer_agent_id")
            if not agent_id:
                continue
            entry = reviewers.setdefault(agent_id, {
                "agent_id": agent_id, "assigned": 0,
                "decisions": {bucket: 0 for bucket in DECISION_BUCKETS}})
            entry["assigned"] += 1
            status = body.get("status")
            bucket = status if status in ("verified", "rejected", "needs_corrections") else "pending"
            entry["decisions"][bucket] += 1
        return {"project_id": project_id,
                "reviewers": [reviewers[key] for key in sorted(reviewers)],
                "truncated": truncated}


def install(app, service, principal, command, envelope, *, policy=None):
    from .capabilities import replace_routes
    replace_routes(app, __name__)
    automation = ReviewAutomation(app, service, policy)
    app.state.review_automation = automation
    @app.post("/v1/review-automation:tick")
    async def review_tick(body: ReviewTick, p=Depends(principal), idempotency_key: str | None = Header(None)):
        return command(p, "review-automation-tick", idempotency_key, body, lambda: automation.tick(p, body))

    @app.post("/v1/review-automation:preview")
    def review_preview(body: ReviewPreview, p=Depends(principal)):
        """Advisory triage preview of pending independent reviews; never mutates state.

        Preconditions: the caller is an admin or human principal with access to
        ``body.project_id`` and the verification domain is installed. The configured review
        policy is reported as-is, including when automation is disabled, and triage output is
        advisory evidence only.

        Denials: agent and other non-operator roles receive ``review_operator_required`` (403);
        principals without project access are refused by project access (404 for non-admins).
        No reviewer is assigned, no trusted check is run, and no decision is recorded.
        """
        return envelope(automation.preview(p, body))
    review_preview.hivemind_detached_work = True

    @app.get("/v1/projects/{project_id}/reviewer-stats")
    async def reviewer_stats(project_id: str, p=Depends(principal)):
        """Read-only workload counts per reviewer for visible project verifications."""
        return envelope(automation.reviewer_stats(p, project_id))
    return automation
