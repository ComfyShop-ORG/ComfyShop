import pytest
from fastapi.testclient import TestClient
from helpers import CATALOG, report_inventory, sync_machine
from test_projects import create_project
from test_team_spaces import API, add_member
from test_workspace_sharing import ORIGIN, register_account


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
def test_project_presets_share_only_currently_compatible_values(client, graph):
    register_account(client, "preset-owner")
    team = client.post(f"{API}/teams", json={"name": "参数方案团队"}).raise_for_status().json()
    team_api = f"{API}/teams/{team['id']}"
    scope = {"workspace_team": team["id"]}
    editor = TestClient(client.app, headers={"Origin": ORIGIN})
    register_account(editor, "preset-editor")
    reader = TestClient(client.app, headers={"Origin": ORIGIN})
    register_account(reader, "preset-reader")
    assert add_member(client, team_api, "preset-editor", "editor").status_code == 204
    assert add_member(client, team_api, "preset-reader", "reader").status_code == 204
    project = create_project(editor, "商品图", scope)
    other = create_project(editor, "另一个项目", scope)
    path = f"{API}/projects/{project['id']}/presets"
    graph["2"]["inputs"]["sampler_name"] = "euler"
    workflow = (
        editor.post(f"{team_api}/workflows", json={"name": "商品图工作流", "graph": graph})
        .raise_for_status()
        .json()
    )
    machine = (
        client.post(f"{API}/machines", params=scope, json={"name": "团队工作机"})
        .raise_for_status()
        .json()
    )

    def catalog(*options):
        return {
            "nodes": CATALOG["nodes"]
            | {
                "KSampler": {
                    "inputs": CATALOG["nodes"]["KSampler"]["inputs"]
                    | {"sampler_name": {"kind": "choice", "choices": list(options)}}
                }
            }
        }

    worker = sync_machine(client, machine, catalog("euler", "heun"))
    machine_id = machine["machine"]["id"]
    form_path = f"{API}/workflows/{workflow['id']}/inputs"
    form_params = {**scope, "machine_id": machine_id}
    initial = editor.get(form_path, params=form_params).raise_for_status().json()
    fields = {field["inputName"]: field for field in initial["fields"]}
    title_field, steps = fields["text"], fields["steps"]
    values = {
        title_field["id"]: "干净的白色背景",
        steps["id"]: 32,
        fields["sampler_name"]["id"]: "euler",
    }
    target = {
        "versionId": initial["versionId"],
        "machineId": machine_id,
        "inputSchemaHash": initial["schemaHash"],
    }
    body = {**target, "workflowId": workflow["id"], "name": " 商品白底图 ", "inputValues": values}
    assert reader.post(path, params=scope, json=body).status_code == 403
    invalid = {**body, "inputValues": {steps["id"]: 200}}
    assert editor.post(path, params=scope, json=invalid).status_code == 422
    unknown = {**body, "inputValues": {"foreign-parameter": "unknown"}}
    assert editor.post(path, params=scope, json=unknown).status_code == 422
    response = editor.post(path, params=scope, json=body)
    assert response.status_code == 201, response.text
    preset = response.json()
    assert preset["name"] == "商品白底图" and preset["workflowVersion"] == 1
    assert editor.post(path, params=scope, json=body).status_code == 409
    listed = (
        reader.get(path, params={**scope, "workflow_id": workflow["id"]}).raise_for_status().json()
    )
    assert listed["items"] == [preset]
    assert editor.get(path, params={"workflow_id": workflow["id"]}).status_code == 404

    preview = f"{path}/{preset['id']}/preview"
    assert client.post(preview, params=scope, json=target).raise_for_status().json() == {
        "inputValues": values,
        "incompatible": [],
    }
    assert reader.post(preview, params=scope, json=target).status_code == 403
    wrong_path = f"{API}/projects/{other['id']}/presets/{preset['id']}/preview"
    assert editor.post(wrong_path, params=scope, json=target).status_code == 404

    report_inventory(worker, catalog("heun"))
    rechecked = client.post(preview, params=scope, json=target).raise_for_status().json()
    assert fields["sampler_name"]["id"] not in rechecked["inputValues"]
    assert rechecked["incompatible"] == [fields["sampler_name"]["label"]]

    revised_graph = {"1": graph["1"], "3": graph["2"]}
    revised = (
        editor.patch(f"{team_api}/workflows/{workflow['id']}", json={"graph": revised_graph})
        .raise_for_status()
        .json()
    )
    current = (
        client.get(form_path, params={**form_params, "version_id": revised["versionId"]})
        .raise_for_status()
        .json()
    )
    stale = {**target, "versionId": current["versionId"]}
    assert client.post(preview, params=scope, json=stale).status_code == 409
    applied = (
        client.post(preview, params=scope, json={**stale, "inputSchemaHash": current["schemaHash"]})
        .raise_for_status()
        .json()
    )
    assert applied["inputValues"] == {title_field["id"]: values[title_field["id"]]}
    assert applied["incompatible"]

    preset_path = f"{path}/{preset['id']}"
    assert reader.delete(preset_path, params=scope).status_code == 403
    assert editor.delete(preset_path, params=scope).status_code == 204
    assert client.post(preview, params=scope, json=target).status_code == 404
    events = (
        client.get(f"{team_api}/events", params={"category": "project"})
        .raise_for_status()
        .json()["items"]
    )
    actions = {
        event["action"]: event["actorUsername"]
        for event in events
        if event["recordId"] == project["id"] and event["action"].startswith("project.preset")
    }
    assert actions == {
        "project.presetSaved": "preset-editor",
        "project.presetDeleted": "preset-editor",
    }
