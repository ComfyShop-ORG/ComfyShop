import json
from importlib.resources import files
from io import BytesIO
from unittest.mock import patch
from uuid import uuid4
from wave import open as wave_open

import pytest
from fastapi.testclient import TestClient
from official_test_support import AUTH, asset, complete_official_outputs, image_bytes, workflow_body
from test_outputs import completed_group
from test_team_spaces import API, add_member
from test_workspace_sharing import ORIGIN, register_account

from comfyshop_api.schemas import MAX_TV_NODES
from comfyshop_api.services import inputs as workflow_inputs
from comfyshop_api.services.asset_formats import atlas_asset_minimums

TVS = f"{API}/tvs"


def node(kind, **values):
    return {"id": str(uuid4()), "kind": kind, "x": 100, "y": 100, **values}


def edge(source, target):
    return {"id": str(uuid4()), "source": source["id"], "target": target["id"]}


def published(client, key, fields, **kwargs):
    return (
        client.post(
            f"{API}/workflows",
            params={"initialize": "true"},
            headers=AUTH,
            json=workflow_body(key, fields, **kwargs),
        )
        .raise_for_status()
        .json()
    )


def choice(workflow, **settings):
    return {"workflowId": workflow["id"], "versionId": workflow["versionId"], **settings}


def save_canvas(client, tv, nodes, edges=(), *, scope=None, dismissed=()):
    return client.put(
        f"{TVS}/{tv['id']}",
        params=scope,
        json={
            "name": tv["name"],
            "revision": tv["revision"],
            "graph": {
                "nodes": nodes,
                "edges": list(edges),
                "dismissed": list(dismissed),
                "gridStyle": tv["graph"]["gridStyle"],
            },
        },
    )


def start(client, tv, target, workflow, *, scope=None, key=None, schema_hash=None):
    if schema_hash is None:
        options = (scope or {}) | {"version_id": workflow["versionId"]}
        schema_hash = (
            client.get(f"{API}/workflows/{workflow['id']}/service-inputs", params=options)
            .raise_for_status()
            .json()["schemaHash"]
        )
    return client.post(
        f"{TVS}/{tv['id']}/nodes/{target['id']}/generate",
        params=scope,
        json={
            "revision": tv["revision"],
            "inputSchemaHash": schema_hash,
            "requestKey": key or str(uuid4()),
        },
    )


def publish_result(client, execution, artifact, title):
    return (
        client.post(
            f"{API}/works",
            json={
                "id": str(uuid4()),
                "executionId": execution["id"],
                "title": title,
                "artifactIds": [artifact["id"]],
                "coverArtifactId": artifact["id"],
            },
        )
        .raise_for_status()
        .json()
    )


def wav():
    output = BytesIO()
    with wave_open(output, "wb") as stream:
        stream.setnchannels(1)
        stream.setsampwidth(2)
        stream.setframerate(8000)
        stream.writeframes(b"\0\0" * 1600)
    return output.getvalue()


def test_tv_group_color_is_optional_and_requires_a_group(authenticated):
    client = authenticated
    tv = client.post(TVS, json={"name": "分组颜色"}).raise_for_status().json()
    group = node("group", name="分镜素材")
    child = node("text", text="镜头说明", parentId=group["id"])
    saved = save_canvas(client, tv, [group, child]).raise_for_status().json()
    assert saved["graph"]["nodes"][0]["color"] is None

    assert save_canvas(client, saved, [group | {"color": "#ff0000"}, child]).status_code == 422
    assert save_canvas(client, saved, [group, child | {"color": "blue"}]).status_code == 422
    save_canvas(client, saved, [group | {"color": "blue"}, child]).raise_for_status()
    reopened = client.get(f"{TVS}/{tv['id']}").raise_for_status().json()
    assert reopened["graph"]["nodes"][0]["color"] == "blue"


def test_tv_viewport_save_reuses_the_document_revision(authenticated):
    client = authenticated
    tv = client.post(TVS, json={"name": "视口保存"}).raise_for_status().json()
    first, second = node("text", text="开场"), node("text", text="结尾")
    links = [edge(first, second)]
    tv = save_canvas(client, tv, [first, second], links).raise_for_status().json()
    canvas = f"{TVS}/{tv['id']}"
    viewport = {"x": 125, "y": -30, "zoom": 0.5}
    body = {"revision": tv["revision"], "viewport": viewport}

    saved = client.put(f"{canvas}/viewport", json=body).raise_for_status().json()
    assert set(saved) == {"revision", "viewport", "updated"}
    assert saved["revision"] == tv["revision"] + 1
    read = client.get(canvas).raise_for_status().json()
    assert read["graph"] == {**tv["graph"], "viewport": viewport}
    assert read["updated"] == saved["updated"]
    assert save_canvas(client, tv, [first | {"x": 800}, second], links).status_code == 409

    graph = {
        **read["graph"],
        "nodes": [read["graph"]["nodes"][0] | {"x": 800}, read["graph"]["nodes"][1]],
    }
    updated = (
        client.put(
            canvas, json={"name": read["name"], "revision": read["revision"], "graph": graph}
        )
        .raise_for_status()
        .json()
    )
    assert updated["graph"] == graph
    assert (
        client.put(f"{canvas}/viewport", json=body | {"revision": read["revision"]}).status_code
        == 409
    )
    body["revision"] = updated["revision"]
    assert (
        client.put(f"{canvas}/viewport", json=body).raise_for_status().json()["revision"]
        == updated["revision"]
    )


