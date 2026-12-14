import hashlib
import json
import re
import shutil
import subprocess
from importlib.resources import files
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from helpers import serve_test_app
from PIL import Image
from playwright.sync_api import expect, sync_playwright
from pydantic import SecretStr
from sqlalchemy.orm import Session

from comfyshop_api.models import Artifact, Execution, MediaObject, Task, User
from comfyshop_api.services.executions import finish_execution
from comfyshop_api.services.originals import retire_unreferenced_originals
from comfyshop_media import renditions


def image_data(color="green", size=(32, 48)):
    output = BytesIO()
    Image.new("RGB", size, color).save(output, "PNG")
    return output.getvalue()


def official_cover_workflow(client, settings, language="zh"):
    settings.official_owner = client.get("/api/v1/auth/session").json()["user"]["username"]
    definition = json.loads(
        files("comfyshop_official_worker")
        .joinpath(
            "workflows",
            "atlas-cloud",
            "bytedance",
            "seedream-v4.7",
            "edit-sequential",
            "workflow.json",
        )
        .read_text(encoding="utf-8")
    )
    return (
        client.post(
            "/api/v1/workflows",
            headers={"Accept-Language": language},
            json={
                "name": definition["name"],
                "category": definition["category"],
                "graph": definition,
            },
        )
        .raise_for_status()
        .json()
    )


def add_result(
    client,
    settings,
    workflow,
    owner_id,
    created,
    status="succeeded",
    content=None,
    content_type="image/png",
    width=32,
    height=48,
):
    content = content if content is not None else image_data()
    digest = hashlib.sha256(content).hexdigest()
    with Session(client.app.state.engine) as db:
        media = db.get(MediaObject, digest)
        if media is None:
            media = MediaObject(
                storage_name=uuid4().hex,
                sha256=digest,
                size=len(content),
                content_type=content_type,
                width=width,
                height=height,
            )
            settings.original_dir.mkdir(parents=True, exist_ok=True)
            (settings.original_dir / media.storage_name).write_bytes(content)
        task = Task(
            owner_id=owner_id,
            workflow_id=workflow["id"],
            version_id=workflow["versionId"],
            workflow_name=workflow["name"],
            execution_count=1,
            input_values={},
            input_schema={"fields": []},
            input_graph=client.get(f"/api/v1/workflows/{workflow['id']}/graph").json()["graph"],
            status=status,
            progress=100,
            idempotency_key=str(uuid4()),
            request_hash="0" * 64,
            created_at=created,
        )
        db.add(task)
        db.flush()
        execution = Execution(
            task_id=task.id,
            index=0,
            input_values={},
            status="running",
            created_at=created,
        )
        db.add(execution)
        db.flush()
        artifact = Artifact(
            task_id=task.id,
            owner_id=owner_id,
            client_id=uuid4().hex,
            execution_id=execution.id,
            filename="output.png" if content_type.startswith("image/") else "output.mp4",
            output_node_id="2",
            output_node_title="SaveImage" if content_type.startswith("image/") else "SaveVideo",
            output_slot="images" if content_type.startswith("image/") else "videos",
            output_index=0,
            content_type=content_type,
            media=media,
            created_at=created,
        )
        db.add(artifact)
        db.flush()
        if status == "succeeded":
            finish_execution(db, execution, [artifact.client_id])
        db.commit()
        return artifact.id


