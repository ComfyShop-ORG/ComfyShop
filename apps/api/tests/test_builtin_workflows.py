from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from io import BytesIO
from uuid import uuid4

import pytest
from helpers import sync_machine, task_body
from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session
from test_inputs import picture

from comfyshop_api.db import make_engine
from comfyshop_api.models import SYSTEM_AUTHOR_USERNAME, Asset, Task, Workflow, WorkflowVersion
from comfyshop_api.services import builtin_workflows
from comfyshop_api.services.inputs import field_id


@pytest.mark.parametrize("settings", ["sqlite", "postgresql"], indirect=True)
def test_concurrent_install_and_upgrade_preserve_published_versions(settings, monkeypatch):
    engine = make_engine(settings.database_dsn)

    def install():
        with Session(engine) as db, db.begin():
            builtin_workflows.install_builtin_workflows(db)

    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            jobs = [pool.submit(install) for _ in range(2)]
            for job in jobs:
                job.result()
        initial = builtin_workflows.BUILTINS
        newer = replace(initial[0], revision=initial[0].revision + 1)
        with monkeypatch.context() as patch:
            patch.setattr(builtin_workflows, "BUILTINS", (newer, *initial[1:]))
            install()
            install()
        install()
        with Session(engine) as db:
            tools = {tool.key: tool for tool in builtin_workflows.image_tools(db)}
            mapping = tools["qwen-outpaint"].outpaint
            assert mapping and mapping.left == field_id("canvas", "left") and mapping.max_pixels
            assert mapping.defaults == {
                field_id("canvas", "left"): 128,
                field_id("canvas", "top"): 0,
                field_id("canvas", "right"): 128,
                field_id("canvas", "bottom"): 0,
            }
            assert tools["qwen-inpaint"].outpaint is None
            assert tools["qwen-inpaint"].mask_field_id == field_id("mask", "image")
            assert all(
                tool.prompt_field_id == field_id("instruction", "string_b")
                for tool in tools.values()
            )
            versions = {v.id: v for v in db.scalars(select(WorkflowVersion))}
            assert versions.keys() == {tool.version_id for tool in (*initial, newer)}
            old, current = versions[initial[0].version_id], versions[newer.version_id]
            assert old.workflow_id == current.workflow_id and old.published and current.published
            assert db.get(Workflow, old.workflow_id).published_version_id == current.id
    finally:
        engine.dispose()


@pytest.fixture(params=[False, True], ids=["personal", "team"])
def editor_space(authenticated, request):
    team_id = (
        authenticated.post("/api/v1/teams", json={"name": "修图"}).raise_for_status().json()["id"]
        if request.param
        else None
    )
    scope = {"workspace_team": team_id} if team_id else {}
    prefix = f"/api/v1/teams/{team_id}" if team_id else "/api/v1"
    tools = authenticated.get("/api/v1/image-tools", params=scope).raise_for_status().json()
    assert {item["key"] for item in tools} == {"qwen-inpaint", "qwen-outpaint"}
    return scope, prefix, tools


def test_editor_tools_are_not_collectible_workflows(authenticated, editor_space):
    client = authenticated
    scope, prefix, tools = editor_space
    if scope:
        denied = client.put(
            f"{prefix}/members/by-name/{SYSTEM_AUTHOR_USERNAME}", json={"role": "editor"}
        )
        assert denied.status_code == 404
    assert (
        not client.get("/api/v1/workflows", params=scope | {"category": "image_tool"})
        .raise_for_status()
        .json()["items"]
    )
    project = client.post(
        "/api/v1/projects", params=scope, json={"name": "图像"}
    ).raise_for_status()
    project_url = f"/api/v1/projects/{project.json()['id']}"
    for tool in tools:
        workflow_id = tool["workflowId"]
        assert client.put(f"{prefix}/workflows/{workflow_id}/favorite").status_code == 404
        link = client.put(f"{project_url}/workflows/{workflow_id}", params=scope)
        assert link.status_code == 404
    assert (
        not client.get("/api/v1/workspace", params=scope).raise_for_status().json()["favoriteIds"]
    )