@pytest.mark.parametrize("negative", [None, "", "水印"], ids=["unlinked", "blank", "linked"])
def test_tv_reads_optional_native_negative_prompt(authenticated, negative):
    client = authenticated
    graph = {
        "5": {"class_type": "CLIPTextEncode", "inputs": {"text": ""}},
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": ""}},
        "1": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "preview": ["5", 0]}},
        "4": {"class_type": "KSampler", "inputs": {"positive": ["1", 0], "negative": ["3", 0]}},
        "2": {"class_type": "SaveImage", "inputs": {"images": ["4", 0]}},
    }
    original, _, _ = completed_group(client, graph)
    workflow_path = f"{API}/workflows/{original['workflowId']}"
    workflow = client.get(workflow_path).raise_for_status().json()
    assert not workflow["published"] and workflow["outputKinds"] == ["image"]
    for scope, kind, present in (
        ("mine", "image", True),
        ("mine", "video", False),
        ("public", "image", False),
    ):
        items = (
            client.get(f"{API}/workflows", params={"scope": scope, "output_kind": kind})
            .raise_for_status()
            .json()["items"]
        )
        assert (workflow["id"] in {item["id"] for item in items}) == present
    machine_id = original["machineId"]
    form = (
        client.get(f"{workflow_path}/inputs", params={"machine_id": machine_id})
        .raise_for_status()
        .json()
    )
    fields = {field["nodeId"]: field for field in form["fields"]}
    assert fields["3"]["optional"] and not fields["1"]["optional"]
    assert fields["1"]["positivePrompt"] and not fields["3"].get("positivePrompt")
    client.put(
        f"{workflow_path}/versions/{workflow['versionId']}/parameter-layout",
        json={
            "machineId": machine_id,
            "parameterLayout": [{"fieldId": fields["5"]["id"], "section": "hidden"}],
        },
    ).raise_for_status()
    target = node("image", workflow=choice(workflow))
    prompt = node("text", text="一只小白兔")
    tv = client.post(TVS, json={"name": "文生图"}).raise_for_status().json()
    path = f"{TVS}/{tv['id']}/nodes/{target['id']}/generate"

    def generate(canvas, *, use_machine=machine_id, schema_hash=form["schemaHash"]):
        return client.post(
            path,
            json={
                "revision": canvas["revision"],
                "machineId": use_machine,
                "inputSchemaHash": schema_hash,
                "requestKey": str(uuid4()),
            },
        )

    canvas = save_canvas(client, tv, [target]).raise_for_status().json()
    stored = (
        client.get(f"{TVS}/{tv['id']}")
        .raise_for_status()
        .json()["workflows"][workflow["versionId"]]
    )
    assert stored["versionId"] == workflow["versionId"] and not stored["published"]
    missing = generate(canvas)
    assert missing.status_code == 422
    assert missing.json()["detail"] == "缺少提示词"

    nodes = [prompt, target]
    edges = [edge(prompt, target)]
    manual = "镜头缓慢推近"
    if negative is not None:
        target["workflow"]["values"] = {fields["1"]["id"]: manual}
        linked = node("text", text=negative)
        nodes.append(linked)
        edges.append(edge(linked, target))
    canvas = save_canvas(client, canvas, nodes, edges).raise_for_status().json()
    assert generate(canvas, use_machine=str(uuid4())).status_code == 409
    assert generate(canvas, schema_hash="0" * 64).status_code == 409
    assert (
        client.post(
            path,
            json={
                "revision": canvas["revision"],
                "machineId": machine_id,
                "input_schema_hash": form["schemaHash"],
                "requestKey": str(uuid4()),
            },
        ).status_code
        == 422
    )
    with patch.object(
        workflow_inputs, "_schema_hash", wraps=workflow_inputs._schema_hash
    ) as parsed:
        response = generate(canvas)
        assert parsed.call_count == 1
    assert response.status_code == 201, response.text
    task = response.json()
    assert task["status"] == "queued"
    assert task["inputValues"] == {
        fields["1"]["id"]: f"{prompt['text']}\n{manual}"
        if negative is not None
        else prompt["text"],
        fields["3"]["id"]: negative or "",
        fields["5"]["id"]: "",
    }
    assert {item["id"] for item in client.get(f"{API}/tasks").json()["items"]} == {
        original["id"],
        task["id"],
    }