def test_workflow_cover_comes_from_the_authors_public_work(authenticated, settings, graph):
    client = authenticated
    owner = client.get("/api/v1/auth/session").json()["user"]["id"]
    workflow = client.post("/api/v1/workflows", json={"name": "cover", "graph": graph}).json()
    url = f"/api/v1/workflows/{workflow['id']}"
    first = add_result(client, settings, workflow, owner, 1)
    latest = add_result(client, settings, workflow, owner, 2)
    add_result(client, settings, workflow, owner, 3, status="failed")
    with Session(client.app.state.engine) as db:
        viewer = User(username="viewer", username_key="viewer", password_hash="unused")
        db.add(viewer)
        db.commit()
        viewer_id = viewer.id
    add_result(client, settings, workflow, viewer_id, 4)

    # 没有公开作品时，作者看到自己最近一次成功执行的成品，其他人看不到封面。
    own = client.get("/api/v1/workflows?scope=mine").json()["items"][0]
    assert own["media"]["src"] == f"/api/v1/artifacts/{latest}/file"
    assert client.get(own["media"]["src"]).content == image_data()
    assert client.post(f"{url}/publish").status_code == 200
    anonymous = TestClient(client.app)
    assert anonymous.get("/api/v1/workflows").json()["items"][0]["media"] is None
    assert client.get("/api/v1/workflows").json()["items"][0]["media"] is None
    assert anonymous.get(own["media"]["src"]).status_code == 404

    # 作者公开作品后，作品封面成为所有人看到的工作流封面。
    executions = {
        item["id"]: item["executionId"] for item in client.get("/api/v1/artifacts").json()["items"]
    }
    work = {
        "id": str(uuid4()),
        "executionId": executions[first],
        "title": "cover",
        "artifactIds": [first],
        "coverArtifactId": first,
    }
    assert client.post("/api/v1/works", json=work).status_code == 201
    public = anonymous.get(url).json()
    assert public["media"]["src"] == f"/api/v1/artifacts/{first}/file"
    assert client.get(url).json()["media"]["src"] == public["media"]["src"]
    assert anonymous.get("/api/v1/workflows").json()["items"][0]["media"] == public["media"]
    assert anonymous.get(public["media"]["src"]).status_code == 200
    thumb = public["media"]["thumbnail"]["src"]
    assert anonymous.get(thumb).status_code == 200
    assert anonymous.get(f"/api/v1/artifacts/{latest}/file").status_code == 404

    # 新版本沿用同一封面；取消公开后封面与匿名访问一起撤回。
    revised = client.patch(
        url,
        json={"graph": {"1": {"class_type": "CLIPTextEncode", "inputs": {"text": "new version"}}}},
    ).json()
    assert revised["media"]["src"] == public["media"]["src"]
    assert client.post(f"/api/v1/works/{work['id']}/unpublish").status_code == 204
    assert anonymous.get(url).json()["media"] is None
    assert anonymous.get(thumb).status_code == 404
    assert client.get(thumb).status_code == 200


def test_official_default_cover_yields_to_public_work(authenticated, settings, graph):
    client = authenticated
    owner = client.get("/api/v1/auth/session").json()["user"]
    token = "default-cover-test-official-worker-token"
    settings.worker_service_tokens["official"] = SecretStr(token)
    workflow = official_cover_workflow(client, settings)
    english = official_cover_workflow(client, settings, language="en")
    assert english["id"] == workflow["id"]
    regular = client.post("/api/v1/workflows", json={"name": "regular", "graph": graph}).json()
    url = f"/api/v1/workflows/{workflow['id']}"
    cover_bytes = image_data()
    digest = hashlib.sha256(cover_bytes).hexdigest()
    upload = f"/api/v1/worker/official/workflow-covers/{digest}"
    authorization = {"Authorization": f"Bearer {token}"}
    assert (
        client.put(upload, params={"workflow_id": workflow["id"]}, content=cover_bytes).status_code
        == 403
    )
    assert (
        client.put(
            upload,
            params={"workflow_id": regular["id"]},
            content=cover_bytes,
            headers=authorization,
        ).status_code
        == 404
    )
    assert client.get(url).json()["media"] is None
    assert (
        client.put(
            upload,
            params={"workflow_id": workflow["id"]},
            content=cover_bytes,
            headers=authorization,
        ).status_code
        == 204
    )

    team = client.post("/api/v1/teams", json={"name": "封面团队"}).raise_for_status().json()
    copy_url = f"/api/v1/teams/{team['id']}/workflows/{workflow['id']}/copy"
    copied = client.post(copy_url).raise_for_status().json()
    assert client.post(copy_url).raise_for_status().json()["id"] != copied["id"]
    assert copied["media"]["src"] == f"/api/v1/workflows/{copied['id']}/cover/{digest}/thumbnail"
    assert client.get(copied["media"]["src"]).status_code == 200
    assert (
        client.put(
            upload, params={"workflow_id": copied["id"]}, content=cover_bytes, headers=authorization
        ).status_code
        == 404
    )

    default = client.get(url).json()["media"]
    assert default["src"] == f"{url}/cover/{digest}/thumbnail"
    english_media = client.get(
        f"/api/v1/workflows/{english['id']}", headers={"Accept-Language": "en"}
    ).json()["media"]
    assert f"/cover/{digest}/thumbnail" in english_media["src"]
    assert client.get(english_media["src"]).status_code == 200
    assert client.get(default["src"], params={"size": 256}).status_code == 200
    assert client.get(default["src"], headers={"Accept-Language": "en"}).status_code == 200
    guest = TestClient(client.app)
    assert guest.get(default["src"]).status_code == 404
    assert client.post(f"{url}/publish").status_code == 409
    with Session(client.app.state.engine) as db:
        retire_unreferenced_originals(db)
        assert db.get(MediaObject, digest) is not None

    artifact_id = add_result(client, settings, workflow, owner["id"], 1)
    assert client.get(url).json()["media"] == default
    assert client.post(f"{url}/publish").status_code == 200
    assert guest.get(default["src"], params={"size": 256}).status_code == 200
    assert guest.get("/api/v1/workflows").json()["items"][0]["media"] == default
    item = client.get("/api/v1/artifacts").json()["items"][0]
    work = (
        client.post(
            "/api/v1/works",
            json={
                "id": str(uuid4()),
                "executionId": item["executionId"],
                "title": "公开作品",
                "artifactIds": [artifact_id],
                "coverArtifactId": artifact_id,
            },
        )
        .raise_for_status()
        .json()
    )
    assert (
        guest.get("/api/v1/workflows").json()["items"][0]["media"]["src"]
        == f"/api/v1/artifacts/{artifact_id}/file"
    )
    assert client.post(f"/api/v1/works/{work['id']}/unpublish").status_code == 204
    assert guest.get("/api/v1/workflows").json()["items"][0]["media"] == default


