"""Display-only IDs for dashboard profiles and concurrently open pages."""
import hashlib
import hmac
import re
import secrets

from fastapi.responses import JSONResponse


def instance(request):
    value = request.headers.get("x-hivemind-instance", "")
    return value if re.fullmatch("[a-f0-9]{32}", value) else ""


def instance_csrf(session, page):
    # The session cookie is a server-generated secret. A page cannot mint a
    # sibling's token, and restoring one tab does not invalidate another.
    return hmac.new(session.encode(), f"dashboard-csrf:{page}".encode(), "sha256").hexdigest()


def profile(request):
    value = request.cookies.get("hivemind_profile", "")
    return value if re.fullmatch("[a-f0-9]{64}", value) else ""


def identity(principal_id, seed, page):
    if not seed or not page:
        return {}
    user = hashlib.sha256(f"profile:{principal_id}:{seed}".encode()).hexdigest()[:32]
    tab = hashlib.sha256(f"instance:{user}:{page}".encode()).hexdigest()[:32]
    return {"user_hash": user, "instance_hash": tab}


def session_response(request, principal_id, role, session, csrf, envelope):
    page = instance(request)
    seed = profile(request) or secrets.token_hex(32)
    response = JSONResponse(envelope({
        "csrf_token": instance_csrf(session, page) if page else csrf,
        "role": role, **identity(principal_id, seed, page),
    }))
    if page and not profile(request):
        response.set_cookie("hivemind_profile", seed, httponly=True, samesite="strict",
                            secure=request.url.scheme == "https", max_age=365 * 86400)
    return response
