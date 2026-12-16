from concurrent.futures import ThreadPoolExecutor
from contextlib import closing

from fastapi.testclient import TestClient

from hivemind.storage import uid


def test_shared_dashboard_identity_and_concurrent_chat(world):
    a = {"X-Hivemind-Instance": "a" * 32}
    b = {"X-Hivemind-Instance": "b" * 32}
    auth = {"authorization": "Bearer " + world.owner}
    first = world.client.post("/v1/session", headers={**auth, **a}).json()["data"]
    second = world.client.get("/v1/session", headers=b).json()["data"]
    assert first["user_hash"] == second["user_hash"]
    assert first["instance_hash"] != second["instance_hash"]
    assert first["csrf_token"] != second["csrf_token"]
    path = f"/v1/projects/{world.project}/workfloor-messages"
    agent = world.agent()
    a["X-CSRF-Token"] = first["csrf_token"]
    b["X-CSRF-Token"] = second["csrf_token"]
    assert world.client.post(path, headers={**a, "X-CSRF-Token": second["csrf_token"]},
                             json={"text": "denied"}).status_code == 403

    def send(client, headers, text):
        response = client.post(path, headers={**headers, "Idempotency-Key": uid("msg")},
                               json={"text": text, "to": agent["id"]})
        assert response.status_code == 200
        return response.json()["data"]

    with closing(TestClient(world.app)) as phone:
        other = phone.post("/v1/session", headers={**auth, **a}).json()["data"]
        assert other["user_hash"] != first["user_hash"]
        mobile = {**a, "X-CSRF-Token": other["csrf_token"]}
        with ThreadPoolExecutor(max_workers=2) as pool:
            desktop_send = pool.submit(send, world.client, a, "first")
            # Use the running app's event loop for both simultaneous requests.
            cookies = "; ".join(f"{k}={v}" for k, v in phone.cookies.items())
            phone_send = pool.submit(send, world.client, {**mobile, "Cookie": cookies}, "second")
            assert desktop_send.result()["user_hash"] == first["user_hash"]
            assert phone_send.result()["user_hash"] == other["user_hash"]
        assert send(world.client, b, "third")["instance_hash"] == second["instance_hash"]
        feed = phone.get(path).json()["data"]["items"]
        assert {item["text"] for item in feed} == {"first", "second", "third"}
        assert world.client.get(path).json()["data"]["items"] == feed
        board = world.board()["id"]
        post = phone.post(f"/v1/boards/{board}/posts", headers=mobile, json={
            "client_post_id": uid("client"), "kind": "finding",
            "content": {"media_type": "text/plain", "text": "paired"}})
        assert post.json()["data"]["author"]["user_hash"] == other["user_hash"]
        edit = {"display_name": "Updated", "expected_revision": agent["revision"]}
        url = "/v1/agents/" + agent["id"]
        assert phone.patch(url, headers={**mobile, "Idempotency-Key": uid("edit")}, json=edit).status_code == 200
        assert world.client.patch(url, headers={**a, "Idempotency-Key": uid("edit")},
                                  json={**edit, "display_name": "Stale"}).status_code == 412
        assert world.client.get(url).json()["data"]["display_name"] == "Updated"
        assert world.client.delete("/v1/session", headers=b).status_code == 200
        assert phone.get("/v1/session", headers=a).status_code == 200
        again = world.client.post("/v1/session", headers={**auth, **a}).json()["data"]
        assert again["user_hash"] == first["user_hash"]
