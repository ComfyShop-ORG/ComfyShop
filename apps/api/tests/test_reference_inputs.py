from uuid import uuid4

from comfyshop_worker_protocol.catalog import make_catalog
from helpers import execution_id, sync_machine, task_body
from official_test_support import asset, image_bytes
from sqlalchemy.orm import Session
from test_tv import choice, edge, node, save_canvas

from comfyshop_api.models import Task


def _autogrow(kind, **slots):
    return [
        "COMFY_AUTOGROW_V3",
        {"template": {"input": {"required": {"file": [kind, {}]}}, "min": 0, **slots}},
    ]


def _node(class_type, **inputs):
    return {"class_type": class_type, "inputs": inputs}


def _inventory():
    return {
        "LoadImage": {"input": {"required": {"image": [[], {"image_upload": True}]}}},
        "CustomCollector": {
            "input": {
                "required": {"refs": _autogrow("IMAGE", names=["a", "b", "c", "d"])},
                "optional": {"unsupported": _autogrow("LATENT", prefix="item", max=3)},
            },
        },
        "CustomBatch": {
            "input": {"required": {"files": _autogrow("IMAGE", prefix="part", max=3)}},
        },
        "CustomResize": {},
        "SaveImage": {"output_node": True},
    }


def _frozen_graph(client, task):
    with Session(client.app.state.engine) as db:
        record = db.get(Task, task["id"])
        assert record is not None
        return record.input_graph


