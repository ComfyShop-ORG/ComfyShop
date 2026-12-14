from uuid import uuid4

import pytest
from comfyshop_worker_protocol.catalog import make_catalog
from helpers import execution_id, sync_machine, task_body
from official_test_support import asset, image_bytes
from sqlalchemy.orm import Session
from test_tv import choice, edge, node, save_canvas

from comfyshop_api.models import Asset, Task
from comfyshop_api.services.inputs import ASSET_PLACEHOLDER_PREFIX, field_id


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


def qwen_reference_workflow(client):
    catalog = make_catalog(
        {
            "LoadImage": _inventory()["LoadImage"],
            "TextEncodeQwenImage21": {
                "input": {
                    "required": {"prompt": ["STRING", {"multiline": True}]},
                    "optional": {
                        "negative_prompt": ["STRING", {"multiline": True}],
                        "images": _autogrow("IMAGE", names=["image_1", "image_2", "image_3"]),
                    },
                }
            },
            "KSampler": {},
            "VAEDecode": {},
            "SaveImage": {"output_node": True},
        }
    )
    graph = {
        "1": _node("LoadImage", image="portrait.png"),
        "2": _node("LoadImage", image="car.png"),
        "3": _node(
            "TextEncodeQwenImage21",
            prompt="",
            negative_prompt="",
            **{"images.image_1": ["1", 0], "images.image_2": ["2", 0]},
        ),
        "4": _node("KSampler", positive=["3", 0]),
        "5": _node("VAEDecode", samples=["4", 0]),
        "6": _node("SaveImage", images=["5", 0]),
    }
    workflow = client.post("/api/v1/workflows", json={"name": "Qwen 多图编辑", "graph": graph})
    return workflow.raise_for_status().json(), catalog


def test_qwen_reference_numbers_and_author_override(authenticated):
    client = authenticated
    workflow, catalog = qwen_reference_workflow(client)
    machine = client.post("/api/v1/machines", json={"name": "Qwen 工作机"}).json()
    sync_machine(client, machine, catalog)
    machine_id = machine["machine"]["id"]
    version = workflow["versionId"]
    base = f"/api/v1/workflows/{workflow['id']}"
    query = {"version_id": version, "machine_id": machine_id}
    form = client.get(f"{base}/inputs", params=query).raise_for_status().json()
    [rule] = form["promptReferences"]
    prompt = field_id("3", "prompt")
    [group] = form["referenceGroups"]
    assert (rule["promptFieldId"], rule["fieldIds"]) == (prompt, group["fieldIds"])
    first, second = rule["fieldIds"][:2]
    red, blue = [asset(client, image_bytes(color)) for color in ("red", "blue")]
    body = task_body(client, workflow, machine_id) | {
        "inputValues": {first: {"assetId": blue}, second: {"assetId": red}, prompt: "@[红] @[蓝]"},
        "promptReferences": {prompt: {"红": second, "蓝": first}},
    }
    task = client.post("/api/v1/tasks", json=body).raise_for_status().json()
    assert _frozen_graph(client, task)["3"]["inputs"]["prompt"] == "<image2> <image1>"

    for patterns in ({first: "Photo {n}"}, {}):
        client.put(
            f"{base}/versions/{version}/parameter-layout",
            json={
                "machineId": machine_id,
                "parameterLayout": [
                    {"fieldId": prompt, "section": "default", "promptReferencePatterns": patterns}
                ],
            },
        ).raise_for_status()
        updated = client.get(f"{base}/inputs", params=query).raise_for_status().json()
        assert [r["prefix"] for r in updated.get("promptReferences", [])] == (
            ["Photo "] if patterns else []
        )


def fixed_reference_workflow(client):
    catalog = make_catalog(
        {
            "LoadImage": _inventory()["LoadImage"],
            "FrameEditor": {
                "input": {
                    "required": {
                        "prompt": ["STRING", {"multiline": True}],
                        "start_image": ["IMAGE", {}],
                        "end_image": ["IMAGE", {}],
                    }
                }
            },
            "SaveImage": {"output_node": True},
        }
    )
    graph = {
        "1": _node("LoadImage", image="first.png") | {"_meta": {"title": "载入首帧"}},
        "2": _node("LoadImage", image="last.png") | {"_meta": {"title": "载入尾帧"}},
        "3": _node("FrameEditor", prompt="", start_image=["1", 0], end_image=["2", 0]),
        "4": _node("SaveImage", images=["3", 0]),
    }
    workflow = (
        client.post("/api/v1/workflows", json={"name": "固定帧素材", "graph": graph})
        .raise_for_status()
        .json()
    )
    return workflow, graph, catalog