@pytest.mark.parametrize(
    ("upstream", "manual", "default", "expected"),
    [
        (None, "一只小白兔", "默认提示词", "一只小白兔"),
        ("上游文字", "  ", "", "上游文字"),
        (" 上游文字\n", " 手输补充 ", "默认提示词", "上游文字\n手输补充"),
        ("   ", "手输补充", "", "手输补充"),
        (None, "   ", "默认提示词", "默认提示词"),
        (None, "   ", "", None),
        ("A" * 16, "B" * 16, "", None),
    ],
    ids=[
        "manual",
        "upstream",
        "combined",
        "empty-upstream",
        "default",
        "missing",
        "combined-over-limit",
    ],
)
def test_tv_composes_positive_prompt(official, upstream, manual, default, expected):
    client = official
    workflow = published(
        client,
        "tv-prompt",
        [
            {
                "name": "prompt",
                "kind": "string",
                "label": "提示词",
                "default": default,
                "maxLength": 32,
            },
            {
                "name": "negative_prompt",
                "kind": "string",
                "default": "水印",
                "optional": True,
                "primary": False,
            },
        ],
    )
    target = node(
        "video", workflow=choice(workflow, values={"prompt": manual, "negative_prompt": "模糊"})
    )
    tv = client.post(TVS, json={"name": "视频提示词"}).raise_for_status().json()
    nodes, links = [target], []
    if upstream is not None:
        source = node("text", text=upstream)
        nodes.append(source)
        links.append(edge(source, target))
    canvas = save_canvas(client, tv, nodes, links).raise_for_status().json()

    response = start(client, canvas, target, workflow)
    if expected is None:
        assert response.status_code == 422, response.text
        assert response.json()["detail"] == (
            "节点 inputs 的「prompt」有 33 个字符，最多允许 32 个字符" if upstream else "缺少提示词"
        )
        assert client.get(f"{API}/tasks").raise_for_status().json()["items"] == []
    else:
        task = response.raise_for_status().json()
        assert task["status"] == "queued"
        assert task["inputValues"] == {"prompt": expected, "negative_prompt": "水印"}


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
def test_tv_reads_current_upstream_once_and_reconciles_multiple_output_types(official, small_mp4):
    client = official
    video_flow = published(
        client,
        "tv-frames",
        [
            {"name": "prompt", "kind": "string", "label": "提示词", "default": ""},
            {"name": "last_frame", "kind": "image", "label": "尾帧", "optional": True},
            {"name": "first_frame", "kind": "image", "label": "首帧", "optional": True},
            {"name": "duration", "kind": "integer", "default": 5, "minimum": "1", "maximum": "8"},
        ],
        additional_outputs=["audio"],
        layout=[
            {"fieldId": "first_frame", "section": "default"},
            {"fieldId": "last_frame", "section": "default"},
        ],
        config={
            "media": {
                "image": {"kind": "image", "fields": ["first_frame"], "min_items": 1},
                "end_image": {"kind": "image", "fields": ["last_frame"], "min_items": 1},
            }
        },
    )
    image_flow = published(
        client,
        "tv-batch",
        [{"name": "prompt", "kind": "string", "default": "图像"}],
        operation="image",
    )
    image_workflow_ids = {
        item["id"]
        for item in client.get(
            f"{API}/workflows", params={"scope": "public", "output_kind": "image"}
        )
        .raise_for_status()
        .json()["items"]
    }
    assert image_workflow_ids == {image_flow["id"]}
    for kind in ("video", "audio", "any"):
        items = (
            client.get(f"{API}/workflows", params={"scope": "public", "output_kind": kind})
            .raise_for_status()
            .json()["items"]
        )
        assert {item["id"] for item in items} == (
            {image_flow["id"], video_flow["id"]} if kind == "any" else {video_flow["id"]}
        )
        assert next(item for item in items if item["id"] == video_flow["id"])["outputKinds"] == [
            "video",
            "audio",
        ]

    tv = client.post(TVS, json={"name": "镜头"}).raise_for_status().json()
    url = f"{TVS}/{tv['id']}"
    assert not tv["graph"]["nodes"]
    prompt = node("text", text="从右向左滚动")
    blue = image_bytes("blue")
    orange = image_bytes("orange")
    green = image_bytes("green")
    first = node("image", assetId=asset(client, orange))
    last = node("image", assetId=asset(client, blue))
    target = node("video", workflow=choice(video_flow))
    links = [edge(prompt, target), edge(first, target), edge(last, target)]
    canvas = (
        save_canvas(client, tv, [prompt, first, last, target], links[:-1]).raise_for_status().json()
    )
    missing = start(client, canvas, target, video_flow)
    assert missing.status_code == 422 and missing.json()["detail"] == "缺少尾帧"
    assert client.get(f"{API}/tasks").json()["items"] == []
    assert save_canvas(client, tv, []).status_code == 409

    updated = dict(last, assetId=asset(client, green))
    configured = dict(
        target,
        workflow=choice(
            video_flow,
            bindings={
                "first_frame": links[2]["id"],
                "last_frame": links[1]["id"],
            },
            values={"duration": 2},
        ),
    )
    canvas = (
        save_canvas(client, canvas, [prompt, first, updated, configured], links)
        .raise_for_status()
        .json()
    )
    reopened = client.get(url).raise_for_status().json()
    assert reopened["graph"] == canvas["graph"]
    schema_hash = (
        client.get(f"{API}/workflows/{video_flow['id']}/service-inputs")
        .raise_for_status()
        .json()["schemaHash"]
    )
    assert start(client, reopened, target, video_flow, schema_hash="0" * 64).status_code == 409
    invalid = {**configured, "workflow": {**configured["workflow"], "values": {"duration": 9}}}
    invalid_canvas = save_canvas(client, reopened, [prompt, first, updated, invalid], links)
    assert (
        start(
            client,
            invalid_canvas.raise_for_status().json(),
            target,
            video_flow,
            schema_hash=schema_hash,
        ).status_code
        == 422
    )
    reopened = (
        save_canvas(client, invalid_canvas.json(), [prompt, first, updated, configured], links)
        .raise_for_status()
        .json()
    )
    assert client.get(f"{API}/tasks").json()["items"] == []
    request_key = str(uuid4())
    with patch.object(
        workflow_inputs, "_schema_hash", wraps=workflow_inputs._schema_hash
    ) as parsed:
        submitted = start(
            client, reopened, target, video_flow, key=request_key, schema_hash=schema_hash
        )
        assert submitted.status_code == 201, submitted.text
        task = submitted.json()
        replay = start(
            client, reopened, target, video_flow, key=request_key, schema_hash=schema_hash
        )
        assert replay.status_code == 200 and replay.json()["id"] == task["id"]
        assert parsed.call_count == 1
    assert task["inputValues"] == {
        "prompt": prompt["text"],
        "first_frame": {"assetId": updated["assetId"]},
        "last_frame": {"assetId": first["assetId"]},
        "duration": 2,
    }
    assert start(client, reopened, target, video_flow).status_code == 409
    assert len(client.get(f"{API}/tasks").json()["items"]) == 1
    assert client.get(url).json()["tasks"][target["id"]]["status"] == "queued"

    _, (video, sound) = complete_official_outputs(
        client,
        task,
        [("clip.mp4", small_mp4), ("sound.wav", wav())],
        references={updated["assetId"]: green, first["assetId"]: orange},
    )
    finished = client.get(url).raise_for_status().json()
    assert finished["tasks"][target["id"]]["status"] == "succeeded"
    assert [item["id"] for item in finished["outputs"][target["id"]]] == [video["id"]]
    (sidecar,) = finished["generated"]
    assert [item["id"] for item in finished["outputs"][sidecar]] == [sound["id"]]
    assert [item["kind"] for item in finished["graph"]["nodes"] if item["id"] == sidecar] == [
        "audio"
    ]
    assert client.get(url).json()["generated"] == [sidecar]

    images = node("image", workflow=choice(image_flow))
    canvas = (
        save_canvas(
            client,
            finished,
            [prompt, first, updated, configured, images],
            links,
            dismissed=[sidecar],
        )
        .raise_for_status()
        .json()
    )
    assert canvas["generated"] == []
    batch = start(client, canvas, images, image_flow).raise_for_status().json()
    _, (one, two) = complete_official_outputs(
        client, batch, [("one.png", orange), ("two.png", blue)]
    )
    ready = client.get(url).raise_for_status().json()
    assert [item["id"] for item in ready["outputs"][images["id"]]] == [one["id"], two["id"]]
    next_batch = start(client, ready, images, image_flow).raise_for_status().json()
    _, (three,) = complete_official_outputs(client, next_batch, [("three.png", green)])
    ready = client.get(url).raise_for_status().json()
    assert [item["id"] for item in ready["outputs"][images["id"]]] == [
        three["id"],
        one["id"],
        two["id"],
    ]

    # 将先前选中的输出作为原始输入，然后删除排队中的目标。
    outputs_link = edge(images, target)
    reflinks = [links[0], outputs_link, links[1]]
    configured["workflow"] = choice(video_flow)
    selected = dict(images, activeOutput=two["id"])
    canvas = (
        save_canvas(
            client, ready, [prompt, first, selected, configured], reflinks, dismissed=[sidecar]
        )
        .raise_for_status()
        .json()
    )
    queued = start(client, canvas, target, video_flow).raise_for_status().json()
    frozen_asset = queued["inputValues"]["first_frame"]["assetId"]
    assert client.get(f"{API}/assets/{frozen_asset}/file").raise_for_status().content == blue
    save_canvas(client, canvas, [prompt, first, selected], dismissed=[sidecar]).raise_for_status()
    assert client.get(f"{API}/tasks/{queued['id']}").json()["status"] == "cancelled"
    assert target["id"] not in client.get(url).json()["tasks"]


