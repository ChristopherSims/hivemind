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


PATH_BYPASS_URLS = (
    "https://hooks.example.test/timers/%2e%2e/admin",
    "https://hooks.example.test/timers/.%2e",
    "https://hooks.example.test/timers/%2e.",
    "https://hooks.example.test/timers/..%2fadmin",
    "https://hooks.example.test/timers/..\\admin",
    "https://hooks.example.test/timers\\..\\admin",
    "https://hooks.example.test/timers/../admin",
    "https://hooks.example.test/timers/./job",
    "https://hooks.example.test/timers/a%2db",
    "https://hooks.example.test/timers/job%20one",
)

PATH_BYPASS_ENTRIES = (
    "https://hooks.example.test/timers/%2e%2e/admin",
    "https://hooks.example.test/timers/.%2e",
    "https://hooks.example.test/timers/..%2fadmin",
    "https://hooks.example.test/timers/..\\admin",
    "https://hooks.example.test/timers\\..\\admin",
    "https://hooks.example.test/timers/../admin",
    "https://hooks.example.test/timers/./admin",
    "https://hooks.example.test/.%2e/timers",
    "https://hooks.example.test/%2e%2e/timers",
    "https://hooks.example.test/timers/%2fadmin",
)


def test_remote_path_boundary_rejects_percent_escapes_backslashes_and_dot_segments():
    p = policy()
    for url in PATH_BYPASS_URLS:
        with pytest.raises(Problem) as error:
            timers.check_webhook_url(url, p)
        assert error.value.code == "invalid_webhook_url"
    assert timers.check_webhook_url(
        "https://hooks.example.test/timers/job-1_ok.txt~", p,
    ) == "https://hooks.example.test/timers/job-1_ok.txt~"


def test_allowlist_entries_reject_path_bypasses():
    for entry in PATH_BYPASS_ENTRIES:
        with pytest.raises(ValueError):
            policy(allowed_urls=(entry,))
        with pytest.raises(ValueError):
            timers._remote_entry(entry)
    valid = policy(allowed_urls=("https://hooks.example.test/timers",))
    assert timers.check_webhook_url("https://hooks.example.test/timers/a", valid) \
        == "https://hooks.example.test/timers/a"


def test_explicit_port_zero_is_rejected_and_default_port_matches_443():
    for entry in ("https://hooks.example.test:0/timers",
                  "https://hooks.example.test:65536/timers",
                  "https://hooks.example.test:-1/timers"):
        with pytest.raises(ValueError):
            policy(allowed_urls=(entry,))
    with pytest.raises(Problem) as error:
        timers.check_webhook_url("https://hooks.example.test:0/timers", policy())
    assert error.value.code == "invalid_webhook_url"
    with pytest.raises(Problem) as error:
        timers.check_webhook_url("http://127.0.0.1:0/hook")
    assert error.value.code == "invalid_webhook_url"
    p443 = policy(allowed_urls=("https://hooks.example.test:443/timers",))
    assert timers.check_webhook_url("https://hooks.example.test/timers/a", p443) \
        == "https://hooks.example.test/timers/a"
    assert timers.check_webhook_url("https://hooks.example.test:443/timers/a", policy()) \
        == "https://hooks.example.test:443/timers/a"


BAD_HOSTS = (
    "*.example.test",
    "hooks..example.test",
    "-bad.example.test",
    "bad-.example.test",
    "hooks_example.test",
    "hooks.example.test.",
    "hooks.example.test\timers",
    "2130706433",
    "127.1",
    "0177.0.0.1",
    "0x7f000001",
    ".example.test",
)


def test_remote_hosts_require_dns_hostname_syntax():
    for host in BAD_HOSTS:
        with pytest.raises(ValueError):
            policy(allowed_urls=(f"https://{host}/timers",))
        with pytest.raises(Problem) as error:
            timers.check_webhook_url(f"https://{host}/timers", policy())
        assert error.value.code == "invalid_webhook_url"
    good = policy(allowed_urls=("https://a-b.example.test/timers",))
    assert timers.check_webhook_url("https://a-b.example.test/timers/job", good) \
        == "https://a-b.example.test/timers/job"