def test_image_thumbnails_are_lazy_bounded_and_regenerable(
    authenticated, settings, graph, monkeypatch
):
    client = authenticated
    owner = client.get("/api/v1/auth/session").json()["user"]["id"]
    workflow = client.post("/api/v1/workflows", json={"name": "portrait", "graph": graph}).json()
    source = BytesIO()
    orientation = Image.Exif()
    orientation[274] = 6
    Image.new("RGBA", (1440, 960), (30, 80, 120, 64)).save(source, "PNG", exif=orientation)
    original = source.getvalue()
    add_result(client, settings, workflow, owner, 1, content=original, width=1440, height=960)
    media = client.get("/api/v1/workflows?scope=mine").json()["items"][0]["media"]
    thumb = media["thumbnail"]["src"]
    assert media["thumbnail"]["sizes"] == [160, 256, 384, 512, 768, 1024, 1280]
    assert (media["width"], media["height"]) == (1440, 960)
    assert not settings.thumbnail_dir.exists()
    assert client.get(thumb, params={"size": 1281}).status_code == 422
    assert TestClient(client.app).get(thumb, params={"size": 256}).status_code == 404
    assert not settings.thumbnail_dir.exists()

    small = client.get(thumb, params={"size": 220})
    assert small.status_code == 200
    assert small.headers["content-type"] == "image/webp"
    # 浏览器可缓存，但每次使用前带 ETag 回来核对授权；同一档位的请求共用一个 ETag。
    assert small.headers["cache-control"] == "private, no-cache"
    revalidate = {"If-None-Match": small.headers["etag"]}
    unchanged = client.get(thumb, params={"size": 256}, headers=revalidate)
    assert unchanged.status_code == 304 and not unchanged.content
    # 反向代理压缩后会把 ETag 改成弱校验值，也可能带多个值，同样视为未变化。
    proxied = {"If-None-Match": f'"other", W/{small.headers["etag"]}'}
    assert client.get(thumb, params={"size": 256}, headers=proxied).status_code == 304
    assert (
        TestClient(client.app).get(thumb, params={"size": 256}, headers=revalidate).status_code
        == 404
    )
    with Image.open(BytesIO(small.content)) as image:
        assert image.size == (171, 256)
        assert image.getpixel((30, 30))[3] == 64
        assert not image.getexif()
    assert len(list(settings.thumbnail_dir.iterdir())) == 1
    with monkeypatch.context() as patch:

        def unexpected_decode(*_args):
            pytest.fail("a cache hit must not decode the original again")

        patch.setattr(renditions, "_image", unexpected_decode)
        assert client.get(thumb, params={"size": 256}).content == small.content

    large = client.get(thumb, params={"size": 513})
    with Image.open(BytesIO(large.content)) as image:
        assert image.size == (512, 768)
    assert len(list(settings.thumbnail_dir.iterdir())) == 2
    shutil.rmtree(settings.thumbnail_dir)
    assert client.get(media["src"], params={"download": True}).content == original
    assert not settings.thumbnail_dir.exists()
    assert client.get(thumb, params={"size": 256}).content == small.content
    assert len(list(settings.thumbnail_dir.iterdir())) == 1

    replace = Path.replace

    def clear_before_publish(temporary, target):
        if target.parent == settings.thumbnail_dir:
            shutil.rmtree(settings.thumbnail_dir)
        return replace(temporary, target)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "replace", clear_before_publish)
        assert client.get(thumb, params={"size": 768}).content == large.content
    assert not settings.thumbnail_dir.exists()
    assert client.get(thumb, params={"size": 768}).content == large.content
    assert len(list(settings.thumbnail_dir.iterdir())) == 1