def test_picker_uses_fixed_field_roles_in_workflow_and_tv(authenticated):
    client = authenticated
    workflow, graph, catalog = fixed_reference_workflow(client)
    machine = client.post("/api/v1/machines", json={"name": "固定素材工作机"}).json()
    sync_machine(client, machine, catalog)
    machine_id = machine["machine"]["id"]
    base = f"/api/v1/workflows/{workflow['id']}"
    version = workflow["versionId"]
    query = {"version_id": version, "machine_id": machine_id}
    before = client.get(f"{base}/inputs", params=query).raise_for_status().json()
    assert "referenceGroups" not in before and "promptReferences" not in before
    first, last, prompt = field_id("1", "image"), field_id("2", "image"), field_id("3", "prompt")
    patterns = {first: "the first frame", last: "the last frame"}
    endpoint = f"{base}/versions/{version}/parameter-layout"

    def set_patterns(target, rules):
        return client.put(
            endpoint,
            json={
                "machineId": machine_id,
                "parameterLayout": [
                    {"fieldId": target, "section": "default", "promptReferencePatterns": rules}
                ],
            },
        )

    for invalid in ({first: "<Image {n}>"}, {prompt: "subject"}, {first: "　 "}):
        assert set_patterns(prompt, invalid).status_code == 422
    assert set_patterns(first, patterns).status_code == 422
    set_patterns(prompt, patterns).raise_for_status()
    form = client.get(f"{base}/inputs", params=query).raise_for_status().json()
    assert form["schemaHash"] != before["schemaHash"]
    assert form["parameterLayout"][0]["promptReferencePatterns"] == patterns
    assert {
        (rule["promptFieldId"], tuple(rule["fieldIds"])): rule["literal"]
        for rule in form["promptReferences"]
    } == {(prompt, (id_,)): wording for id_, wording in patterns.items()}

    red, blue = [asset(client, image_bytes(color)) for color in ("red", "blue")]
    text = "Move from @[红色] to @[蓝色]."
    task = (
        client.post(
            "/api/v1/tasks",
            json=task_body(client, workflow, machine_id)
            | {
                "inputValues": {
                    first: {"assetId": red},
                    last: {"assetId": blue},
                    prompt: text,
                },
                "promptReferences": {prompt: {"红色": first, "蓝色": last}},
            },
        )
        .raise_for_status()
        .json()
    )

    red_node, blue_node = [node("image", assetId=id_) for id_ in (red, blue)]
    target = node("image")
    red_wire, blue_wire = edge(red_node, target), edge(blue_node, target)
    target["workflow"] = choice(
        workflow,
        values={prompt: text},
        bindings={first: red_wire["id"], last: blue_wire["id"]},
        promptReferences={prompt: {"红色": red_wire["id"], "蓝色": blue_wire["id"]}},
    )
    canvas = client.post("/api/v1/tvs", json={"name": "固定帧素材"}).raise_for_status().json()
    saved = save_canvas(client, canvas, [red_node, blue_node, target], [blue_wire, red_wire])
    run = (
        client.post(
            f"/api/v1/tvs/{canvas['id']}/nodes/{target['id']}/generate",
            json={
                "machineId": machine_id,
                "revision": saved.raise_for_status().json()["revision"],
                "inputSchemaHash": form["schemaHash"],
                "requestKey": str(uuid4()),
            },
        )
        .raise_for_status()
        .json()
    )
    expected = {
        "1": graph["1"] | {"inputs": {"image": ASSET_PLACEHOLDER_PREFIX + red}},
        "2": graph["2"] | {"inputs": {"image": ASSET_PLACEHOLDER_PREFIX + blue}},
        "3": _node(
            "FrameEditor",
            prompt="Move from the first frame to the last frame.",
            start_image=["1", 0],
            end_image=["2", 0],
        ),
        "4": graph["4"],
    }
    assert _frozen_graph(client, task) == _frozen_graph(client, run) == expected
    assert client.get(f"{base}/graph/file", params=query).raise_for_status().json() == graph


