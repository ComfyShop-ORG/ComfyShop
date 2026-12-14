"""通过 TV 提交、工作机回传与画布接口验证结果展开。"""

import hashlib
from uuid import uuid4

import pytest
from helpers import task_body
from official_test_support import asset, image_bytes
from test_failed_artifacts import start_execution
from test_tv import TVS, choice, edge, node, save_canvas, start
from test_worker import claim_body

from comfyshop_api.services.inputs import field_id
from comfyshop_api.services.tv_geometry import (
    CAPTION_HEIGHT,
    NODE_GAP,
    Rect,
    nearest_open_origin,
    result_grid,
)


def result_catalog():
    return {
        "nodes": {
            "LoadImage": {"inputs": {"image": {"kind": "image"}}},
            "SaveImage": {"outputNode": True},
            "easy imageSplitGrid": {
                "inputs": {
                    key: {"kind": "integer", "minimum": "1", "maximum": "16"}
                    for key in ("row", "column")
                }
            },
        }
    }


def test_result_layout_uses_the_actual_column_and_row_extents():
    size, offsets = result_grid([(120, 90), (256, 144), (232, 120), (80, 320)], 2)
    x = 232 + NODE_GAP
    y = 144 + 2 * CAPTION_HEIGHT + NODE_GAP
    assert offsets == [(0, CAPTION_HEIGHT), (x, CAPTION_HEIGHT), (0, y), (x, y)]
    assert size == (x + 256, y + 320)


def test_layout_keeps_an_open_origin_and_otherwise_finds_the_nearest_side():
    source = Rect(0, 0, 232, 160)
    obstacle = Rect(256, 90, 720, 640)
    right = source.right + NODE_GAP
    size = (480, 360)
    preferred = (right, 0)
    keep = (100, -480)
    assert (
        nearest_open_origin(preferred, size, [source, obstacle], right_of=right, keep=keep) == keep
    )
    assert nearest_open_origin(preferred, size, [source, obstacle], right_of=right) == (
        right,
        obstacle.y - size[1] - NODE_GAP,
    )


def native_results(worker, task, files, before_complete=None):
    claim = claim_body()
    job = worker.post("/api/v1/worker/claim", json=claim).raise_for_status().json()
    assert job["task"]["id"] == task["id"]
    worker.headers["X-Task-Lease"] = claim["leaseSecret"]
    root = f"/api/v1/worker/tasks/{task['id']}"
    start_execution(worker, root, 0)
    artifacts = []
    ids = []
    for index, (output_node, slot, filename, data) in enumerate(files):
        id_ = f"result-{index}"
        ids.append(id_)
        response = worker.put(
            f"{root}/artifacts/{id_}",
            content=data,
            params={
                "filename": filename,
                "sha256": hashlib.sha256(data).hexdigest(),
                "execution_index": 0,
                "output_node_id": output_node,
                "output_slot": slot,
                "output_index": index,
            },
        )
        assert response.is_success, response.text
        artifacts.append(response.json())
    if before_complete:
        before_complete()
    worker.post(f"{root}/executions/0/complete", json={"clientIds": ids}).raise_for_status()
    return artifacts


def grid_files(count, start=0, *, size=(32, 32)):
    return [
        (
            "chosen",
            "images",
            f"格-{index}.png",
            image_bytes((index * 24, 180, 255 - index * 12), size=size),
        )
        for index in range(start, start + count)
    ]


def result_nodes(canvas):
    return {
        item["resultArtifactId"]: item
        for item in canvas["graph"]["nodes"]
        if item.get("resultArtifactId")
    }


def grid_assertions(canvas, source, artifacts, columns):
    tiles = result_nodes(canvas)
    positions = []
    for item in artifacts:
        tile = tiles[item["id"]]
        positions.append((tile["x"], tile["y"]))
        assert [out["id"] for out in canvas["outputs"][tile["id"]]] == [item["id"]]
        assert [e["source"] for e in canvas["graph"]["edges"] if e["target"] == tile["id"]] == [
            source["id"]
        ]
    xs, ys = map(sorted, map(set, zip(*positions, strict=True)))
    assert len(xs) == columns and len(ys) * columns == len(artifacts)
    assert positions == [(x, y) for y in ys for x in xs]


def imported_grid(client, scope):
    flow = imported_results(client, scope)
    url = f"/api/v1/workflows/{flow['id']}/versions/{flow['versionId']}/tv-result-layout"
    layout = {
        "mode": "grid",
        "outputNodeId": "chosen",
        "rowsFieldId": field_id("arrange", "row"),
        "columnsFieldId": field_id("arrange", "column"),
    }
    client.put(url, params=scope, json={"layout": layout}).raise_for_status()
    return flow


