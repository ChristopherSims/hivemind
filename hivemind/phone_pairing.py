"""Single-use desktop approval for revocable phone sessions."""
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
    pending = {}
    completed = {}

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
            completed.clear()
            pending.update(pairing_id=pairing_id, digest=hash_token(code), issuer=issuer, principal=p["id"],
                           until=time.monotonic() + 120, attempts=5)
        return envelope({"pairing_id": pairing_id, "code": code, "expires_in": 120, "fingerprint": fingerprint,
                         "host": os.environ.get("HIVEMIND_PAIR_HOST", "")})

    @app.get("/v1/phone-pairing")
    async def status(request: Request, p=Depends(principal)):
        issuer = desktop(request, p)
        with store.lock:
            if completed.get("issuer") == issuer:
                return envelope({"pairing_id": completed["pairing_id"], "status": "paired"})
            if (pending.get("issuer") == issuer and pending["attempts"]
                    and pending["until"] > time.monotonic()):
                return envelope({"pairing_id": pending["pairing_id"], "status": "pending"})
            return envelope({"pairing_id": None, "status": "inactive"})

    @app.post("/v1/phone-pairing/redeem")
    async def redeem(request: Request, body: PhoneCode):
        if request.url.scheme != "https":
            raise Problem("https_required", 403)
        with store.transaction():
            if (not pending or pending["until"] <= time.monotonic() or not pending["attempts"]):
                raise Problem("invalid_or_expired_code", 401)
            pending["attempts"] -= 1
            if not secrets.compare_digest(pending["digest"], hash_token(body.code)):
                raise Problem("invalid_or_expired_code", 401)
            owner = pending["principal"]
            active = store.db.execute(
                "SELECT 1 FROM sessions s JOIN principals p ON p.id=s.principal "
                "WHERE s.hash=? AND s.principal=? AND s.expires>? AND p.role='admin'",
                (pending["issuer"], owner, time.time())).fetchone()
            pairing_id, issuer = pending["pairing_id"], pending["issuer"]
            pending.clear()
            if not active:
                raise Problem("invalid_or_expired_code", 401)
            session = "phone." + secrets.token_urlsafe(32)
            csrf = secrets.token_urlsafe(32)
            store.db.execute("INSERT INTO sessions VALUES(?,?,?,?)",
                             (session_hash(session), owner, hash_token(csrf), time.time() + PHONE_TTL))
        # Publish success only after the phone session transaction committed.
        with store.lock:
            if not pending:
                completed.update(pairing_id=pairing_id, issuer=issuer)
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
        return envelope({"disconnected": 1})

    @app.delete("/v1/phone-pairing")
    async def disconnect(request: Request, p=Depends(principal)):
        desktop(request, p)
        with store.transaction():
            pending.clear()
            completed.clear()
            count = store.db.execute("DELETE FROM sessions WHERE principal=? AND hash LIKE 'phone:%'",
                                     (p["id"],)).rowcount
        return envelope({"disconnected": count})
