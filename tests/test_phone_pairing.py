from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import time

from fastapi.testclient import TestClient

from hivemind.api import create_app, hash_token, session_hash
from hivemind.cli import initialize


def login_desktop(client):
    csrf = client.post("/v1/session").json()["data"]["csrf_token"]
    client.headers.update({"X-CSRF-Token": csrf})
    return client


def login_headers(client):
    response = client.post("/v1/session")
    cookie = response.cookies.get("hivemind_session")
    return {"Cookie": "hivemind_session=" + cookie,
            "X-CSRF-Token": response.json()["data"]["csrf_token"]}


def redeem_code(client, code):
    response = client.post("https://192.168.0.5:8443/v1/phone-pairing/redeem",
                           json={"code": code})
    return response, response.cookies.get("hivemind_session")


def phone_call(client, cookie, method, path):
    return client.request(method, path, headers={"Cookie": "hivemind_session=" + cookie})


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
        phones = path + "/phones"
        assert phone.get(phones).status_code == 403
        first = desktop.get(phones).json()["data"][0]
        assert set(first) == {"id", "paired_at"}
        with closing(TestClient(app, base_url="https://192.168.0.5:8443", client=("192.0.2.2", 1235))) as other:
            assert other.post(path + "/redeem", json={"code": issue()}).status_code == 200
            second, original = desktop.get(phones).json()["data"]
            assert original == first and second["id"] != first["id"]
            issue()
            target = phones + "/" + second["id"]
            assert phone.delete(target).status_code == 403
            assert desktop.delete(target, headers={"X-CSRF-Token": "wrong"}).status_code == 403
            assert desktop.delete(target).status_code == 200
            assert desktop.delete(target).status_code == 404
            assert status()["status"] == "pending"
            assert other.get("/v1/session").status_code == 401
            assert phone.get("/v1/session").status_code == 200
            assert desktop.get(phones).json()["data"] == [first]
        assert desktop.delete(path).json()["data"]["disconnected"] == 1
        assert status()["status"] == "inactive"
        assert desktop.get(phones).json()["data"] == []
        assert phone.get("/v1/session").status_code == 401
        code = issue()
        assert desktop.delete("/v1/session").status_code == 200
        assert redeem(code).status_code == 401
        phone.close()


def test_desktop_pairing_state_is_per_session_and_disconnect_clears_only_target(tmp_path):
    initialize(tmp_path)
    app = create_app(tmp_path, workers=False, trust_local=True)
    path = "/v1/phone-pairing"
    phones_path = path + "/phones"
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 8000)) as client:
        client.cookies.extract_cookies = lambda response: None
        desktop1 = login_headers(client)
        desktop2 = login_headers(client)
        first = client.post(path, headers=desktop1).json()["data"]
        second = client.post(path, headers=desktop2).json()["data"]
        assert first["pairing_id"] != second["pairing_id"]
        assert client.get(path, headers=desktop1).json()["data"] == {
            "status": "pending", "pairing_id": first["pairing_id"]}
        assert client.get(path, headers=desktop2).json()["data"] == {
            "status": "pending", "pairing_id": second["pairing_id"]}

        # Reissuing on one desktop replaces only that desktop's code.
        retry = client.post(path, headers=desktop1).json()["data"]
        assert retry["pairing_id"] != first["pairing_id"]
        assert client.get(path, headers=desktop1).json()["data"] == {
            "status": "pending", "pairing_id": retry["pairing_id"]}
        assert client.get(path, headers=desktop2).json()["data"] == {
            "status": "pending", "pairing_id": second["pairing_id"]}
        stale, _ = redeem_code(client, first["code"])
        assert stale.status_code == 401
        assert client.get(path, headers=desktop2).json()["data"] == {
            "status": "pending", "pairing_id": second["pairing_id"]}
        paired, phone1_cookie = redeem_code(client, retry["code"])
        assert paired.status_code == 200
        assert client.get(path, headers=desktop1).json()["data"] == {
            "status": "paired", "pairing_id": retry["pairing_id"]}
        assert client.get(path, headers=desktop2).json()["data"] == {
            "status": "pending", "pairing_id": second["pairing_id"]}
        paired2, phone2_cookie = redeem_code(client, second["code"])
        assert paired2.status_code == 200
        assert client.get(path, headers=desktop2).json()["data"] == {
            "status": "paired", "pairing_id": second["pairing_id"]}
        assert client.get(path, headers=desktop1).json()["data"] == {
            "status": "paired", "pairing_id": retry["pairing_id"]}

        first_id = hash_token("pairing-id:" + session_hash(phone1_cookie))[:32]
        second_id = hash_token("pairing-id:" + session_hash(phone2_cookie))[:32]
        assert {item["id"] for item in client.get(phones_path, headers=desktop1).json()["data"]} == {
            first_id, second_id}
        assert client.delete(phones_path + "/" + first_id, headers=desktop1).status_code == 200
        assert phone_call(client, phone1_cookie, "GET", "/v1/session").status_code == 401
        assert phone_call(client, phone2_cookie, "GET", "/v1/session").status_code == 200
        assert client.get(path, headers=desktop1).json()["data"] == {
            "pairing_id": None, "status": "inactive"}
        assert client.get(path, headers=desktop2).json()["data"] == {
            "status": "paired", "pairing_id": second["pairing_id"]}
        assert [item["id"] for item in client.get(phones_path, headers=desktop1).json()["data"]] == [
            second_id]
        assert client.delete(phones_path + "/" + second_id, headers=desktop1).status_code == 200
        assert client.get(path, headers=desktop2).json()["data"] == {
            "pairing_id": None, "status": "inactive"}
        assert client.get(phones_path, headers=desktop1).json()["data"] == []