def starts_grid(client, mid, scope, rows=2, columns=2):
    flow = imported_grid(client, scope)
    tv = client.post(TVS, params=scope, json={"name": "切格"}).raise_for_status().json()
    source = node("image", assetId=asset(client, image_bytes("grey")))
    target = node("image", x=480)
    link = edge(source, target)
    target["workflow"] = choice(
        flow,
        machineId=mid,
        values={field_id("arrange", "row"): rows, field_id("arrange", "column"): columns},
        bindings={field_id("source", "image"): link["id"]},
    )
    canvas = (
        save_canvas(client, tv, [source, target], [link], scope=scope).raise_for_status().json()
    )
    form = (
        client.get(f"/api/v1/workflows/{flow['id']}/inputs", params=scope | {"machine_id": mid})
        .raise_for_status()
        .json()
    )
    return canvas, source, target, flow, form["schemaHash"]


def native_machine(client, scope):
    from helpers import sync_machine

    machine = (
        client.post("/api/v1/machines", params=scope, json={"name": "剪辑工作机"})
        .raise_for_status()
        .json()
    )
    mid = machine["machine"]["id"]
    client.put(f"/api/v1/machines/{mid}/default", params=scope).raise_for_status()
    return mid, sync_machine(client, machine, result_catalog())


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
@pytest.mark.parametrize("initial_count", [2, 979])
def test_run_result_group_survives_reload_and_manual_ungroup(authenticated, initial_count):
    client = authenticated
    mid, worker = native_machine(client, {})
    tv, source, target, _, schema = starts_grid(client, mid, {})
    # 979 个节点加 21 张新图和组框会跨过原先的 1000 个节点限制。
    notes = [node("text", x=10000 + i, y=8000) for i in range(initial_count - 2)]
    if notes:
        tv = (
            save_canvas(client, tv, [source, target, *notes], tv["graph"]["edges"])
            .raise_for_status()
            .json()
        )
    path = f"{TVS}/{tv['id']}"
    body = {
        "revision": tv["revision"],
        "requestKey": str(uuid4()),
        "inputSchemaHash": schema,
        "resultGroup": "角色造型室",
    }
    task = client.post(f"{path}/nodes/{target['id']}/generate", json=body).raise_for_status().json()
    files = [
        ("chosen", "images", f"{i}.png", image_bytes((i * 10, 80, 150), size=size))
        for i, size in enumerate([(90, 160)] * 4 + [(100, 100)] * 17 + [(180, 90)])
    ]
    assert len(client.get(path).json()["graph"]["nodes"]) == initial_count
    artifacts = native_results(worker, task, files)
    canvas = client.get(path).raise_for_status().json()
    assert len(canvas["graph"]["nodes"]) == initial_count + 22
    assert client.get(path).json()["graph"] == canvas["graph"]
    assert canvas["graph"]["edges"] == tv["graph"]["edges"]
    (frame,) = [n for n in canvas["graph"]["nodes"] if n["kind"] == "group"]
    assert frame["name"] == "角色造型室"
    tiles = result_nodes(canvas)
    assert set(tiles) == {a["id"] for a in artifacts}
    assert tiles[artifacts[0]["id"]]["id"] == target["id"]
    assert len({n["x"] for n in tiles.values()}) == 5
    bottoms = {}
    for tile in sorted(tiles.values(), key=lambda n: n["y"]):
        assert tile["parentId"] == frame["id"]
        assert tile["y"] >= bottoms.get(tile["x"], 0) + NODE_GAP
        bottoms[tile["x"]] = tile["y"] + tile["height"]
        assert tile["x"] + tile["width"] <= frame["width"] - NODE_GAP
        assert bottoms[tile["x"]] <= frame["height"] - NODE_GAP
    # 已解组、删图和手动移动的节点不能在再次读取时被还原。
    removed = tiles.pop(artifacts[-1]["id"])
    members = [tile | {"parentId": None} for tile in tiles.values()]
    members[0]["x"] = 3200
    save_canvas(
        client,
        canvas,
        [source, *members, *notes],
        canvas["graph"]["edges"],
        dismissed=[removed["id"]],
    ).raise_for_status()
    saved = client.get(path).raise_for_status().json()
    assert len(result_nodes(saved)) == 21
    assert saved["resultVersions"][target["id"]] == [
        {"taskId": task["id"], "artifactIds": [a["id"] for a in artifacts]}
    ]
    assert removed["id"] not in saved["resultVersions"]
    assert result_nodes(saved)[artifacts[0]["id"]]["x"] == 3200
    assert not any(n["kind"] == "group" or n.get("parentId") for n in saved["graph"]["nodes"])