def test_full_tv_keeps_extra_outputs_accessible_and_can_still_save(official):
    client = official
    workflow = published(
        client,
        "tv-full",
        [{"name": "prompt", "kind": "string", "default": "图像"}],
        operation="image",
        additional_outputs=["audio"],
    )
    tv = client.post(TVS, json={"name": "满画布"}).raise_for_status().json()
    url = f"{TVS}/{tv['id']}"
    target = node("image", workflow=choice(workflow))
    notes = [node("text") for _ in range(MAX_TV_NODES - 1)]
    canvas = save_canvas(client, tv, [target, *notes]).raise_for_status().json()
    task = start(client, canvas, target, workflow).raise_for_status().json()
    execution, (image, first_audio, second_audio) = complete_official_outputs(
        client,
        task,
        [("picture.png", image_bytes("orange")), ("first.wav", wav()), ("second.wav", wav())],
    )

    full = client.get(url).raise_for_status().json()
    assert full["graph"]["nodes"] == canvas["graph"]["nodes"]
    assert full["generated"] == []
    assert [item["id"] for item in full["outputs"][target["id"]]] == [image["id"]]
    renamed = (
        client.put(
            url, json={"name": "改名后", "graph": full["graph"], "revision": full["revision"]}
        )
        .raise_for_status()
        .json()
    )
    assert renamed["name"] == "改名后"
    results = client.get(f"{API}/executions", params={"tv_id": tv["id"]}).raise_for_status()
    assert [item["id"] for item in results.json()["items"]] == [execution["id"]]
    artifacts = client.get(f"{API}/artifacts", params={"execution_id": execution["id"]})
    assert [item["id"] for item in artifacts.raise_for_status().json()["items"]] == [
        image["id"],
        first_audio["id"],
        second_audio["id"],
    ]

    freed = save_canvas(client, renamed, [target, *notes[:-1]]).raise_for_status().json()
    (audio_node,) = freed["generated"]
    assert len(freed["graph"]["nodes"]) == MAX_TV_NODES
    assert [item["id"] for item in freed["outputs"][audio_node]] == [
        first_audio["id"],
        second_audio["id"],
    ]
    saved = save_canvas(client, freed, freed["graph"]["nodes"]).raise_for_status().json()
    assert saved["generated"] == [audio_node]


