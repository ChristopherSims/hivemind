from fastapi.testclient import TestClient

from hivemind.api import create_app
from hivemind.cli import initialize


def test_phone_pairing(tmp_path, monkeypatch):
    initialize(tmp_path)
    app = create_app(tmp_path, workers=False, trust_local=True)
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 8000)) as desktop:
        phone = TestClient(app, base_url="https://192.168.0.5:8443", client=("192.0.2.1", 1234))
        path = "/v1/phone-pairing"
        csrf = desktop.post("/v1/session").json()["data"]["csrf_token"]
        assert desktop.post(path).status_code == 403
        desktop.headers.update({"X-CSRF-Token": csrf})

        def issue():
            return desktop.post(path).json()["data"]["code"]

        def redeem(code):
            return phone.post(path + "/redeem", json={"code": code})

        monkeypatch.setenv("HIVEMIND_PAIR_HOST", "desktop")
        monkeypatch.setattr("hivemind.phone_pairing.proxy_fingerprint", lambda: "fixture")
        details = desktop.post(path).json()["data"]
        assert details["host"] == "desktop" and details["fingerprint"] == "fixture"
        def status():
            return desktop.get(path).json()["data"]

        assert status() == {"status": "pending", "pairing_id": details["pairing_id"]}
        code = details["code"]
        assert desktop.post(path + "/redeem", json={"code": code}).status_code == 403
        assert redeem("bad").status_code == 422
        for _ in range(5):
            assert redeem("11111111" if code != "11111111" else "22222222").status_code == 401
        assert redeem(code).status_code == 401
        assert status()["status"] == "inactive"
        code = issue()
        with monkeypatch.context() as patch:
            import time
            later = time.monotonic() + 121
            patch.setattr("hivemind.phone_pairing.time.monotonic", lambda: later)
            assert redeem(code).status_code == 401
            assert status()["status"] == "inactive"
        attempt = desktop.post(path).json()["data"]
        assert attempt["pairing_id"] != details["pairing_id"]
        code = attempt["code"]
        paired = redeem(code)
        assert status() == {"status": "paired", "pairing_id": attempt["pairing_id"]}
        assert paired.status_code == 200
        assert "Secure" in paired.headers["set-cookie"] and "HttpOnly" in paired.headers["set-cookie"]
        assert redeem(code).status_code == 401
        restored = phone.get("/v1/session").json()["data"]
        assert restored["role"] == "admin"
        phone.headers.update({"X-CSRF-Token": restored["csrf_token"]})
        assert phone.get(path).status_code == 403
        assert phone.post(path).status_code == 403
        assert phone.delete(path).status_code == 403
        assert desktop.delete(path).json()["data"]["disconnected"] == 1
        assert status()["status"] == "inactive"
        assert phone.get("/v1/session").status_code == 401
        code = issue()
        assert desktop.delete("/v1/session").status_code == 200
        assert redeem(code).status_code == 401
        phone.close()
