# Security policy

Hivemind is a **local-first, single-owner reference
implementation** for the coordination of agents you control. It is not a
production multi-user service, a hardened sandbox, or an OS-level isolation
mechanism.

Default Compose publishes authenticated mobile HTTPS on all IPv4 interfaces
on port 8443 for paired Android devices. Local auto-login stays on loopback
port 8765. Pairing with the one-time desktop code or QR grants owner authority
for up to one year; review and disconnect phones in **Pair phone**. Use a
trusted LAN for first connection because the Android client saves the first
server key. Docker may mask remote addresses. Restrict incoming traffic at the
host or set `HIVEMIND_MOBILE_BIND=127.0.0.1` for loopback-only Compose access.

## Supported version

Alpha `0.1.4` on the default branch. Fixes land on `main`; pull the latest
commit rather than expecting backports.

## Trust boundary (what this software does and does not protect)

**It protects:**
- Canonical state, claims, and permissions against mistakes by agent code:
  every mutation rechecks the authenticated principal, current revision,
  claim ownership, and coordinator epoch server-side. Model output is treated
  as untrusted evidence, never as permission.
- Credentials: tokens are stored hashed; private worker configs are written
  to owner-only directories; no token is placed in URLs or MCP tool calls.

**It does not protect:**
- Against a hostile process running as the same OS user -- file reservations,
  tool-boundary guards, and process supervision are cooperative policy, **not
  a filesystem/network sandbox**. Use separate OS accounts or dedicated
  sandboxing for adversaries.
- Against exposing the service beyond its intended boundary: the `/v1` API and
  desktop local trust are designed for loopback, and local trust treats
  reachable peers as the owner. Default Compose publishes an authenticated
  mobile HTTPS proxy on 8443 for paired phones; this is a single-owner LAN
  proxy, not remote TLS deployment, enterprise identity, or multi-tenant
  authorization. Keep the mobile port on a trusted LAN (or set
  `HIVEMIND_MOBILE_BIND=127.0.0.1`), never forward it from the internet, and
  remember paired phones carry owner authority and the Android client trusts
  the first server key per private IP.
- Model providers, Git remotes, or message contents from being seen by the
  configured services themselves.

`docs/limitations.md` records every unvalidated boundary in detail.

## Reporting a vulnerability

Open a GitHub security advisory (Security → Report a vulnerability), or open
a regular issue prefixed `security:` if you cannot use advisories. Include:
affected endpoint/module, reproduction, and impact. Do not include live
credentials, real private data, or exploit payloads that leak third-party
terms. We aim to acknowledge reports within 7 days; alpha fixes are
best-effort on `main`.