def test_video_cover_is_a_private_cached_first_frame(authenticated, settings, graph, tmp_path):
    if not shutil.which(settings.ffmpeg):
        pytest.skip("ffmpeg is required for the video thumbnail check")
    video = tmp_path / "source.mp4"
    subprocess.run(
        [
            settings.ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:s=640x360:d=0.2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(video),
        ],
        check=True,
        capture_output=True,
    )
    owner = authenticated.get("/api/v1/auth/session").json()["user"]["id"]
    workflow = authenticated.post(
        "/api/v1/workflows", json={"name": "video cover", "graph": graph, "category": "video"}
    ).json()
    artifact = add_result(
        authenticated,
        settings,
        workflow,
        owner,
        1,
        content=video.read_bytes(),
        content_type="video/mp4",
        width=640,
        height=360,
    )
    cover = authenticated.get("/api/v1/workflows?scope=mine").json()["items"][0]["media"]
    assert cover["src"] == f"/api/v1/artifacts/{artifact}/thumbnail"
    anonymous = TestClient(authenticated.app)
    assert anonymous.get(cover["src"]).status_code == 404
    response = authenticated.get(cover["src"])
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "image/jpeg"
    with Image.open(BytesIO(response.content)) as frame:
        assert frame.size == (640, 360)
    card = authenticated.get(cover["thumbnail"]["src"], params={"size": 200})
    assert card.headers["content-type"] == "image/jpeg"
    with Image.open(BytesIO(card.content)) as frame:
        assert frame.size == (256, 144)
    assert authenticated.get(cover["video"]).content == video.read_bytes()
    settings.ffmpeg = "unavailable-ffmpeg"
    assert authenticated.get(cover["src"]).content == response.content
    assert (
        authenticated.get(cover["thumbnail"]["src"], params={"size": 256}).content == card.content
    )
    assert len(list(settings.thumbnail_dir.iterdir())) == 2


