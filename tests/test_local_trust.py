"""Local trust: a dashboard session without pasting the owner token.

The friction being removed is real -- `owner.json`, a 43-character token, a password field -- but the
authorization model must not change: the same session row, the same principal, the same CSRF check,
the same expiry, and /v1 still bearer-only for agents. Only the presentation of the credential
changes, and only for a peer the operator has said is their own keyboard.

Loopback alone is not enough. A containerised server is reached through docker-proxy, so the peer is
the bridge gateway (172.17.0.1), never 127.0.0.1 -- while another container on that same bridge is a
different address, and must NOT be trusted.
"""
import pytest
from fastapi.testclient import TestClient

from hivemind.api import create_app, default_gateway
from hivemind.cli import initialize, resolve_trust_local

LOOPBACK = ("127.0.0.1", 50000)
ELSEWHERE = ("10.9.8.7", 50000)


@pytest.fixture
def app_for(tmp_path):
    def build(trust_local=True):
        initialize(tmp_path)
        return create_app(tmp_path, workers=False, trust_local=trust_local)
    return build


def session_for(app, peer):
    with TestClient(app, client=peer) as client:
        return client.post("/v1/session"), client


def test_a_trusted_peer_opens_a_session_without_a_token(app_for):
    response, _ = session_for(app_for(True), LOOPBACK)
    assert response.status_code == 200
    body = response.json()
    assert body["data"]["role"] == "admin"
    assert len(body["data"]["csrf_token"]) >= 32
    assert "hivemind_session" in response.cookies


def test_local_trust_can_be_explicitly_disabled(app_for):
    """Opting out still refuses a token-less session from loopback."""
    response, _ = session_for(app_for(False), LOOPBACK)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "bearer_required"


def test_local_trust_resolution_is_on_by_default():
    """The CLI default is ON; explicit flags win over env, and 0/false opt out."""
    assert resolve_trust_local(None, {}) is True
    assert resolve_trust_local(None, {"HIVEMIND_TRUST_LOCAL": ""}) is True
    assert resolve_trust_local(None, {"HIVEMIND_TRUST_LOCAL": "0"}) is False
    assert resolve_trust_local(None, {"HIVEMIND_TRUST_LOCAL": "false"}) is False
    assert resolve_trust_local(None, {"HIVEMIND_TRUST_LOCAL": "1"}) is True
    assert resolve_trust_local(None, {"HIVEMIND_TRUST_LOCAL": "true"}) is True
    assert resolve_trust_local(True, {"HIVEMIND_TRUST_LOCAL": "0"}) is True
    assert resolve_trust_local(False, {"HIVEMIND_TRUST_LOCAL": "1"}) is False


def test_an_untrusted_peer_is_refused_even_with_trust_on(app_for):
    response, _ = session_for(app_for(True), ELSEWHERE)
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "bearer_required"


def test_the_session_is_a_real_session(app_for):
    """Not a shortcut around authorization: the cookie works, and writes still need CSRF."""
    app = app_for(True)
    with TestClient(app, client=LOOPBACK) as client:
        csrf = client.post("/v1/session").json()["data"]["csrf_token"]
        assert client.get("/v1/me").status_code == 200
        assert client.get("/v1/projects").status_code == 200
        refused = client.post("/v1/runs", json={"project_id": "x", "agent_id": "y"})
        assert refused.status_code == 403
        assert refused.json()["error"]["code"] == "csrf_required"
        accepted = client.post("/v1/runs", json={"project_id": "x", "agent_id": "y"},
                               headers={"x-csrf-token": csrf})
        assert accepted.status_code != 403


def test_v1_stays_token_only_even_with_trust_on(app_for):
    """Agents are the writers. Their path must not inherit a human convenience."""
    with TestClient(app_for(True), client=LOOPBACK) as client:
        assert client.get("/v1/me").status_code == 401
        assert client.post("/v1/session").status_code == 200
        # The session exists now, but a bearer-less write is still not anonymous authority.
        assert client.post("/v1/runs", json={"project_id": "x", "agent_id": "y"}).status_code == 403


def test_the_default_gateway_is_the_container_host():
    """Whatever this returns, it is a single address -- never a subnet.

    Off Linux it is None, which is correct: there is no bridge to be the host through.
    """
    gateway = default_gateway()
    if gateway is None:
        return
    assert gateway.count(".") == 3
    assert not gateway.endswith(".0")