def test_author_configures_native_references_per_prompt(authenticated):
    client = authenticated
    machine = client.post("/api/v1/machines", json={"name": "原生引用工作机"}).json()
    inventory = _inventory() | {
        "CustomCollector": {
            "input": {
                "required": {
                    "refs": _autogrow("IMAGE", names=["a", "b"]),
                    "prompt": ["STRING", {"multiline": True}],
                    "description": ["STRING", {}],
                }
            }
        }
    }
    sync_machine(client, machine, make_catalog(inventory))
    machine_id = machine["machine"]["id"]
    graph = {
        "1": _node("LoadImage", image="reference.png"),
        "2": _node("CustomCollector", prompt="", description="", **{"refs.a": ["1", 0]}),
        "3": _node("SaveImage", images=["2", 0]),
    }
    workflow = (
        client.post("/api/v1/workflows", json={"name": "作者引用格式", "graph": graph})
        .raise_for_status()
        .json()
    )
    base = f"/api/v1/workflows/{workflow['id']}"
    version = workflow["versionId"]
    query = {"version_id": version, "machine_id": machine_id}
    before = client.get(f"{base}/inputs", params=query).raise_for_status().json()
    assert "promptReferences" not in before
    [group] = before["referenceGroups"]
    first, second = group["fieldIds"]
    prompt, description = field_id("2", "prompt"), field_id("2", "description")
    endpoint = f"{base}/versions/{version}/parameter-layout"
    row = {"fieldId": prompt, "section": "default"}
    for invalid in ({second: "<Image {n}>"}, {first: "<Image>"}):
        response = client.put(
            endpoint,
            json={
                "machineId": machine_id,
                "parameterLayout": [row | {"promptReferencePatterns": invalid}],
            },
        )
        assert response.status_code == 422
    client.put(
        endpoint,
        json={
            "machineId": machine_id,
            "parameterLayout": [
                row | {"promptReferencePatterns": {first: "<Image {n}>"}},
                {
                    "fieldId": description,
                    "section": "default",
                    "promptReferencePatterns": {first: "#{n0}"},
                },
            ],
        },
    ).raise_for_status()
    after = client.get(f"{base}/inputs", params=query).raise_for_status().json()
    assert after["schemaHash"] != before["schemaHash"]
    assert {r["promptFieldId"]: r["prefix"] for r in after["promptReferences"]} == {
        prompt: "<Image ",
        description: "#",
    }
    assert (
        next(rule for rule in after["promptReferences"] if rule["promptFieldId"] == description)[
            "startIndex"
        ]
        == 0
    )
    images = [asset(client, image_bytes(color)) for color in ("blue", "red")]
    body = task_body(client, workflow, machine_id)
    task = (
        client.post(
            "/api/v1/tasks",
            json=body
            | {
                "inputValues": {
                    first: {"assetId": images[0]},
                    second: {"assetId": images[1]},
                    prompt: "人物 @[红色]",
                    description: "背景 @[蓝色]",
                },
                "promptReferences": {prompt: {"红色": second}, description: {"蓝色": first}},
            },
        )
        .raise_for_status()
        .json()
    )
    compiled = _frozen_graph(client, task)["2"]["inputs"]
    assert compiled["prompt"] == "人物 <Image 2>" and compiled["description"] == "背景 #0"

    blue, red = [node("image", assetId=id_) for id_ in images]
    target = node("image")
    blue_wire, red_wire = edge(blue, target), edge(red, target)
    target["workflow"] = choice(
        workflow,
        values={prompt: "人物 @[红色]", description: "背景 @[蓝色]"},
        bindings={first: red_wire["id"], second: blue_wire["id"]},
        promptReferences={prompt: {"红色": red_wire["id"]}, description: {"蓝色": blue_wire["id"]}},
    )
    canvas = client.post("/api/v1/tvs", json={"name": "自定义引用画布"}).raise_for_status().json()
    saved = (
        save_canvas(client, canvas, [blue, red, target], [blue_wire, red_wire])
        .raise_for_status()
        .json()
    )
    run = (
        client.post(
            f"/api/v1/tvs/{canvas['id']}/nodes/{target['id']}/generate",
            json={
                "machineId": machine_id,
                "revision": saved["revision"],
                "inputSchemaHash": after["schemaHash"],
                "requestKey": str(uuid4()),
            },
        )
        .raise_for_status()
        .json()
    )
    compiled = _frozen_graph(client, run)["2"]["inputs"]
    assert compiled["prompt"] == "人物 <Image 1>" and compiled["description"] == "背景 #1"