@pytest.mark.parametrize("official", [False, True], ids=["comfyui", "official"])
def test_author_can_upload_or_pin_a_workflow_cover(authenticated, settings, graph, official):
    client = authenticated
    owner = client.get("/api/v1/auth/session").json()["user"]["id"]
    workflow = (
        official_cover_workflow(client, settings)
        if official
        else client.post("/api/v1/workflows", json={"name": "pinned", "graph": graph}).json()
    )
    url = f"/api/v1/workflows/{workflow['id']}"
    older = add_result(client, settings, workflow, owner, 1)
    newer = add_result(client, settings, workflow, owner, 2)
    private = add_result(client, settings, workflow, owner, 3)
    assert client.post(f"{url}/publish").status_code == 200
    executions = {
        item["id"]: item["executionId"] for item in client.get("/api/v1/artifacts").json()["items"]
    }

    def publish(artifact_id):
        body = {
            "id": str(uuid4()),
            "executionId": executions[artifact_id],
            "title": "work",
            "artifactIds": [artifact_id],
            "coverArtifactId": artifact_id,
        }
        assert client.post("/api/v1/works", json=body).status_code == 201
        return body["id"]

    first_work, second_work = publish(older), publish(newer)
    anonymous = TestClient(client.app)
    cover = lambda: anonymous.get(url).json()["media"]["src"]  # noqa: E731
    assert cover() == f"/api/v1/artifacts/{newer}/file"

    pinned = client.put(f"{url}/cover", json={"workId": first_work})
    assert pinned.status_code == 200 and pinned.json()["coverWorkId"] == first_work
    assert cover() == f"/api/v1/artifacts/{older}/file"
    assert anonymous.get("/api/v1/workflows").json()["items"][0]["media"]["src"] == cover()
    assert anonymous.get(f"/api/v1/artifacts/{private}/file").status_code == 404

    # 取消公开先恢复公开封面。再次手动选中私有作品只授权封面缩略图。
    assert client.post(f"/api/v1/works/{first_work}/unpublish").status_code == 204
    assert cover() == f"/api/v1/artifacts/{newer}/file"
    private_cover = (
        client.put(f"{url}/cover", json={"workId": first_work}).raise_for_status().json()
    )
    assert private_cover["coverWorkId"] is None
    assert cover().startswith(f"{url}/cover/") and anonymous.get(cover()).status_code == 200
    assert anonymous.get(f"/api/v1/artifacts/{older}/file").status_code == 404
    from_result = client.put(f"{url}/cover", json={"artifactId": private}).raise_for_status().json()
    assert from_result["media"]["src"] == cover() and anonymous.get(cover()).status_code == 200
    assert anonymous.get(f"/api/v1/artifacts/{private}/file").status_code == 404
    assert client.put(f"{url}/cover", json={"workId": str(uuid4())}).status_code == 404
    assert client.put(f"{url}/cover", json={"workId": second_work}).status_code == 200

    image = image_data("blue")
    asset = (
        client.put(f"/api/v1/assets/{uuid4()}?filename=cover.png", content=image)
        .raise_for_status()
        .json()
    )
    digest = hashlib.sha256(image).hexdigest()
    assert (
        client.put(f"{url}/cover", json={"workId": second_work, "assetId": asset["id"]}).status_code
        == 422
    )
    assert client.put(f"{url}/cover", json={"assetId": str(uuid4())}).status_code == 404
    assert client.get(url).json()["coverWorkId"] == second_work
    uploaded = client.put(f"{url}/cover", json={"assetId": asset["id"]}).raise_for_status().json()
    assert uploaded["coverWorkId"] is None and uploaded["versionId"] == workflow["versionId"]
    uploaded_src = f"{url}/cover/{digest}/thumbnail"
    assert uploaded["media"]["src"] == cover() == uploaded_src
    assert anonymous.get(uploaded_src).status_code == 200
    assert anonymous.get(asset["media"]["src"]).status_code == 401

    assert client.put(f"{url}/cover", json={"workId": second_work}).status_code == 200
    assert cover() == f"/api/v1/artifacts/{newer}/file"
    cleared = client.put(f"{url}/cover", json={"workId": None}).raise_for_status().json()
    assert cleared["coverWorkId"] is None and cover() == uploaded_src
    assert anonymous.get("/api/v1/workflows").json()["items"][0]["media"]["src"] == uploaded_src
    assert anonymous.put(f"{url}/cover", json={"workId": second_work}).status_code == 401