def test_builtin_qwen_accepts_the_source_and_matching_mask_only(authenticated, editor_space):
    client = authenticated
    scope, prefix, tools = editor_space
    team_id = scope.get("workspace_team")
    entry = next(item for item in tools if item["key"] == "qwen-inpaint")
    tool = (
        client.get(f"/api/v1/workflows/{entry['workflowId']}", params=scope)
        .raise_for_status()
        .json()
    )
    assert tool["versionId"] == entry["versionId"]
    assert client.patch(f"/api/v1/workflows/{tool['id']}", json={"name": "改名"}).status_code == 404
    machine = client.post("/api/v1/machines", params=scope, json={"name": "修图工作机"}).json()
    nodes = dict.fromkeys(tool["requirements"], {})
    nodes.update(
        LoadImage={"inputs": {"image": {"kind": "image"}}},
        LoadImageMask={
            "inputs": {
                "image": {"kind": "image"},
                "channel": {"kind": "choice", "choices": ["red"]},
            }
        },
        TextEncodeQwenImage21={
            "referencePorts": {
                "images": {"kind": "image", "slots": ["image_1", "image_2"], "minimum": 0}
            }
        },
        SaveImage={"outputNode": True},
    )
    sync_machine(client, machine, {"nodes": nodes})
    mid = machine["machine"]["id"]
    form = client.get(
        f"/api/v1/workflows/{tool['id']}/inputs", params=scope | {"machine_id": mid}
    ).json()
    assert not form.get("referenceGroups") and not form.get("referenceWarnings")
    [(source, presentation)] = form["parameterPresentation"].items()
    mask = presentation["mask"]["fieldId"]
    assert mask == entry["maskFieldId"]

    def asset(color, size):
        return (
            client.put(
                f"{prefix}/assets/{uuid4()}?filename=input.png", content=picture(color, size=size)
            )
            .raise_for_status()
            .json()["id"]
        )

    photo = BytesIO()
    orientation = Image.Exif()
    orientation[274] = 6
    Image.new("RGB", (39, 65), "blue").save(photo, "JPEG", exif=orientation)
    original = (
        client.put(f"{prefix}/assets/{uuid4()}?filename=portrait.jpg", content=photo.getvalue())
        .raise_for_status()
        .json()
    )
    media = original["media"]
    assert (media["width"], media["height"]) == (65, 39)
    assert client.get(media["src"]).content == photo.getvalue()
    body = task_body(client, tool, mid, team_id=team_id)
    body["inputValues"][source] = {"assetId": original["id"]}
    assert client.post("/api/v1/tasks", params=scope, json=body).status_code == 422
    body["inputValues"][mask] = {"assetId": asset("white", (64, 39))}
    assert client.post("/api/v1/tasks", params=scope, json=body).status_code == 422
    body["inputValues"][mask] = {"assetId": asset("white", (39, 65))}
    assert client.post("/api/v1/tasks", params=scope, json=body).status_code == 422
    for color in ("black", "blue"):
        body["inputValues"][mask] = {"assetId": asset(color, (65, 39))}
        rejected = client.post("/api/v1/tasks", params=scope, json=body)
        assert rejected.status_code == 422 and "重绘" in rejected.text
    assert not client.get("/api/v1/tasks", params=scope).json()["items"]
    body["inputValues"][mask] = {"assetId": asset("white", (65, 39))}
    sent = client.post("/api/v1/tasks", params=scope, json=body)
    assert sent.status_code == 201 and sent.json()["status"] == "queued"
    assert client.post("/api/v1/tasks", params=scope, json=body).json()["id"] == sent.json()["id"]
    with Session(client.app.state.engine) as db:
        task = db.scalars(select(Task)).one()
        assert (task.team_id, task.version_id) == (team_id, tool["versionId"])
        graph = task.input_graph
        assert graph["composite"]["inputs"]["mask"] == ["mask", 0]
        assert graph["encode"]["inputs"]["images.image_2"] == ["mask-image", 0]
        paint = graph[graph["sample"]["inputs"]["latent_image"][0]]
        assert paint["class_type"] == "SetLatentNoiseMask"
        assert paint["inputs"]["mask"] == graph["composite"]["inputs"]["mask"]
        source_latent = graph[paint["inputs"]["samples"][0]]
        assert source_latent["class_type"] == "VAEEncode"
        canvas = graph[source_latent["inputs"]["pixels"][0]]
        assert canvas["inputs"]["image"] == graph["composite"]["inputs"]["destination"]
        assert canvas["inputs"]["resolution_steps"] == 32
        assert (
            canvas["inputs"]["megapixels"] * 1024**2 == graph["encode"]["inputs"]["resolution"] ** 2
        )


def test_outpaint_conditions_on_the_padded_canvas_and_blends_its_edges(authenticated):
    tool = next(
        t for t in authenticated.get("/api/v1/image-tools").json() if t["key"] == "qwen-outpaint"
    )
    with Session(authenticated.app.state.engine) as db:
        graph = db.get_one(WorkflowVersion, tool["versionId"]).graph

    assert graph["canvas"]["inputs"]["image"] == ["original", 0]
    assert graph["canvas"]["inputs"]["feathering"] == 32
    assert graph["model-canvas"]["inputs"]["image"] == ["canvas", 0]
    assert graph["encode"]["inputs"]["images.image_1"] == ["model-canvas", 0]
    assert graph["encode"]["inputs"]["resolution"] == 0
    assert graph["sample"]["inputs"]["latent_image"] == ["encode", 2]
    lora = graph[graph["cache"]["inputs"]["model"][0]]
    assert lora["inputs"]["lora_name"] == "qwen-image-2.1-outpaint-v2.safetensors"
    assert graph["composite"]["inputs"]["destination"] == ["canvas", 0]
    assert graph["composite"]["inputs"]["mask"] == ["canvas", 1]