def test_tv_large_dimensions_are_valid_for_groups_only(authenticated):
    client = authenticated
    tv = client.post(TVS, json={"name": "大分组"}).raise_for_status().json()
    group = node("group", width=6200, height=6400)
    assert save_canvas(client, tv, [group]).status_code == 200
    saved = client.get(f"{TVS}/{tv['id']}").raise_for_status().json()
    assert save_canvas(client, saved, [group, node("image", width=6200)]).status_code == 422


def test_tv_overview_lists_current_references_and_history(official):
    client = official
    workflow = published(
        client,
        "tv-overview",
        [{"name": "prompt", "kind": "string", "default": "橙色海报"}],
        operation="image",
    )
    tv, other = [
        client.post(TVS, json={"name": name}).raise_for_status().json()
        for name in ("海报 TV", "其他 TV")
    ]
    orange = asset(client, image_bytes("orange"), "orange.png")
    green = asset(client, image_bytes("green"), "green.png")
    elsewhere = asset(client, image_bytes("blue"), "other.png")
    references = [node("image", assetId=id_) for id_ in (orange, orange, green)]
    target = node("image", workflow=choice(workflow))
    canvas = save_canvas(client, tv, [*references, target]).raise_for_status().json()
    other = (
        save_canvas(client, other, [node("image", assetId=elsewhere), target])
        .raise_for_status()
        .json()
    )

    def complete(canvas, color):
        task = start(client, canvas, target, workflow).raise_for_status().json()
        execution, (artifact,) = complete_official_outputs(
            client, task, [(f"{color}.png", image_bytes(color))]
        )
        work = publish_result(client, execution, artifact, color)
        return task["id"], execution["id"], work["id"]

    first = complete(canvas, "gold")
    second = complete(canvas, "black")
    unrelated = complete(other, "purple")
    overview = client.get(f"{TVS}/{tv['id']}").raise_for_status().json()
    detail = client.get(f"{API}/workflows/{workflow['id']}").raise_for_status().json()
    assert detail["media"] is not None
    assert overview["workflows"][workflow["versionId"]]["media"] == detail["media"]
    filters = {"tv_id": tv["id"]}
    for collection, expected in [
        ("assets", {orange, green}),
        ("tasks", {first[0], second[0]}),
        ("executions", {first[1], second[1]}),
        ("works", {first[2], second[2]}),
    ]:
        url = f"{API}/{collection}"
        params = {**filters, "limit": 1}
        if collection == "works":
            params["scope"] = "mine"
        page = client.get(url, params=params).raise_for_status().json()
        assert page["nextCursor"]
        following = (
            client.get(url, params={**params, "cursor": page["nextCursor"]})
            .raise_for_status()
            .json()
        )
        assert {item["id"] for item in page["items"] + following["items"]} == expected
        assert following.get("nextCursor") is None

    assert client.get(f"{API}/tasks/activity", params=filters).json()["completedExecutions"] == 2
    assert client.get(f"{API}/tasks/{first[0]}", params=filters).status_code == 200
    assert client.get(f"{API}/executions/{first[1]}", params=filters).status_code == 200
    assert client.get(f"{API}/tasks/{unrelated[0]}", params=filters).status_code == 404
    assert client.get(f"{API}/executions/{unrelated[1]}", params=filters).status_code == 404
    save_canvas(client, canvas, []).raise_for_status()
    assert client.get(f"{API}/assets", params=filters).raise_for_status().json()["items"] == []
    assert len(client.get(f"{API}/tasks", params=filters).raise_for_status().json()["items"]) == 2
    assert client.get(f"{API}/projects").raise_for_status().json()["items"] == []


