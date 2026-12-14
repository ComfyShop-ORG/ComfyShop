import pytest
from fastapi.testclient import TestClient

RECORD = "11111111-1111-4111-8111-111111111111"
CONNECTION = {"kind": "unknown-provider", "scope": "personal", "name": "Test", "api_key": "key"}


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        (
            "POST",
            "/auth/password",
            {"current_password": "correct-horse-battery", "newPassword": "changed-password"},
        ),
        ("PUT", f"/executions/{RECORD}/cover", {"artifact_id": RECORD}),
        ("POST", "/machines/connections", CONNECTION),
        ("PUT", f"/machines/{RECORD}/connection", CONNECTION),
        ("POST", "/machines/links/test-code/approve", {"machine_id": RECORD}),
        ("PUT", f"/tasks/{RECORD}/project", {"project_id": None}),
        (
            "PUT",
            f"/tvs/{RECORD}",
            {"name": "TV", "description": "", "revision": 1, "graph": {"saved_views": []}},
        ),
        (
            "PUT",
            "/web-push",
            {
                "endpoint": "https://push.example.com/subscribe",
                "p256dh": "A" * 87,
                "auth": "A" * 22,
                "expires_at": None,
            },
        ),
        (
            "POST",
            f"/worker/tasks/{RECORD}/fail",
            {"error": "test failure", "retryable_execution_index": 0},
        ),
        ("POST", "/workflows/from-connection", {"machine_id": RECORD, "reference": "123"}),
        (
            "PUT",
            f"/workflows/{RECORD}/versions/{RECORD}/parameter-layout",
            {"parameter_layout": []},
        ),
        ("PUT", f"/workflows/{RECORD}/cover", {"work_id": None}),
        ("PUT", f"/teams/{{team_id}}/workflows/{RECORD}/cover", {"work_id": None}),
        (
            "POST",
            "/works",
            {"id": RECORD, "title": "Cover", "execution_id": RECORD, "artifactIds": [RECORD]},
        ),
        ("PUT", f"/works/{RECORD}/cover", {"asset_id": RECORD}),
    ],
    ids=[
        "password",
        "execution-cover",
        "connection-create",
        "connection-update",
        "approve-reconnect",
        "task-project",
        "tv-graph",
        "push-subscription",
        "worker-failure",
        "reference-import",
        "parameter-layout",
        "personal-workflow-cover",
        "team-workflow-cover",
        "work-publish",
        "work-cover",
    ],
)
def test_write_routes_reject_python_field_names(authenticated, method, path, body):
    client = authenticated
    if "{team_id}" in path:
        team = client.post("/api/v1/teams", json={"name": "Team"}).raise_for_status().json()
        path = path.format(team_id=team["id"])
    if path.startswith("/worker/"):
        machine = client.post("/api/v1/machines", json={"name": "Worker"}).raise_for_status().json()
        client = TestClient(client.app, headers={"Authorization": "Bearer " + machine["apiKey"]})
    response = client.request(
        method, "/api/v1" + path, json=body, headers={"Accept-Language": "en"}
    )
    assert response.status_code == 422, response.text
    assert response.json() == {"detail": "Invalid input"}