def test_workflow_cards_update_after_cover_changes_at_desktop_and_mobile_widths(
    authenticated, settings, graph
):
    client = authenticated
    owner = client.get("/api/v1/auth/session").json()["user"]
    workflows = [
        client.post("/api/v1/workflows", json={"name": "普通工作流", "graph": graph})
        .raise_for_status()
        .json(),
        official_cover_workflow(client, settings),
    ]
    cases = []
    for workflow in workflows:
        url = f"/api/v1/workflows/{workflow['id']}"
        artifact_id = add_result(client, settings, workflow, owner["id"], 1)
        artifacts = client.get("/api/v1/artifacts", params={"workflow_id": workflow["id"]})
        execution_id = next(
            item["executionId"]
            for item in artifacts.raise_for_status().json()["items"]
            if item["id"] == artifact_id
        )
        client.post(f"{url}/publish").raise_for_status()
        work = (
            client.post(
                "/api/v1/works",
                json={
                    "id": str(uuid4()),
                    "executionId": execution_id,
                    "title": f"{workflow['name']} 的作品",
                    "artifactIds": [artifact_id],
                    "coverArtifactId": artifact_id,
                },
            )
            .raise_for_status()
            .json()
        )
        cases.append((workflow, url, work, artifact_id))

    web_dist = Path(__file__).resolve().parents[2] / "web" / "dist"
    assert (web_dist / "index.html").is_file(), "Run this test with pnpm test:python"
    with (
        serve_test_app(settings.model_copy(update={"static_dir": web_dist})) as (address, _web),
        sync_playwright() as playwright,
        playwright.chromium.launch() as chromium,
    ):
        for width, height, color in ((1440, 900, "blue"), (390, 844, "red")):
            page = chromium.new_page(base_url=address, viewport={"width": width, "height": height})
            login = page.request.post(
                "/api/v1/auth/login",
                data={"username": owner["username"], "password": "correct-horse-battery"},
                headers={"Origin": address},
            )
            assert login.ok
            uploaded = image_data(color, (640, 360))
            digest = hashlib.sha256(uploaded).hexdigest()
            for workflow, url, work, artifact_id in cases:
                client.put(f"{url}/cover", json={"workId": work["id"]}).raise_for_status()
                page.goto("/workspace/workflows")
                card = page.get_by_role("button", name=workflow["name"], exact=True)
                image = page.get_by_role(
                    "button", name=workflow["name"], exact=True, include_hidden=True
                ).locator(".media-card-surface > img")
                work_thumb = re.compile(f"/artifacts/{artifact_id}/thumbnail")
                uploaded_thumb = re.compile(f"/cover/{digest}/thumbnail")
                expect(image).to_have_attribute("src", work_thumb)
                card.click()

                dialog = page.get_by_role("dialog", name=workflow["name"], exact=True)
                dialog.get_by_role("button", name="更多操作").click()
                page.get_by_role("menuitem", name="编辑工作流").click()
                edit = page.get_by_role("dialog", name="编辑工作流")
                expect(edit.get_by_text("上传图片会取消当前指定的作品封面。")).to_be_visible()
                edit.get_by_label("上传封面图片").set_input_files(
                    {"name": "cover.png", "mimeType": "image/png", "buffer": uploaded}
                )
                expect(image).to_have_attribute("src", uploaded_thumb)
                expect(edit.get_by_text("上传图片会取消当前指定的作品封面。")).to_have_count(0)
                edit.get_by_role("button", name="关闭", exact=True).click()

                dialog.get_by_role("button", name=f"查看作品 {work['title']}").click()
                work_dialog = page.get_by_role("dialog", name=work["title"], exact=True)
                work_dialog.get_by_role("button", name="设为工作流封面", exact=True).click()
                expect(image).to_have_attribute("src", work_thumb)
                work_dialog.get_by_role("button", name="取消工作流封面", exact=True).click()
                expect(image).to_have_attribute("src", uploaded_thumb)
                work_dialog.get_by_role("button", name="关闭", exact=True).click()
                dialog.get_by_role("button", name="关闭", exact=True).click()
                expect(dialog).to_have_count(0)
                expect(page).to_have_url(f"{address}/workspace/workflows")
                expect(image).to_be_visible()
                assert image.evaluate("""async image => {
                    await image.decode();
                    const article = image.closest('article');
                    const action = article.querySelector('.media-card-action').getBoundingClientRect();
                    const title = article.querySelector('strong').getBoundingClientRect();
                    return image.naturalWidth > 0 && title.top >= action.bottom;
                }""")
            page.close()


