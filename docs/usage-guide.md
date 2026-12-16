# Usage guide endpoint

`GET /v1/usage` returns a structured how-to-use guide for Hivemind derived from the
repository root `AGENTS.md`. It answers the practical onboarding question for agents and
developers: what Hivemind is, the core principles, the standard change workflow, local
environment and commands, `/v1` API conventions and discovery endpoints, hard repository
rules, the common-task map and where the detailed docs live.

## Authentication and authority

- Requires any authenticated principal (bearer token or same-origin dashboard session).
  An unauthenticated request returns `401 authentication_required`.
- No project access is required: the content is global product guidance.
- Read-only: the route reads no project rows, writes nothing and registers no table or
  migration. It is served inside the standard Hivemind response envelope.
- **Descriptive only.** The payload confers no permissions, scopes, roles or authority.
  Server-side authorization, revision, epoch, lease and visibility checks remain
  authoritative. The content may lag the current repository or deployment configuration;
  consult `AGENTS.md` and `docs/` for the full current guidance.

## Response shape

The envelope wraps `data` with these top-level fields:

| Field | Content |
| --- | --- |
| `schema_version` | `1` |
| `name`, `summary`, `what_it_is` | Product identity and scope |
| `principles` | Untrusted model output, idempotent evidence-backed commands, opt-in automation, single-owner local-first reference shape (loopback API/desktop by default; default Compose adds authenticated mobile HTTPS on 8443 for paired phones on a trusted LAN) |
| `workflow` | Ordered change workflow (read first, minimal change, implement, test including denial paths, docs/specs, verify for real, local commit only, report) |
| `verification_matrix` | Gates per change type |
| `environment` | Python/venv note, Windows git-bash quirks, commands for pytest, ruff, `serve_ui.py`, `hivemind serve`, dashboard build/Playwright, spec export and Docker build |
| `api` | `/v1` base, envelope shape, authentication, idempotency, discovery endpoints and resource areas |
| `rules` | Hard rules and conventions (dashes, no push, honesty, secrets/ignored paths, storage/migrations, capability registration, attachments, Workfloor, example workspace, frontend) |
| `common_tasks` | Task-to-files map for common changes |
| `docs` | Key documentation paths |
| `source` | `AGENTS.md` path plus the descriptive-only note |
| `content_digest` | SHA-256 over the repository-canonical JSON (`storage.digest`) of the payload without the digest |

The guide is contributor/operator-oriented (it summarizes the repository `AGENTS.md` workflow
and conventions); runtime project usage should combine it with `GET /v1/tool-context` and the
generated OpenAPI schema.

## Related discovery surfaces

- `GET /.well-known/hivemind` -- protocol, capabilities and auth schemes.
- `GET /v1/tool-context` -- per-operation contracts and authority notes.
- `GET /openapi.json` -- generated HTTP schema.

The operation descriptor in `/v1/tool-context` is generated from the route handler
docstring, so the endpoint's description and authority caveat stay visible in the manifest.