def test_result_versions_survive_multiple_groups_and_manual_layout(authenticated):
    client = authenticated
    mid, worker = native_machine(client, {})
    canvas, _, target, _, schema = starts_grid(client, mid, {})
    path = f"{TVS}/{canvas['id']}"
    target_id = target["id"]
    versions = []
    for i in range(3):
        body = {
            "revision": canvas["revision"],
            "requestKey": str(uuid4()),
            "inputSchemaHash": schema,
            "resultGroup": "角色造型室",
        }
        task = (
            client.post(f"{path}/nodes/{target_id}/generate", json=body).raise_for_status().json()
        )
        items = native_results(worker, task, grid_files(3, start=i * 3))
        worker.headers.pop("X-Task-Lease", None)
        versions.append({"taskId": task["id"], "artifactIds": [item["id"] for item in items]})
        fresh = client.get(path).raise_for_status().json()
        assert fresh["resultVersions"][target_id] == versions
        tiles = result_nodes(fresh)
        member = tiles[items[-1]["id"]]["id"]
        assert fresh["resultVersions"][member] == [
            {"taskId": task["id"], "artifactIds": [items[-1]["id"]]}
        ]
        assert tiles[versions[0]["artifactIds"][0]]["id"] == target_id
        # 第二套解组时也保留第一套的各张原图。
        nodes = [n | {"parentId": None} for n in fresh["graph"]["nodes"] if n["kind"] != "group"]
        canvas = (
            save_canvas(client, fresh, nodes, fresh["graph"]["edges"]).raise_for_status().json()
        )
        assert canvas["resultVersions"] == fresh["resultVersions"]
        assert len(result_nodes(canvas)) == 3 * (i + 1)


def test_large_graph_projects_results_and_still_checks_edges(authenticated):
    client = authenticated
    mid, worker = native_machine(client, {})
    canvas, _, target, _, schema = starts_grid(client, mid, {})
    path = f"{TVS}/{canvas['id']}"
    notes = [node("text", x=8000 + i, y=10000) for i in range(1001)]
    nodes = [*canvas["graph"]["nodes"], *notes]
    links = [edge(src, dst) for src in notes[:5] for dst in notes[5:]]
    edges = [*canvas["graph"]["edges"], *links]
    canvas = save_canvas(client, canvas, nodes, edges).raise_for_status().json()
    # 旧上限以外照常处理，仍拒绝相同端点的重复连线。
    assert save_canvas(client, canvas, nodes, [*edges, edge(notes[0], notes[5])]).status_code == 422
    body = {"revision": canvas["revision"], "requestKey": str(uuid4()), "inputSchemaHash": schema}
    task = client.post(f"{path}/nodes/{target['id']}/generate", json=body).raise_for_status().json()
    native_results(worker, task, grid_files(4))
    expanded = client.get(path).raise_for_status().json()
    graph = expanded["graph"]
    assert len(graph["nodes"]) == len(nodes) + 3
    assert len(graph["edges"]) == len(edges) + 3
    save_canvas(client, expanded, graph["nodes"], graph["edges"]).raise_for_status()
    assert client.get(path).raise_for_status().json()["graph"] == graph


def test_manual_expansion_keeps_old_selection_and_links(authenticated):
    client = authenticated
    mid, worker = native_machine(client, {})
    canvas, source, target, flow, schema = starts_grid(client, mid, {})
    target["x"] = 680
    downstream = node("image", x=1800)
    link = edge(target, downstream)
    canvas = (
        save_canvas(
            client,
            canvas,
            [source, target, downstream],
            [*canvas["graph"]["edges"], link],
        )
        .raise_for_status()
        .json()
    )
    settings = f"/api/v1/workflows/{flow['id']}/versions/{flow['versionId']}/tv-result-layout"
    layout = client.get(settings).json()["layout"]
    client.put(settings, json={"layout": None}).raise_for_status()
    task = start(client, canvas, target, flow, schema_hash=schema).raise_for_status().json()
    # 提交后改回宫格，本次仍应按未配置布局的快照手动展开。
    client.put(settings, json={"layout": layout}).raise_for_status()
    arts = native_results(worker, task, grid_files(4, size=(160, 90)))
    url = f"{TVS}/{canvas['id']}"
    before = client.get(url).json()
    assert not result_nodes(before)
    assert [x["id"] for x in before["outputs"][target["id"]]] == [a["id"] for a in arts]
    chosen = arts[1]["id"]
    nodes = [
        dict(item, activeOutput=chosen) if item["id"] == target["id"] else item
        for item in before["graph"]["nodes"]
    ]
    selected = (
        save_canvas(client, before, nodes, before["graph"]["edges"]).raise_for_status().json()
    )
    path = f"{url}/nodes/{target['id']}/expand-results"
    payload = {"revision": selected["revision"], "artifactId": chosen}
    assert client.post(path, json=payload | {"artifactId": arts[0]["id"]}).status_code == 409
    result = client.post(path, json=payload).raise_for_status().json()
    grid_assertions(result, source, arts, 4)
    selected_tile = result_nodes(result)[chosen]
    assert (selected_tile["id"], selected_tile["x"], selected_tile["y"]) == (
        target["id"],
        target["x"],
        target["y"],
    )
    assert link in result["graph"]["edges"]
    assert client.post(path, json=payload).raise_for_status().json() == result
    assert client.get(url).json() == result
    different = client.post(TVS, json={"name": "另一张画布"}).raise_for_status().json()
    assert (
        save_canvas(client, different, [node("image", resultArtifactId=chosen)]).status_code == 422
    )