@pytest.mark.parametrize(
    ("small_mp4", "audible"), [(False, False), (True, True)], indirect=["small_mp4"]
)
def test_h3_counts_only_video_soundtracks_and_excludes_timed_guides(
    authenticated, small_mp4, sample_audio, audible
):
    client = authenticated
    machine = client.post("/api/v1/machines", json={"name": "H3 工作机"}).json()
    inventory = _inventory() | {
        "LoadAudio": {"input": {"required": {"audio": [[], {"audio_upload": True}]}}},
        "LoadVideo": {"input": {"required": {"file": [[], {"video_upload": True}]}}},
        "GetVideoComponents": {},
        "MiniMaxH3ReferenceToVideo": {
            "input": {
                "required": {"prompt": ["STRING", {"multiline": True}]},
                "optional": {
                    "ref_images": _autogrow("IMAGE", prefix="ref_image_", max=2),
                    "ref_videos": _autogrow("IMAGE", prefix="ref_video_", max=2),
                    "ref_video_audios": _autogrow("AUDIO", prefix="ref_video_audio_", max=2),
                    "ref_audios": _autogrow("AUDIO", prefix="ref_audio_", max=2),
                },
            }
        },
        "MiniMaxH3AddGuide": {},
    }
    sync_machine(client, machine, make_catalog(inventory))
    machine_id = machine["machine"]["id"]
    graph = {
        "1": _node("LoadImage", image="picture.png"),
        "2": _node("LoadVideo", file="clip.mp4"),
        "3": _node("GetVideoComponents", video=["2", 0]),
        "4": _node("LoadAudio", audio="voice.wav"),
        "5": _node(
            "MiniMaxH3ReferenceToVideo",
            prompt="",
            **{
                "ref_images.ref_image_0": ["1", 0],
                "ref_videos.ref_video_0": ["3", 0],
                "ref_video_audios.ref_video_audio_0": ["3", 1],
                "ref_audios.ref_audio_0": ["4", 0],
            },
        ),
        "6": _node("LoadImage", image="guide.png"),
        "7": _node("MiniMaxH3AddGuide", image=["6", 0], positive=["5", 0], frame_idx=24),
        "8": _node("SaveImage", images=["7", 0]),
    }
    workflow = (
        client.post("/api/v1/workflows", json={"name": "H3 原生引用", "graph": graph})
        .raise_for_status()
        .json()
    )
    form = (
        client.get(
            f"/api/v1/workflows/{workflow['id']}/inputs",
            params={"version_id": workflow["versionId"], "machine_id": machine_id},
        )
        .raise_for_status()
        .json()
    )
    rules = {rule["prefix"]: rule for rule in form["promptReferences"]}
    picture, clip, voice = (
        rules[prefix]["fieldIds"][0] for prefix in ("<Picture ", "<Video ", "<Audio ")
    )
    assert rules["<Audio "]["audioTrackFieldIds"] == rules["<Video "]["fieldIds"]
    guide = field_id("6", "image")
    assert guide not in rules["<Picture "]["fieldIds"]
    clip_id = asset(client, small_mp4, "clip.mp4")
    with Session(client.app.state.engine) as db:
        record = db.get(Asset, clip_id)
        assert record is not None and record.media.has_audio is audible
    read = client.get(f"/api/v1/assets/{clip_id}").raise_for_status().json()
    assert read["media"]["hasAudio"] is audible
    prompt = field_id("5", "prompt")
    selected = {
        picture: asset(client, image_bytes("blue")),
        clip: clip_id,
        voice: asset(client, sample_audio("wav"), "voice.wav"),
        guide: asset(client, image_bytes("red")),
    }
    body = task_body(client, workflow, machine_id)
    task = (
        client.post(
            "/api/v1/tasks",
            json=body
            | {
                "inputValues": {prompt: "@[画面] @[视频] @[旁白]"}
                | {id_: {"assetId": asset_id} for id_, asset_id in selected.items()},
                "promptReferences": {prompt: {"画面": picture, "视频": clip, "旁白": voice}},
            },
        )
        .raise_for_status()
        .json()
    )
    frozen = _frozen_graph(client, task)
    assert frozen["5"]["inputs"]["prompt"] == f"<Picture 1> <Video 1> <Audio {2 if audible else 1}>"
    assert frozen["7"]["inputs"] == graph["7"]["inputs"]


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


