"""Single-use desktop approval for revocable phone sessions.

Pending and completed pairing state lives in this process's memory and is keyed by
the issuing desktop session hash, so concurrent desktop sessions pair independently.
Durable desktop and paired phone sessions still live in the canonical store. Run
pairing behind a single API worker (or sticky worker routing): another process does
not share pending codes or completed pairing status.
"""
import asyncio
import base64
import hashlib
import os
import secrets
import socket
import ssl
import time

from fastapi import Depends, Request
from pydantic import Field

from .capabilities import replace_routes
from .dashboard_identity import session_response
from .models import Model
from .storage import Problem

PHONE_TTL = 365 * 86400


def proxy_fingerprint():
    # Caddy shares this network namespace. Read only its public leaf over loopback.
    if os.environ.get("HIVEMIND_PAIR_PROXY") != "1":
        return None
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    try:
        with socket.create_connection(("127.0.0.1", 8443), timeout=2) as sock:
            with context.wrap_socket(sock) as tls:
                digest = hashlib.sha256(tls.getpeercert(binary_form=True)).digest()
                return base64.b64encode(digest).decode("ascii")
    except OSError:
        return None


class PhoneCode(Model):
    code: str = Field(pattern=r"^[0-9]{8}$")


def install(app, service, principal, command, envelope, **options):
    from .api import hash_token, session_hash

    replace_routes(app, __name__)
    store = service.store
    # Both maps are process-local and keyed by the issuing desktop session hash.
    # A different process or worker does not see them, so pairing requires a single
    # API worker (or sticky routing for pairing requests).
    pending = {}    # issuer session hash -> one live 120-second pairing attempt
    completed = {}  # issuer session hash -> pairing bound to one phone session hash

    def desktop(request, p):
        cookie = request.cookies.get("hivemind_session", "")
        if (p["role"] != "admin" or not cookie or cookie.startswith("phone.")
                or request.headers.get("authorization") or request.url.scheme != "http"
                or request.url.hostname not in {"localhost", "127.0.0.1", "::1"}):
            raise Problem("desktop_admin_required", 403)
        return session_hash(cookie)

    @app.post("/v1/phone-pairing")
    async def issue(request: Request, p=Depends(principal)):
        issuer = desktop(request, p)
        fingerprint = await asyncio.to_thread(proxy_fingerprint)
        code = f"{secrets.randbelow(100_000_000):08d}"
        pairing_id = secrets.token_hex(16)
        with store.lock:
            pending[issuer] = {"pairing_id": pairing_id, "digest": hash_token(code), "issuer": issuer,
                               "principal": p["id"], "until": time.monotonic() + 120, "attempts": 5}
            completed.pop(issuer, None)
        return envelope({"pairing_id": pairing_id, "code": code, "expires_in": 120, "fingerprint": fingerprint,
                         "host": os.environ.get("HIVEMIND_PAIR_HOST", "")})

    @app.get("/v1/phone-pairing")
    async def status(request: Request, p=Depends(principal)):
        issuer = desktop(request, p)
        with store.lock:
            done = completed.get(issuer)
            if done is not None:
                # Paired is honest only while the completed phone session still exists.
                active = store.db.execute(
                    "SELECT 1 FROM sessions WHERE hash=? AND principal=? AND expires>?",
                    (done["phone_hash"], done["principal"], time.time())).fetchone()
                if active:
                    return envelope({"pairing_id": done["pairing_id"], "status": "paired"})
                completed.pop(issuer, None)
            item = pending.get(issuer)
            if item is not None:
                if item["attempts"] and item["until"] > time.monotonic():
                    return envelope({"pairing_id": item["pairing_id"], "status": "pending"})
                pending.pop(issuer, None)
            return envelope({"pairing_id": None, "status": "inactive"})

    @app.post("/v1/phone-pairing/redeem")
    async def redeem(request: Request, body: PhoneCode):
        if request.url.scheme != "https":
            raise Problem("https_required", 403)
        digest = hash_token(body.code)
        with store.lock:
            with store.transaction():
                now = time.monotonic()
                for key, item in list(pending.items()):
                    if item["until"] <= now or not item["attempts"]:
                        pending.pop(key, None)
                if not pending:
                    raise Problem("invalid_or_expired_code", 401)
                matched = next((key for key, item in pending.items()
                                if secrets.compare_digest(item["digest"], digest)), None)
                if matched is None:
                    # A wrong code counts against every live code, matching the
                    # five-attempt bound without revealing which code was meant.
                    for item in pending.values():
                        item["attempts"] -= 1
                    raise Problem("invalid_or_expired_code", 401)
                attempt = pending.pop(matched)
                attempt["attempts"] -= 1
                owner = attempt["principal"]
                pairing_id, issuer = attempt["pairing_id"], attempt["issuer"]
                active = store.db.execute(
                    "SELECT 1 FROM sessions s JOIN principals p ON p.id=s.principal "
                    "WHERE s.hash=? AND s.principal=? AND s.expires>? AND p.role='admin'",
                    (issuer, owner, time.time())).fetchone()
                if not active:
                    raise Problem("invalid_or_expired_code", 401)
                session = "phone." + secrets.token_urlsafe(32)
                csrf = secrets.token_urlsafe(32)
                store.db.execute("INSERT INTO sessions VALUES(?,?,?,?)",
                                 (session_hash(session), owner, hash_token(csrf), time.time() + PHONE_TTL))
            # Still under the outer store lock, after the transaction committed:
            # bind completion to this exact pairing and issuer so a concurrent
            # issue on another desktop session, or on this one after commit,
            # cannot lose or misattribute the completion.
            completed[issuer] = {"pairing_id": pairing_id, "issuer": issuer, "principal": owner,
                                 "phone_hash": session_hash(session)}
        response = session_response(request, owner, "admin", session, csrf, envelope)
        response.set_cookie("hivemind_session", session, httponly=True, secure=True,
                            samesite="strict", max_age=PHONE_TTL)
        return response

    def phones(owner):
        # Derive a separate public identifier so legacy sessions need no migration.
        rows = store.db.execute(
            "SELECT hash, expires FROM sessions WHERE principal=? AND hash LIKE 'phone:%' "
            "AND expires>? ORDER BY expires DESC", (owner, time.time()))
        for row in rows:
            yield hash_token("pairing-id:" + row["hash"])[:32], row

    @app.get("/v1/phone-pairing/phones")
    async def list_phones(request: Request, p=Depends(principal)):
        desktop(request, p)
        with store.lock:
            return envelope([{"id": key, "paired_at": row["expires"] - PHONE_TTL}
                             for key, row in phones(p["id"])])

    @app.delete("/v1/phone-pairing/phones/{phone_id}")
    async def disconnect_phone(phone_id: str, request: Request, p=Depends(principal)):
        desktop(request, p)
        with store.transaction():
            target = next((row["hash"] for key, row in phones(p["id"]) if key == phone_id), None)
            if target is None:
                raise Problem("paired_phone_not_found", 404)
            store.db.execute("DELETE FROM sessions WHERE principal=? AND hash=?", (p["id"], target))
            for key, done in list(completed.items()):
                if done.get("phone_hash") == target:
                    completed.pop(key, None)
        return envelope({"disconnected": 1})

    @app.delete("/v1/phone-pairing")
    async def disconnect(request: Request, p=Depends(principal)):
        issuer = desktop(request, p)
        now = time.time()
        with store.lock:
            with store.transaction():
                pending.pop(issuer, None)
                count = store.db.execute(
                    "SELECT COUNT(*) FROM sessions WHERE principal=? AND hash LIKE 'phone:%' "
                    "AND expires>?", (p["id"], now)).fetchone()[0]
                # Delete expired rows too, but count only phones that were still visible.
                store.db.execute("DELETE FROM sessions WHERE principal=? AND hash LIKE 'phone:%'",
                                 (p["id"],))
            for key, done in list(completed.items()):
                if key == issuer or done.get("principal") == p["id"]:
                    completed.pop(key, None)
        return envelope({"disconnected": count})