def tool_body(client, key, nodes):
    tool = next(t for t in client.get("/api/v1/image-tools").json() if t["key"] == key)
    machine = client.post("/api/v1/machines", json={"name": "图像工作机"}).json()
    with Session(client.app.state.engine) as db:
        graph = db.get_one(WorkflowVersion, tool["versionId"]).graph
    catalog = {n["class_type"]: {} for n in graph.values()}
    catalog.update(
        LoadImage={"inputs": {"image": {"kind": "image"}}}, SaveImage={"outputNode": True}
    )
    sync_machine(client, machine, {"nodes": catalog | nodes})
    return task_body(client, tool | {"id": tool["workflowId"]}, machine["machine"]["id"])


def image_input(client, size):
    asset = (
        client.put(f"/api/v1/assets/{uuid4()}?filename=input.png", content=picture(size=size))
        .raise_for_status()
        .json()
    )
    return {"assetId": asset["id"]}


@pytest.mark.parametrize(
    ("channel", "empty", "painted"),
    [("blue", "red", "blue"), ("green", "blue", "green"), ("alpha", "white", (0, 0, 0, 64))],
)
def test_inpaint_validates_the_channel_in_the_execution_graph(
    authenticated, channel, empty, painted
):
    client = authenticated
    inputs = {
        "image": {"kind": "image"},
        "channel": {"kind": "choice", "choices": ["red", "green", "blue", "alpha"]},
    }
    body = tool_body(client, "qwen-inpaint", {"LoadImageMask": {"inputs": inputs}})
    values = body["inputValues"]
    values[field_id("original", "image")] = image_input(client, (64, 48))
    values[field_id("mask", "channel")] = channel
    for color, expected in [(empty, 422), (painted, 201)]:
        stream = BytesIO()
        Image.new("RGBA", (64, 48), color).save(stream, "PNG")
        asset = (
            client.put(f"/api/v1/assets/{uuid4()}?filename=mask.png", content=stream.getvalue())
            .raise_for_status()
            .json()
        )
        values[field_id("mask", "image")] = {"assetId": asset["id"]}
        response = client.post("/api/v1/tasks", json=body)
        assert response.status_code == expected
    with Session(client.app.state.engine) as db:
        task = db.scalars(select(Task)).one()
        assert task.input_graph["mask"]["inputs"]["channel"] == channel


@pytest.mark.parametrize("reupload", [False, True], ids=["library", "same-bytes"])
def test_inpaint_repairs_an_existing_rotated_original(authenticated, reupload):
    client = authenticated
    body = tool_body(
        client, "qwen-inpaint", {"LoadImageMask": {"inputs": {"image": {"kind": "image"}}}}
    )
    photo = BytesIO()
    exif = Image.Exif()
    exif[274] = 6
    Image.new("RGB", (39, 65), "green").save(photo, "JPEG", exif=exif)

    def upload():
        return (
            client.put(f"/api/v1/assets/{uuid4()}?filename=rotated.jpg", content=photo.getvalue())
            .raise_for_status()
            .json()
        )

    original = upload()
    with Session(client.app.state.engine) as db, db.begin():
        media = db.get_one(Asset, original["id"]).media
        media.width, media.height, media.display_size_checked = 39, 65, False
    if reupload:
        same = upload()
        assert same["id"] == original["id"]
        assert (same["media"]["width"], same["media"]["height"]) == (65, 39)
    mask = (
        client.put(
            f"/api/v1/assets/{uuid4()}?filename=mask.png", content=picture("white", size=(65, 39))
        )
        .raise_for_status()
        .json()
    )
    body["inputValues"] = {
        field_id("original", "image"): {"assetId": original["id"]},
        field_id("mask", "image"): {"assetId": mask["id"]},
    }
    assert client.post("/api/v1/tasks", json=body).status_code == 201
    with Session(client.app.state.engine) as db:
        media = db.get_one(Asset, original["id"]).media
        assert media.display_size_checked and (media.width, media.height) == (65, 39)
    assert client.get(original["media"]["src"]).content == photo.getvalue()


def test_outpaint_rejects_empty_or_oversized_canvas_before_queueing(authenticated, monkeypatch):
    client = authenticated
    sides = ("left", "right", "top", "bottom")
    bounds = {"kind": "integer", "minimum": "0", "maximum": "16384", "step": "8"}
    body = tool_body(
        client, "qwen-outpaint", {"ImagePadForOutpaint": {"inputs": dict.fromkeys(sides, bounds)}}
    )
    values = body["inputValues"]
    values[field_id("original", "image")] = image_input(client, (1024, 1024))
    for padding, reason in [(0, "至少扩展"), (4608, "减小边距")]:
        values.update({field_id("canvas", side): padding for side in sides})
        response = client.post("/api/v1/tasks", json=body)
        assert response.status_code == 422 and reason in response.text
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 1032 * 1024)
    values.update({field_id("canvas", side): 0 for side in sides})
    values[field_id("canvas", "left")] = 8
    sent = client.post("/api/v1/tasks", json=body)
    assert sent.status_code == 201 and sent.json()["status"] == "queued"
    with Session(client.app.state.engine) as db:
        assert db.scalars(select(Task)).one().input_graph["canvas"]["inputs"]["left"] == 8
