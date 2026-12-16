# Hivemind handoff

## Stopping point

Shared workspace editing and operator attribution are implemented locally on main.
The prior commit was 8fce2fa (individual phone disconnection). This handoff is
committed with the implementation. Use git log -1 for the hash. Nothing was pushed.
No existing deployment was updated. Rebuild the server and dashboard together
with `docker compose up -d --build` when ready to deploy. No APK update is required.

## User intent and decisions

The user wants several people using one workspace simultaneously from phones or
browser instances. They asked for a recommendation. The chosen design is shared
agent settings and shared chat with separate page drafts and browser-local notes.
This is still a single-owner system. Paired phones have owner authority. The
hashes identify profiles and instances for attribution only. They are not separate
accounts, permissions, or private conversations. Different people on one computer
should use different browser profiles. Tabs share login and logout.

## Implementation

- hivemind/dashboard_identity.py, api.py and phone_pairing.py derive profile and
  page hashes and bind dashboard CSRF tokens to the current session and instance.
  The HttpOnly profile cookie lasts up to a year. Clearing site data changes the
  profile. Legacy clients without the instance header keep rotating CSRF.
- dashboard/src/api.ts creates a random instance on page load. The shell and
  standalone Workfloor coordinate cookie bootstrap with Web Locks when available.
- Workfloor operator messages and board posts carry server-derived sender hashes.
  Comms, activity, station bubbles, board and thread labels distinguish senders.
  Workfloor layout settings show the short IDs. Old rows lack attribution.
- Select an agent station, expand Settings & notes, then Edit shared settings.
  AgentSettings.tsx uses existing GET and PATCH agent endpoints, compares the
  starting draft with current values, merges non-overlapping edits and prompts for
  conflicting fields. A final revision race returns 412 and preserves the draft.
  Only display name, description and room are editable here. Runtime permissions
  and instructions are unchanged. Notes live in localStorage per profile and agent.
- See docs/dashboard-live-studio.md and docs/endpoints.md. API metadata regenerated.

## Verification

- 47 backend checks passed covering dashboard identity, Workfloor chat, phone
  pairing, local trust, core and conformance. Final 15-test subset and Ruff passed.
- Dashboard TypeScript and production build passed. Initial 137-test Playwright
  run had 135 passes and two failures. Fixed a selector matching the hidden pairing
  dialog and a 1024px header overflow. All 48 checks in the affected dashboard
  suites passed on rerun. The entire 137-test set was not repeated after fixes.
- Inspected 1280x900 shared editor and 390x844 local note screenshots. Backend
  concurrency test uses independent cookies on one server event loop. No physical
  Android or two-device deployment test. Full repository pytest was not run.

## Suggested next checks

1. Pair two physical devices on a trusted network. Verify distinct IDs, simultaneous
   sends, reload, overlapping edits, independent notes and phone revocation.
2. Rerun all dashboard tests and full offline pytest. On this Windows machine
   Playwright's fixture can hang at shutdown. Prior runs started the repository
   browser fixture separately with an isolated Playwright config and one worker.
3. If the user wants real multi-user security, design scoped human principals,
   per-user read markers and access policies before changing owner permissions.
   Current read markers remain principal-scoped. Local notes are not encrypted.
4. Do not push or replace running containers without explicit permission.