def test_draft_outputs_can_be_shared_without_publishing_the_source_version(
    authenticated, settings, graph
):
    client = authenticated
    owner = client.get("/api/v1/auth/session").json()["user"]["id"]
    workflow = client.post("/api/v1/workflows", json={"name": "versions", "graph": graph}).json()
    url = f"/api/v1/workflows/{workflow['id']}"
    published = add_result(client, settings, workflow, owner, 1)
    assert client.post(f"{url}/publish").status_code == 200
    draft = client.patch(
        url,
        json={"graph": {"1": {"class_type": "CLIPTextEncode", "inputs": {"text": "draft"}}}},
    ).json()
    assert draft["versionId"] != workflow["versionId"]
    unpublished = add_result(client, settings, draft, owner, 2)
    executions = {
        item["id"]: item["executionId"] for item in client.get("/api/v1/artifacts").json()["items"]
    }

    def publish(artifact_id, **scope):
        return client.post(
            "/api/v1/works",
            json={
                "id": str(uuid4()),
                "executionId": executions[artifact_id],
                "title": "work",
                "artifactIds": [artifact_id],
                "coverArtifactId": artifact_id,
                **scope,
            },
        )

    guest = TestClient(client.app)
    assert guest.get(url).json()["media"] is None
    for scope in ({"shareParameters": True}, {"shareAssets": True}):
        assert publish(unpublished, **scope).status_code == 409
    standalone = publish(unpublished).raise_for_status().json()
    work_url = f"/api/v1/works/{standalone['id']}"
    assert standalone["workflowPublished"] is False and standalone["inputValues"] == {}
    assert guest.get(work_url).raise_for_status().json()["workflowName"] == ""
    assert guest.get(f"{work_url}/artifacts").json()["items"][0]["outputNodeTitle"] == ""
    assert guest.get(f"/api/v1/artifacts/{unpublished}/file").status_code == 200
    assert guest.get(url, params={"version_id": draft["versionId"]}).status_code == 404
    assert (
        guest.get("/api/v1/works", params={"current_version_only": True}).json()["items"][0]["id"]
        == standalone["id"]
    )
    client.post(work_url + "/unpublish").raise_for_status()
    assert guest.get(work_url).status_code == 404
    assert guest.get(f"/api/v1/artifacts/{unpublished}/file").status_code == 404
    first_version = {"id": workflow["versionId"], "number": 1, "published": True}
    second_version = {"id": draft["versionId"], "number": 2, "published": False}
    assert guest.get(f"{url}/versions").json() == {
        "currentVersionId": first_version["id"],
        "items": [first_version],
    }
    assert client.get(f"{url}/versions").json() == {
        "currentVersionId": second_version["id"],
        "items": [second_version, first_version],
    }

    client.patch(url, json={"defaultVersionId": second_version["id"]}).raise_for_status()
    assert guest.get(url).json()["versionId"] == first_version["id"]
    assert "defaultVersionId" not in guest.get(f"{url}/versions").json()
    client.patch(url, json={"defaultVersionId": None}).raise_for_status()

    old = publish(published)
    also_old = publish(published)
    assert old.status_code == also_old.status_code == 201
    showcase = {"author": "owner", "current_version_only": True}
    before = guest.get("/api/v1/works", params=showcase).json()
    assert {item["id"] for item in before["items"]} == {old.json()["id"], also_old.json()["id"]}
    assert client.post(f"{url}/publish").status_code == 200
    assert guest.get("/api/v1/works", params=showcase).json()["items"] == []
    assert guest.get(f"/api/v1/works/{old.json()['id']}").status_code == 200
    assert guest.get(f"/api/v1/artifacts/{published}/file").status_code == 200
    new = publish(unpublished)
    assert new.status_code == 201
    after = guest.get("/api/v1/works", params=showcase).json()
    assert [item["id"] for item in after["items"]] == [new.json()["id"]]
    own = client.get("/api/v1/works", params={"scope": "mine"}).json()
    assert len(own["items"]) == 4
    assert guest.get(f"{url}/versions").json() == {
        "currentVersionId": second_version["id"],
        "items": [{**second_version, "published": True}, first_version],
    }
    assert guest.get(url).json()["versionId"] == second_version["id"]
    params = {"workflow_id": workflow["id"], "version_id": first_version["id"], "limit": 1}
    first_page = guest.get("/api/v1/works", params=params).json()
    second_page = guest.get(
        "/api/v1/works", params={**params, "cursor": first_page["nextCursor"]}
    ).json()
    assert {item["id"] for item in first_page["items"] + second_page["items"]} == {
        old.json()["id"],
        also_old.json()["id"],
    }
    assert second_page["nextCursor"] is None
    latest = guest.get(
        "/api/v1/works", params={**params, "version_id": second_version["id"]}
    ).json()
    assert [item["id"] for item in latest["items"]] == [new.json()["id"]]
    assert guest.get(f"/api/v1/works/{old.json()['id']}").json()["versionId"] == first_version["id"]


