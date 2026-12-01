import csv
from io import BytesIO, StringIO
from pathlib import Path
from uuid import uuid4
from zipfile import ZipFile

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from helpers import CATALOG, sync_machine
from test_failed_artifacts import report_failure
from test_outputs import run_group
from test_projects import create_project, saved_asset
from test_team_spaces import API, add_member, item_ids
from test_worker import claim_body, image_bytes
from test_workspace_sharing import ORIGIN, register_account


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
def test_project_batch_validation_submission_retry_delivery_and_rework(client, settings):
    register_account(client, "batch-owner")
    team = client.post(f"{API}/teams", json={"name": "批量生成团队"}).raise_for_status().json()
    team_api = f"{API}/teams/{team['id']}"
    scope = {"workspace_team": team["id"]}
    editor = TestClient(client.app, headers={"Origin": ORIGIN})
    editor_id = register_account(editor, "batch-editor")
    reader = TestClient(client.app, headers={"Origin": ORIGIN})
    register_account(reader, "batch-reader")
    assert add_member(client, team_api, "batch-editor", "editor").status_code == 204
    assert add_member(client, team_api, "batch-reader", "reader").status_code == 204
    project = create_project(editor, "商品图", scope)
    other_project = create_project(editor, "其他项目", scope)
    project_scope = {**scope, "project_id": project["id"]}
    path = f"{API}/projects/{project['id']}/batches"

    graph = {
        "1": {"class_type": "LoadImage", "inputs": {"image": "reference.png"}},
        "3": {"class_type": "ImageScaleBy", "inputs": {"image": ["1", 0], "scale_by": 1.5}},
        "2": {"class_type": "SaveImage", "inputs": {"images": ["3", 0]}},
    }
    workflow = (
        editor.post(f"{team_api}/workflows", json={"name": "放大商品图", "graph": graph})
        .raise_for_status()
        .json()
    )
    machine = (
        client.post(f"{API}/machines", params=scope, json={"name": "团队工作机"})
        .raise_for_status()
        .json()
    )
    machine_id = machine["machine"]["id"]
    worker = sync_machine(
        client,
        machine,
        {
            "nodes": CATALOG["nodes"]
            | {
                "LoadImage": {"inputs": {"image": {"kind": "image"}}},
                "ImageScaleBy": {"inputs": {"scale_by": {"kind": "number", "minimum": "0.01"}}},
            }
        },
    )
    form = (
        editor.get(
            f"{API}/workflows/{workflow['id']}/inputs", params={**scope, "machine_id": machine_id}
        )
        .raise_for_status()
        .json()
    )
    image = next(field["id"] for field in form["fields"] if field["kind"] == "image")
    scale = next(field["id"] for field in form["fields"] if field["kind"] == "number")
    asset = saved_asset(editor, team_api, "蓝色.png")
    private = saved_asset(client, filename="私有.png")
    rows = [
        {"label": "参考图", "inputValues": {image: {"assetId": asset["id"]}}},
        {"label": "表格行", "inputValues": {image: asset["filename"], scale: "2.25"}},
    ]
    draft = {
        "workflowId": workflow["id"],
        "versionId": workflow["versionId"],
        "inputSchemaHash": form["schemaHash"],
        "machineId": machine_id,
        "inputValues": {scale: 1.5},
        "rows": rows,
    }
    bad_rows = rows[:1] + [
        {"label": "其他空间的图片", "inputValues": {image: private["filename"]}},
        {"label": "错误的参数", "inputValues": {image: asset["id"], scale: "错误"}},
    ]
    bad = {**draft, "rows": bad_rows}
    assert reader.post(path + "/validate", params=scope, json=draft).status_code == 403
    stale = {**draft, "inputSchemaHash": "0" * 64}
    assert editor.post(path + "/validate", params=scope, json=stale).status_code == 409
    checked = editor.post(path + "/validate", params=scope, json=bad).raise_for_status().json()
    assert checked["errors"][0] is None
    assert all(checked["errors"][1:])
    key = str(uuid4())
    assert editor.post(path, params=scope, json={**bad, "id": key}).status_code == 404
    assert not item_ids(editor.get(path, params=scope))
    assert not item_ids(editor.get(f"{API}/tasks", params=project_scope))
    checked = editor.post(path + "/validate", params=scope, json=draft).raise_for_status().json()
    assert checked["errors"] == [None, None]
    assert not item_ids(editor.get(f"{API}/tasks", params=project_scope))

    body = {**draft, "id": key}
    assert reader.post(path, params=scope, json=body).status_code == 403
    created = editor.post(path, params=scope, json=body)
    assert created.status_code == 201, created.text
    batch = created.json()
    assert batch["rowCount"] == 2
    assert [row["label"] for row in batch["rows"]] == ["参考图", "表格行"]
    assert [row["task"]["status"] for row in batch["rows"]] == ["queued", "queued"]
    first, failed = (row["task"]["id"] for row in batch["rows"])
    same = editor.post(path, params=scope, json=body)
    assert same.status_code == 200 and same.json() == batch
    assert editor.post(path, params=scope, json={**body, "rows": rows[::-1]}).status_code == 409
    assert editor.get(path).status_code == 404
    other_path = f"{API}/projects/{other_project['id']}/batches/{key}"
    assert reader.get(other_path, params=scope).status_code == 404
    assert item_ids(reader.get(path, params=scope)) == {key}
    assert item_ids(reader.get(f"{API}/tasks", params=project_scope)) == {first, failed}
    detail = path + "/" + key
    for task_id, factor in [(first, 1.5), (failed, 2.25)]:
        task = reader.get(f"{API}/tasks/{task_id}", params=scope).raise_for_status().json()
        assert task["owner"] == editor_id and task["projectId"] == project["id"]
        assert task["executionCount"] == 1
        assert task["inputValues"] == {image: {"assetId": asset["id"]}, scale: factor}

    for _ in rows:
        claim = claim_body()
        task_id = (
            worker.post(f"{API}/worker/claim", json=claim).raise_for_status().json()["task"]["id"]
        )
        if task_id == first:
            execution, _ = run_group(editor, worker, task_id, claim["leaseSecret"], members=1)
            assert item_ids(reader.get(f"{API}/executions", params=project_scope)) == {
                execution["id"]
            }
        else:
            assert task_id == failed
            worker.headers["X-Task-Lease"] = claim["leaseSecret"]
            worker_path = f"{API}/worker/tasks/{failed}"
            worker.post(
                worker_path + "/heartbeat",
                json={"sequence": 2, "progress": 35, "stage": "executing", "executionIndex": 0},
            ).raise_for_status()
            row = reader.get(detail, params=scope).raise_for_status().json()["rows"][1]["task"]
            assert (row["status"], row["progress"], row["stage"]) == ("running", 35, "executing")
            report_failure(worker, worker_path)
    failed_batch = reader.get(detail, params=scope).raise_for_status().json()
    assert failed_batch["rows"][0]["task"]["status"] == "succeeded"
    assert failed_batch["rows"][1]["task"]["retryable"]
    retry_path = f"{API}/tasks/{failed}/retry-executions"
    retry = {"machineId": machine_id, "executionIndices": [0], "idempotencyKey": str(uuid4())}
    assert editor.post(retry_path, params=scope, json=retry).status_code == 403
    retried = client.post(retry_path, params=scope, json=retry).raise_for_status().json()
    assert retried["projectId"] == project["id"]
    assert retried["executionCount"] == 1
    assert client.post(retry_path, params=scope, json=retry).json()["id"] == retried["id"]
    current = reader.get(detail, params=scope).raise_for_status().json()
    assert current["rows"][0] == failed_batch["rows"][0]
    assert current["rows"][1]["task"]["id"] == retried["id"]
    assert current["rows"][1]["task"]["status"] == "queued"

    claim = claim_body()
    claimed = worker.post(f"{API}/worker/claim", json=claim).raise_for_status().json()
    assert claimed["task"]["id"] == retried["id"]
    run_group(editor, worker, retried["id"], claim["leaseSecret"], members=1)

    # 模拟上一版已有成功行，升级后已有成品仍保留行名和重做入口。
    migration = Config(str(Path(__file__).parents[1] / "alembic.ini"))
    migration.attributes["database_url"] = settings.database_dsn
    command.downgrade(migration, "13c801fa3d52")
    command.upgrade(migration, "head")

    delivery = f"{API}/projects/{project['id']}/delivery"
    batch_scope = {**scope, "batch_id": key}
    page = reader.get(delivery, params={**batch_scope, "limit": 1}).raise_for_status().json()
    after = (
        reader.get(delivery, params={**batch_scope, "limit": 1, "cursor": page["nextCursor"]})
        .raise_for_status()
        .json()
    )
    items = page["items"] + after["items"]
    assert len(items) == 2 and after["nextCursor"] is None
    assert {item["batchRow"] for item in items} == {"参考图", "表格行"}
    assert all(item["workflowVersion"] == 1 and not item["picked"] for item in items)
    assert reader.get(delivery).status_code == 404
    assert reader.get(delivery, params={**scope, "batch_id": str(uuid4())}).status_code == 404
    assert reader.get(delivery + "/archive", params=batch_scope).status_code == 409

    ids = [item["id"] for item in items]
    picks = {"artifactIds": ids, "picked": True}
    selection = delivery + "/selection"
    assert reader.put(selection, params=scope, json=picks).status_code == 403
    assert (
        editor.put(
            f"{API}/projects/{other_project['id']}/delivery/selection", params=scope, json=picks
        ).status_code
        == 404
    )
    assert editor.put(selection, params=scope, json=picks).status_code == 204
    assert editor.put(selection, params=scope, json=picks).status_code == 204
    assert item_ids(reader.get(delivery, params={**batch_scope, "picked": True})) == set(ids)
    assert not item_ids(reader.get(delivery, params={**batch_scope, "workflow_name": "未知"}))

    result = reader.get(delivery + "/archive", params=batch_scope).raise_for_status()
    assert result.headers["content-type"] == "application/zip"
    with ZipFile(BytesIO(result.content)) as archive:
        manifest = list(csv.DictReader(StringIO(archive.read("manifest.csv").decode("utf-8-sig"))))
        assert [row["filename"] for row in manifest] == ["output-0-0.png"] * 2
        assert [row["workflow_version"] for row in manifest] == ["v1", "v1"]
        assert {row["batch_row"] for row in manifest} == {"参考图", "表格行"}
        assert len({row["archive_path"] for row in manifest}) == 2
        assert all(archive.read(row["archive_path"]) == image_bytes() for row in manifest)

    assert (
        editor.put(
            selection, params=scope, json={"artifactIds": ids[:1], "picked": False}
        ).status_code
        == 204
    )
    assert item_ids(reader.get(delivery, params={**batch_scope, "picked": True})) == {ids[1]}

    original = current["rows"][0]["task"]
    source_id = original["executionId"]
    replay_url = f"{API}/executions/{source_id}/replay"
    assert editor.get(replay_url).status_code == 404
    replay = editor.get(replay_url, params=scope).raise_for_status().json()
    assert (replay["projectId"], replay["batchRow"]) == (project["id"], "参考图")
    assert replay["workflow"]["versionId"] == workflow["versionId"]
    restored = (
        editor.get(
            f"{API}/workflows/{workflow['id']}/inputs",
            params={**scope, "machine_id": machine_id, "execution_id": source_id},
        )
        .raise_for_status()
        .json()
    )
    restored_fields = {field["id"]: field for field in restored["fields"]}
    assert restored_fields[image]["default"] == {"assetId": asset["id"]}
    assert float(restored_fields[scale]["default"]) == 1.5
    edited = {
        "workflowId": workflow["id"],
        "versionId": workflow["versionId"],
        "projectId": project["id"],
        "machineId": machine_id,
        "inputSchemaHash": restored["schemaHash"],
        "sourceExecutionId": source_id,
        "inputValues": {image: {"assetId": asset["id"]}, scale: 3},
        "idempotencyKey": str(uuid4()),
    }
    assert reader.post(f"{API}/tasks", params=scope, json=edited).status_code == 403
    submission = editor.post(f"{API}/tasks", params=scope, json=edited)
    assert submission.status_code == 201, submission.text
    rework = submission.json()
    assert rework["sourceExecutionId"] == source_id and rework["status"] == "queued"
    assert rework["inputValues"][scale] == 3
    assert editor.post(f"{API}/tasks", params=scope, json=edited).json()["id"] == rework["id"]
    rows = reader.get(detail, params=scope).raise_for_status().json()["rows"]
    assert rows[0]["task"]["id"] == original["id"]
    assert [attempt["id"] for attempt in rows[0]["reworks"]] == [rework["id"]]
    assert not rows[1]["reworks"]

    claim = claim_body()
    assert worker.post(f"{API}/worker/claim", json=claim).json()["task"]["id"] == rework["id"]
    _, outputs = run_group(editor, worker, rework["id"], claim["leaseSecret"], members=1)
    results = reader.get(delivery, params=batch_scope).raise_for_status().json()["items"]
    actual = {item["id"]: item["batchRow"] for item in results}
    assert actual == {
        **{item["id"]: item["batchRow"] for item in items},
        outputs[0]["id"]: "参考图",
    }
