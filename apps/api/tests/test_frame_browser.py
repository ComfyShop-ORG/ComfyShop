import json
import re
from contextlib import ExitStack, contextmanager
from importlib.resources import files
from io import BytesIO
from pathlib import Path

import httpx
import pytest
from helpers import CATALOG, machine_heartbeat, report_inventory, serve_test_app
from official_test_support import register
from PIL import Image
from playwright.sync_api import expect
from test_image_edit_browser import editing_workspace, expect_editor_closed, save_new_images
from test_inputs import picture
from test_prompt_library_browser import button
from test_team_spaces import open_space_picker
from test_tv_browser import tv_site as tv_site

from comfyshop_api.services.inputs import field_id

WEB_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"
SCREENS = pytest.mark.parametrize("mobile", [False, True], ids=["desktop-personal", "mobile-team"])
IMAGE = {"inputs": {"image": {"kind": "image"}}}


def pixel(minimum):
    return {"kind": "integer", "minimum": str(minimum), "maximum": "16384", "step": "1"}


def tool_nodes(key):
    tool = json.loads(files("comfyshop_api").joinpath("builtin_graphs", key + ".json").read_text())
    nodes = {node["class_type"]: {} for node in tool.values()}
    nodes.update(
        LoadImage=IMAGE,
        KSampler=CATALOG["nodes"]["KSampler"],
        StringConcatenate={"inputs": {"string_b": {"kind": "string", "multiline": True}}},
        LoadImageMask={
            "inputs": {
                "image": {"kind": "image"},
                "channel": {"kind": "choice", "choices": ["red"]},
            }
        },
        SaveImage={"outputNode": True},
        ImagePadForOutpaint={
            "inputs": dict.fromkeys(("left", "top", "right", "bottom"), pixel(0) | {"step": "8"})
        },
    )
    return nodes