def test_native_references_share_slots_across_form_tv_and_history(authenticated):
    client = authenticated
    machine = client.post("/api/v1/machines", json={"name": "原生端口工作机"}).json()
    catalog = make_catalog(_inventory())
    assert catalog["nodes"]["CustomCollector"]["referencePorts"] == {
        "refs": {"kind": "image", "slots": ["a", "b", "c", "d"], "minimum": 0}
    }
    sync_machine(client, machine, catalog)
    machine_id = machine["machine"]["id"]
    original = {
        "1": _node("LoadImage", image="first-example.png"),
        "2": _node("LoadImage", image="second-example.png"),
        "3": _node("CustomCollector", **{"refs.a": ["1", 0], "refs.b": ["2", 0]}),
        "4": _node("CustomBatch", **{"files.part0": ["1", 0], "files.part1": ["2", 0]}),
        "5": _node("SaveImage", images=["3", 0]),
        "6": _node("SaveImage", images=["4", 0]),
        "7": _node("SaveImage", images=["1", 0]),
    }
    workflow = (
        client.post("/api/v1/workflows", json={"name": "通用动态参考", "graph": original})
        .raise_for_status()
        .json()
    )
    body = task_body(client, workflow, machine_id)
    form_url = f"/api/v1/workflows/{workflow['id']}/inputs"
    params = {"version_id": workflow["versionId"], "machine_id": machine_id}
    form = client.get(form_url, params=params).raise_for_status().json()
    [group] = form["referenceGroups"]
    slots = group["fieldIds"]
    assert len(slots) == 3 and group["minimum"] == 1
    assert [field["optional"] for field in form["fields"]] == [False, True, True]
    materials = [
        asset(client, image_bytes(color), f"{color}.png") for color in ("red", "blue", "green")
    ]
    selected = {id_: {"assetId": media} for id_, media in zip(slots, materials, strict=True)}
    tasks = "/api/v1/tasks"
    for inputs, code in (
        ({slots[1]: selected[slots[1]]}, 422),
        ({slots[0]: {"assetId": str(uuid4())}}, 404),
        ({slots[0]: selected[slots[0]], slots[2]: selected[slots[2]]}, 422),
    ):
        assert client.post(tasks, json=body | {"inputValues": inputs}).status_code == code
    single = (
        client.post(
            tasks,
            json=body
            | {"inputValues": {slots[0]: selected[slots[0]]}, "idempotencyKey": str(uuid4())},
        )
        .raise_for_status()
        .json()
    )
    single_graph = _frozen_graph(client, single)
    assert "2" not in single_graph and set(single_graph["3"]["inputs"]) == {"refs.a"}
    task = client.post(tasks, json=body | {"inputValues": selected}).raise_for_status().json()
    snapshot = _frozen_graph(client, task)
    targets = [snapshot["3"]["inputs"][f"refs.{slot}"] for slot in ("a", "b", "c")]
    assert targets == list(snapshot["4"]["inputs"].values())
    assert snapshot["7"]["inputs"]["images"] == targets[0]
    assert len({target[0] for target in targets}) == 3
    assert [snapshot[id_]["inputs"]["image"].rsplit(":", 1)[1] for id_, _ in targets] == materials

    tv = client.post("/api/v1/tvs", json={"name": "通用参考画布"}).raise_for_status().json()
    # 删除连线后保留一条旧槽位绑定，验证剩余来源仍按编辑器顺序连续填入前面的槽位。
    sources = [node("image", assetId=media) for media in (materials[1], materials[0])]
    sink = node("image")
    wires = [edge(source, sink) for source in sources]
    sink["workflow"] = choice(workflow, bindings={slots[2]: wires[1]["id"]})
    saved = save_canvas(client, tv, [*sources, sink], wires).raise_for_status().json()
    generated = (
        client.post(
            f"/api/v1/tvs/{tv['id']}/nodes/{sink['id']}/generate",
            json={
                "machineId": machine_id,
                "revision": saved["revision"],
                "inputSchemaHash": form["schemaHash"],
                "requestKey": str(uuid4()),
            },
        )
        .raise_for_status()
        .json()
    )
    tv_graph = _frozen_graph(client, generated)
    assert [tv_graph[id_]["inputs"]["image"].rsplit(":", 1)[1] for id_ in ("1", "2")] == [
        materials[1],
        materials[0],
    ]
    replay = (
        client.get(form_url, params=params | {"execution_id": execution_id(client, task["id"])})
        .raise_for_status()
        .json()
    )
    assert {field["id"]: field["default"] for field in replay["fields"]} == selected
    native = client.get(f"/api/v1/workflows/{workflow['id']}/graph/file")
    assert native.raise_for_status().json() == original
    catalog["nodes"]["CustomCollector"]["referencePorts"]["refs"]["slots"][2] = "renamed"
    sync_machine(client, machine, catalog)
    changed = client.get(form_url, params=params).raise_for_status().json()
    assert changed["referenceGroups"] == form["referenceGroups"]
    assert changed["schemaHash"] != form["schemaHash"]
    stale = client.post(
        tasks, json=body | {"inputValues": selected, "idempotencyKey": str(uuid4())}
    )
    assert stale.status_code == 409


def test_ambiguous_native_reference_keeps_its_original_inputs(authenticated):
    client = authenticated
    machine = client.post("/api/v1/machines", json={"name": "接线验收"}).json()
    sync_machine(client, machine, make_catalog(_inventory()))
    graph = {
        "1": _node("LoadImage", image="first.png"),
        "2": _node("LoadImage", image="second.png"),
        "3": _node("CustomResize", image=["1", 0], reference=["2", 0]),
        "4": _node("CustomCollector", **{"refs.a": ["3", 0]}),
        "5": _node("SaveImage", images=["4", 0]),
    }
    workflow = (
        client.post("/api/v1/workflows", json={"name": "有两个上游的接线", "graph": graph})
        .raise_for_status()
        .json()
    )
    form = (
        client.get(
            f"/api/v1/workflows/{workflow['id']}/inputs",
            params={"machine_id": machine["machine"]["id"]},
            headers={"Accept-Language": "en"},
        )
        .raise_for_status()
        .json()
    )
    assert "referenceGroups" not in form
    assert not form["issues"]
    assert len(form["fields"]) == 2
    assert form["referenceWarnings"] == [
        "Could not expand the reference connections for CustomCollector [4] · refs. "
        "The original connections are still available."
    ]
