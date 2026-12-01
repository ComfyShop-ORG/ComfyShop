from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
from helpers import CATALOG, machine_heartbeat, report_inventory, sync_machine
from test_projects import create_project
from test_team_spaces import API
from test_worker import claim_body
from test_workspace_sharing import register_account


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
def test_team_assignment_respects_catalogs_and_claims_once(client):
    register_account(client, "assignment-owner")
    team = client.post(f"{API}/teams", json={"name": "工作机调度团队"}).raise_for_status().json()
    team_api = f"{API}/teams/{team['id']}"
    scope = {"workspace_team": team["id"]}

    def machine(name, choices, selected_scope=scope):
        connection = (
            client.post(f"{API}/machines", params=selected_scope, json={"name": name})
            .raise_for_status()
            .json()
        )
        nodes = {"SaveImage": CATALOG["nodes"]["SaveImage"]}
        if choices is not None:
            nodes["CheckpointLoaderSimple"] = {
                "inputs": {"ckpt_name": {"kind": "choice", "choices": choices}}
            }
        return connection["machine"]["id"], sync_machine(client, connection, {"nodes": nodes})

    first_id, first = machine("兼容主机", ["required.safetensors"])
    second_id, second = machine("兼容备用机", ["required.safetensors", "other.safetensors"])
    _, wrong_model = machine("缺模型", ["other.safetensors"])
    _, wrong_nodes = machine("缺节点", None)
    _, personal = machine("个人工作机", ["required.safetensors"], {})
    graph = {
        "1": {
            "class_type": "CheckpointLoaderSimple",
            "inputs": {"ckpt_name": "required.safetensors"},
        },
        "2": {"class_type": "SaveImage", "inputs": {"images": ["1", 0]}},
    }
    workflow = (
        client.post(f"{team_api}/workflows", json={"name": "工作机调度验收", "graph": graph})
        .raise_for_status()
        .json()
    )
    definition = (
        client.get(
            f"{API}/workflows/{workflow['id']}/inputs", params={**scope, "machine_id": first_id}
        )
        .raise_for_status()
        .json()
    )
    project = create_project(client, "兼容任务项目", scope)
    request = {
        "workflowId": workflow["id"],
        "versionId": workflow["versionId"],
        "machineId": first_id,
        "inputSchemaHash": definition["schemaHash"],
        "projectId": project["id"],
        "inputValues": {},
        "idempotencyKey": str(uuid4()),
        "autoAssign": True,
    }
    queued = client.post(f"{API}/tasks", params=scope, json=request)
    assert queued.status_code == 201, queued.text
    task = queued.json()
    assert task["machineId"] is None and task["status"] == "queued"
    assert client.post(f"{API}/tasks", params=scope, json=request).json()["id"] == task["id"]
    progress = (
        client.get(f"{API}/tasks/{task['id']}/progress", params=scope).raise_for_status().json()
    )
    assert progress["waitReason"] == "compatible_machine" and progress["queueAhead"] is None

    def claim(worker, body=None):
        return (
            worker.post(f"{API}/worker/claim", json=body or claim_body()).raise_for_status().json()
        )

    for worker in (wrong_model, wrong_nodes, personal):
        assert claim(worker) is None
    assert (
        client.put(
            f"{API}/machines/{first_id}/pause", params=scope, json={"paused": True}
        ).status_code
        == 204
    )
    assert claim(first) is None
    assert (
        second.post(
            f"{API}/worker/heartbeat", json=machine_heartbeat(comfyStatus="busy")
        ).status_code
        == 200
    )
    assert claim(second) is None
    assert (
        second.post(
            f"{API}/worker/heartbeat", json=machine_heartbeat(comfyStatus="idle")
        ).status_code
        == 200
    )
    assert (
        client.put(
            f"{API}/machines/{first_id}/pause", params=scope, json={"paused": False}
        ).status_code
        == 204
    )

    ready = Barrier(2, timeout=5)

    def concurrent_claim(worker):
        body = claim_body()
        ready.wait()
        return worker, body, claim(worker, body)

    with ThreadPoolExecutor(max_workers=2) as workers:
        racing = list(workers.map(concurrent_claim, (first, second)))
    ((winner, attempt, job),) = [record for record in racing if record[2] is not None]
    assert job["task"]["id"] == task["id"]
    winner_id = first_id if winner is first else second_id
    assert job["task"]["machineId"] == winner_id
    assert claim(winner, attempt)["task"]["id"] == task["id"]
    current = client.get(f"{API}/tasks/{task['id']}", params=scope).raise_for_status().json()
    assert current["status"] == "running" and current["machineId"] == winner_id
    assert (
        client.put(
            f"{API}/tasks/{task['id']}/machine", params=scope, json={"machineId": second_id}
        ).status_code
        == 409
    )

    batch_path = f"{API}/projects/{project['id']}/batches"
    draft = {
        key: value for key, value in request.items() if key not in {"projectId", "idempotencyKey"}
    } | {"rows": [{"label": "自动分配行", "inputValues": {}}]}
    assert client.post(batch_path + "/validate", params=scope, json=draft).json()["errors"] == [
        None
    ]
    same_batch = (
        client.post(batch_path, params=scope, json={**draft, "id": str(uuid4())})
        .raise_for_status()
        .json()
    )
    batch_task = same_batch["rows"][0]["task"]
    assert batch_task["machineId"] is None
    loser = first if winner is second else second
    assert claim(loser)["task"]["id"] == batch_task["id"]
    assert claim(wrong_model) is None

    pinned_body = {**request, "autoAssign": False, "idempotencyKey": str(uuid4())}
    pinned = client.post(f"{API}/tasks", params=scope, json=pinned_body).raise_for_status().json()
    assert pinned["machineId"] == first_id
    assert claim(wrong_nodes) is None
    explicit_default = (
        client.post(
            f"{API}/tasks",
            params=scope,
            json={key: value for key, value in pinned_body.items() if key != "autoAssign"},
        )
        .raise_for_status()
        .json()
    )
    assert explicit_default["id"] == pinned["id"]

    report_inventory(
        first,
        {
            "nodes": {
                "CheckpointLoaderSimple": {"inputs": {}},
                "SaveImage": CATALOG["nodes"]["SaveImage"],
            }
        },
    )
    changed = (
        client.get(
            f"{API}/workflows/{workflow['id']}/inputs", params={**scope, "machine_id": first_id}
        )
        .raise_for_status()
        .json()
    )
    no_catalog = {
        **request,
        "inputSchemaHash": changed["schemaHash"],
        "idempotencyKey": str(uuid4()),
    }
    assert client.post(f"{API}/tasks", params=scope, json=no_catalog).status_code == 409