@contextmanager
def open_frame_workflow(settings, web_engine, mobile, graph, nodes, *, second_machine=False):
    with (
        serve_test_app(settings.model_copy(update={"static_dir": WEB_DIST})) as (address, web),
        web_engine.launch() as browser,
        ExitStack() as clients,
    ):
        credentials = register(web, "frame-author")
        team_id = (
            web.post("/api/v1/teams", json={"name": "画布团队"}).raise_for_status().json()["id"]
            if mobile
            else None
        )
        scope = {"workspace_team": team_id} if team_id else {}
        prefix = f"/api/v1/teams/{team_id}" if team_id else "/api/v1"
        machine = (
            web.post("/api/v1/machines", params=scope, json={"name": "画布工作机"})
            .raise_for_status()
            .json()
        )
        worker = clients.enter_context(
            httpx.Client(
                base_url=address,
                headers={"Authorization": "Bearer " + machine["apiKey"]},
                trust_env=False,
            )
        )
        report_inventory(worker, {"nodes": CATALOG["nodes"] | {"LoadImage": IMAGE} | nodes})
        if second_machine:
            connect_image_machine(web, scope, "qwen-inpaint", "重绘工作机")
        workflow = (
            web.post(prefix + "/workflows", json={"name": "画布测试", "graph": graph})
            .raise_for_status()
            .json()
        )
        schema = (
            web.get(
                f"/api/v1/workflows/{workflow['id']}/inputs",
                params={
                    **scope,
                    "version_id": workflow["versionId"],
                    "machine_id": machine["machine"]["id"],
                },
            )
            .raise_for_status()
            .json()
        )
        ids = {(f["nodeId"], f["inputName"]): f["id"] for f in schema["fields"]}
        page = browser.new_page(
            base_url=address,
            viewport={"width": 320 if mobile else 1440, "height": 700 if mobile else 900},
            is_mobile=mobile,
            has_touch=mobile,
            locale="zh-CN",
            reduced_motion="reduce",
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/workspace/workflows")
        if mobile:
            open_space_picker(page).get_by_role("button", name="画布团队", exact=True).click()
        page.get_by_role("button", name="画布测试", exact=True).click()
        form = page.get_by_role("dialog", name="画布测试", exact=True)
        yield page, form, ids, web, worker, scope


def upload_sample(form, field, name, color, size):
    form.locator(f'input[id="input-{field}"]').set_input_files(
        {
            "name": name,
            "mimeType": "image/png",
            "buffer": picture(color, size=size),
        }
    )
    expect(form.get_by_text(name, exact=True)).to_be_visible()


def generate(page, form):
    with page.expect_response(
        lambda response: response.request.method == "POST" and "/api/v1/tasks" in response.url
    ) as task:
        form.get_by_role("button", name="生成", exact=True).click()
    assert task.value.status == 201, task.value.text()
    return task.value.request.post_data_json["inputValues"]


@SCREENS
def test_reference_assets_follow_display_radius(settings, web_engine, mobile):
    graph = {
        "1": {"class_type": "LoadImage", "inputs": {"image": "source.png"}},
        "2": {"class_type": "Collector", "inputs": {"refs.a": ["1", 0]}},
        "3": {"class_type": "SaveImage", "inputs": {"images": ["2", 0]}},
    }
    nodes = {
        "Collector": {
            "referencePorts": {"refs": {"kind": "image", "slots": ["a", "b"], "minimum": 1}}
        }
    }
    with open_frame_workflow(settings, web_engine, mobile, graph, nodes) as (page, form, ids, *_):
        name = "qwen_image_character_sheet_reference.png"
        upload_sample(form, ids["1", "image"], name, "green", (640, 400))
        group = form.get_by_role("group", name="参考图", exact=True)
        selected = group.locator(".reference-asset")
        thumbnail = selected.locator(".media-card-surface")
        expect(thumbnail.locator("img")).to_be_visible()
        for surface in (group, selected, thumbnail):
            expect(surface).to_have_css("border-radius", "0px")

        page.evaluate("document.documentElement.style.setProperty('--radius-default', '24px')")
        for surface in (group, selected):
            expect(surface).to_have_css("border-radius", "24px")
        expect(thumbnail).to_have_css("border-start-start-radius", "24px")
        expect(thumbnail).to_have_css("border-end-start-radius", "24px")
        expect(thumbnail).to_have_css("border-start-end-radius", "0px")
        expect(thumbnail).to_have_css("border-end-end-radius", "0px")
        assert thumbnail.bounding_box()["height"] == selected.bounding_box()["height"]
        assert group.locator("legend").bounding_box()["x"] - group.bounding_box()["x"] >= 24

        group.get_by_role("button", name="预览与替换", exact=True).click()
        preview = group.get_by_role("img", name=name, exact=True)
        expect(preview).to_have_css("border-radius", "24px")
        form.get_by_role("button", name=re.compile("^本次参数")).click()
        panel = page.get_by_role("dialog", name="本次参数", exact=True)
        expect(panel.locator(".run-parameter-section").first).to_have_css("border-radius", "24px")

        page.evaluate("document.documentElement.style.removeProperty('--radius-default')")
        expect(panel.locator(".reference-asset")).to_have_css("border-radius", "0px")
        expect(panel.locator(".run-parameter-section").first).to_have_css("border-radius", "0px")


@SCREENS
def test_image_edit_replaces_only_the_chosen_workflow_input(settings, web_engine, mobile):
    graph = {}
    for name in ("a", "b"):
        graph[name] = {"class_type": "LoadImage", "inputs": {"image": "sample.png"}}
        graph["save" + name] = {"class_type": "SaveImage", "inputs": {"images": [name, 0]}}
    nodes = {}
    if mobile:
        graph["collect"] = {
            "class_type": "Collector",
            "inputs": {"refs.a": ["a", 0], "refs.b": ["b", 0]},
        }
        graph["save_all"] = {"class_type": "SaveImage", "inputs": {"images": ["collect", 0]}}
        nodes["Collector"] = {
            "inputs": {},
            "referencePorts": {
                "refs": {"kind": "image", "slots": ["a", "b", "c", "d"], "minimum": 1}
            },
        }
    with open_frame_workflow(settings, web_engine, mobile, graph, nodes) as (
        page,
        form,
        ids,
        web,
        worker,
        scope,
    ):
        upload_sample(form, ids["a", "image"], "人像.png", "red", (320, 300))
        upload_sample(form, ids["b", "image"], "风景.png", "green", (320, 300))
        form.locator("#run-count").fill("2")
        panel = form
        if mobile:
            form.get_by_role("button", name=re.compile("^本次参数")).click()
            panel = page.get_by_role("dialog", name="本次参数", exact=True)
            expect(panel.locator(".reference-asset")).to_have_count(2)
            assert panel.evaluate("node => node.scrollWidth <= node.clientWidth + 1")
        target = panel.locator(".asset-input").filter(has=page.get_by_text("风景.png", exact=True))

        target.get_by_role("button", name="图片编辑", exact=True).click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        expect(editor.get_by_role("button", name="保存到画布")).to_have_count(0)
        editor.get_by_role("button", name="标注", exact=True).click()
        page.get_by_role("dialog", name="标注", exact=True).get_by_role(
            "button", name="文字", exact=True
        ).click()
        editor.get_by_role("group", name="画布", exact=True).click()
        entry = editor.get_by_role("textbox", name="文字", exact=True)
        entry.fill("风景")
        if mobile:
            editor.get_by_role("button", name="添加文字").click()
        else:
            entry.press("Enter")
        expect(entry).to_be_hidden()
        expect(editor.get_by_role("button", name="撤销", exact=True)).to_be_enabled()
        editor.get_by_role("button", name="缩放", exact=True).click()
        page.get_by_role("dialog", name="缩放", exact=True).get_by_role(
            "button", name="50%"
        ).click()
        editor.get_by_role("button", name="应用到输入", exact=True).click()
        expect(panel.get_by_text("风景-edited.png", exact=True)).to_be_visible()
        expect(panel.get_by_text("人像.png", exact=True)).to_be_visible()
        if mobile:
            panel.get_by_role("button", name="应用", exact=True).click()
        expect(form.locator("#run-count")).to_have_value("2")
        assert not web.get("/api/v1/tasks", params=scope).json()["items"]
        values = generate(page, form)
        a = web.get("/api/v1/assets/" + values[ids["a", "image"]]["assetId"], params=scope).json()
        b = web.get("/api/v1/assets/" + values[ids["b", "image"]]["assetId"], params=scope).json()
        assert a["filename"] == "人像.png" and (b["media"]["width"], b["media"]["height"]) == (
            160,
            150,
        )
        assert a["savedAt"] and b["savedAt"] is None
        assert {row["id"] for row in web.get("/api/v1/assets", params=scope).json()["items"]} == {
            a["id"]
        }


@SCREENS
def test_editor_ai_uses_current_pixels_and_commits_one_undo_step(
    settings, web_engine, mobile, tmp_path
):
    from test_outputs import run_group
    from test_worker import claim_body

    graph = {
        "source": {"class_type": "LoadImage", "inputs": {"image": "source.png"}},
        "save": {"class_type": "SaveImage", "inputs": {"images": ["source", 0]}},
    }
    sides = ("left", "top", "right", "bottom")
    nodes = tool_nodes("qwen-outpaint")
    with open_frame_workflow(settings, web_engine, mobile, graph, nodes) as (
        page,
        form,
        ids,
        web,
        worker,
        scope,
    ):
        upload_sample(form, ids["source", "image"], "底图.png", "green", (640, 400))
        form.get_by_role("button", name="图片编辑", exact=True).click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        editor.get_by_role("button", name="缩放", exact=True).click()
        page.get_by_role("dialog", name="缩放", exact=True).get_by_role(
            "button", name="50%"
        ).click()
        page.keyboard.press("Escape")
        uploads = []
        page.on(
            "request",
            lambda r: uploads.append(r.url) if r.method == "PUT" and "/assets/" in r.url else None,
        )
        tool = editor.get_by_role("region", name="智能扩图")

        def open_tool():
            editor.get_by_role("button", name="AI 编辑").click()
            page.get_by_role("menuitem", name="智能扩图").click()
            expect(tool.get_by_role("group", name="调整扩图边界")).to_be_visible()
            expect(tool.get_by_role("button", name="图片编辑")).to_have_count(1)
            expect(tool.get_by_role("button", name="生成", exact=True)).to_be_enabled()

        def submit():
            with page.expect_response(
                lambda r: r.request.method == "POST" and "/api/v1/tasks" in r.url
            ) as sent:
                tool.get_by_role("button", name="生成", exact=True).click()
            assert sent.value.status == 201, sent.value.text()
            return sent.value.json()

        def finish(task):
            claim = claim_body()
            assert (
                worker.post("/api/v1/worker/claim", json=claim).json()["task"]["id"] == task["id"]
            )
            run_group(
                web,
                worker,
                task["id"],
                claim["leaseSecret"],
                media=[("png", picture("red", size=(328, 200)), "images")],
                output_node_id="save",
            )

        open_tool()
        assert uploads == []
        assert tool.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        assert not web.get("/api/v1/tasks", params=scope).json()["items"]
        tasks = set()
        if not mobile:
            dismissed = submit()
            tasks.add(dismissed["id"])
            expect(tool.get_by_text(re.compile("^关闭后会保留原图"))).to_be_visible()
            tool.get_by_role("button", name="图片编辑").click()
            finish(dismissed)
            expect(editor.get_by_text("320 × 200 px")).to_be_visible()
            open_tool()
        frame = tool.get_by_role("group", name="调整扩图边界")
        tool.get_by_role("button", name="调整左边", exact=True).press("ArrowLeft")
        expect(tool.get_by_text("扩图尺寸 584 × 200 像素")).to_be_visible()
        tool.get_by_role("radio", name="16:9", exact=True).click()
        expect(frame).to_be_visible()
        tool.get_by_role("button", name="高级参数", exact=True).click()
        left = tool.get_by_role("spinbutton", name="左侧补画", exact=True)
        right = tool.get_by_role("spinbutton", name="右侧补画", exact=True)
        top = tool.get_by_role("spinbutton", name="上方补画", exact=True)
        left.fill("10000")
        top.fill("10000")
        top.press("Tab")
        expect(tool.get_by_role("alert")).to_contain_text("减小边距")
        expect(tool.get_by_role("button", name="生成", exact=True)).to_be_disabled()
        top.fill("0")
        left.fill("0")
        right.fill("0")
        right.press("Tab")
        expect(tool.get_by_role("button", name="生成", exact=True)).to_be_disabled()
        expect(tool.get_by_role("alert")).to_contain_text("请至少扩展一条边")
        left.fill("8")
        left.press("Tab")
        tool.screenshot(path=tmp_path / "ai-edit.png", animations="disabled")
        failed = submit()
        tasks.add(failed["id"])
        web.post(f"/api/v1/tasks/{failed['id']}/cancel", params=scope).raise_for_status()
        tool.get_by_role("button", name="重试").click()
        task = submit()
        tasks.add(task["id"])
        assert task["executionCount"] == 1
        source = task["inputValues"][field_id("original", "image")]["assetId"]
        asset = web.get("/api/v1/assets/" + source, params=scope).raise_for_status().json()
        assert (asset["media"]["width"], asset["media"]["height"]) == (320, 200)
        assert not asset["savedAt"]
        assert [task["inputValues"][field_id("canvas", side)] for side in sides] == [8, 0, 0, 0]
        finish(task)
        expect(tool).to_have_count(0, timeout=12_000)
        expect(editor.get_by_text("328 × 200 px")).to_be_visible()
        editor.get_by_role("button", name="撤销", exact=True).click()
        expect(editor.get_by_text("320 × 200 px")).to_be_visible()
        page.keyboard.press("Control+Shift+z")
        expect(editor.get_by_text("328 × 200 px")).to_be_visible()
        editor.get_by_role("button", name="应用到输入").click()
        expect(form.get_by_text("底图-edited.png", exact=True)).to_be_visible()
        assert {
            item["id"] for item in web.get("/api/v1/tasks", params=scope).json()["items"]
        } == tasks


def connect_image_machine(web, scope, kind, name, *, unreachable=False):
    machine = (
        web.post("/api/v1/machines", params=scope, json={"name": name}).raise_for_status().json()
    )
    with httpx.Client(
        base_url=web.base_url,
        headers={"Authorization": "Bearer " + machine["apiKey"]},
        trust_env=False,
    ) as worker:
        nodes = CATALOG["nodes"] | tool_nodes(kind)
        report_inventory(worker, {"nodes": nodes})
        if unreachable:
            heartbeat = machine_heartbeat(
                nodes=list(nodes), comfyStatus="unreachable", startupIssue="comfy_connection"
            )
            worker.post("/api/v1/worker/heartbeat", json=heartbeat).raise_for_status()
    return machine["machine"]["id"]


@SCREENS
def test_switching_inpaint_machine_keeps_outer_form_and_strokes(settings, web_engine, mobile):
    graph = {
        "source": {"class_type": "LoadImage", "inputs": {"image": "source.png"}},
        "save": {"class_type": "SaveImage", "inputs": {"images": ["source", 0]}},
    }
    with open_frame_workflow(
        settings, web_engine, mobile, graph, tool_nodes("qwen-inpaint"), second_machine=True
    ) as (page, form, ids, web, _, scope):
        upload_sample(form, ids["source", "image"], "底图.png", "green", (640, 400))
        form.get_by_role("button", name="图片编辑", exact=True).click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        editor.get_by_role("button", name="AI 编辑").click()
        page.get_by_role("menuitem", name="局部重绘").click()
        surface = editor.get_by_role("group", name="遮罩画布", exact=True)
        expect(surface.locator("canvas").first).to_be_visible()
        surface.click()
        undo = editor.get_by_role("button", name="撤销", exact=True)
        expect(undo).to_be_enabled()
        selector = editor.get_by_role("combobox", name="本次执行工作机")
        selector.click()
        page.get_by_role("option", name=re.compile("重绘工作机")).click()
        expect(selector).to_have_attribute("title", "重绘工作机")
        expect(editor.get_by_role("button", name="生成", exact=True)).to_be_enabled()
        undo.click()
        expect(undo).to_be_disabled()
        expect(page.locator("#run-machine")).to_have_attribute("title", "画布工作机")
        assert not web.get("/api/v1/tasks", params=scope).json()["items"]


def test_team_tv_inpaint_from_library_saves_a_linked_copy(tv_site, web_engine, tmp_path):
    from test_outputs import run_group
    from test_worker import claim_body

    image = Image.new("RGB", (400, 320), "seagreen")
    with editing_workspace(tv_site, web_engine, 1280, True, image) as workspace:
        web, scope, page, source, _, original = workspace
        tv = web.post("/api/v1/tvs", params=scope, json={"name": "重绘"}).raise_for_status().json()
        path = "/api/v1/tvs/" + tv["id"]
        machine = (
            web.post("/api/v1/machines", params=scope, json={"name": "重绘工作机"})
            .raise_for_status()
            .json()
        )
        with httpx.Client(
            base_url=web.base_url,
            headers={"Authorization": "Bearer " + machine["apiKey"]},
            trust_env=False,
        ) as worker:
            report_inventory(worker, {"nodes": CATALOG["nodes"] | tool_nodes("qwen-inpaint")})
            page.set_default_timeout(7000)
            page.goto("/tv/" + tv["id"] + "?space=" + scope["workspace_team"])
            button(page, "全部功能").click()
            button(page, "局部重绘").click()
            button(page, "使用 样图.png").click()
            panel = page.get_by_role("region", name="局部重绘")
            expect(button(panel, "生成")).to_be_disabled()
            panel.get_by_role("group", name="遮罩画布").click()
            panel.get_by_role("textbox", name="修改要求").fill("涂红")
            assert not web.get("/api/v1/tasks", params=scope).json()["items"]
            button(panel, "生成").click()
            expect(panel.get_by_text("排队中").first).to_be_visible()
            (task,) = web.get("/api/v1/tasks", params=scope).json()["items"]
            assert task["status"] == "queued"
            assert task["inputValues"][field_id("instruction", "string_b")] == "涂红"
            assert not web.get("/api/v1/tasks").json()["items"]
            filters = scope | {"tv_id": tv["id"]}
            (queued,) = web.get("/api/v1/tasks", params=filters).raise_for_status().json()["items"]
            assert queued["id"] == task["id"]
            assert not web.get(path, params=scope).json()["tasks"]
            claim = claim_body()
            assert (
                worker.post("/api/v1/worker/claim", json=claim).json()["task"]["id"] == task["id"]
            )
            run_group(
                web,
                worker,
                task["id"],
                claim["leaseSecret"],
                media=[("png", picture("red", size=image.size), "images")],
                output_node_id="save",
            )
        expect(panel).to_have_count(0, timeout=12000)
        before_save = web.get(path, params=scope).raise_for_status().json()
        assert not before_save["outputs"] and not before_save["tasks"]
        assert len(before_save["graph"]["nodes"]) == 1
        (result,) = web.get("/api/v1/executions", params=filters).raise_for_status().json()["items"]
        assert result["taskId"] == task["id"]
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        button(editor, "滑动对比").click()
        expect(editor.locator(".image-edit-compare")).to_be_visible()
        button(editor, "滑动对比").click()
        save_new_images(page, editor, False)
        expect_editor_closed(page)
        expect(page.locator(".react-flow__node")).to_have_count(2)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        graph = web.get(path, params=scope).raise_for_status().json()["graph"]
        before, after = graph["nodes"]
        assert before["assetId"] == source["id"] != after["assetId"]
        assert [(e["source"], e["target"]) for e in graph["edges"]] == [(before["id"], after["id"])]
        assert web.get(source["media"]["src"]).content == original
        page.get_by_role("link", name="总览", exact=True).click()
        expect(page.get_by_role("button", name="查看 Qwen 局部重绘")).to_be_visible()
        page.screenshot(path=tmp_path / "overview.png", animations="disabled")
        page.get_by_role("tab", name="任务", exact=True).click()
        expect(button(page, "任务详情")).to_be_visible()
        page.get_by_role("link", name="画布", exact=True).click()
        page.reload()
        page.locator(f'.react-flow__node[data-id="{after["id"]}"] .tv-material-body').click()
        button(page, "图片编辑").click()
        expect(editor.get_by_text("400 × 320 px")).to_be_visible()


def test_inpaint_disables_generation_for_empty_masks(tv_site, web_engine):
    image = Image.new("RGB", (400, 320), "seagreen")
    with editing_workspace(tv_site, web_engine, 1200, False, image) as workspace:
        web, scope, page, *_ = workspace
        connect_image_machine(web, scope, "qwen-inpaint", "重绘工作机")
        page.get_by_role("button", name="图片编辑", exact=True).click()
        page.get_by_role("button", name="AI 编辑").click()
        page.get_by_role("menuitem", name="局部重绘").click()
        panel = page.get_by_role("region", name="局部重绘")
        surface = panel.get_by_role("group", name="遮罩画布", exact=True)
        submit = panel.get_by_role("button", name="生成", exact=True)
        hint = panel.get_by_text("请先涂出要重绘的区域。")
        expect(hint).to_be_visible()
        panel.get_by_role("radio", name="橡皮擦").click()
        surface.click()
        expect(submit).to_be_disabled()
        panel.get_by_role("radio", name="画笔").click()
        surface.click()
        expect(submit).to_be_enabled()
        panel.get_by_role("radio", name="橡皮擦").click()
        panel.get_by_role("button", name="笔刷大小").click()
        page.get_by_role("slider", name="笔刷大小").press("End")
        page.keyboard.press("Escape")
        surface.click()
        expect(hint).to_be_visible()
        expect(submit).to_be_disabled()
        panel.get_by_role("button", name="撤销", exact=True).click()
        expect(submit).to_be_enabled()
        panel.locator('input[type="file"]').set_input_files(
            {"name": "空.png", "mimeType": "image/png", "buffer": picture("black", size=image.size)}
        )
        expect(panel.get_by_text("空.png", exact=True)).to_be_visible()
        expect(hint).to_be_visible()
        expect(submit).to_be_disabled()
        assert not web.get("/api/v1/tasks").json()["items"]


def test_ai_waits_for_explicit_replacement_when_selected_machine_is_revoked(tv_site, web_engine):
    image = Image.new("RGB", (400, 320), "seagreen")
    with editing_workspace(tv_site, web_engine, 1200, False, image) as workspace:
        web, scope, page, *_ = workspace
        connect_image_machine(web, scope, "qwen-outpaint", "默认工作机")
        chosen = connect_image_machine(web, scope, "qwen-outpaint", "指定工作机")
        page.get_by_role("button", name="图片编辑", exact=True).click()
        page.get_by_role("button", name="AI 编辑").click()
        page.get_by_role("menuitem", name="智能扩图").click()
        panel = page.get_by_role("region", name="智能扩图")
        selector = panel.get_by_role("combobox", name="本次执行工作机")
        submit = panel.get_by_role("button", name="生成", exact=True)
        expect(selector).to_have_attribute("title", "默认工作机")
        selector.click()
        page.get_by_role("option", name=re.compile("指定工作机")).click()
        expect(selector).to_have_attribute("title", "指定工作机")
        expect(submit).to_be_enabled()
        web.post(f"/api/v1/machines/{chosen}/revoke").raise_for_status()
        expect(submit).to_be_disabled(timeout=15_000)
        expect(selector).to_have_text("选择在线工作机")
        selector.click()
        page.get_by_role("option", name=re.compile("默认工作机")).click()
        expect(submit).to_be_enabled()
        assert not web.get("/api/v1/tasks").json()["items"]


@SCREENS
@pytest.mark.parametrize("kind", ["qwen-inpaint", "qwen-outpaint"])
def test_ai_canvas_before_machine_connects(tv_site, web_engine, mobile, kind, tmp_path):
    inpaint = kind == "qwen-inpaint"
    label = "局部重绘" if inpaint else "智能扩图"
    image = Image.new("RGB", (400, 640), "seagreen")
    with editing_workspace(tv_site, web_engine, 320 if mobile else 1440, mobile, image) as (
        web,
        scope,
        page,
        _,
        _,
        _,
    ):
        page.get_by_role("button", name="图片编辑", exact=True).click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        editor.get_by_role("button", name="缩放", exact=True).click()
        page.get_by_role("dialog", name="缩放", exact=True).get_by_role(
            "button", name="50%"
        ).click()
        page.keyboard.press("Escape")
        uploads = []
        page.on(
            "request",
            lambda r: uploads.append(r.url) if r.method == "PUT" and "/assets/" in r.url else None,
        )
        editor.get_by_role("button", name="AI 编辑").click()
        page.get_by_role("menuitem", name=label).click()
        panel = editor.get_by_role("region", name=label)
        refresh = panel.get_by_role("button", name="刷新", exact=True)
        submit = panel.get_by_role("button", name="生成", exact=True)
        expect(refresh).to_be_visible()
        expect(submit).to_be_disabled()
        if inpaint:
            surface = panel.get_by_role("group", name="遮罩画布", exact=True)
            expect(surface.locator("canvas").first).to_be_visible()
            surface.tap() if mobile else surface.click()
            expect(panel.get_by_role("button", name="撤销", exact=True)).to_be_enabled()
        else:
            expect(panel.get_by_text("扩图尺寸 456 × 320 像素")).to_be_visible()
            panel.get_by_role("button", name="调整左边", exact=True).press("ArrowLeft")
            expect(panel.get_by_text("扩图尺寸 457 × 320 像素")).to_be_visible()
        assert panel.evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        panel.screenshot(path=tmp_path / "offline.png", animations="disabled")
        assert uploads == []
        assert not web.get("/api/v1/tasks", params=scope).json()["items"]
        name = "RTX 5090 · render-studio-workstation.example.test:8188"
        connect_image_machine(web, scope, kind, name, unreachable=inpaint)
        refresh.click()
        expect(submit).to_be_enabled()
        if inpaint:
            expect(panel.get_by_text("ComfyUI 未响应，提交后将排队等待连接恢复。")).to_be_visible()
        selector = panel.get_by_role("combobox", name="本次执行工作机")
        expect(selector).to_have_attribute("title", name)
        fields = panel.locator(".image-ai-parameters > .run-fields")
        assert fields.evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        assert selector.evaluate(
            "e => e.querySelector('svg').getBoundingClientRect().right <= e.closest('.run-fields').getBoundingClientRect().right"
        )
        selector.click()
        expect(page.get_by_role("option", name=re.compile("RTX 5090"))).to_be_in_viewport()
        page.keyboard.press("Escape")
        panel.get_by_role("button", name="高级参数", exact=True).click()
        assert fields.evaluate("e => e.scrollWidth <= e.clientWidth + 1")
        panel.get_by_role("textbox").first.fill("保持原有的纹理和光照")
        assert uploads == []
        if not inpaint:
            expect(panel.get_by_text("扩图尺寸 464 × 320 像素")).to_be_visible()
        panel.screenshot(path=tmp_path / "connected.png", animations="disabled")
        inputs = generate(page, panel)
        assert inputs[field_id("instruction", "string_b")] == "保持原有的纹理和光照"
        assert len(web.get("/api/v1/tasks", params=scope).json()["items"]) == 1
        if inpaint:
            assert len(uploads) == 2
            asset_id = inputs[field_id("mask", "image")]["assetId"]
            asset = web.get("/api/v1/assets/" + asset_id, params=scope).raise_for_status().json()
            assert not asset["savedAt"]
            mask = Image.open(BytesIO(web.get(asset["media"]["src"]).content)).convert("L")
            assert mask.size == (200, 320)
            assert mask.getpixel((100, 160)) == 255 and mask.getpixel((0, 0)) == 0
        else:
            assert len(uploads) == 1
            assert inputs[field_id("canvas", "left")] == 136
            assert inputs[field_id("canvas", "right")] == 128