@pytest.mark.parametrize("address", [
    "224.0.0.1", "233.252.0.1", "239.255.255.250",
    "ff02::1", "ff05::1:3", "ff0e::1",
    "192.88.99.1", "192.0.0.9",
    "10.0.0.7", "127.0.0.1", "169.254.169.254", "0.0.0.0",
    "::1", "::", "fe80::1", "fec0::1", "fc00::1",
    "::ffff:127.0.0.1",
])
def test_public_dns_gate_rejects_multicast_special_private_and_loopback(
        monkeypatch, address):
    family = socket.AF_INET6 if ":" in address else socket.AF_INET
    monkeypatch.setattr(
        socket, "getaddrinfo",
        lambda host, port, type=0: [(family, socket.SOCK_STREAM, 6, "",
                                     (address, port))])
    assert timers._public_addresses("hooks.example.test", 443) is None


def test_public_dns_gate_requires_every_answer_public(monkeypatch):
    answers = [
        ("93.184.216.34", socket.AF_INET),
        ("2606:2800:220:1:248:1893:25c8:1946", socket.AF_INET6),
    ]
    for address, family in answers:
        monkeypatch.setattr(
            socket, "getaddrinfo",
            lambda host, port, type=0, address=address, family=family: [
                (family, socket.SOCK_STREAM, 6, "", (address, port))])
        assert timers._public_addresses("hooks.example.test", 443) is True
    mixed = [("93.184.216.34", socket.AF_INET), ("224.0.0.1", socket.AF_INET)]
    monkeypatch.setattr(
        socket, "getaddrinfo",
        lambda host, port, type=0: [
            (family, socket.SOCK_STREAM, 6, "", (address, port))
            for address, family in mixed])
    assert timers._public_addresses("hooks.example.test", 443) is None


def test_remote_send_rejects_multicast_dns_before_transport(monkeypatch):
    seen = []
    monkeypatch.setattr(timers, "_webhook_transport",
                        lambda *args: seen.append(args) or 200)
    monkeypatch.setattr(
        socket, "getaddrinfo",
        lambda host, port, type=0: [(socket.AF_INET, socket.SOCK_STREAM, 6, "",
                                     ("239.255.255.250", port))])
    runtime = timers.WebhookRuntime(policy=policy(), secret=b"top-secret-value")
    result = timers.send_webhook(
        {"url": "https://hooks.example.test/timers/a", "payload": {"timer_id": "t1"}},
        runtime=runtime)
    assert result == {"status": "failed", "http_status": None}
    assert seen == []


def test_runtime_and_policy_repr_hide_secret_and_path(tmp_path):
    secret = tmp_path / "very-private-secret-file.txt"
    secret.write_text("top-secret-value")
    p = policy(signing_secret_file=str(secret))
    runtime = timers.load_webhook_runtime(p)
    assert runtime.secret == b"top-secret-value"
    for text in (repr(runtime), repr(p), str(runtime), str(p)):
        assert "top-secret-value" not in text
        assert "very-private-secret-file" not in text
        assert str(secret) not in text


def test_unreadable_secret_error_has_no_cause_or_path(tmp_path):
    missing = tmp_path / "missing-secret-file.txt"
    p = policy(signing_secret_file=str(missing))
    with pytest.raises(ValueError) as error:
        timers.load_webhook_runtime(p)
    assert error.value.__cause__ is None
    assert error.value.__suppress_context__ is True
    message = str(error.value)
    assert str(missing) not in message
    assert "missing-secret-file" not in message
    assert "webhook signing secret file is unreadable" == message


def test_empty_and_oversized_secret_errors_are_generic(tmp_path):
    for content in ("", "x" * 4097):
        path = tmp_path / "bad-secret-file.txt"
        path.write_text(content)
        with pytest.raises(ValueError) as error:
            timers.load_webhook_runtime(policy(signing_secret_file=str(path)))
        assert error.value.__cause__ is None
        assert str(path) not in str(error.value)
        assert "bad-secret-file" not in str(error.value)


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