def test_shared_tv_asset_requires_a_visible_canvas_and_grant(authenticated):
    owner = authenticated
    owner_id = owner.get(f"{API}/auth/session").raise_for_status().json()["user"]["id"]
    viewer = TestClient(owner.app, headers={"Origin": ORIGIN})
    viewer_id = register_account(viewer, "tv-share-viewer")
    scope = {"workspace_owner": owner_id}
    tv = owner.post(TVS, json={"name": "共享画布"}).raise_for_status().json()
    path = f"{TVS}/{tv['id']}"
    reference = asset(owner, image_bytes("orange"), "共享画布参考图.png")
    media = f"{API}/assets/{reference}/file"
    original = node("image", assetId=reference)
    canvas = save_canvas(owner, tv, [original]).raise_for_status().json()

    assert viewer.get(path, params=scope).status_code == 404
    assert viewer.get(media).status_code == 404
    owner.put(f"{API}/workspace/shares/by-name/tv-share-viewer").raise_for_status()
    assert viewer.get(path, params=scope).raise_for_status().json() == canvas
    assert viewer.get(path).status_code == 404
    assert save_canvas(viewer, canvas, [], scope=scope).status_code == 404
    assert viewer.delete(path, params=scope).status_code == 404
    listed = viewer.get(TVS, params=scope).raise_for_status().json()["items"]
    assert [item["id"] for item in listed] == [tv["id"]]
    refs = viewer.get(f"{API}/assets", params=scope | {"tv_id": tv["id"]})
    assert [item["id"] for item in refs.raise_for_status().json()["items"]] == [reference]
    viewer.get(media).raise_for_status()

    owner.delete(path).raise_for_status()
    assert viewer.get(media).status_code == 404
    owner.post(path + "/restore").raise_for_status()
    viewer.get(media).raise_for_status()
    owner.delete(f"{API}/workspace/shares/{viewer_id}").raise_for_status()
    assert viewer.get(path, params=scope).status_code == 404
    assert viewer.get(media).status_code == 404


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
def test_tv_archive_delete_and_restore_preserve_team_content(official):
    workflow = published(
        official,
        "tv-lifecycle",
        [{"name": "prompt", "kind": "string", "default": "画面"}],
        operation="image",
    )
    editor = TestClient(official.app, headers={"Origin": ORIGIN})
    editor_id = register_account(editor, "tv-lifecycle-editor")
    team = official.post(f"{API}/teams", json={"name": "画布管理"}).raise_for_status().json()
    scope = {"workspace_team": team["id"]}
    add_member(
        official, f"{API}/teams/{team['id']}", "tv-lifecycle-editor", "editor"
    ).raise_for_status()
    tv = (
        editor.post(TVS, params=scope, json={"name": "场景", "description": "第一幕"})
        .raise_for_status()
        .json()
    )
    path = f"{TVS}/{tv['id']}"
    original = node("image", workflow=choice(workflow))
    saved = save_canvas(editor, tv, [original], scope=scope).raise_for_status().json()
    assert saved["description"] == "第一幕"  # 旧版画布写入省略简介时保留已有简介。
    task = start(editor, saved, original, workflow, scope=scope).raise_for_status().json()
    assert task["status"] == "queued" and task["owner"] == editor_id
    assert editor.put(path + "/archive", params=scope, json={"archived": True}).status_code == 403
    assert editor.delete(path, params=scope).status_code == 403

    archived = (
        official.put(path + "/archive", params=scope, json={"archived": True})
        .raise_for_status()
        .json()
    )
    assert archived["archivedAt"] is not None
    assert not editor.get(TVS, params=scope).raise_for_status().json()["items"]
    filters = {**scope, "archived": True, "search": "场景"}
    assert [
        item["id"] for item in editor.get(TVS, params=filters).raise_for_status().json()["items"]
    ] == [tv["id"]]
    assert save_canvas(editor, archived, [original], scope=scope).status_code == 409
    assert editor.get(f"{API}/tasks/{task['id']}", params=scope).json()["status"] == "queued"

    for _ in range(2):
        assert official.delete(path, params=scope).status_code == 204
    assert editor.get(path, params=scope).status_code == 404
    assert not editor.get(TVS, params=filters).raise_for_status().json()["items"]
    assert editor.get(f"{API}/tasks/{task['id']}", params=scope).json()["status"] == "queued"
    for _ in range(2):
        assert official.post(path + "/restore", params=scope).raise_for_status().json() == archived
    restored = (
        official.put(path + "/archive", params=scope, json={"archived": False})
        .raise_for_status()
        .json()
    )
    assert restored["archivedAt"] is None and restored["graph"] == saved["graph"]
    assert restored["tasks"][original["id"]]["id"] == task["id"]