def test_native_reference_limit_applies_to_the_version_and_submission(authenticated):
    client = authenticated
    machine = client.post("/api/v1/machines", json={"name": "素材数量验收"}).json()
    sync_machine(client, machine, make_catalog(_inventory()))
    machine_id = machine["machine"]["id"]
    graph = {
        "1": _node("LoadImage", image="reference.png"),
        "2": _node("CustomCollector", **{"refs.a": ["1", 0]})
        | {"_meta": {"comfyshop_reference_limits": {"refs": 2}}},
        "3": _node("SaveImage", images=["2", 0]),
    }
    workflow = (
        client.post("/api/v1/workflows", json={"name": "限制参考素材数量", "graph": graph})
        .raise_for_status()
        .json()
    )
    url = f"/api/v1/workflows/{workflow['id']}/inputs"
    params = {"machine_id": machine_id}
    [limited] = client.get(url, params=params).raise_for_status().json()["referenceGroups"]
    assert len(limited["fieldIds"]) == 2
    body = task_body(client, workflow, machine_id)
    del graph["2"]["_meta"]
    full = (
        client.post("/api/v1/workflows", json={"name": "沿用节点容量", "graph": graph})
        .raise_for_status()
        .json()
    )
    full_url = f"/api/v1/workflows/{full['id']}/inputs"
    [group] = client.get(full_url, params=params).raise_for_status().json()["referenceGroups"]
    assert len(group["fieldIds"]) == 4
    inputs = {key: {"assetId": str(uuid4())} for key in group["fieldIds"][:3]}
    assert client.post("/api/v1/tasks", json=body | {"inputValues": inputs}).status_code == 422


@pytest.mark.parametrize("variant", ["shared", "declared"])
def test_shared_image_and_internal_batches(authenticated, variant):
    client = authenticated
    machine = client.post("/api/v1/machines", json={"name": "分支工作机"}).raise_for_status().json()
    sync_machine(client, machine, make_catalog(_inventory()))
    machine_id = machine["machine"]["id"]
    graph = {
        "1": _node("LoadImage", image="subject.png"),
        "2": _node("CustomCollector", **{"refs.a": ["1", 0]}),
        "3": _node("CustomCollector", **{"refs.a": ["1", 0]}),
        "4": _node("CustomResize", image=["2", 0], size=["3", 0]),
        "5": _node("CustomBatch", **{"files.part0": ["4", 0], "files.part1": ["3", 0]}),
        "6": _node("CustomCollector", **{"refs.a": ["5", 0]}),
        "7": _node("SaveImage", images=["6", 0]),
    }
    if variant == "declared":
        graph["2"]["_meta"] = {"comfyshop_reference_limits": {"refs": 2}}
    workflow = (
        client.post("/api/v1/workflows", json={"name": "多分支合成", "graph": graph})
        .raise_for_status()
        .json()
    )
    form = (
        client.get(f"/api/v1/workflows/{workflow['id']}/inputs", params={"machine_id": machine_id})
        .raise_for_status()
        .json()
    )
    assert not form.get("referenceWarnings") and not form["issues"]
    if variant == "shared":
        assert "referenceGroups" not in form
        [field] = form["fields"]
        assert field["nodeId"] == "1" and not field["optional"]
        slots = [field["id"]]
    else:
        [group] = form["referenceGroups"]
        assert len(group["fieldIds"]) == 2
        slots = group["fieldIds"][:2]
    media = asset(client, image_bytes("blue"))
    body = task_body(client, workflow, machine_id)
    body["inputValues"] = {key: {"assetId": media} for key in slots}
    task = client.post("/api/v1/tasks", json=body).raise_for_status().json()
    frozen = _frozen_graph(client, task)
    assert frozen["2"]["inputs"] == frozen["3"]["inputs"]
    assert len(frozen["2"]["inputs"]) == len(slots)
    assert all(frozen[key] == graph[key] for key in ("4", "5", "6", "7"))


@pytest.mark.parametrize("second_source", ["1", "2"], ids=["same-upload", "distinct-uploads"])
def test_ambiguous_native_reference_keeps_its_original_inputs(authenticated, second_source):
    client = authenticated
    machine = client.post("/api/v1/machines", json={"name": "接线验收"}).json()
    sync_machine(client, machine, make_catalog(_inventory()))
    graph = {
        "1": _node("LoadImage", image="first.png"),
        "2": _node("LoadImage", image="second.png"),
        "3": _node("CustomResize", image=["1", 0], reference=[second_source, 0]),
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
    assert len(form["fields"]) == len({"1", second_source})
    if second_source == "1":
        assert "referenceWarnings" not in form
    else:
        assert form["referenceWarnings"] == [
            "Could not expand the reference connections for CustomCollector [4] · refs. "
            "The original connections are still available."
        ]
