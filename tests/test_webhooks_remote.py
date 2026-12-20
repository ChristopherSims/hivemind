"""Remote timer webhooks: allowlisted https prefixes, public-DNS check, HMAC signing."""
import hashlib
import hmac
import json
import socket

import pytest

from hivemind import timers
from hivemind.storage import Problem
from tests.capability_harness import install_capability


def policy(**over):
    base = dict(enabled=True, allowed_urls=("https://hooks.example.test/timers",))
    base.update(over)
    return timers.WebhookPolicy(**base)


def test_default_policy_still_rejects_remote_and_https():
    for url in ("https://hooks.example.test/timers/a", "http://example.test/hook",
                "https://127.0.0.1/hook"):
        with pytest.raises(Problem) as error:
            timers.check_webhook_url(url)
        assert error.value.code == "invalid_webhook_url"
    assert timers.check_webhook_url("http://127.0.0.1:8123/hook") == "http://127.0.0.1:8123/hook"


def test_allowlisted_remote_urls_match_scheme_host_port_and_path_boundary():
    p = policy(allowed_urls=("https://hooks.example.test/timers", "https://ops.example.test:8443/v1/"))
    for ok in ("https://hooks.example.test/timers",
               "https://hooks.example.test/timers/job-1",
               "https://ops.example.test:8443/v1/events"):
        assert timers.check_webhook_url(ok, p) == ok
    for bad in ("https://hooks.example.test/timersx",
                "https://hooks.example.test/other",
                "https://hooks.example.test:8443/timers/a",
                "https://other.example.test/timers/a",
                "http://hooks.example.test/timers/a",
                "https://hooks.example.test/timers/../admin",
                "https://user:pass@hooks.example.test/timers/a",
                "https://hooks.example.test/timers/a?x=1",
                "https://hooks.example.test/timers/a#frag",
                "https://10.0.0.5/timers/a"):
        with pytest.raises(Problem) as error:
            timers.check_webhook_url(bad, p)
        assert error.value.code == "invalid_webhook_url"


def test_policy_validation_and_secret_file(tmp_path):
    with pytest.raises(ValueError):
        policy(enabled="yes")
    with pytest.raises(ValueError):
        policy(allowed_urls=["https://hooks.example.test/timers"])  # list, not tuple
    with pytest.raises(ValueError):
        policy(allowed_urls=("http://hooks.example.test/timers",))
    with pytest.raises(ValueError):
        policy(timeout_seconds=0)
    with pytest.raises(ValueError):
        timers.load_webhook_runtime(policy(signing_secret_file=str(tmp_path / "missing")))
    secret = tmp_path / "secret.txt"
    secret.write_text("  top-secret-value  \n")
    runtime = timers.load_webhook_runtime(policy(signing_secret_file=str(secret)))
    assert runtime.secret == b"top-secret-value"


def test_remote_send_signs_body_and_rejects_non_public_dns(monkeypatch):
    seen = {}

    def fake_transport(url, data, headers, timeout):
        seen.update(url=url, data=data, headers=headers, timeout=timeout)
        return 200

    monkeypatch.setattr(timers, "_webhook_transport", fake_transport)
    monkeypatch.setattr(socket, "getaddrinfo",
                        lambda host, port, type=0: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))])
    secret = b"top-secret-value"
    runtime = timers.WebhookRuntime(policy=policy(), secret=secret)
    payload = {"timer_id": "t1", "fire_id": "f1", "status": "fired", "task_count": 1,
               "fired_at": "2026-12-20T00:00:00Z"}
    result = timers.send_webhook({"url": "https://hooks.example.test/timers/a", "payload": payload},
                                 runtime=runtime)
    assert result == {"status": "sent", "http_status": 200}
    expected = hmac.new(secret, seen["data"], hashlib.sha256).hexdigest()
    assert seen["headers"]["X-Hivemind-Signature"] == "sha256=" + expected
    assert seen["headers"]["X-Hivemind-Event"] == "timer.fire"
    assert json.loads(seen["data"]) == payload
    monkeypatch.setattr(socket, "getaddrinfo",
                        lambda host, port, type=0: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.7", port))])
    seen.clear()
    result = timers.send_webhook({"url": "https://hooks.example.test/timers/a", "payload": payload},
                                 runtime=runtime)
    assert result == {"status": "failed", "http_status": None}
    assert seen == {}


def test_webhook_policy_json_config_is_strict(tmp_path):
    from hivemind.model_wiring import integration_options
    path = tmp_path / "integration.json"
    path.write_text(json.dumps({"timers": {"webhook": {
        "enabled": True, "allowed_urls": ["https://hooks.example.test/timers"],
        "timeout_seconds": 4, "signing_secret_file": None}}}))
    options = integration_options(path)
    webhook = options["timers"]["webhook_policy"]
    assert webhook.enabled is True and webhook.allowed_urls == ("https://hooks.example.test/timers",)
    for bad in ({"enabled": "yes"}, {"allowed_urls": "https://hooks.example.test/timers"},
                {"allowed_urls": ["http://hooks.example.test/timers"]},
                {"timeout_seconds": 0}, {"extra": 1}):
        path.write_text(json.dumps({"timers": {"webhook": bad}}))
        with pytest.raises(ValueError):
            integration_options(path)


def test_timer_routes_honor_installed_webhook_policy(world):
    install_capability(world, timers, webhook_policy=policy())
    base = {"title": "Remote hook", "instructions": "Report status."}
    saved = world.call("POST", f"projects/{world.project}/timers",
                       {**base, "webhook_url": "https://hooks.example.test/timers/a"},
                       key="remote-ok")
    assert saved["webhook_url"] == "https://hooks.example.test/timers/a"
    error = world.call("POST", f"projects/{world.project}/timers",
                       {**base, "webhook_url": "https://hooks.example.test/other"},
                       key="remote-denied", status=422)
    assert error["error"]["code"] == "invalid_webhook_url"