def test_a_chosen_video_frame_becomes_the_group_work_and_workflow_cover(
    authenticated, settings, graph, tmp_path
):
    if not shutil.which(settings.ffmpeg) or not shutil.which(settings.ffprobe):
        pytest.skip("ffmpeg and ffprobe are required for the video frame check")
    # 前一秒红色，后一秒蓝色：取到哪一刻的画面看颜色就知道。
    video = tmp_path / "source.mp4"
    subprocess.run(
        [
            settings.ffmpeg,
            "-v",
            "error",
            *("-f", "lavfi", "-i", "color=c=red:s=320x180:r=10:d=1"),
            *("-f", "lavfi", "-i", "color=c=blue:s=320x180:r=10:d=1"),
            *("-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]", "-map", "[v]"),
            *("-c:v", "libx264", "-pix_fmt", "yuv420p"),
            str(video),
        ],
        check=True,
        capture_output=True,
    )
    client = authenticated
    owner = client.get("/api/v1/auth/session").json()["user"]["id"]
    workflow = client.post(
        "/api/v1/workflows", json={"name": "frame cover", "graph": graph, "category": "video"}
    ).json()
    clip = add_result(
        client,
        settings,
        workflow,
        owner,
        1,
        content=video.read_bytes(),
        content_type="video/mp4",
        width=320,
        height=180,
    )
    picture = add_result(client, settings, workflow, owner, 2)
    executions = {
        item["id"]: item["executionId"] for item in client.get("/api/v1/artifacts").json()["items"]
    }
    cover = f"/api/v1/executions/{executions[clip]}/cover"
    base = f"/api/v1/artifacts/{clip}"

    def color(url, source=client):
        response = source.get(url)
        assert response.status_code == 200, response.text
        with Image.open(BytesIO(response.content)) as image:
            red, _, blue = image.convert("RGB").getpixel((image.width // 2, image.height // 2))
        return "red" if red > blue else "blue"

    chosen = client.put(cover, json={"artifactId": clip, "frameMs": 1500}).json()
    assert chosen["coverFrameMs"] == 1500
    assert chosen["media"]["src"] == f"{base}/frames/1500/thumbnail"
    assert chosen["media"]["thumbnail"]["src"] == chosen["media"]["src"]
    assert color(chosen["media"]["src"]) == "blue"
    assert color(chosen["media"]["thumbnail"]["src"] + "?size=160") == "blue"
    assert color(f"{base}/thumbnail") == "red"
    # 只提供选定的画面，不能逐毫秒截取任意时刻。
    assert client.get(f"{base}/frames/1400/thumbnail").status_code == 404

    # 超出视频长度或给图片指定画面都被拒绝，原来的选择不变。
    assert client.put(cover, json={"artifactId": clip, "frameMs": 60_000}).status_code == 422
    still = f"/api/v1/executions/{executions[picture]}/cover"
    assert client.put(still, json={"artifactId": picture, "frameMs": 500}).status_code == 422
    assert client.get(f"/api/v1/executions/{executions[clip]}").json()["coverFrameMs"] == 1500

    # 作品带着所选画面发布，工作流封面跟随这件作品，访客也能读到这一帧。
    assert client.post(f"/api/v1/workflows/{workflow['id']}/publish").status_code == 200
    work = {
        "id": str(uuid4()),
        "executionId": executions[clip],
        "title": "frame",
        "artifactIds": [clip],
        "coverArtifactId": clip,
    }
    late = client.post("/api/v1/works", json={**work, "coverFrameMs": 60_000})
    assert late.status_code == 422
    published = client.post("/api/v1/works", json={**work, "coverFrameMs": 1200})
    assert published.status_code == 201, published.text
    assert published.json()["coverFrameMs"] == 1200
    anonymous = TestClient(client.app)
    shown = anonymous.get(f"/api/v1/workflows/{workflow['id']}").json()["media"]
    assert shown["src"] == f"{base}/frames/1200/thumbnail"
    assert color(shown["src"], anonymous) == "blue"
    # 结果组自己选的那一帧不属于公开作品以外的人，但视频已公开，同样可读。
    assert anonymous.get(f"{base}/frames/1500/thumbnail").status_code == 200

    # 不指定画面回到首帧。
    reset = client.put(cover, json={"artifactId": clip, "frameMs": 0}).json()
    assert reset["coverFrameMs"] is None and reset["media"]["src"] == f"{base}/thumbnail"
    assert client.get(f"{base}/frames/1500/thumbnail").status_code == 404
    client.post(f"/api/v1/works/{work['id']}/unpublish").raise_for_status()
    workflow_url = f"/api/v1/workflows/{workflow['id']}"
    frame = (
        client.put(f"{workflow_url}/cover", json={"artifactId": clip, "frameMs": 1500})
        .raise_for_status()
        .json()["media"]["src"]
    )
    assert color(frame, anonymous) == "blue"
    assert anonymous.get(frame.replace("frame_ms=1500", "frame_ms=100")).status_code == 404
    assert anonymous.get(f"{base}/file").status_code == 404