def test_team_tv_writes_require_editor_and_reference_the_selected_space(official):
    workflow = published(
        official, "tv-team", [{"name": "reference", "kind": "image"}], operation="image"
    )
    owner = TestClient(official.app, headers={"Origin": ORIGIN})
    editor = TestClient(official.app, headers={"Origin": ORIGIN})
    reader = TestClient(official.app, headers={"Origin": ORIGIN})
    register_account(owner, "tv-owner")
    editor_id = register_account(editor, "tv-editor")
    register_account(reader, "tv-reader")
    team_id, other_id = [
        owner.post(f"{API}/teams", json={"name": label}).raise_for_status().json()["id"]
        for label in ("创作组", "另一个组")
    ]
    path = f"{API}/teams/{team_id}"
    scope = {"workspace_team": team_id}
    add_member(owner, path, "tv-editor", "editor").raise_for_status()
    add_member(owner, path, "tv-reader", "reader").raise_for_status()
    assert reader.post(TVS, params=scope, json={"name": "只读"}).status_code == 403
    tv = owner.post(TVS, params=scope, json={"name": "共创 TV"}).raise_for_status().json()
    url = f"{TVS}/{tv['id']}"
    graph = {"1": {"class_type": "SaveImage", "inputs": {}}}
    team_draft = (
        owner.post(f"{path}/workflows", json={"name": "团队人像", "graph": graph})
        .raise_for_status()
        .json()
    )
    team_node = node("image", workflow=choice(team_draft))
    mine = {"scope": "mine", "output_kind": "any"}
    listings = (
        reader.get(f"{API}/workflows", params=scope | mine).raise_for_status().json()["items"]
    )
    assert [item["versionId"] for item in listings] == [team_draft["versionId"]]
    tv = save_canvas(editor, tv, [team_node], scope=scope).raise_for_status().json()
    assert (
        reader.get(url, params=scope).json()["workflows"][team_draft["versionId"]]["published"]
        is False
    )
    private_canvas = owner.post(TVS, json={"name": "个人 TV"}).raise_for_status().json()
    assert save_canvas(owner, private_canvas, [team_node]).status_code == 404
    private_draft = (
        owner.post(f"{API}/workflows", json={"name": "个人人像", "graph": graph})
        .raise_for_status()
        .json()
    )
    assert (
        save_canvas(
            editor, tv, [node("image", workflow=choice(private_draft))], scope=scope
        ).status_code
        == 404
    )
    assert editor.get(url).status_code == 404
    assert owner.get(url, params={"workspace_team": other_id}).status_code == 404
    assert reader.get(url, params=scope).raise_for_status().json()["name"] == tv["name"]
    original = image_bytes("orange")
    personal = node("image", assetId=asset(owner, original))
    assert save_canvas(editor, tv, [personal], scope=scope).status_code == 404
    shared = (
        owner.put(
            f"{path}/assets/{uuid4()}",
            params={"filename": "team.png", "save_to_library": "false"},
            content=original,
        )
        .raise_for_status()
        .json()
    )
    source = node("image", assetId=shared["id"])
    target = node("image", workflow=choice(workflow))
    link = edge(source, target)
    assert save_canvas(reader, tv, [source, target], [link], scope=scope).status_code == 403
    saved = save_canvas(editor, tv, [source, target], [link], scope=scope).raise_for_status().json()
    assert saved["graph"]["gridStyle"] == "dots"
    appearance = {
        "name": saved["name"],
        "revision": saved["revision"],
        "graph": {**saved["graph"], "gridStyle": "lines"},
    }
    assert reader.put(url, params=scope, json=appearance).status_code == 403
    missing_style = {key: value for key, value in saved["graph"].items() if key != "gridStyle"}
    for graph in (missing_style, {**missing_style, "grid_style": "lines"}):
        assert editor.put(url, params=scope, json={**appearance, "graph": graph}).status_code == 422
    saved = editor.put(url, params=scope, json=appearance).raise_for_status().json()
    saved = (
        save_canvas(editor, saved, [source, target], [link], scope=scope).raise_for_status().json()
    )
    assert reader.get(url, params=scope).raise_for_status().json()["graph"]["gridStyle"] == "lines"
    assert reader.get(shared["media"]["src"]).raise_for_status().content == original
    task = start(editor, saved, target, workflow, scope=scope).raise_for_status().json()
    assert (
        task["owner"] == editor_id and task["inputValues"]["reference"]["assetId"] == shared["id"]
    )
    assert editor.get(f"{API}/tasks").json()["items"] == []
    assert reader.get(url, params=scope).json()["tasks"][target["id"]]["id"] == task["id"]
    filters = {**scope, "tv_id": tv["id"]}
    for collection, expected in [("tasks", task["id"]), ("assets", shared["id"])]:
        listing = f"{API}/{collection}"
        items = reader.get(listing, params=filters).raise_for_status().json()["items"]
        assert [item["id"] for item in items] == [expected]
        assert reader.get(listing, params={"tv_id": tv["id"]}).status_code == 404
        assert owner.get(listing, params={**filters, "workspace_team": other_id}).status_code == 404
    events = (
        owner.get(f"{path}/events", params={"category": "tv"}).raise_for_status().json()["items"]
    )
    assert events[0]["target"] == tv["name"] and events[0]["actorUsername"] == "tv-editor"


