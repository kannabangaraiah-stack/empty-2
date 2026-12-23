import pytest
from fastapi.testclient import TestClient

from backend.server import HOST, create_app


@pytest.fixture
def client(tmp_path):
    return TestClient(create_app(tmp_path), base_url="http://127.0.0.1:8765")


def test_only_this_computer():
    assert HOST == "127.0.0.1"


def test_create_save_open(client):
    made = client.post("/api/projects", json={"name": "One"}).json()
    body = {"project": {**made["project"], "name": "Two"}, "baseRevision": 1, "window": "a"}
    assert client.put("/api/projects/One", json=body).json()["revision"] == 2
    assert client.get("/api/projects/One").json()["project"]["name"] == "Two"
    assert client.put("/api/projects/One", json={**body, "window": "b"}).status_code == 200
    body["project"]["name"] = "Three"
    assert client.put("/api/projects/One", json={**body, "window": "b"}).status_code == 409


@pytest.mark.parametrize("headers", [
    {"Origin": "https://evil.example"}, {"Origin": "null"}, {"Origin": "http://127.0.0.1:9999"}, {"Host": "evil.example"},
    {"Host": "192.168.1.5:8765"}, {"Host": "[bad"},
])
def test_other_websites_are_refused(client, headers, tmp_path):
    assert client.post("/api/projects", json={"name": "Bad"}, headers=headers).status_code == 403
    assert client.get("/api/projects", headers=headers).status_code == 403
    assert not list(tmp_path.iterdir())


def test_paths_outside_are_refused(client):
    for folder in ("..%2F..%2Fetc", "%2e%2e", "C%3A"):
        assert client.get(f"/api/projects/{folder}").status_code in (403, 404)


def test_bad_requests_get_plain_words(client):
    for body in ({}, {"name": ""}, {"name": 5}):
        reply = client.post("/api/projects", json=body)
        assert reply.status_code in (400, 422) and reply.json()["message"]
