# Memory steward

`hivemind/memory_steward.py` is an opt-in, read-only advisory surface for memory
hygiene. It reads visible verified memories, tokenizes titles and content, and groups
pairs whose Jaccard overlap meets a requested threshold into duplicate-wording
clusters for an operator to inspect. It never creates disputes, merges, verifies,
rejects or invalidates a memory; operators act through the existing memory lifecycle
routes.

The capability is opt-in and **disabled by default**. The route is registered either
way; a disabled policy returns `{"enabled": false, "clusters": []}` after the normal
authorization and bounds checks.

## Default off and install

```python
from hivemind import memory_steward

memory_steward.install(app, service, principal, command, envelope,
                       policy=memory_steward.MemoryStewardPolicy(enabled=True))
```

Or through the application factory:

```python
from hivemind.api import create_app
from hivemind.memory_steward import MemoryStewardPolicy

app = create_app(
    "private-service-data",
    capability_options={"memory_steward": {"policy": MemoryStewardPolicy(enabled=True)}},
)
```

Integration configuration accepts `memory_steward.policy` with only the strict boolean
`enabled` key. `MemoryStewardPolicy` defaults to `enabled=False`.

## Suggestions endpoint

`GET /v1/projects/{project_id}/memory-steward:suggestions`

Query parameters:

| Parameter | Default | Bounds |
| --- | --- | --- |
| `threshold` | `0.5` | 0.1..1.0 |
| `limit` | `20` | 1..50 |

The route is read-only and accepts no `Idempotency-Key`. FastAPI validates the
`Query(ge/le)` bounds before the handler runs, so malformed or out-of-range query
parameters (`threshold` or `limit`, including `NaN`) fail with `422` before any
membership or role check. With valid query parameters the authorization order is
deliberate: `project_access` first (`404` for non-members, even when the policy is
disabled), then admin or human operator role (`403` for observers and agents), and only
then the disabled policy shape. A non-member with valid parameters never learns whether
the steward is enabled.

Only memories that `store.list` returns as currently visible to the caller and whose
`store.memory_state` is `verified` participate; expired, not-yet-valid, disputed or
invalidated memories are excluded. At most 500 visible memories are scanned per call.

Response:

```json
{
  "enabled": true,
  "threshold": 0.5,
  "clusters": [
    {
      "memory_ids": ["memory_a", "memory_b"],
      "titles": ["First title", "Second title"],
      "shared_tokens": ["deploy", "rollback", "release"]
    }
  ]
}
```

Clusters are sorted by their first memory id and capped at `limit`.

## Token rules and clustering

- Text is the memory title plus the content: `content.text` when present, otherwise
  concatenated text segments. `agent_mention` and other segment kinds are ignored.
- Text is lowercased and tokenized with the fixed regex `[a-z0-9]{4,}`. Tokens shorter
  than four characters are ignored.
- Memories with fewer than 3 tokens are skipped.
- The similarity score for a pair is `len(shared) / len(union)` (Jaccard over token
  sets). A pair joins the same cluster when its score is greater than or equal to
  `threshold`.
- Clustering uses union-find over meeting pairs, so clusters can chain transitively.
- Each cluster reports its sorted memory ids, titles ordered by memory id, and sorted
  shared tokens from its meeting pairs, capped at 32 token names.
- Groups with fewer than 2 memories are dropped.

There is no embedding, semantic model, synonym expansion, stemming or LLM call.

## Memory review Duplicates perspective

The dashboard **Memory review** view (`/projects/<id>/memories`) includes a sixth
perspective, **Duplicates**, for admin and human operators. Observers and other roles
do not see the tab; an observer's suggestions call answers `403 forbidden` before the
disabled policy shape is disclosed. See
[dashboard automation](dashboard-automation.md).

- Selecting the tab calls `GET /v1/projects/{id}/memory-steward:suggestions` with
  `threshold` and `limit=20`. The threshold select offers 30%, 50%, 70% and 100%
  shared wording (`0.3`, `0.5`, `0.7`, `1.0`) and defaults to `0.5`; the API accepts a
  continuous `0.1..1.0` range.
- The pane labels the view advisory only (`Advisory only. No memory was changed,
  merged or verified.`). Clusters show member titles and ids plus shared tokens.
  **Open memory** switches to the memories perspective and sets the memory filter to
  that id; **Refresh** reloads suggestions.
- A disabled policy shows `Memory steward is disabled. Enable the memory_steward
  policy in the integration configuration.`; no matches shows `No duplicate wording
  candidates met this threshold. Nothing was changed.`
- There are no mutation controls on the tab: it never merges, disputes, verifies,
  rejects or edits memory. Operators act through the ordinary memory lifecycle routes.

## Dispute-review notifications

Independently of the steward policy, reviewing a memory dispute now notifies a
reporting agent when one is attributable. A `MemoryDisputeReview` decision is one of
`confirm`, `dismiss`, `prefer_left` or `prefer_right`. For every review decision
(including `dismiss`, `prefer_left` and `prefer_right`), the service resolves the dispute
owner principal, and if that principal is bound to an agent it creates one private
`notification` for that agent:

- `type: "memory_dispute_review"`, `state: "available"`;
- `recipient_agent_id` is the reporting agent;
- `project_id` is the dispute's project;
- `subject_id` is the dispute id, `subject_kind: "memory_dispute"`,
  `subject_revision` is the saved dispute revision;
- `decision` is the review decision (`confirm`, `dismiss`, `prefer_left` or
  `prefer_right`);
- `expires_at` is 24 hours after creation.

The reporter is the dispute owner principal because `MemoryDisputeCreate` carries no
separate reporter field. Principals without an agent (human, admin or operator) receive
no notification. The notice is readable only by that agent. `notification_get`
special-cases only `memory_review`; a `memory_dispute_review` notice is subject to
recipient, state and expiry checks (24 hour expiry) only and has no subject or source
freshness recheck.

## Honest limits

- **Advisory groups only.** The steward never merges memories, creates or reviews
  disputes, verifies, rejects, edits or invalidates anything. It writes no canonical
  rows.
- **Operator read-only.** Admin or human operators only; other roles answer 403 before
  the disabled shape is disclosed. The dashboard Duplicates perspective is hidden for
  observers, who also get 403 from the suggestions endpoint.
- **Coarse token matching.** Exact lowercase `[a-z0-9]{4,}` token overlap with a fixed
  Jaccard threshold; no stemming, synonyms, embeddings or language handling beyond
  ASCII tokens. Similar wording is a hint for human review, not evidence of duplication.
- **Bounded scan.** At most 500 visible verified memories are compared per call and
  pair comparison is quadratic in that bound; clusters are capped at `limit` and shared
  token names at 32. Truncation is implicit in those bounds, not reported.
- **Verified only.** Proposed, disputed, expired or invalidated memories never appear.
- **Opt-in and default off.** Disabled responses are explicit.

See [memory lifecycle](memory-lifecycle.md) for the review, dispute and verification
routes operators use to act on a suggestion.