def test_tv_media_minimums_preserve_valid_source_order():
    fields = ["first_frame", "last_frame"]
    sources = ["first_url", "last_url"]
    binding = {"fields": fields, "min_items": 2}
    execution = {
        "adapter": "atlas-cloud",
        "config": {
            "media": {
                "frames": {**binding, "ordered_source_fields": sources},
                "invalid_frames": {**binding, "ordered_source_fields": ["first_url", None]},
            }
        },
    }
    [rule] = atlas_asset_minimums(execution)
    assert rule.field_ids == fields
    assert rule.ordered_source_field_ids == sources


def test_official_reference_groups_keep_explicitly_removed_canvas_inputs_empty(official):
    manifest = json.loads(
        files("comfyshop_official_worker")
        .joinpath("workflows/atlas-cloud/minimax/h3-max/reference-to-video/workflow.json")
        .read_bytes()
    )
    workflow = (
        official.post(
            f"{API}/workflows",
            params={"initialize": "true"},
            headers=AUTH,
            json={"name": manifest["name"], "category": "video", "graph": manifest},
        )
        .raise_for_status()
        .json()
    )
    form = (
        official.get(f"{API}/workflows/{workflow['id']}/service-inputs").raise_for_status().json()
    )
    images, videos, audios = [group["fieldIds"] for group in form["referenceGroups"]]
    assert (len(images), len(videos), len(audios)) == (9, 3, 3)
    assert images == [f"image_{index}" for index in range(1, 10)]
    assert form["assetMaximums"] == [
        {"fieldIds": images + videos + audios, "maximum": 12, "sourceFieldIds": []}
    ]
    assert form["assetMinimums"][0]["fieldIds"] == images + videos

    assets = [asset(official, image_bytes(color, (512, 512))) for color in ("red", "green", "blue")]
    sources = [node("image", assetId=id_) for id_ in assets]
    output = node("video")
    wires = [edge(source, output) for source in sources]
    prompt = "The first reference guides the scene and the second guides the subject."
    output["workflow"] = choice(
        workflow,
        bindings=dict(zip(images, [wires[2]["id"], wires[0]["id"], *([None] * 7)], strict=True)),
        values={"prompt": prompt},
    )
    tv = official.post(TVS, json={"name": "Ordered references"}).raise_for_status().json()
    saved = save_canvas(official, tv, [*sources, output], wires).raise_for_status().json()
    reopened = official.get(f"{TVS}/{tv['id']}").raise_for_status().json()
    assert reopened["graph"]["nodes"][-1]["workflow"]["bindings"]["image_3"] is None
    assert len(reopened["graph"]["edges"]) == 3
    canvas_task = start(official, saved, output, workflow).raise_for_status().json()
    inputs = {
        "prompt": prompt,
        "image_1": {"assetId": assets[2]},
        "image_2": {"assetId": assets[0]},
    }
    form_task = (
        official.post(
            f"{API}/tasks",
            json={
                "workflowId": workflow["id"],
                "versionId": workflow["versionId"],
                "inputSchemaHash": form["schemaHash"],
                "inputValues": inputs,
                "executionCount": 1,
                "idempotencyKey": str(uuid4()),
            },
        )
        .raise_for_status()
        .json()
    )
    assert canvas_task["inputValues"] == form_task["inputValues"]
    assert "image_3" not in canvas_task["inputValues"]