def imported_results(client, scope):
    graph = {
        "source": {"class_type": "LoadImage", "inputs": {"image": "test.png"}},
        "arrange": {
            "class_type": "easy imageSplitGrid",
            "inputs": {"images": ["source", 0], "row": 3, "column": 3},
        },
        "chosen": {
            "class_type": "SaveImage",
            "inputs": {"images": ["arrange", 0], "filename_prefix": "A"},
            "_meta": {"title": "分镜图"},
        },
        "draft": {
            "class_type": "SaveImage",
            "inputs": {"images": ["source", 0], "filename_prefix": "B"},
            "_meta": {"title": "候选图"},
        },
    }
    team_id = scope.get("workspace_team")
    prefix = f"/api/v1/teams/{team_id}" if team_id else "/api/v1"
    return (
        client.post(
            f"{prefix}/workflows",
            json={"name": "导入的多路输出", "graph": graph, "category": "image_tool"},
        )
        .raise_for_status()
        .json()
    )


@pytest.mark.parametrize(("mode", "expected_columns"), [("grid", 1), ("sequence", 2)])
def test_imported_output_slot_and_version_snapshot(authenticated, mode, expected_columns):
    client = authenticated
    mid, worker = native_machine(client, {})
    flow = imported_results(client, {})
    url = f"/api/v1/workflows/{flow['id']}/versions/{flow['versionId']}/tv-result-layout"
    settings = client.get(url).raise_for_status().json()
    assert settings["layout"] is None
    assert {node["id"] for node in settings["outputNodes"]} >= {"chosen", "draft"}
    assert (
        client.put(
            url, json={"layout": {"mode": "sequence", "outputNodeId": "missing"}}
        ).status_code
        == 422
    )
    assert (
        client.put(url, json={"layout": {"mode": "grid", "rowsFieldId": "missing"}}).status_code
        == 422
    )
    rows, columns = field_id("arrange", "row"), field_id("arrange", "column")
    assert {item["id"] for item in settings["dimensionFields"]} >= {rows, columns}
    layout = {
        "mode": mode,
        "outputNodeId": "chosen",
        "outputSlot": "images",
    }
    if mode == "grid":
        layout.update(rowsFieldId=rows, columnsFieldId=columns)
    client.put(url, json={"layout": layout}).raise_for_status()
    canvas = client.post(TVS, json={"name": "分镜"}).raise_for_status().json()
    source = node("image", assetId=asset(client, image_bytes("tomato")))
    target = node(
        "image", x=500, workflow=choice(flow, machineId=mid, values={rows: 2, columns: 1})
    )
    canvas = (
        save_canvas(client, canvas, [source, target], [edge(source, target)])
        .raise_for_status()
        .json()
    )
    task = (
        start(
            client,
            canvas,
            target,
            flow,
            schema_hash=task_body(client, flow, mid)["inputSchemaHash"],
        )
        .raise_for_status()
        .json()
    )
    # 作者更新展示后，已提交执行仍使用原来的输出槽。
    client.put(url, json={"layout": None}).raise_for_status()
    files = [
        ("chosen", "images", "first.png", image_bytes("gold")),
        ("draft", "images", "draft.png", image_bytes("black")),
        ("chosen", "extra", "different-slot.png", image_bytes("pink")),
        ("chosen", "images", "last.png", image_bytes("green")),
    ]
    results = native_results(worker, task, files)
    display = client.get(f"{TVS}/{canvas['id']}").raise_for_status().json()
    assert set(result_nodes(display)) == {results[0]["id"], results[3]["id"]}
    grid_assertions(display, source, [results[0], results[3]], expected_columns)
    assert [r["id"] for r in display["outputs"][target["id"]]] == [
        results[1]["id"],
        results[2]["id"],
    ]
    assert {n["id"]: n["slots"] for n in client.get(url).json()["outputNodes"]}["chosen"] == [
        "extra",
        "images",
    ]