def test_expired_phone_session_clears_paired_status_and_disconnect_count(tmp_path):
    initialize(tmp_path)
    app = create_app(tmp_path, workers=False, trust_local=True)
    store = app.state.store
    path = "/v1/phone-pairing"
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 8000)) as client:
        client.cookies.extract_cookies = lambda response: None
        desktop = login_headers(client)
        first = client.post(path, headers=desktop).json()["data"]
        paired, phone1_cookie = redeem_code(client, first["code"])
        assert paired.status_code == 200
        assert client.get(path, headers=desktop).json()["data"] == {
            "status": "paired", "pairing_id": first["pairing_id"]}
        expired_hash = session_hash(phone1_cookie)
        with store.transaction():
            store.db.execute("UPDATE sessions SET expires=? WHERE hash=?",
                             (time.time() - 5, expired_hash))
        assert client.get(path, headers=desktop).json()["data"] == {
            "pairing_id": None, "status": "inactive"}
        assert client.get(path + "/phones", headers=desktop).json()["data"] == []

        second = client.post(path, headers=desktop).json()["data"]
        paired2, phone2_cookie = redeem_code(client, second["code"])
        assert paired2.status_code == 200
        visible = client.get(path + "/phones", headers=desktop).json()["data"]
        assert len(visible) == 1
        # The expired phone row still exists until cleanup, but only visible phones count.
        assert client.delete(path, headers=desktop).json()["data"]["disconnected"] == len(visible)
        assert client.get(path + "/phones", headers=desktop).json()["data"] == []
        assert client.get(path, headers=desktop).json()["data"] == {
            "pairing_id": None, "status": "inactive"}
        assert phone_call(client, phone2_cookie, "GET", "/v1/session").status_code == 401


def test_concurrent_redeem_and_other_desktop_issue_keep_completion(tmp_path):
    initialize(tmp_path)
    app = create_app(tmp_path, workers=False, trust_local=True)
    path = "/v1/phone-pairing"
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 8000)) as client:
        client.cookies.extract_cookies = lambda response: None
        desktop1 = login_headers(client)
        desktop2 = login_headers(client)
        for _ in range(6):
            first = client.post(path, headers=desktop1).json()["data"]
            with ThreadPoolExecutor(max_workers=2) as pool:
                redeem = pool.submit(redeem_code, client, first["code"])
                issue = pool.submit(client.post, path, headers=desktop2)
                redeem_response, _ = redeem.result()
                issue_response = issue.result()
            assert redeem_response.status_code == 200
            assert issue_response.status_code == 200
            second = issue_response.json()["data"]
            assert client.get(path, headers=desktop1).json()["data"] == {
                "status": "paired", "pairing_id": first["pairing_id"]}
            assert client.get(path, headers=desktop2).json()["data"] == {
                "status": "pending", "pairing_id": second["pairing_id"]}
            paired2, _ = redeem_code(client, second["code"])
            assert paired2.status_code == 200
            assert client.get(path, headers=desktop2).json()["data"] == {
                "status": "paired", "pairing_id": second["pairing_id"]}
            assert client.get(path, headers=desktop1).json()["data"] == {
                "status": "paired", "pairing_id": first["pairing_id"]}
            assert client.delete(path, headers=desktop1).status_code == 200
            assert client.delete(path, headers=desktop2).status_code == 200


def test_concurrent_desktop_issues_and_redeems_stay_attributed(tmp_path):
    initialize(tmp_path)
    app = create_app(tmp_path, workers=False, trust_local=True)
    path = "/v1/phone-pairing"
    with TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 8000)) as client:
        client.cookies.extract_cookies = lambda response: None
        desktop1 = login_headers(client)
        desktop2 = login_headers(client)
        for _ in range(6):
            with ThreadPoolExecutor(max_workers=2) as pool:
                issue1 = pool.submit(client.post, path, headers=desktop1)
                issue2 = pool.submit(client.post, path, headers=desktop2)
                first = issue1.result().json()["data"]
                second = issue2.result().json()["data"]
            assert first["pairing_id"] != second["pairing_id"]
            with ThreadPoolExecutor(max_workers=2) as pool:
                redeem1 = pool.submit(redeem_code, client, first["code"])
                redeem2 = pool.submit(redeem_code, client, second["code"])
                response1, _ = redeem1.result()
                response2, _ = redeem2.result()
                assert response1.status_code == 200
                assert response2.status_code == 200
            assert client.get(path, headers=desktop1).json()["data"] == {
                "status": "paired", "pairing_id": first["pairing_id"]}
            assert client.get(path, headers=desktop2).json()["data"] == {
                "status": "paired", "pairing_id": second["pairing_id"]}
            assert client.delete(path, headers=desktop1).status_code == 200
            assert client.delete(path, headers=desktop2).status_code == 200
