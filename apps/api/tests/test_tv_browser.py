"""在浏览器中验证 TV 的常规入口、画布手势和共享参数面板。"""

import re
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import pytest
from helpers import serve_test_app
from httpx import Client
from official_test_support import (
    OWNER,
    TOKEN,
    asset,
    complete_official_outputs,
    image_bytes,
    register,
)
from PIL import Image, ImageChops
from playwright.sync_api import expect
from pydantic import SecretStr
from test_tv import choice, edge, node, publish_result, published, save_canvas, start, wav

WEB_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"


@pytest.fixture
def tv_site(settings):
    assert (WEB_DIST / "index.html").is_file()
    settings = settings.model_copy(
        update={
            "static_dir": WEB_DIST,
            "official_owner": OWNER,
            "worker_service_tokens": {"official": SecretStr(TOKEN)},
        }
    )
    with serve_test_app(settings) as (origin, client):
        auth = register(client, OWNER)
        workflow = published(
            client,
            "tv-web",
            [
                {
                    "name": "preview_prompt",
                    "kind": "string",
                    "label": "工作流提示词",
                    "default": "",
                },
                {
                    "name": "negative_prompt",
                    "kind": "string",
                    "label": "避免出现的内容",
                    "default": "",
                    "primary": False,
                    "optional": True,
                },
                {"name": "prompt", "kind": "string", "label": "提示词", "default": ""},
                {"name": "reference", "kind": "image", "label": "参考图", "optional": True},
                {"name": "duration", "kind": "integer", "label": "时长", "default": 5},
            ],
            additional_outputs=["audio"],
            config={"media": {"image": {"kind": "image", "fields": ["reference"], "min_items": 1}}},
            layout=[{"fieldId": "preview_prompt", "section": "hidden"}],
        )
        client.put(
            f"/api/v1/assets/{uuid4()}",
            params={"filename": "原始素材.png", "save_to_library": "true"},
            headers={"Content-Type": "application/octet-stream"},
            content=image_bytes("orange", size=(64, 36)),
        ).raise_for_status()
        yield origin, auth, workflow, client


def tv_page(
    browser, origin, auth, width, height, *, mobile=False, service_workers="allow", density=1
):
    context = browser.new_context(
        viewport={"width": width, "height": height},
        locale="zh-CN",
        has_touch=mobile,
        is_mobile=mobile,
        device_scale_factor=density,
        service_workers=service_workers,
    )
    response = context.request.post(
        origin + "/api/v1/auth/login", data=auth, headers={"Origin": origin}
    )
    assert response.ok
    context.set_default_timeout(9000)
    page = context.new_page()
    page.goto(origin)
    page.get_by_role("link", name="TV", exact=True).click()
    page.get_by_role("button", name="新建 TV").click()
    create = page.get_by_role("dialog", name="新建 TV", exact=True)
    create.get_by_role("textbox", name="名称", exact=True).fill("未命名 TV")
    create.get_by_role("button", name="新建 TV", exact=True).click()
    expect(page.locator(".tv-scene")).to_be_visible()
    expect(page.locator(".app-header")).to_be_hidden()
    return page


def drag(page, start, end, *, button="left"):
    page.mouse.move(*start)
    page.mouse.down(button=button)
    page.mouse.move(*end, steps=16)
    page.mouse.up(button=button)


def touch_drag(page, start, end):
    touch = page.context.new_cdp_session(page)
    left, top = start
    right, bottom = end
    touch.send(
        "Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": left, "y": top}]}
    )
    for step in range(1, 9):
        x = left + (right - left) * step / 8
        y = top + (bottom - top) * step / 8
        touch.send(
            "Input.dispatchTouchEvent", {"type": "touchMove", "touchPoints": [{"x": x, "y": y}]}
        )
    touch.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    touch.detach()


def canvas_node(page, kind):
    return page.locator(".react-flow__node").filter(
        has=page.get_by_role("article", name=kind, exact=True)
    )


def center(locator):
    box = locator.bounding_box()
    assert box
    return box["x"] + box["width"] / 2, box["y"] + box["height"] / 2


@pytest.mark.parametrize("width", [1280, 320])
def test_tv_management_uses_the_workspace_record_flow(tv_site, web_engine, width, tmp_path):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 844, mobile=width < 700)
        url = page.url
        canvas = page.locator(".tv-flow")
        expect(canvas).to_have_attribute("data-grid-style", "dots")
        page.get_by_role("button", name="画布设置", exact=True).click()
        with page.expect_response(lambda response: response.request.method == "PUT") as saved:
            page.get_by_role("radio", name="线", exact=True).click()
        assert saved.value.json()["graph"]["gridStyle"] == "lines"
        page.reload()
        expect(canvas).to_have_attribute("data-grid-style", "lines")
        actions = page.get_by_role("button", name="TV 操作", exact=True)
        actions.click()
        page.get_by_role("menuitem", name="编辑 TV", exact=True).click()
        edit = page.get_by_role("dialog", name="编辑 TV", exact=True)
        edit.get_by_role("textbox", name="名称", exact=True).fill("广告故事板")
        edit.get_by_role("textbox", name="简介（选填）", exact=True).fill("镜头与旁白")
        edit.get_by_role("button", name="保存", exact=True).click()
        expect(page.get_by_role("heading", name="广告故事板", exact=True)).to_be_visible()

        other = client.post("/api/v1/tvs", json={"name": "剪辑分镜"}).raise_for_status().json()
        switch = page.get_by_role("button", name="切换 TV", exact=True)
        page.get_by_role("button", name=re.compile("^重命名 TV")).click()
        page.get_by_role("textbox", name="名称").fill("广告故事板二")
        switch.click()
        page.get_by_role("menuitemradio", name="剪辑分镜", exact=True).click()
        expect(page).to_have_url(f"{origin}/tv/{other['id']}")
        switch.click()
        page.get_by_role("menuitemradio", name="广告故事板二", exact=True).click()
        expect(page).to_have_url(url)
        tv = client.get(f"/api/v1/tvs/{url.rsplit('/', 1)[-1]}").raise_for_status().json()
        portrait = asset(client, image_bytes("orange", size=(96, 144)), "故事板封面.png")
        save_canvas(client, tv, [node("image", assetId=portrait)]).raise_for_status()
        page.reload()

        def confirm(action):
            actions.click()
            page.get_by_role("menuitem", name=action, exact=True).click()
            page.get_by_role("alertdialog").get_by_role("button", name=action, exact=True).click()

        confirm("归档 TV")
        expect(page.get_by_text("已归档", exact=True)).to_be_visible()
        expect(page.get_by_role("button", name="添加节点", exact=True)).to_have_count(0)
        page.get_by_role("button", name="返回 TV", exact=True).click()
        expect(page).to_have_url(f"{origin}/tv?archived=1")
        record = page.get_by_role("link", name="广告故事板二", exact=True)
        expect(record.get_by_text("镜头与旁白", exact=True)).to_be_visible()
        expect(record.locator('img[data-loaded="true"]')).to_be_visible()
        page.evaluate("document.documentElement.style.setProperty('--radius-default', '24px')")
        expect(record).to_have_css("border-radius", "24px")
        expect(record.locator(".media-card-surface")).to_have_css("border-radius", "0px")
        expect(record.locator(".project-card-summary")).to_have_css("border-top-width", "0px")
        page.screenshot(path=tmp_path / "tv-gallery.png", animations="disabled")
        search = page.get_by_role("searchbox", name="搜索 TV 名称", exact=True)
        search.fill("无匹配")
        expect(record).to_have_count(0)
        search.fill("广告")
        record.click()
        expect(page).to_have_url(url)
        confirm("恢复 TV")
        expect(page.get_by_role("button", name="添加节点", exact=True)).to_be_visible()
        page.screenshot(path=tmp_path / "tv-management.png", animations="disabled")
        actions.click()
        page.get_by_role("menuitem", name="删除 TV", exact=True).click()
        page.get_by_role("alertdialog", name="删除 TV").get_by_role(
            "button", name="确认删除"
        ).click()
        expect(page).to_have_url(f"{origin}/tv")
        expect(record).to_have_count(0)
        page.locator(".ui-toast").get_by_role("button", name="撤销", exact=True).click()
        expect(record).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def test_shared_tv_stays_in_its_workspace_when_switching(tv_site, web_engine, tmp_path):
    origin, _, _, owner = tv_site
    owner_id = owner.get("/api/v1/auth/session").raise_for_status().json()["user"]["id"]
    with Client(base_url=origin, headers={"Origin": origin}, trust_env=False) as viewer:
        auth = register(viewer, "tv-shared-reader")
    owner.put("/api/v1/workspace/shares/by-name/tv-shared-reader").raise_for_status()
    reference = asset(owner, image_bytes("green"), "私有参考图.png")
    first, second = [
        owner.post("/api/v1/tvs", json={"name": name}).raise_for_status().json()
        for name in ["共享画布一", "共享画布二"]
    ]
    save_canvas(owner, first, [node("image", assetId=reference)]).raise_for_status()
    base = f"{origin}/workspace/shared/{owner_id}"

    with web_engine.launch() as browser:
        context = browser.new_context(
            viewport={"width": 320, "height": 844}, locale="zh-CN", has_touch=True, is_mobile=True
        )
        assert context.request.post(
            f"{origin}/api/v1/auth/login", data=auth, headers={"Origin": origin}
        ).ok
        page = context.new_page()
        page.goto(f"{base}/favorites")
        page.get_by_role("link", name="TV", exact=True).click()
        expect(page).to_have_url(f"{base}/tv")
        expect(page.get_by_role("button", name="新建 TV", exact=True)).to_have_count(0)
        page.get_by_role("link", name="共享画布一", exact=True).click()
        expect(page).to_have_url(f"{base}/tv/{first['id']}")
        expect(canvas_node(page, "图片")).to_have_count(1)
        expect(page.get_by_role("button", name="TV 操作", exact=True)).to_have_count(0)
        expect(page.get_by_role("button", name="添加节点", exact=True)).to_have_count(0)
        page.get_by_role("button", name="节点定位", exact=True).tap()
        locator = page.get_by_role("region", name="节点定位", exact=True)
        entry = locator.get_by_role("button", name="私有参考图.png", exact=True)
        assert entry.locator("img").evaluate(
            "async image => { await image.decode(); return image.naturalWidth; }"
        )
        entry.tap()
        expect(locator).to_be_hidden()
        expect(canvas_node(page, "图片")).to_have_class(re.compile(r"\bselected\b"))
        page.get_by_role("link", name="总览", exact=True).click()
        assets = page.get_by_role("tab", name="参考素材", exact=True)
        assets.click()
        page.get_by_role("button", name="预览 私有参考图.png", exact=True).click()
        preview = page.get_by_role("dialog", name="私有参考图.png")
        image = preview.get_by_role("img", name="私有参考图.png")
        assert image.evaluate("async image => { await image.decode(); return image.naturalWidth; }")
        preview.get_by_role("button", name="关闭", exact=True).click()
        switch = page.get_by_role("button", name="切换 TV", exact=True)
        switch.click()
        page.get_by_role("menuitemradio", name="共享画布二", exact=True).click()
        expect(page).to_have_url(f"{base}/tv/{second['id']}?view=overview&tab=assets")
        expect(assets).to_have_attribute("aria-selected", "true")
        heading = page.get_by_role("heading", name="共享画布二", exact=True)
        expect(heading).to_be_visible()
        assert heading.evaluate("element => element.scrollWidth <= element.clientWidth")
        page.screenshot(path=tmp_path / "tv-shared-overview.png", animations="disabled")
        page.get_by_role("link", name="返回 TV", exact=True).click()
        expect(page).to_have_url(f"{base}/tv")


@pytest.mark.parametrize("width", [1440, 390])
def test_unrun_private_workflow_creates_a_connected_target(tv_site, graph, web_engine, width):
    origin, auth, _, client = tv_site
    draft = (
        client.post("/api/v1/workflows", json={"name": "人像草稿", "graph": graph})
        .raise_for_status()
        .json()
    )
    canvas = client.post("/api/v1/tvs", json={"name": "草稿画布"}).raise_for_status().json()
    save_canvas(client, canvas, [node("text", text="一张人像", x=40, y=160)]).raise_for_status()
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 844, mobile=width < 700)
        page.goto(f"{origin}/tv/{canvas['id']}")
        canvas_node(page, "文本").click()
        page.get_by_role("button", name="选择工作流", exact=True).click()
        outputs = page.get_by_role("dialog", name="选择工作流")
        expect(outputs.get_by_text("仅显示可输出文本的工作流。", exact=True)).to_be_visible()
        expect(
            outputs.get_by_text("公共工作流中暂无可输出文本的工作流。", exact=True)
        ).to_be_visible()
        outputs.get_by_role("button", name="关闭", exact=True).click()
        page.get_by_role("button", name="用此素材生成", exact=True).click()
        picker = page.get_by_role("dialog", name="用此素材生成")
        scope = picker.get_by_role("combobox")
        expect(scope).to_have_text("公共工作流")
        expect(picker.get_by_role("button", name=draft["name"], exact=True)).to_have_count(0)
        scope.click()
        page.get_by_role("option", name="当前空间的工作流").click()
        picker.get_by_role("button", name=draft["name"], exact=True).click()
        page.get_by_role("dialog", name="选择输出节点类型").get_by_role(
            "button", name="图片"
        ).click()
        expect(page.locator(".react-flow__edge")).to_have_count(1)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        page.reload()
        target = canvas_node(page, "图片")
        expect(target).to_have_count(1)
        doc = client.get(f"/api/v1/tvs/{canvas['id']}").raise_for_status().json()
        assert doc["workflows"][draft["versionId"]]["published"] is False
        assert doc["graph"]["nodes"][1]["workflow"]["versionId"] == draft["versionId"]


@pytest.mark.parametrize("edit_prompt", [False, True], ids=["retry-same-input", "new-input"])
def test_tv_retries_only_the_same_generation_after_a_lost_response(
    tv_site, web_engine, edit_prompt
):
    origin, auth, _, client = tv_site
    workflow = published(
        client,
        "tv-generation-retry",
        [{"name": "prompt", "kind": "string", "label": "提示词", "default": "海报"}],
        operation="image",
    )
    target = node("image", x=200, y=260, workflow=choice(workflow))
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900, service_workers="block")
        tv_id = page.url.rsplit("/", 1)[-1]
        path = f"/api/v1/tvs/{tv_id}"
        tv = client.get(path).raise_for_status().json()
        save_canvas(client, tv, [target]).raise_for_status()
        page.reload()
        canvas_node(page, "图片").click()
        panel = page.get_by_role("region", name="生成面板")
        prompt = panel.get_by_role("textbox", name="提示词")
        generate = panel.get_by_role("button", name="生成", exact=True)
        prompt.fill("第一次提示词")
        expect(page.locator(".tv-save-status")).to_have_text("已保存")

        endpoint = f"{path}/nodes/{target['id']}/generate"
        original_task = None

        def lose_response(route):
            nonlocal original_task
            response = route.fetch()
            assert response.status == 201, response.text()
            original_task = response.json()
            route.fulfill(status=502, json={"detail": "生成响应暂时无法读取"})

        page.route(f"**{endpoint}", lose_response, times=1)
        with page.expect_response(
            lambda response: response.url.endswith(endpoint) and response.status == 502
        ):
            generate.click()
        expect(generate).to_be_enabled()
        assert original_task is not None
        assert original_task["inputValues"]["prompt"] == "第一次提示词"
        complete_official_outputs(client, original_task, [("first.png", image_bytes("orange"))])

        if edit_prompt:
            prompt.fill("第二次提示词")
        else:
            page.get_by_role("button", name=re.compile("^重命名 TV")).click()
            title = page.get_by_role("textbox", name="名称")
            title.fill("只改画布名称")
            title.press("Enter")
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        with page.expect_response(lambda response: response.url.endswith(endpoint)) as second:
            generate.click()

        response = second.value
        task = response.json()
        history = client.get("/api/v1/tasks", params={"tv_id": tv_id}).raise_for_status().json()
        if edit_prompt:
            assert response.status == 201
            assert task["id"] != original_task["id"]
            assert task["inputValues"]["prompt"] == "第二次提示词"
            assert len(history["items"]) == 2
        else:
            assert response.status == 200
            assert task["id"] == original_task["id"]
            assert len(history["items"]) == 1


@pytest.mark.parametrize("width", [1440, 320])
@pytest.mark.parametrize(
    "layout",
    ["横向流程", "分支归拢", "流程分行", "纵向流程", "紧凑网格"],
    ids=["horizontal", "branches", "rows", "vertical", "grid"],
)
def test_tv_arranges_nodes_and_saves_one_edit(tv_site, web_engine, width, layout):
    origin, auth, workflow, client = tv_site
    group = node("group", name="参考帧", x=1140, y=400, width=520, height=420)
    first = node("image", parentId=group["id"], x=270, y=300, width=180, height=120)
    last = node("image", parentId=group["id"], x=25, y=70, width=200, height=150)
    prompt = node("text", x=560, y=-300, text="一只白兔走过草地")
    video = node("video", x=-500, y=570, workflow=choice(workflow))
    note = node("text", x=1820, y=0, text="独立笔记")
    nodes = [video, first, note, group, last, prompt]
    edges = [edge(prompt, video), edge(first, video), edge(last, video)]

    with web_engine.launch() as browser:
        mobile = width < 700
        page = tv_page(browser, origin, auth, width, 760, mobile=mobile)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        arrange = page.get_by_role("button", name="重排节点", exact=True)
        expect(arrange).to_be_disabled()
        tv = client.get(path).raise_for_status().json()
        original = save_canvas(client, tv, nodes, edges).raise_for_status().json()["graph"]
        page.reload()

        def saved_graph():
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
            return client.get(path).raise_for_status().json()["graph"]

        if mobile:
            assert arrange.bounding_box()["height"] >= 44
        panel = page.get_by_role("complementary", name="重排节点")
        layouts = panel.get_by_role("radiogroup", name="排列方式")
        horizontal = layouts.get_by_role("radio", name="横向流程", exact=True)
        vertical = layouts.get_by_role("radio", name="纵向流程", exact=True)
        chosen_layout = layouts.get_by_role("radio", name=layout, exact=True)
        cancel = panel.get_by_role("button", name="取消", exact=True)
        apply = panel.get_by_role("button", name="应用重排", exact=True)
        undo = page.get_by_role("button", name="撤销", exact=True)

        def activate(control):
            (control.tap if mobile else control.click)()

        def apply_layout():
            activate(arrange)
            expect(horizontal).to_be_checked()
            activate(chosen_layout)
            expect(chosen_layout).to_be_checked()
            activate(apply)
            expect(panel).to_be_hidden()

        video_node = page.locator(f'.react-flow__node[data-id="{video["id"]}"]')
        original_transform = video_node.evaluate("element => getComputedStyle(element).transform")
        activate(arrange)
        expect(panel).to_be_in_viewport(ratio=0.99)
        expect(layouts.get_by_role("radio")).to_have_count(6)
        expect(layouts.locator(".tv-arrange-diagram")).to_have_count(6)
        expect(apply).to_be_in_viewport(ratio=1)
        expect(horizontal).to_be_checked()
        activate(vertical)
        expect(vertical).to_be_checked()
        expect(video_node).not_to_have_css("transform", original_transform)
        assert saved_graph() == original
        activate(cancel)
        expect(panel).to_be_hidden()
        expect(video_node).to_have_css("transform", original_transform)
        expect(undo).to_be_disabled()
        assert saved_graph() == original

        apply_layout()
        expect(page.locator(".react-flow__node")).to_have_count(len(nodes))
        for item in nodes:
            expect(page.locator(f'.react-flow__node[data-id="{item["id"]}"]')).to_be_in_viewport(
                ratio=0.99
            )
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        arranged = saved_graph()
        assert arranged["edges"] == original["edges"]
        arranged_nodes = {item["id"]: item for item in arranged["nodes"]}
        for item in (video, last, note, first, prompt):
            before = next(node for node in original["nodes"] if node["id"] == item["id"])
            after = arranged_nodes[item["id"]]
            assert dict(after, x=before["x"], y=before["y"]) == before
        arranged_group = arranged_nodes[group["id"]]
        arranged_first = arranged_nodes[first["id"]]
        arranged_last = arranged_nodes[last["id"]]
        arranged_video = arranged_nodes[video["id"]]
        arranged_prompt = arranged_nodes[prompt["id"]]
        assert arranged_last["x"] + last["width"] < arranged_group["width"]
        assert arranged_last["y"] + last["height"] < arranged_group["height"]
        if layout in {"横向流程", "分支归拢", "流程分行"}:
            assert arranged_first["x"] == arranged_last["x"] > 0
            assert arranged_first["y"] + first["height"] < arranged_last["y"]
            assert arranged_group["x"] + arranged_group["width"] < arranged_video["x"]
            assert arranged_prompt["x"] < arranged_video["x"]
            if layout == "流程分行":
                assert (
                    arranged_nodes[note["id"]]["y"] > arranged_group["y"] + arranged_group["height"]
                )
        elif layout == "纵向流程":
            assert arranged_first["y"] == arranged_last["y"] > 0
            assert arranged_first["x"] + first["width"] < arranged_last["x"]
            assert arranged_group["y"] + arranged_group["height"] < arranged_video["y"]
            assert arranged_prompt["y"] < arranged_video["y"]
        else:
            roots = [item for item in arranged_nodes.values() if not item["parentId"]]
            assert 1 < len({item["x"] for item in roots}) < len(roots)
            assert min(item["y"] for item in roots) == 0

        # 只有布局实际变化时才创建编辑历史条目。
        apply_layout()
        undo.click()
        expect(undo).to_be_disabled()
        assert saved_graph()["nodes"] == original["nodes"]

        page.get_by_role("button", name="重做", exact=True).click()
        assert saved_graph()["nodes"] == arranged["nodes"]
        page.reload()
        expect(canvas_node(page, "视频")).to_be_in_viewport()


@pytest.mark.parametrize(("width", "height"), [(1440, 900), (320, 640)], ids=["desktop", "mobile"])
def test_tv_arrangement_preview_compares_and_restores_or_applies_once(
    tv_site, web_engine, width, height, tmp_path
):
    origin, auth, _, client = tv_site
    reference = asset(client, image_bytes("#3d6259", size=(160, 100)), "共用参考.png")
    group = node("group", name="候选版本", x=452, y=188, width=328, height=308)
    source = node("image", name="共用参考", assetId=reference, x=88, y=164, width=160)
    first = node("text", name="版本一", text="短版本", x=36, y=30, parentId=group["id"])
    second = node("text", name="版本二", text="另一版", x=64, y=192, parentId=group["id"])
    output = node("video", name="预览成品", x=284, y=540, width=216, height=132)
    nodes = [group, source, first, second, output]
    links = [edge(source, first), edge(source, second), edge(first, output), edge(second, output)]
    mobile = width < 700

    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"

        def read():
            return client.get(path).raise_for_status().json()

        tv = read()
        original = (
            client.put(
                path,
                json={
                    "name": tv["name"],
                    "revision": tv["revision"],
                    "graph": {
                        **tv["graph"],
                        "nodes": nodes,
                        "edges": links,
                        "viewport": {"x": 37, "y": -18, "zoom": 0.75},
                    },
                },
            )
            .raise_for_status()
            .json()
        )
        page.reload()
        writes = []

        def record_write(request):
            if request.method == "PUT" and request.url == origin + path:
                writes.append(request)

        page.on("request", record_write)
        trigger = page.get_by_role("button", name="重排节点", exact=True)
        panel = page.get_by_role("complementary", name="重排节点")
        modes = panel.get_by_role("radiogroup", name="排列方式")
        vertical = modes.get_by_role("radio", name="纵向流程")
        spacing = panel.get_by_role("radiogroup", name="节点间距")
        spacious = spacing.get_by_role("radio", name="宽松")
        original_view = panel.get_by_role("radio", name="原始布局", exact=True)
        preview_view = panel.get_by_role("radio", name="重排预览", exact=True)
        cancel = panel.get_by_role("button", name="取消", exact=True)
        apply = panel.get_by_role("button", name="应用重排", exact=True)
        undo = page.get_by_role("button", name="撤销", exact=True)
        scene = page.locator(".tv-scene")
        viewport = scene.locator(".react-flow__viewport")
        status = page.locator(".tv-save-status")
        member = canvas_node(page, "版本一")
        group_node = scene.locator(f'.react-flow__node[data-id="{group["id"]}"]')
        wire = scene.get_by_test_id(f"rf__edge-{links[0]['id']}").locator(".react-flow__edge-path")

        def activate(control):
            (control.tap if mobile else control.click)()

        def transform(locator):
            return locator.evaluate("element => getComputedStyle(element).transform")

        def expect_restored():
            expect(panel).to_be_hidden()
            expect(trigger).to_be_focused()
            expect(viewport).to_have_css("transform", initial_view)
            expect(group_node).to_have_css("transform", initial_group)
            expect(member).to_have_css("transform", initial_member)
            expect(wire).to_have_attribute("d", initial_wire)
            expect(undo).to_be_disabled()
            expect(status).to_have_text("已保存")
            assert read()["graph"] == original["graph"]
            assert writes == []

        def expect_uncovered():
            expect(group_node).to_be_in_viewport(ratio=0.99)
            group_box = group_node.bounding_box()
            panel_box = panel.bounding_box()
            if mobile:
                assert group_box["y"] + group_box["height"] < panel_box["y"]
            else:
                assert group_box["x"] + group_box["width"] < panel_box["x"]

        expect(wire).to_have_attribute("d", re.compile("^M.*C"))
        initial_wire = wire.get_attribute("d")
        initial_group, initial_member, initial_view = map(transform, (group_node, member, viewport))
        activate(trigger)
        expect(panel.get_by_role("combobox", name="重排范围")).to_have_text("整张画布")
        expect(panel.get_by_text("5 个节点", exact=True)).to_be_visible()
        expect(preview_view).to_be_checked()
        expect(wire).not_to_have_attribute("d", initial_wire)
        expect(group_node).not_to_have_css("transform", initial_group)
        cards = modes.get_by_role("radio")
        expect(cards).to_have_count(6)
        card_positions = cards.evaluate_all(
            "cards => cards.map(card => [card.offsetLeft, card.offsetTop])"
        )
        assert len({x for x, _ in card_positions}) == 2
        assert len({y for _, y in card_positions}) == 3
        assert card_positions[0][1] == card_positions[1][1]
        expect(modes.locator(".tv-arrange-diagram")).to_have_count(6)
        canvas = scene.bounding_box()
        floating_panel = panel.bounding_box()
        assert canvas["width"] == pytest.approx(width, abs=1)
        assert canvas["height"] == pytest.approx(height, abs=1)
        assert 0 < floating_panel["x"] < floating_panel["x"] + floating_panel["width"] < width
        assert 0 < floating_panel["y"] < floating_panel["y"] + floating_panel["height"] < height
        if mobile:
            assert floating_panel["y"] >= 160
            for control in (apply, cancel, panel.get_by_role("button", name="收起", exact=True)):
                assert control.bounding_box()["height"] >= 44
        else:
            assert floating_panel["x"] > width / 2
        expect_uncovered()
        expect(apply).to_be_in_viewport(ratio=1)
        expect(cancel).to_be_in_viewport(ratio=1)

        horizontal_group = transform(group_node)
        activate(vertical)
        expect(group_node).not_to_have_css("transform", horizontal_group)
        standard_group = transform(group_node)
        activate(spacious)
        expect(group_node).not_to_have_css("transform", standard_group)
        preview_group, preview_member = map(transform, (group_node, member))
        expect(wire).not_to_have_attribute("d", initial_wire)
        activate(original_view)
        expect(original_view).to_be_checked()
        expect(group_node).to_have_css("transform", initial_group)
        expect(member).to_have_css("transform", initial_member)
        expect(wire).to_have_attribute("d", initial_wire)
        expect(vertical).to_be_checked()
        expect(spacious).to_be_checked()
        activate(preview_view)
        expect(group_node).to_have_css("transform", preview_group)
        expect(member).to_have_css("transform", preview_member)
        expect_uncovered()
        page.screenshot(path=tmp_path / f"tv-arrangement-preview-{width}.png")

        if mobile:
            activate(panel.get_by_role("button", name="收起", exact=True))
            expect(modes).to_be_hidden()
            folded_top = panel.bounding_box()["y"]
            assert folded_top >= floating_panel["y"] + 96
            expect_uncovered()
            expect(apply).to_be_in_viewport(ratio=1)
            expect(cancel).to_be_in_viewport(ratio=1)
            page.screenshot(path=tmp_path / "tv-arrangement-preview-collapsed-320.png")
            if web_engine.name == "chromium":
                y = folded_top - 24
                camera = transform(viewport)
                touch_drag(page, (12, y), (108, y - 28))
                expect(viewport).not_to_have_css("transform", camera)
            activate(panel.get_by_role("button", name="展开", exact=True))
            expect(vertical).to_be_checked()
            expect(spacious).to_be_checked()
        else:
            camera = transform(viewport)
            drag(page, (12, height - 70), (156, height - 100))
            expect(viewport).not_to_have_css("transform", camera)

        activate(cancel)
        expect_restored()
        activate(trigger)
        expect(preview_view).to_be_checked()
        activate(panel.get_by_role("button", name="关闭", exact=True))
        expect_restored()
        if not mobile:
            activate(trigger)
            page.keyboard.press("Escape")
            expect_restored()

        activate(trigger)
        activate(vertical)
        expect(group_node).to_have_css("transform", standard_group)
        if mobile:
            activate(panel.get_by_role("button", name="收起", exact=True))
        expect(wire).not_to_have_attribute("d", initial_wire)
        committed_group, committed_member = map(transform, (group_node, member))
        activate(original_view)
        activate(apply)
        expect(panel).to_be_hidden()
        expect(status).to_have_text("已保存")
        expect(group_node).to_have_css("transform", committed_group)
        expect(member).to_have_css("transform", committed_member)
        result = read()
        assert len(writes) == 1
        assert result["revision"] == original["revision"] + 1
        assert result["graph"]["edges"] == links
        assert result["graph"]["nodes"][2]["parentId"] == group["id"]
        activate(undo)
        expect(undo).to_be_disabled()
        expect(status).to_have_text("已保存")
        assert len(writes) == 2
        assert read()["graph"]["nodes"] == original["graph"]["nodes"]


@pytest.mark.parametrize("width", [1440, 320])
def test_tv_comparison_layout_aligns_different_length_versions(
    tv_site, web_engine, width, tmp_path
):
    origin, auth, _, client = tv_site
    source, first, second, long_result, short, short_result = [
        node("image", name=name, x=x, y=y, width=card_width, height=card_height)
        for name, x, y, card_width, card_height in [
            ("共同参考", 370, 260, 112, 120),
            ("版本一首帧", 820, 540, 130, 100),
            ("版本一修订", 220, 0, 120, 90),
            ("版本一成品", 670, 240, 130, 150),
            ("版本二首帧", 400, 450, 95, 130),
            ("版本二成品", 20, 400, 140, 80),
        ]
    ]
    nodes = [short_result, first, long_result, source, short, second]
    edges = [
        edge(source, first),
        edge(first, second),
        edge(second, long_result),
        edge(source, short),
        edge(short, short_result),
    ]
    mobile = width < 700
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 640, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        original = save_canvas(client, tv, nodes, edges).raise_for_status().json()["graph"]
        page.reload()
        trigger = page.get_by_role("button", name="重排节点", exact=True)
        panel = page.get_by_role("complementary", name="重排节点")
        mode = panel.get_by_role("radio", name="同源对比", exact=True)
        apply = panel.get_by_role("button", name="应用重排", exact=True)

        def activate(control):
            (control.tap if mobile else control.click)()

        for attempt in range(2):
            activate(trigger)
            expect(panel.get_by_role("radio", name="横向流程", exact=True)).to_be_checked()
            if attempt == 0:
                grid = panel.get_by_role("radio", name="紧凑网格", exact=True)
                activate(grid)
                expect(grid).to_be_checked()
                columns = panel.get_by_role("combobox", name="列数", exact=True)
                expect(columns).to_have_text("自动")
                activate(columns)
                activate(page.get_by_role("option", name="2 列", exact=True))
                expect(columns).to_have_text("2 列")
                expect(apply).to_be_in_viewport(ratio=1)
                page.screenshot(path=tmp_path / f"tv-grid-panel-{width}.png")
            expect(mode).to_have_accessible_description("共用来源，成品右对齐。")
            expect(mode.locator(".tv-arrange-diagram-node")).to_have_count(6)
            activate(mode)
            expect(mode.locator(".tv-arrange-diagram")).to_be_in_viewport(ratio=0.99)
            expect(mode).to_be_checked()
            expect(apply).to_be_in_viewport(ratio=1)
            if attempt == 0:
                page.screenshot(path=tmp_path / f"tv-compare-panel-{width}.png")
            activate(apply)
            expect(panel).to_be_hidden()
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
            graph = client.get(path).raise_for_status().json()["graph"]
            assert graph["edges"] == edges
            by_id = {item["id"]: item for item in graph["nodes"]}
            if attempt == 0:
                arranged = graph["nodes"]
            else:
                assert graph["nodes"] == arranged
            root, a, b, end_a, c, end_b = [
                by_id[item["id"]]
                for item in (source, first, second, long_result, short, short_result)
            ]
            assert root["x"] < a["x"] == c["x"] < b["x"] < end_a["x"] == end_b["x"]
            first_row = [item["y"] + item["height"] / 2 for item in (a, b, end_a)]
            second_row = [item["y"] + item["height"] / 2 for item in (c, end_b)]
            assert max(first_row) == min(first_row)
            assert second_row[0] == second_row[1] != first_row[0]
        expect(page.locator(".react-flow__edge-path")).to_have_count(len(edges))
        for link in edges:
            line = page.get_by_test_id(f"rf__edge-{link['id']}").locator(".react-flow__edge-path")
            ends = line.evaluate(
                "path => [0, path.getTotalLength()].map(length => path.getPointAtLength(length).x)"
            )
            left = by_id[link["source"]]
            assert ends == pytest.approx(
                [left["x"] + left["width"], by_id[link["target"]]["x"]], abs=1
            )
        page.screenshot(path=tmp_path / f"tv-compare-canvas-{width}.png")
        undo = page.get_by_role("button", name="撤销", exact=True)
        activate(undo)
        expect(undo).to_be_disabled()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert client.get(path).raise_for_status().json()["graph"]["nodes"] == original["nodes"]


def test_tv_arrange_selection_uses_column_and_spacing_options(tv_site, web_engine):
    origin, auth, _, client = tv_site
    wide = node("image", name="横图", x=120, y=250, width=168, height=96)
    tall = node("image", name="竖图", x=470, y=320, width=92, height=160)
    unselected = node("video", name="独立视频", x=950, y=410, width=180, height=120)
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 760)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        original = (
            save_canvas(
                client, client.get(path).raise_for_status().json(), [wide, tall, unselected]
            )
            .raise_for_status()
            .json()["graph"]
        )
        page.reload()
        canvas_node(page, "横图").click()
        canvas_node(page, "竖图").click(modifiers=["Shift"])
        expect(page.locator(".react-flow__node.selected")).to_have_count(2)
        trigger = page.get_by_role("button", name="重排节点", exact=True)
        panel = page.get_by_role("complementary", name="重排节点")

        def choose(field, option):
            panel.get_by_role("combobox", name=field, exact=True).click()
            page.get_by_role("option", name=option, exact=True).click()

        for preset, gap in (("紧凑", 12), ("宽松", 36)):
            trigger.click()
            panel.get_by_role("radio", name="紧凑网格").click()
            panel.get_by_role("radio", name=preset, exact=True).click()
            choose("重排范围", "仅选中节点")
            expect(panel.get_by_text("2 个节点", exact=True)).to_be_visible()
            choose("列数", "1 列")
            panel.get_by_role("button", name="应用重排").click()
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
            saved = client.get(path).raise_for_status().json()["graph"]
            assert saved["viewport"] == original["viewport"]
            assert saved["nodes"][2] == original["nodes"][2]
            a, b = sorted(saved["nodes"][:2], key=lambda item: item["y"])
            assert a["x"] == b["x"] == min(wide["x"], tall["x"])
            assert b["y"] - a["y"] - a["height"] == gap
            undo = page.get_by_role("button", name="撤销", exact=True)
            undo.click()
            expect(undo).to_be_disabled()
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
            assert client.get(path).raise_for_status().json()["graph"]["nodes"] == original["nodes"]


@pytest.mark.parametrize("width", [1440, 320])
def test_tv_horizontal_layout_contains_a_long_group(tv_site, web_engine, width):
    origin, auth, _, client = tv_site
    group = node("group", x=150, y=150, width=1450, height=800)
    members = [
        node(
            "image",
            x=index % 5 * 280 + 24,
            y=index // 5 * 192 + 24,
            width=232,
            height=144,
            parentId=group["id"],
        )
        for index in range(19)
    ]
    links = [edge(left, right) for left, right in zip(members[:-1], members[1:], strict=True)]
    skip, feedback = edge(members[0], members[4]), edge(members[-1], members[0])
    links.extend([skip, feedback])
    with web_engine.launch() as browser:
        mobile = width < 700
        page = tv_page(browser, origin, auth, width, 760, mobile=mobile)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        save_canvas(client, tv, [group, *members], links).raise_for_status()
        page.reload()

        arrange = page.get_by_role("button", name="重排节点", exact=True)
        apply = page.get_by_role("button", name="应用重排", exact=True)
        (arrange.tap if mobile else arrange.click)()
        (apply.tap if mobile else apply.click)()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")

        def saved_nodes():
            graph = client.get(path).raise_for_status().json()["graph"]
            assert graph["edges"] == links
            return {item["id"]: item for item in graph["nodes"]}

        arranged = saved_nodes()
        bounds = arranged[group["id"]]
        assert bounds["width"] > 6000
        for member in members:
            item = arranged[member["id"]]
            assert item["parentId"] == group["id"]
            assert 0 < item["x"] < item["x"] + item["width"] < bounds["width"]
            assert 0 < item["y"] < item["y"] + item["height"] < bounds["height"]
        for link in (skip, feedback):
            line = page.get_by_test_id(f"rf__edge-{link['id']}").locator(".react-flow__edge-path")
            data = line.get_attribute("d")
            assert data and data.count("C") == 1 and not re.search("[LHVQ]", data)
            ends = line.evaluate(
                "path => [0, path.getTotalLength()].map(length => path.getPointAtLength(length).x)"
            )
            start, end = (arranged[link[key]] for key in ("source", "target"))
            assert ends == pytest.approx(
                [bounds["x"] + start["x"] + start["width"], bounds["x"] + end["x"]], abs=1
            )

        last_id = members[-1]["id"]
        if not mobile:
            last = page.locator(f'.react-flow__node[data-id="{last_id}"] .tv-material-body')
            expect(last).to_be_in_viewport()
            x, y = center(last)
            drag(page, (x, y), (x + 8, y + 4))
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
        page.reload()
        expect(canvas_node(page, "图片")).to_have_count(len(members))
        assert saved_nodes()[last_id]["parentId"] == group["id"]


@pytest.mark.parametrize(
    ("width", "audio_width", "detail"),
    [(1440, 440, "detail"), (320, 232, "compact"), (1440, 1160, "wide")],
    ids=["desktop", "mobile", "wide-node"],
)
def test_tv_audio_node_plays_with_a_single_surface(
    tv_site, web_engine, sample_audio, width, audio_width, detail, tmp_path
):
    origin, auth, _, client = tv_site
    source = asset(client, sample_audio("wav", duration=8), "背景音乐.wav")
    distant = asset(client, sample_audio("wav", duration=1), "远处录音.wav")
    with web_engine.launch() as browser:
        mobile = width < 700
        page = tv_page(browser, origin, auth, width, 760, mobile=mobile, service_workers="block")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        group = node(
            "group",
            name="背景音乐生成",
            color="blue",
            x=16,
            y=245,
            width=audio_width + 48,
            height=236,
        )
        recording = node(
            "audio", assetId=source, parentId=group["id"], x=24, y=24, width=audio_width, height=120
        )
        offscreen = node("audio", name="远处录音", assetId=distant, x=width + 800, y=250)
        save_canvas(client, tv, [group, recording, offscreen]).raise_for_status()
        original = f"/api/v1/assets/{source}/file"
        waveform_url = f"/api/v1/assets/{source}/waveform"
        requests = []
        page.on("request", lambda request: requests.append(urlsplit(request.url).path))
        page.route(
            f"**{waveform_url}",
            lambda route: route.fulfill(status=503),
            times=1,
        )
        page.reload()

        card = canvas_node(page, "音频")
        body = card.locator(".tv-material-body")
        player = body.get_by_role("group", name="背景音乐.wav")
        controls = player.locator(".playback-controls")
        times = controls.locator(".playback-time")
        play = player.get_by_role("button", name="播放", exact=True)
        mute = player.get_by_role("button", name="静音", exact=True)
        slider = player.get_by_role("slider", name="播放位置")
        caption = card.locator(".tv-node-caption")
        title = caption.get_by_role("button", name="重命名节点 背景音乐.wav")
        expect(play).to_be_in_viewport(ratio=1)
        expect(mute).to_be_in_viewport(ratio=1)
        expect(caption).to_be_hidden()
        if mobile:
            times.first.tap()
        else:
            body.hover(position={"x": 4, "y": 4})
        expect(title).to_be_visible()
        expect(times).to_have_text(["0:00", "0:08"])
        expect(slider).to_be_in_viewport(ratio=1)
        expect(player.locator(f".playback-waveform-{detail}")).to_be_visible()
        body_box, player_box = body.bounding_box(), player.bounding_box()
        play_box = play.bounding_box()
        assert body_box["width"] - player_box["width"] == pytest.approx(
            2 * (player_box["x"] - body_box["x"]), abs=1
        )
        assert caption.bounding_box()["y"] < body_box["y"]
        assert play_box["x"] + play_box["width"] / 2 == pytest.approx(
            player_box["x"] + player_box["width"] / 2, abs=1
        )
        assert requests.count(waveform_url) == 2
        assert f"/api/v1/assets/{distant}/waveform" not in requests
        expect(player.locator("audio")).to_have_count(0)
        assert original not in requests
        if not mobile:
            times.first.click()
            expect(card.locator(".tv-material")).to_have_attribute("data-selected", "true")
            before = card.bounding_box()
            slider.press("ArrowRight")
            expect(slider).to_have_attribute("aria-valuenow", "50")
            assert card.bounding_box() == before
            expect(page.get_by_role("button", name="撤销", exact=True)).to_be_disabled()

        track = player.locator(".playback-seek")
        panel = player.locator(".audio-inline-track")
        track_box = track.bounding_box()
        assert track_box["height"] > controls.bounding_box()["height"]
        assert track_box["y"] + track_box["height"] <= play_box["y"]
        point = {"x": track_box["width"] * 0.55, "y": track_box["height"] / 2}
        (track.tap if mobile else track.click)(position=point)
        expect(times).to_have_text(["0:04", "0:08"])
        expect(player.locator("linearGradient stop")).to_have_count(2)
        (mute.tap if mobile else mute.click)()
        expect(player.get_by_role("button", name="开启声音", exact=True)).to_be_visible()
        expect(play).to_be_in_viewport(ratio=1)
        assert body.evaluate(
            "body => body.scrollWidth === body.clientWidth && body.scrollLeft === 0"
        )
        assert original not in requests
        page.screenshot(path=tmp_path / "tv-audio-node.png", animations="disabled")

        frame = card.locator(".tv-material")
        page.evaluate("document.documentElement.style.setProperty('--radius-default', '24px')")
        expect(frame).to_have_css("border-radius", "24px")
        expect(body).to_have_css("border-radius", "24px")
        expect(frame).to_have_css("outline-style", "solid")
        expect(controls).to_have_css("border-top-style", "none")
        expect(controls).to_have_css("background-color", "rgba(0, 0, 0, 0)")

        audio = player.locator("audio")
        with page.expect_request(lambda request: urlsplit(request.url).path == original):
            (play.tap if mobile else lambda: play.press("Enter"))()
        expect(slider).to_be_in_viewport(ratio=1)
        page.wait_for_function(
            "element => !element.paused && element.currentTime >= 4", arg=audio.element_handle()
        )
        expect(audio).to_have_js_property("muted", True)
        if not mobile:
            expect(player.get_by_role("button", name="暂停", exact=True)).to_be_focused()
        slider.press("Home")
        page.wait_for_function("element => element.currentTime < 1", arg=audio.element_handle())

        if not mobile:
            box = card.bounding_box()
            start = center(times.first)
            drag(page, start, (start[0] + 48, start[1] + 32))
            assert card.bounding_box()["x"] == pytest.approx(box["x"] + 48, abs=1)

        if detail == "wide":
            panel_height = panel.bounding_box()["height"]
            controls_height = controls.bounding_box()["height"]
            x, y = center(card.locator(".tv-resize-corner.bottom.right"))
            drag(page, (x, y), (x, y + 40))
            assert panel.bounding_box()["height"] == pytest.approx(panel_height + 40, abs=1)
            assert controls.bounding_box()["height"] == pytest.approx(controls_height, abs=1)


def test_tv_audio_keeps_saved_sizes_and_fits_touch_controls_at_minimum(
    tv_site, web_engine, sample_audio
):
    origin, auth, _, client = tv_site
    source = asset(client, sample_audio("wav", duration=8), "录音.wav")
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 320, 760, mobile=True)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        first = node("audio", name="原有录音", assetId=source, x=40, y=245)
        small = node("audio", name="矮录音", assetId=source, x=40, y=353, height=80)
        save_canvas(client, tv, [first, small]).raise_for_status()
        page.reload()

        first_box = canvas_node(page, "原有录音").bounding_box()
        card = canvas_node(page, "矮录音")
        player = card.get_by_role("group", name="矮录音")
        play = player.get_by_role("button", name="播放", exact=True)
        mute = player.get_by_role("button", name="静音", exact=True)
        track = player.locator(".playback-seek")
        expect(track).to_be_in_viewport(ratio=1)
        card_box = card.bounding_box()
        assert first_box["height"] == 96 and card_box["height"] == 80
        assert card_box["y"] - first_box["y"] - first_box["height"] == 12
        play_box, track_box, mute_box = (control.bounding_box() for control in (play, track, mute))
        assert all(
            box["width"] >= 44 and box["height"] >= 44 for box in (play_box, track_box, mute_box)
        )
        assert play_box["x"] + play_box["width"] <= track_box["x"]
        assert track_box["x"] + track_box["width"] <= mute_box["x"]
        track.tap()
        expect(player.locator(".playback-time")).to_have_text(["0:04", "0:08"])

        page.get_by_role("button", name="添加节点", exact=True).tap()
        picker = page.get_by_role("dialog", name="选择节点")
        with page.expect_response(
            lambda response: (
                response.request.method == "PUT" and urlsplit(response.url).path == path
            )
        ) as save:
            picker.get_by_role("button", name="音频", exact=True).tap()
        saved = save.value.json()["graph"]["nodes"]
        added = next(item for item in saved if item["id"] not in {first["id"], small["id"]})
        assert added["kind"] == "audio" and added["height"] == 120


def test_tv_cancels_a_removed_nodes_waveform_and_reuses_the_next(tv_site, web_engine, sample_audio):
    origin, auth, _, client = tv_site
    first = asset(client, sample_audio("wav", duration=8), "第一段.wav")
    remaining = asset(client, sample_audio("wav", duration=4), "第二段.wav")
    first_url = f"/api/v1/assets/{first}/waveform"
    remaining_url = f"/api/v1/assets/{remaining}/waveform"
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 760, service_workers="block")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        save_canvas(
            client,
            tv,
            [
                node("audio", name="第一段", assetId=first, x=620, y=280),
                node("audio", name="第二段", assetId=remaining, x=80, y=280),
                node("audio", name="第二段副本", assetId=remaining, x=80, y=440),
            ],
        ).raise_for_status()
        requests, held = [], []
        page.on("request", lambda request: requests.append(urlsplit(request.url).path))
        page.route(f"**{first_url}", lambda route: held.append(route))
        with page.expect_request(lambda request: urlsplit(request.url).path == first_url):
            page.reload()
        card = canvas_node(page, "第一段")
        card.locator(".playback-time").first.click()
        expect(card.locator(".tv-material")).to_have_attribute("data-selected", "true")
        assert len(held) == 1 and remaining_url not in requests
        with (
            page.expect_event(
                "requestfailed", lambda request: urlsplit(request.url).path == first_url
            ),
            page.expect_request(lambda request: urlsplit(request.url).path == remaining_url),
        ):
            page.keyboard.press("Delete")
        expect(card).to_have_count(0)
        for name in ("第二段", "第二段副本"):
            expect(canvas_node(page, name).locator(".playback-waveform")).to_be_visible()
        assert requests.count(remaining_url) == 1


@pytest.mark.parametrize("small_mp4", [True], indirect=True)
@pytest.mark.parametrize(("width", "height"), [(1440, 900), (320, 760)], ids=["desktop", "mobile"])
def test_tv_canvas_media_loads_by_viewport_and_in_batches(
    tv_site, web_engine, small_mp4, width, height
):
    origin, auth, _, client = tv_site
    mobile = width == 320
    center_x = (width - 232) // 2
    y = height // 2 - 65
    group = node("group", name="开场", x=center_x - 24, y=y - 40, width=280, height=356)
    first = node(
        "image",
        name="首屏",
        parentId=group["id"],
        x=24,
        y=40,
        width=232,
        assetId=asset(client, image_bytes("orange", (800, 450)), "首屏.png"),
    )
    near = node(
        "video",
        name="附近视频",
        x=width + 56,
        y=y,
        width=144,
        assetId=asset(client, small_mp4, "附近视频.mp4"),
    )
    next_card = node(
        "image",
        name="平移后出现",
        x=width + 200,
        y=y,
        width=126,
        assetId=asset(client, image_bytes("purple", (400, 650)), "下一张.png"),
    )
    sound = node("audio", x=center_x, y=y + 160, assetId=asset(client, wav(), "配音.wav"))
    distant = node("group", name="后半段", x=width + 640, y=175, width=1070, height=1180)
    shots = [
        node(
            "image",
            name=f"远处镜头 {i}",
            parentId=distant["id"],
            x=18 + (i % 4) * 250,
            y=38 + (i // 4) * 185,
            width=144,
            assetId=asset(
                client,
                image_bytes((7 * i, 3 * i, 11 * i), (600, 420) if i % 2 else (500, 600)),
                f"镜头-{i}.png",
            ),
        )
        for i in range(24)
    ]
    links = [
        edge(first, near),
        edge(near, next_card),
        edge(first, shots[0]),
        edge(shots[0], shots[-1]),
    ]

    def asset_path(card, kind):
        return f"/api/v1/assets/{card['assetId']}/{kind}"

    with web_engine.launch() as browser:
        page = tv_page(
            browser,
            origin,
            auth,
            width,
            height,
            mobile=mobile,
            service_workers="block",
            density=2 if mobile else 1,
        )
        page.emulate_media(reduced_motion="reduce")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        save_canvas(
            client, tv, [group, distant, first, near, next_card, sound, *shots], links
        ).raise_for_status()
        requests = []
        page.on("request", lambda request: requests.append(urlsplit(request.url)))
        page.reload()

        def cover(card):
            return canvas_node(page, card["name"]).locator(".tv-material-body img")

        def cover_paths():
            return [url.path for url in requests if url.path.endswith("/thumbnail")]

        first_path, near_path, next_path = [
            asset_path(card, "thumbnail") for card in (first, near, next_card)
        ]
        expect(cover(first)).to_have_attribute("data-loaded", "true")
        expect(cover(near)).to_have_attribute("data-loaded", "true")
        expect(cover(next_card)).to_have_count(0)
        assert cover_paths() == [first_path, near_path]
        assert requests.index(next(url for url in requests if url.path == path)) < requests.index(
            next(url for url in requests if url.path == first_path)
        )
        original_audio, original_video = [asset_path(card, "file") for card in (sound, near)]
        assert all(url.path not in {original_audio, original_video} for url in requests)
        assert cover(first).get_attribute("src") == f"{first_path}?size={512 if mobile else 256}"

        navigation = page.get_by_role("navigation", name="画布导航")
        zoom = navigation.get_by_role("slider", name="缩放滑杆")
        for _ in range(3):
            zoom.press("PageUp")
        expect(zoom).to_have_attribute("aria-valuenow", "130")
        upgraded = f"{first_path}?size={768 if mobile else 384}"
        expect(cover(first)).to_have_attribute("src", upgraded)
        for _ in range(3):
            zoom.press("PageDown")
        expect(zoom).to_have_attribute("aria-valuenow", "100")
        page.wait_for_function("""() => {
            const view = document.querySelector('.react-flow__viewport');
            const painted = new DOMMatrixReadOnly(getComputedStyle(view).transform);
            return Math.abs(painted.a - 1) < 0.001;
        }""")
        expect(cover(first)).to_have_attribute("src", upgraded)
        assert cover_paths().count(first_path) == 2

        pan = touch_drag if mobile and web_engine.name == "chromium" else drag
        start = (width - 28, height - 105)
        assert page.evaluate(
            "([x, y]) => document.elementFromPoint(x, y).matches('.react-flow__pane')", start
        )
        pan(page, start, (width - 273, start[1]))
        expect(cover(next_card)).to_have_attribute("data-loaded", "true")
        assert next_path in cover_paths()

        body = canvas_node(page, near["name"]).locator(".tv-material-body")
        if mobile:
            body.tap()
            page.get_by_role("region", name="节点操作").get_by_role(
                "button", name="预览", exact=True
            ).tap()
        else:
            body.dblclick()
        preview = page.get_by_role("dialog", name=near["name"], exact=True)
        video = preview.locator("video")
        expect(video).to_have_js_property("muted", False)
        page.wait_for_function(
            "video => !video.paused && video.currentTime > 0.05", arg=video.element_handle()
        )
        (
            preview.get_by_role("button", name="关闭").tap
            if mobile
            else lambda: page.keyboard.press("Escape")
        )()
        expect(preview).to_be_hidden()

        bulk_paths = {asset_path(card, "thumbnail") for card in shots}
        assert bulk_paths.isdisjoint(cover_paths())
        held = []
        blocking = True

        def intercept(route):
            if blocking:
                held.append(route)
            else:
                route.continue_()

        page.route(lambda url: urlsplit(url).path in bulk_paths, intercept)
        fit = navigation.get_by_role("button", name="适合画布")
        (fit.tap if mobile else fit.click)()
        bulk_images = page.get_by_role("article", name=re.compile("^远处镜头 ")).locator("img")
        expect(bulk_images).to_have_count(4)
        expect(bulk_images.first).to_be_in_viewport()
        for image in bulk_images.all():
            assert not image.evaluate("element => element.complete")
        assert len(held) == 4

        # 缩略图加载期间，分组仍可选中和改色。
        expect(page.locator("html")).to_have_attribute("data-glass", "on")
        expect(page.locator(".react-flow__viewport")).to_have_css("will-change", "auto")
        distant_group = page.locator(".tv-group").filter(has_text=distant["name"])
        title = distant_group.get_by_role("button", name=re.compile("^后半段"))
        (title.tap if mobile else title.click)()
        expect(distant_group).to_have_attribute("data-selected", "true")
        actions = page.get_by_role("region", name="节点操作")
        expect(actions).to_have_css("backdrop-filter", "none")
        color = actions.get_by_role("button", name="分组颜色", exact=True)
        (color.tap if mobile else color.click)()
        palette = page.get_by_role("dialog", name="分组颜色", exact=True)
        expect(palette).to_have_css("backdrop-filter", "none")
        blue = palette.get_by_role("radio", name="蓝色", exact=True)
        with page.expect_response(
            lambda response: (
                response.request.method == "PUT" and urlsplit(response.url).path == path
            )
        ) as color_save:
            (blue.tap if mobile else blue.click)()
        assert color_save.value.ok
        expect(distant_group).to_have_attribute("data-group-color", "blue")
        expect(palette).to_be_hidden()
        expect(bulk_images).to_have_count(4)
        assert len(held) == 4

        blocking = False
        for route in held:
            route.continue_()
        expect(
            page.get_by_role("article", name=re.compile("^远处镜头 ")).locator(
                'img[data-loaded="true"]'
            )
        ).to_have_count(len(shots))
        expect(page.locator(".tv-group")).to_have_count(2)
        expect(page.locator(".react-flow__edge-path")).to_have_count(len(links))
        assert all(url.path != original_audio for url in requests)


@pytest.mark.parametrize(("width", "height"), [(1440, 900), (320, 640)], ids=["desktop", "mobile"])
def test_tv_reference_audio_preview_keeps_playback_and_download_accessible(
    tv_site, web_engine, sample_audio, width, height, tmp_path
):
    origin, auth, _, client = tv_site
    filename = "乌鸦叫声与傍晚林间环境音的长文件名.mp3"
    source = asset(client, sample_audio("mp3", duration=4), filename)
    mobile = width == 320

    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        save_canvas(client, tv, [node("audio", assetId=source)]).raise_for_status()
        page.reload()
        page.get_by_role("link", name="总览", exact=True).click()
        page.get_by_role("tab", name="参考素材", exact=True).click()

        def activate(control):
            (control.tap if mobile else control.click)()

        trigger = page.get_by_role("button", name=f"预览 {filename}", exact=True)
        activate(trigger)
        dialog = page.get_by_role("dialog", name=filename, exact=True)
        player = dialog.get_by_role("group", name=filename, exact=True)
        heading = dialog.get_by_role("heading", name=filename, exact=True)
        play = player.get_by_role("button", name="播放", exact=True)
        mute = player.get_by_role("button", name="静音", exact=True)
        close = dialog.get_by_role("button", name="关闭", exact=True)
        download = dialog.get_by_role("link", name="下载原文件", exact=True)
        slider = player.get_by_role("slider", name="播放位置", exact=True)
        controls = player.locator(".playback-controls")
        track = controls.locator(".playback-seek")
        audio = player.locator("audio")

        expect(dialog).to_have_class(re.compile(r"\bui-dialog--compact\b"))
        expect(dialog).to_be_in_viewport(ratio=0.99)
        expect(heading).to_be_in_viewport(ratio=0.99)
        expect(play).to_have_class(re.compile(r"\bui-button--primary\b"))
        expect(controls).to_have_css("border-top-style", "none")
        expect(controls).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        expect(slider).to_be_in_viewport(ratio=0.99)
        for control in (close, play, mute, download):
            expect(control).to_be_in_viewport(ratio=0.99)
            if mobile:
                assert control.bounding_box()["height"] >= 44
        control_frame = controls.bounding_box()
        assert download.bounding_box()["y"] > control_frame["y"] + control_frame["height"]
        assert track.bounding_box()["width"] > 100
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")

        page.evaluate("document.documentElement.style.setProperty('--radius-default', '12px')")
        for element in (dialog, dialog.locator(".tv-audio-preview-icon"), play, download):
            expect(element).to_have_css("border-radius", "12px")
        page.screenshot(path=tmp_path / "tv-audio-preview.png", animations="disabled")

        activate(play)
        activate(player.get_by_role("button", name="暂停", exact=True))
        expect(audio).to_have_js_property("paused", True)
        track_frame = track.bounding_box()
        seek = track.tap if mobile else track.click
        seek(position={"x": track_frame["width"] * 0.65, "y": track_frame["height"] / 2})
        page.wait_for_function("audio => audio.currentTime > 1.5", arg=audio.element_handle())
        activate(mute)
        expect(audio).to_have_js_property("muted", True)
        with page.expect_download() as downloaded:
            activate(download)
        assert downloaded.value.suggested_filename == filename

        if mobile:
            activate(close)
        else:
            page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        expect(trigger).to_be_focused()


@pytest.mark.parametrize("width", [1440, 320])
def test_tv_switches_between_canvas_and_read_only_overview(tv_site, web_engine, width):
    origin, auth, _, client = tv_site
    workflow = published(
        client,
        "tv-overview-browser",
        [{"name": "prompt", "kind": "string", "default": "海报"}],
        operation="image",
    )
    reference = asset(client, image_bytes("green", size=(80, 48)), "海报参考.png")
    source = node("image", x=32, y=380, assetId=reference)
    target = node("image", x=430, y=380, workflow=choice(workflow))
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 860, mobile=width < 700)
        canvas_url = page.url
        tv = client.get(f"/api/v1/tvs/{canvas_url.rsplit('/', 1)[-1]}").raise_for_status().json()
        tv = save_canvas(client, tv, [source, target]).raise_for_status().json()
        task = start(client, tv, target, workflow).raise_for_status().json()
        execution, (artifact,) = complete_official_outputs(
            client, task, [("海报.png", image_bytes("blue", size=(64, 36)))]
        )
        publish_result(client, execution, artifact, "完成的海报")
        page.reload()

        zoom = page.get_by_role("slider", name="缩放滑杆")
        zoom.press("ArrowRight")
        expect(zoom).to_have_attribute("aria-valuenow", "101")
        page.get_by_role("button", name=re.compile("^重命名 TV")).click()
        page.get_by_role("textbox", name="名称").fill("海报 TV")
        page.get_by_role("link", name="总览", exact=True).click()
        expect(page.get_by_role("heading", name="海报 TV", exact=True)).to_be_visible()
        expect(page.get_by_role("link", name="总览", exact=True)).to_have_attribute(
            "aria-current", "page"
        )
        expect(page.locator(".app-header")).to_be_hidden()
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        result = page.get_by_role("button", name=re.compile(f"^查看 {workflow['name']}"))
        expect(result).to_be_visible()
        result.click()
        result_dialog = page.get_by_role("dialog", name=workflow["name"])
        expect(result_dialog).to_be_visible()
        expect(result_dialog.get_by_role("button", name="更换封面")).to_have_count(0)
        result_dialog.get_by_role("link", name="查看来源任务").click()
        task_dialog = page.get_by_role("dialog", name="任务详情")
        expect(task_dialog).to_be_visible()
        expect(task_dialog.get_by_text(workflow["name"], exact=True)).to_be_visible()
        expect(page).to_have_url(re.compile(r"view=overview&tab=tasks&task=" + task["id"]))
        task_dialog.get_by_role("button", name="关闭", exact=True).click()
        result_dialog.get_by_role("button", name="关闭", exact=True).click()

        page.get_by_role("tab", name="任务", exact=True).click()
        expect(page.get_by_role("button", name="任务详情", exact=True)).to_be_visible()
        page.get_by_role("tab", name="作品", exact=True).click()
        expect(page.get_by_role("button", name=re.compile("完成的海报"))).to_be_visible()
        page.get_by_role("tab", name="工作流", exact=True).click()
        card = page.get_by_role(
            "button", name=f"{workflow['name']} · v{workflow['version']}", exact=True
        )
        cover = card.locator(".media-card-surface > img")
        expect(cover).to_be_visible()
        expect(cover).to_have_attribute("src", re.compile(f"/artifacts/{artifact['id']}/thumbnail"))
        assert cover.evaluate("async image => { await image.decode(); return image.naturalWidth; }")
        card.click()
        expect(page).to_have_url(re.compile(r"/workflows/[^?]+\?version=" + workflow["versionId"]))
        workflow_dialog = page.get_by_role("dialog")
        expect(workflow_dialog).to_be_visible()
        workflow_dialog.get_by_role("button", name="关闭", exact=True).click()

        page.get_by_role("tab", name="参考素材", exact=True).click()
        page.reload()
        expect(page.get_by_role("tab", name="参考素材", exact=True)).to_have_attribute(
            "aria-selected", "true"
        )
        page.get_by_role("button", name="预览 海报参考.png", exact=True).click()
        preview = page.get_by_role("dialog", name="海报参考.png")
        expect(preview.get_by_role("img", name="海报参考.png")).to_be_visible()
        expect(preview.get_by_role("button", name="移除")).to_have_count(0)
        preview.get_by_role("button", name="关闭", exact=True).click()
        page.get_by_role("link", name="画布", exact=True).click()
        expect(page).to_have_url(canvas_url)
        expect(canvas_node(page, "图片")).to_have_count(2)
        expect(zoom).to_have_attribute("aria-valuenow", "101")


@pytest.mark.parametrize("camera_first", [True, False], ids=["camera-first", "node-first"])
def test_tv_viewport_and_node_saves_wait_for_the_previous_revision(
    tv_site, web_engine, camera_first
):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900, service_workers="block")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        note = node("text", text="分镜", x=300, y=300)
        tv = save_canvas(client, tv, [note]).raise_for_status().json()
        page.reload()
        card = canvas_node(page, "文本")
        expect(card).to_be_in_viewport()
        held = []
        writes = []

        def intercept(route):
            request = route.request
            if request.method != "PUT":
                route.continue_()
                return
            writes.append(request)
            if len(writes) == 1:
                held.append(route)
            else:
                route.continue_()

        page.route(re.compile(f"{re.escape(path)}(?:/viewport)?$"), intercept)

        def pan():
            drag(page, (1100, 500), (1170, 530))

        def move():
            x, y = center(card.locator(".tv-material-body"))
            drag(page, (x, y), (x + 85, y + 40))

        with page.expect_request(
            lambda request: (
                request.method == "PUT" and urlsplit(request.url).path in {path, f"{path}/viewport"}
            )
        ):
            (pan if camera_first else move)()
        (move if camera_first else pan)()
        assert len(held) == len(writes) == 1
        held[0].continue_()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")

        assert len(writes) == 2
        endpoint = [urlsplit(request.url).path for request in writes]
        assert endpoint == (
            [f"{path}/viewport", path] if camera_first else [path, f"{path}/viewport"]
        )
        assert [request.post_data_json["revision"] for request in writes] == [
            tv["revision"],
            tv["revision"] + 1,
        ]
        saved = client.get(path).raise_for_status().json()["graph"]
        assert saved["viewport"] == {"x": 70, "y": 30, "zoom": 1}
        assert saved["nodes"][0]["x"] == 385
        assert saved["nodes"][0]["y"] == 340
        page.get_by_role("button", name="撤销", exact=True).click()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        restored = client.get(path).raise_for_status().json()["graph"]
        assert restored["nodes"] == tv["graph"]["nodes"]
        assert restored["viewport"] == saved["viewport"]


@pytest.mark.parametrize("width", [1440, 390], ids=["desktop", "mobile"])
def test_tv_drag_between_groups_updates_the_wire_and_saves_one_edit(tv_site, web_engine, width):
    origin, auth, _, client = tv_site
    mobile = width < 700
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 820, mobile=mobile)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        left = node("group", name="第一组", x=12, y=252, width=164, height=170)
        right = node("group", name="第二组", x=205, y=252, width=170, height=170)
        source = node(
            "text",
            name="移动素材",
            text="参考",
            parentId=left["id"],
            x=18,
            y=28,
            width=116,
            height=96,
        )
        sink = node("text", text="成品", x=220, y=506, width=116, height=96)
        wire = edge(source, sink)
        tv = save_canvas(client, tv, [left, right, source, sink], [wire]).raise_for_status().json()
        page.reload()
        card = canvas_node(page, source["name"])
        start = center(card.locator(".tv-material-body"))
        end = (start[0] + right["x"] - left["x"], start[1])
        line = page.get_by_test_id(f"rf__edge-{wire['id']}").locator(".react-flow__edge-path")
        shape = line.get_attribute("d")
        assert shape
        writes = []
        page.on(
            "request", lambda request: writes.append(request) if request.method == "PUT" else None
        )
        if mobile and web_engine.name == "chromium":
            touch_drag(page, start, end)
        else:
            page.mouse.move(*start)
            page.mouse.down()
            page.mouse.move(*end, steps=14)
            expect(line).not_to_have_attribute("d", shape)
            assert not writes
            page.mouse.up()
        expect(line).not_to_have_attribute("d", shape)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert len(writes) == 1 and urlsplit(writes[0].url).path == path
        saved = client.get(path).raise_for_status().json()["graph"]
        moved = next(item for item in saved["nodes"] if item["id"] == source["id"])
        assert moved["parentId"] == right["id"]
        assert (moved["x"], moved["y"]) == pytest.approx((source["x"], source["y"]), abs=1)
        assert saved["edges"] == [wire]

        undo = page.get_by_role("button", name="撤销", exact=True)
        (undo.tap if mobile else undo.click)()
        expect(line).to_have_attribute("d", shape)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert client.get(path).raise_for_status().json()["graph"] == tv["graph"]


def test_tv_single_text_node_stays_visible_during_drag_and_save(tv_site, web_engine):
    origin, auth, _, _ = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        page.mouse.dblclick(300, 240)
        picker = page.get_by_role("dialog", name="选择节点")
        expect(picker.get_by_role("button")).to_have_count(5)
        picker.get_by_role("button", name="文本", exact=True).click()
        text = canvas_node(page, "文本")
        expect(text).to_be_visible()
        actions = page.get_by_role("region", name="节点操作")
        generation = page.get_by_role("region", name="生成面板")
        expect(actions).to_be_visible()
        expect(generation.get_by_role("button", name="选择工作流")).to_be_visible()
        expect(actions.get_by_role("button", name="选择工作流")).to_have_count(0)
        assert actions.bounding_box()["y"] + actions.bounding_box()["height"] < 240
        assert (
            generation.bounding_box()["y"]
            >= text.bounding_box()["y"] + text.bounding_box()["height"]
        )
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        text.evaluate("""node => {
            new MutationObserver(records => {
              if (node.style.visibility === 'hidden' ||
                  records.some(record => /visibility:\\s*hidden/.test(record.oldValue ?? ''))) {
                node.dataset.hiddenDuringDrag = 'true';
              }
            }).observe(node, {attributes:true, attributeFilter:['style'], attributeOldValue:true});
        }""")
        page.mouse.move(325, 258)
        page.mouse.down()
        page.mouse.move(510, 315, steps=12)
        expect(text).to_be_visible()
        expect(actions).to_be_hidden()
        expect(generation).to_be_hidden()
        page.mouse.up()
        expect(actions).to_be_visible()
        expect(generation).to_be_visible()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert text.get_attribute("data-hidden-during-drag") is None
        page.reload()
        expect(text).to_be_visible()
        bounds = text.bounding_box()
        assert bounds and abs(bounds["x"] - 485) < 2 and abs(bounds["y"] - 297) < 2
        drag(page, (bounds["x"] + 25, bounds["y"] + 18), (29, 766))
        expect(actions).to_be_in_viewport(ratio=0.99)
        expect(generation).to_be_in_viewport(ratio=0.99)
        assert (
            actions.bounding_box()["y"] + actions.bounding_box()["height"]
            < generation.bounding_box()["y"]
        )
        nav = page.get_by_role("navigation", name="画布导航").bounding_box()
        assert generation.bounding_box()["y"] + generation.bounding_box()["height"] < nav["y"]

        body = text.locator(".tv-material-body")
        expect(body).to_contain_text("双击编辑文本")
        body.dblclick()
        input_text = body.get_by_role("textbox", name="输入文本")
        expect(input_text).to_be_focused()
        input_text.fill("首行\n第二行")
        page.mouse.click(540, 230)
        expect(input_text).to_have_count(0)
        expect(body).to_contain_text(re.compile(r"首行\s+第二行"))
        body.dblclick()
        input_text.fill("放弃本次编辑")
        input_text.press("Escape")
        expect(body).to_contain_text(re.compile(r"首行\s+第二行"))
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        page.reload()
        expect(body).to_contain_text(re.compile(r"首行\s+第二行"))


def test_tv_wire_snaps_to_a_node_body_and_rejects_duplicates(tv_site, web_engine):
    origin, auth, _, _ = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        picker = page.get_by_role("dialog", name="选择节点")
        for kind, x in (("文本", 160), ("图片", 550), ("视频", 910)):
            page.mouse.dblclick(x, 240)
            picker.get_by_role("button", name=kind, exact=True).click()
            expect(canvas_node(page, kind)).to_be_visible()
        text, image, video = (canvas_node(page, kind) for kind in ("文本", "图片", "视频"))

        def begin_wire(node, port):
            box = node.locator(f".tv-handle.{port}").bounding_box()
            assert box
            page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
            page.mouse.down()

        def move_over(node):
            box = node.locator(".tv-material-body").bounding_box()
            assert box
            page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2, steps=12)

        edges = page.locator(".react-flow__edge")
        image_before = image.bounding_box()
        begin_wire(text, "source")
        move_over(image)
        expect(image.locator(".tv-handle.target")).to_have_class(re.compile(r"\bvalid\b"))
        line = page.locator(".react-flow__connection-path")
        expect(line).to_have_attribute("d", re.compile(r"^M.+ C"))
        assert line.evaluate(
            "path => path.getTotalLength() > 0 && getComputedStyle(path).stroke !== 'none'"
        )
        page.mouse.up()
        expect(edges).to_have_count(1)
        assert image.bounding_box() == image_before

        begin_wire(text, "source")
        move_over(image)
        expect(image.locator(".tv-handle.target")).not_to_have_class(re.compile(r"\bvalid\b"))
        page.mouse.up()
        expect(edges).to_have_count(1)

        # 从输入端开始拖线时，另一张卡片仍作为来源。
        begin_wire(video, "target")
        move_over(image)
        expect(image.locator(".tv-handle.source")).to_have_class(re.compile(r"\bvalid\b"))
        page.mouse.up()
        expect(edges).to_have_count(2)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        page.reload()
        expect(edges).to_have_count(2)


@pytest.mark.parametrize("width", [1440, 320])
def test_tv_deletes_a_selected_wire_at_low_zoom(tv_site, web_engine, width):
    origin, auth, _, client = tv_site
    source = node("text", x=36, y=505, text="制作分镜")
    image = node("image", x=635, y=865)
    video = node("video", x=110, y=1350)
    first, second = edge(source, image), edge(image, video)
    with web_engine.launch() as browser:
        mobile = width < 700
        page = tv_page(browser, origin, auth, width, 760, mobile=mobile)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        original = (
            client.put(
                path,
                json={
                    "name": tv["name"],
                    "revision": tv["revision"],
                    "graph": {
                        **tv["graph"],
                        "nodes": [source, image, video],
                        "edges": [first, second],
                        "viewport": {"x": 12, "y": 64, "zoom": 0.35},
                    },
                },
            )
            .raise_for_status()
            .json()["graph"]
        )
        page.reload()
        expect(page.locator("svg.react-flow__edges > .react-flow__edge")).to_have_count(2)
        wire = page.get_by_test_id(f"rf__edge-{first['id']}")
        other = page.get_by_test_id(f"rf__edge-{second['id']}")
        actions = page.locator(".tv-wire-actions")
        delete = actions.get_by_role("button", name="删除连线", exact=True)
        icon = delete.locator(".tv-wire-delete-icon")
        page.evaluate("document.documentElement.style.setProperty('--radius-default', '8px')")
        undo = page.get_by_role("button", name="撤销", exact=True)

        def wire_point(fraction, gap=7):
            return wire.locator(".react-flow__edge-path").evaluate(
                """(path, [fraction, gap]) => {
              const distance = path.getTotalLength() * fraction;
              const matrix = path.getScreenCTM();
              const point = path.getPointAtLength(distance).matrixTransform(matrix);
              const next = path.getPointAtLength(distance + 1).matrixTransform(matrix);
              const dx = next.x - point.x, dy = next.y - point.y;
              const offset = gap / Math.hypot(dx, dy);
              return [point.x - dy * offset, point.y + dx * offset];
            }""",
                [fraction, gap],
            )

        def assert_inline_action():
            expect(delete).to_be_in_viewport(ratio=1)
            expect(actions).to_have_css("background-color", "rgba(0, 0, 0, 0)")
            expect(delete).to_have_css("background-color", "rgba(0, 0, 0, 0)")
            expect(icon).to_have_css("width", "24px")
            expect(icon).to_have_css("border-top-left-radius", "8px")
            midpoint = wire_point(0.5, 0)
            box = delete.bounding_box()
            assert box["x"] + box["width"] / 2 == pytest.approx(midpoint[0], abs=2)
            assert 0 <= midpoint[1] - box["y"] - box["height"] <= 12
            expect(
                page.locator(".tv-editor-tools").get_by_role("button", name="删除连线", exact=True)
            ).to_have_count(0)

        def select_wire(fraction):
            (page.touchscreen.tap if mobile else page.mouse.click)(*wire_point(fraction))
            expect(wire).to_have_class(re.compile(r"\bselected\b"))
            if not mobile:
                page.mouse.move(20, 200)
            assert_inline_action()

        if not mobile:
            for fraction in (0.25, 0.75):
                page.mouse.move(*wire_point(fraction))
                expect(wire.locator(".tv-wire")).to_have_attribute("data-hovered", "true")
                expect(wire).not_to_have_class(re.compile(r"\bselected\b"))
                assert_inline_action()
                page.mouse.move(20, 200)
                expect(delete).to_be_hidden()

            wire.press("Enter")
            expect(wire).to_have_class(re.compile(r"\bselected\b"))
            expect(wire).to_be_focused()
            page.keyboard.press("Escape")
            expect(wire).not_to_have_class(re.compile(r"\bselected\b"))

        select_wire(0.25)
        if mobile:
            assert delete.bounding_box()["height"] >= 44
            delete.tap()
        else:
            page.keyboard.press("Delete")
        expect(wire).to_have_count(0)
        expect(other).to_have_count(1)
        (undo.tap if mobile else undo.click)()
        expect(wire).to_have_count(1)
        expect(undo).to_be_disabled()

        if mobile:
            select_wire(0.75)
        else:
            page.mouse.move(*wire_point(0.5))
            assert_inline_action()
            page.mouse.move(*center(delete), steps=8)
            expect(wire.locator(".tv-wire")).to_have_attribute("data-hovered", "true")
        (delete.tap if mobile else delete.click)()
        expect(delete).to_be_hidden()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        saved = client.get(path).raise_for_status().json()["graph"]
        assert saved["nodes"] == original["nodes"]
        assert saved["edges"] == [second]
        page.reload()
        expect(wire).to_have_count(0)
        expect(other).to_be_visible()


def test_tv_dragged_node_stays_in_front_of_an_overlapping_node(tv_site, web_engine):
    origin, auth, _, _ = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        nodes = canvas_node(page, "图片")
        picker = page.get_by_role("dialog", name="选择节点")
        for count, x in enumerate((100, 500), start=1):
            page.mouse.dblclick(x, 180)
            expect(picker.get_by_role("button")).to_have_count(5)
            picker.get_by_role("button", name="图片", exact=True).click()
            expect(nodes).to_have_count(count)
            expect(picker).to_be_hidden()
        first, second = nodes.nth(0), nodes.nth(1)
        initial = first.bounding_box()
        target = second.bounding_box()
        assert initial and target
        drag(
            page,
            (initial["x"] + 36, initial["y"] + 16),
            (target["x"] + 36, target["y"] + 16),
        )
        expect(first).to_have_class(re.compile(r"\bselected\b"))
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        actual = first.bounding_box()
        assert actual and abs(actual["x"] - target["x"]) < 2
        front = page.evaluate(
            """([x, y]) => document.elementFromPoint(x, y)
                ?.closest('.react-flow__node')?.getAttribute('data-id')""",
            [target["x"] + 36, target["y"] + 16],
        )
        assert front == first.get_attribute("data-id")
        page.reload()
        expect(nodes).to_have_count(2)
        saved = first.bounding_box()
        assert saved and abs(saved["x"] - target["x"]) < 2


def test_tv_media_uses_card_body_for_preview_and_keeps_ratio_during_resize(tv_site, web_engine):
    origin, auth, _, _ = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        page.mouse.dblclick(410, 260)
        picker = page.get_by_role("dialog", name="选择节点")
        picker.get_by_role("button", name="图片", exact=True).click()
        image = canvas_node(page, "图片")
        expect(image.locator(".tv-material-body")).to_contain_text("空图片节点")
        page.get_by_role("button", name="从资产库选择").click()
        page.get_by_role("button", name=re.compile(r"原始素材\.png")).click()
        expect(image.locator("img")).to_be_visible()

        caption = image.locator(".tv-node-caption")
        body = image.locator(".tv-material-body")
        original = image.bounding_box()
        assert original and abs(original["width"] / original["height"] - 16 / 9) < 0.02
        assert body.bounding_box()["height"] >= original["height"] - 2
        page.mouse.click(1100, 360)
        expect(caption).to_be_hidden()
        page.mouse.move(*center(body))
        expect(caption.get_by_text("原始素材.png", exact=True)).to_be_visible()
        assert caption.bounding_box()["y"] < original["y"]

        corner = image.locator(".tv-resize-corner.bottom.right")
        x, y = center(corner)
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + 157, y + 57, steps=15)
        expect(image).to_be_visible()
        expect(page.get_by_role("region", name="节点操作")).to_be_hidden()
        changed = image.bounding_box()
        assert changed and changed["width"] > original["width"] + 75
        assert abs(changed["width"] / changed["height"] - 16 / 9) < 0.03
        assert abs(changed["x"] - original["x"]) < 2 and abs(changed["y"] - original["y"]) < 2
        page.mouse.up()
        expect(page.get_by_role("region", name="节点操作")).to_be_visible()
        page.get_by_role("button", name="撤销", exact=True).click()
        assert abs(image.bounding_box()["width"] - original["width"]) < 2
        page.get_by_role("button", name="重做", exact=True).click()
        assert abs(image.bounding_box()["width"] - changed["width"]) < 2

        body.dblclick()
        preview = page.get_by_role("dialog", name="原始素材.png")
        expect(preview.get_by_role("img", name="原始素材.png")).to_be_visible()
        page.keyboard.press("Escape")
        expect(preview).to_be_hidden()
        expect(image).to_be_focused()
        image.get_by_role("button", name="重命名节点 原始素材.png").dblclick()
        rename = image.get_by_role("textbox", name="重命名节点")
        rename.fill("尾帧")
        rename.press("Enter")
        image = canvas_node(page, "尾帧")
        expect(image).to_be_visible()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        page.reload()
        expect(image).to_be_visible()
        assert abs(image.bounding_box()["width"] - changed["width"]) < 2


@pytest.mark.parametrize("small_mp4", [True], indirect=True)
@pytest.mark.parametrize(("width", "height"), [(1440, 900), (320, 640)], ids=["desktop", "mobile"])
def test_tv_node_locator_browses_and_centers_nodes(
    tv_site, web_engine, small_mp4, width, height, tmp_path
):
    origin, auth, _, client = tv_site
    mobile = width == 320
    image_asset = asset(client, image_bytes("orange", size=(48, 64)), "镜头参考.png")
    video_asset = asset(client, small_mp4, "镜头片段.mp4")
    group = node("group", name="镜头场景", x=4800, y=6400, width=760, height=520)
    image = node(
        "image", name="机甲立绘", parentId=group["id"], assetId=image_asset, x=216, y=128, width=150
    )
    video = node("video", assetId=video_asset, x=2500, y=4500)
    others = [node("text", name=f"分镜 {index:02}", x=index * 280, y=180) for index in range(39)]
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")
        trigger = page.get_by_role("button", name="节点定位", exact=True)
        panel = page.get_by_role("region", name="节点定位", exact=True)
        close = panel.get_by_role("button", name="关闭", exact=True)

        def activate(control):
            (control.tap if mobile else control.click)()

        activate(trigger)
        expect(panel.get_by_text("暂无节点", exact=True)).to_be_visible()
        activate(close)
        expect(trigger).to_be_focused()
        expect(panel).to_be_hidden()

        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        initial_graph = (
            save_canvas(client, tv, [group, image, video, *others])
            .raise_for_status()
            .json()["graph"]
        )
        page.reload()
        target = canvas_node(page, "机甲立绘")
        expect(target).not_to_be_in_viewport()
        activate(trigger)
        expect(trigger).to_have_attribute("aria-expanded", "true")
        expect(panel).to_be_in_viewport(ratio=0.99)
        expect(panel.get_by_text("共 42 个节点", exact=True)).to_be_in_viewport(ratio=0.99)
        nav = page.get_by_role("navigation", name="画布导航")
        assert panel.bounding_box()["y"] + panel.bounding_box()["height"] <= nav.bounding_box()["y"]

        search = panel.get_by_role("searchbox", name="搜索节点名称或文件名")
        list_view = panel.get_by_role("radio", name="列表展示")
        grid_view = panel.get_by_role("radio", name="宫格展示")
        image_entry = panel.get_by_role("button", name="机甲立绘", exact=True)
        video_entry = panel.get_by_role("button", name="镜头片段.mp4", exact=True)
        thumbnail = image_entry.locator(".tv-locator-thumb")
        expect(list_view).to_be_checked()
        if mobile:
            expect(search).not_to_be_focused()
            assert trigger.bounding_box()["height"] >= 44
        else:
            expect(search).to_be_focused()
        expect(image_entry.locator("img")).to_have_js_property("naturalWidth", 48)
        expect(video_entry.locator("img")).to_be_visible()
        expect(video_entry.locator(".tv-locator-play")).to_be_visible()
        page.evaluate("document.documentElement.style.setProperty('--radius-default', '12px')")
        expect(panel).to_have_css("border-radius", "12px")
        expect(thumbnail).to_have_css("border-radius", "12px")
        assert abs(center(image_entry)[0] - center(video_entry)[0]) < 1
        assert center(image_entry)[1] < center(video_entry)[1]
        page.screenshot(path=tmp_path / f"node-locator-list-{width}.png")

        scroll = panel.locator(".tv-locator-scroll")
        if not mobile:
            assert scroll.evaluate("""element => {
              if (!matchMedia('(pointer: fine)').matches || !CSS.supports('selector(::-webkit-scrollbar)')) return true;
              const bar = getComputedStyle(element, '::-webkit-scrollbar');
              const thumb = getComputedStyle(element, '::-webkit-scrollbar-thumb');
              return bar.width === '8px' && thumb.borderLeftWidth === '2px' && thumb.backgroundClip === 'padding-box';
            }""")
        scroll.evaluate("element => element.scrollBy(0, 400)")
        expect(scroll).to_have_js_property("scrollTop", 400)
        expect(panel.get_by_text("共 42 个节点", exact=True)).to_be_in_viewport(ratio=0.99)
        activate(grid_view)
        expect(grid_view).to_be_checked()
        expect(scroll).to_have_js_property("scrollTop", 0)
        expect(image_entry).to_be_in_viewport(ratio=0.99)
        expect(thumbnail).to_have_css("border-radius", "12px")
        assert abs(center(image_entry)[1] - center(video_entry)[1]) < 1
        assert center(image_entry)[0] < center(video_entry)[0]
        page.screenshot(path=tmp_path / f"node-locator-grid-{width}.png")

        search.fill("未匹配的名称")
        expect(panel.get_by_text("没有找到符合条件的节点", exact=True)).to_be_visible()
        search.fill("镜头参考.PNG")
        expect(image_entry).to_be_visible()
        expect(video_entry).to_have_count(0)
        activate(image_entry)
        expect(target).to_have_class(re.compile(r"\bselected\b"))
        expect(target).to_be_in_viewport(ratio=0.99)
        exposed_left = 0
        if mobile:
            expect(panel).to_be_hidden()
            expect(trigger).to_be_focused()
        else:
            expect(panel).to_be_visible()
            expect(image_entry).to_have_attribute("aria-pressed", "true")
            image_entry.press("Delete")
            expect(target).to_have_count(1)
            bounds = panel.bounding_box()
            exposed_left = bounds["x"] + bounds["width"]
        top = page.locator(".tv-editor-top").bounding_box()
        bottom = page.locator(".tv-editor-bottom").bounding_box()
        x, y = center(target)
        assert abs(x - (exposed_left + width) / 2) < 3
        assert abs(y - (top["y"] + top["height"] + bottom["y"]) / 2) < 3
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        page.screenshot(path=tmp_path / f"node-locator-selected-{width}.png")

        if mobile:
            activate(trigger)
            expect(grid_view).to_be_checked()
            expect(image_entry).to_have_attribute("aria-pressed", "true")
        search.press("Escape")
        expect(panel).to_be_hidden()
        expect(trigger).to_be_focused()
        expect(target).to_have_class(re.compile(r"\bselected\b"))
        expect(page.get_by_role("button", name="撤销", exact=True)).to_be_disabled()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert (
            client.get(path).raise_for_status().json()["graph"]["nodes"] == initial_graph["nodes"]
        )


@pytest.mark.parametrize("small_mp4", [True], indirect=True)
@pytest.mark.parametrize(("width", "height"), [(1440, 900), (320, 640)], ids=["desktop", "mobile"])
@pytest.mark.parametrize("overview", [False, True], ids=["canvas", "references"])
def test_tv_fullscreen_media_preview_plays_video_with_sound(
    tv_site, web_engine, small_mp4, width, height, tmp_path, overview
):
    origin, auth, _, client = tv_site
    image_name, video_name = "竖图.png", "有声视频长文件名用于检查手机标题和下载按钮.mp4"
    image = asset(client, image_bytes("orange", size=(48, 64)), image_name)
    video = asset(client, small_mp4, video_name)
    mobile = width == 320
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        save_canvas(
            client,
            tv,
            [
                node("video", assetId=video, x=40, y=120, width=144, height=108),
                node("image", assetId=image, x=40, y=272, width=114, height=152),
            ],
        ).raise_for_status()
        page.reload()
        if overview:
            page.get_by_role("link", name="总览", exact=True).click()
            page.get_by_role("tab", name="参考素材", exact=True).click()

        for kind, name in (("视频", video_name), ("图片", image_name)):
            is_video = kind == "视频"
            if overview:
                trigger = page.get_by_role("button", name=f"预览 {name}", exact=True)
                (trigger.tap if mobile else trigger.click)()
            else:
                card = canvas_node(page, kind)
                body = card.locator(".tv-material-body")
                if mobile:
                    body.tap()
                    trigger = page.get_by_role("region", name="节点操作").get_by_role(
                        "button", name="预览", exact=True
                    )
                    trigger.tap()
                else:
                    body.dblclick()
                    trigger = card
            preview = page.get_by_role("dialog", name=name, exact=True)
            expect(preview).to_be_visible()
            page.wait_for_function(
                "dialog => dialog.getAnimations().length === 0", arg=preview.element_handle()
            )
            assert preview.bounding_box() == pytest.approx(
                {"x": 0, "y": 0, "width": width, "height": height}, abs=1
            )
            media = preview.locator("video") if is_video else preview.get_by_role("img", name=name)
            expect(media).to_have_css("object-fit", "contain")
            close = preview.get_by_role("button", name="关闭", exact=True)
            expect(close).to_be_in_viewport(ratio=1)
            if overview:
                download = preview.get_by_role("link", name="下载原文件", exact=True)
                expect(download).to_be_in_viewport(ratio=1)
                assert center(download)[1] == pytest.approx(center(close)[1], abs=1)

            if is_video:
                expect(media).to_have_js_property("muted", False)
                expect(preview.get_by_role("button", name="暂停", exact=True)).to_be_visible()
                playing = media.element_handle()
                page.wait_for_function(
                    "video => !video.paused && video.currentTime > 0.05 && video.readyState >= 2",
                    arg=playing,
                )
                expect(preview.get_by_role("slider", name="播放位置")).to_be_visible()
            else:
                expect(media).to_have_js_property("naturalHeight", 64)

            frame = media.bounding_box()
            assert frame and frame["width"] == pytest.approx(width, abs=1)
            assert frame["height"] > height * 0.75
            if is_video:
                controls = preview.locator(".video-controls")
                expect(controls).to_be_in_viewport(ratio=1)
                assert controls.bounding_box()["y"] >= frame["y"] + frame["height"] - 1
                page.screenshot(path=tmp_path / "tv-fullscreen-video.png", animations="disabled")
                mute = preview.get_by_role("button", name="静音", exact=True)
                (mute.tap if mobile else mute.click)()
                expect(media).to_have_js_property("muted", True)
            else:
                page.screenshot(path=tmp_path / "tv-fullscreen-image.png", animations="disabled")
                if overview:
                    with page.expect_download() as downloaded:
                        (download.tap if mobile else download.click)()
                    assert downloaded.value.suggested_filename == name

            if mobile:
                close.tap()
            else:
                page.keyboard.press("Escape")
            expect(preview).to_be_hidden()
            expect(trigger).to_be_focused()
            if is_video:
                assert playing.evaluate("video => video.paused")


def test_tv_output_wire_creates_node_and_connection_in_one_edit(tv_site, web_engine):
    origin, auth, _, _ = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        page.mouse.dblclick(160, 230)
        page.get_by_role("dialog", name="选择节点").get_by_role("button", name="文本").click()
        text = canvas_node(page, "文本")
        expect(text).to_be_visible()
        start = center(text.locator(".tv-handle.source"))
        nodes = page.locator(".react-flow__node")
        edges = page.locator(".react-flow__edge")
        picker = page.get_by_role("dialog", name="添加并连接节点")
        pending = page.locator(".tv-pending-connection path")
        page.mouse.click(*start)
        expect(picker).to_be_hidden()
        drag(page, start, (640, 395))
        expect(picker.get_by_role("button")).to_have_count(4)
        expect(pending).to_have_count(1)
        page.keyboard.press("Escape")
        expect(picker).to_be_hidden()
        expect(pending).to_have_count(0)
        expect(nodes).to_have_count(1)
        expect(edges).to_have_count(0)

        drag(page, start, (660, 410))
        picker.get_by_role("button", name="视频", exact=True).click()
        video = canvas_node(page, "视频")
        expect(video).to_be_visible()
        x, y = center(video)
        assert abs(x - 660) < 2 and abs(y - 410) < 2
        expect(edges).to_have_count(1)
        edge = edges.first
        assert text.get_attribute("data-id") in edge.get_attribute("aria-label")
        page.get_by_role("button", name="撤销", exact=True).click()
        expect(nodes).to_have_count(1)
        expect(edges).to_have_count(0)
        page.get_by_role("button", name="重做", exact=True).click()
        expect(video).to_be_visible()
        expect(edges).to_have_count(1)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        page.reload()
        expect(video).to_be_visible()
        expect(edges).to_have_count(1)


def test_tv_completed_visual_outputs_fill_the_node_and_meet_the_connection(
    tv_site, web_engine, small_mp4
):
    origin, auth, _, client = tv_site
    fields = [{"name": "prompt", "kind": "string", "default": "兔子"}]
    image_flow = published(client, "tv-visual-image", fields, operation="image")
    video_flow = published(client, "tv-visual-video", fields)
    reference = asset(client, image_bytes("orange", size=(64, 36)))
    prompt = node("text", x=110, y=110, text="一只小白兔")
    image = node(
        "image", x=470, y=160, width=280, height=158, assetId=reference, workflow=choice(image_flow)
    )
    video = node("video", x=880, y=300, width=280, height=280, workflow=choice(video_flow))
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        canvas = client.get(path).raise_for_status().json()
        canvas = (
            save_canvas(
                client, canvas, [prompt, image, video], [edge(prompt, image), edge(image, video)]
            )
            .raise_for_status()
            .json()
        )
        image_job = start(client, canvas, image, image_flow).raise_for_status().json()
        page.reload()
        image_card = canvas_node(page, "图片")
        expect(image_card.locator(".tv-node-status .task-state")).to_be_visible()
        assert image_card.locator(".tv-material-body").bounding_box() == image_card.bounding_box()

        complete_official_outputs(
            client, image_job, [("方图.png", image_bytes("green", size=(64, 64)))]
        )
        canvas = client.get(path).raise_for_status().json()
        video_job = start(client, canvas, video, video_flow).raise_for_status().json()
        complete_official_outputs(client, video_job, [("成品.mp4", small_mp4)])
        page.reload()

        for kind in ("图片", "视频"):
            card = canvas_node(page, kind)
            expect(card.locator(".tv-material")).to_have_attribute("data-visual", "true")
            media = card.locator("img")
            expect(media).to_be_visible()
            expect(media).to_have_attribute("data-loaded", "true")
            transitions = media.evaluate("img => getComputedStyle(img).transitionProperty")
            assert {"all", "opacity"}.isdisjoint(value.strip() for value in transitions.split(","))
            expect(media).to_have_css("opacity", "1")
            assert card.bounding_box() == media.bounding_box()
            assert media.evaluate("""img => {
              const frame = img.getBoundingClientRect();
              return img.naturalWidth > 0 && Math.abs(frame.width / frame.height - img.naturalWidth / img.naturalHeight) < 0.02;
            }""")
            expect(card.get_by_text("已完成", exact=True)).to_have_count(0)

        assert image_card.bounding_box()["width"] == image_card.bounding_box()["height"] == 280
        assert canvas_node(page, "文本").bounding_box()["height"] < 90
        lines = page.locator(".react-flow__edge-path")
        expect(lines).to_have_count(2)
        endpoint = lines.first.evaluate("path => path.getPointAtLength(path.getTotalLength()).x")
        assert abs(endpoint - image["x"]) < 1


@pytest.mark.parametrize("width", [1440, 320])
def test_tv_material_actions_and_references_fit_the_canvas(tv_site, web_engine, width):
    origin, auth, workflow, client = tv_site
    narrow = width < 700
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 900, mobile=narrow)
        tv = client.get(f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}").raise_for_status().json()
        prompt = "参考文字，应以一行显示。" * 16
        filename = "镜头衔接用的长文件名" * 10 + ".png"
        asset_id = asset(client, image_bytes("blue", size=(64, 36)), filename)
        text = node("text", x=28, y=205, text=prompt)
        image = node("image", x=28, y=535, assetId=asset_id)
        video = node(
            "video", x=42 if narrow else 620, y=330 if narrow else 116, workflow=choice(workflow)
        )
        save_canvas(
            client, tv, [text, image, video], [edge(text, video), edge(image, video)]
        ).raise_for_status()
        page.reload()

        generation = page.get_by_role("region", name="生成面板")
        source = canvas_node(page, "图片")
        (source.tap if narrow else source.click)()
        choose_workflow = generation.get_by_role("button", name="选择工作流", exact=True)
        use_workflow = generation.get_by_role("button", name="用此素材生成", exact=True)
        for control in (choose_workflow, use_workflow):
            expect(control).to_be_in_viewport(ratio=1)
        choose_box = choose_workflow.bounding_box()
        use_box = use_workflow.bounding_box()
        panel_box = generation.bounding_box()
        assert panel_box and choose_box and use_box
        assert choose_box["y"] == pytest.approx(use_box["y"], abs=1)
        assert 0 <= panel_box["height"] - max(choose_box["height"], use_box["height"]) <= 16

        target = canvas_node(page, "视频")
        (target.tap if narrow else target.click)()
        actions = page.get_by_role("region", name="节点操作")
        expect(actions).to_be_in_viewport(ratio=0.99)
        expect(generation).to_be_in_viewport(ratio=0.99)
        expect(actions).to_have_css("backdrop-filter", "none")
        expect(generation).to_have_css("backdrop-filter", "none")
        action_box = actions.bounding_box()
        node_box = target.bounding_box()
        assert action_box["y"] + action_box["height"] < node_box["y"]
        assert generation.bounding_box()["y"] > node_box["y"] + node_box["height"]
        if not narrow:
            tools = page.locator(".tv-editor-tools").bounding_box()
            assert action_box["y"] < tools["y"] + tools["height"]
            caption = target.locator(".tv-node-caption").bounding_box()
            assert action_box["y"] + action_box["height"] < caption["y"]

        references = generation.get_by_role("list", name="参考内容")
        items = references.get_by_role("listitem")
        expect(items).to_have_count(2)
        expect(items.nth(0)).to_have_attribute("title", "提示词")
        expect(items.nth(0)).to_contain_text(prompt)
        expect(items.nth(0).locator(".tv-reference-excerpt")).to_have_css(
            "text-overflow", "ellipsis"
        )
        reference_image = items.nth(1)
        expect(reference_image).to_have_text("参考图")
        expect(reference_image).to_have_attribute("title", f"参考图 · {filename}")
        expect(reference_image.locator("img")).to_have_attribute("data-loaded", "true")
        assert reference_image.locator("img").evaluate("img => img.naturalWidth > 0")
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")

        manual = "镜头缓慢推近。\n保持主体居中。"
        prompt_input = generation.get_by_role("textbox", name="提示词", exact=True)
        expect(prompt_input).to_be_in_viewport()
        prompt_input.fill(manual)
        workflow_choice = generation.get_by_role("button", name=re.compile("^更换工作流"))
        expect(workflow_choice).to_contain_text(workflow["name"])
        expect(workflow_choice).to_be_in_viewport(ratio=1)
        assert workflow_choice.locator("span").evaluate(
            "name => name.scrollWidth <= name.clientWidth"
        )
        (workflow_choice.tap if narrow else workflow_choice.click)()
        picker = page.get_by_role("dialog", name="更换工作流")
        expect(picker).to_be_visible()
        picker.get_by_role("button", name="关闭", exact=True).click()
        expect(generation.get_by_role("button", name="生成", exact=True)).to_be_in_viewport(ratio=1)
        parameters = generation.get_by_role("button", name=re.compile("^本次参数"))
        (parameters.tap if narrow else parameters.click)()
        dialog = page.get_by_role("dialog", name="本次参数")
        combined = f"{prompt}\n{manual}"
        preview = dialog.locator(".tv-linked-text")
        expect(preview).to_have_text(re.compile(re.escape(combined)))
        expect(dialog.get_by_text("上游文字与节点输入", exact=True)).to_be_visible()
        expect(dialog.locator(".tv-linked-media")).to_contain_text(filename)
        dialog.get_by_role("button", name="关闭", exact=True).click()
        with page.expect_response(
            lambda response: (
                response.url.endswith(f"/nodes/{video['id']}/generate")
                and response.request.method == "POST"
            )
        ) as submission:
            generation.get_by_role("button", name="生成", exact=True).click()
        assert submission.value.ok
        assert submission.value.json()["inputValues"]["prompt"] == combined
        page.reload()
        (target.tap if narrow else target.click)()
        expect(prompt_input).to_have_value(manual)


def test_tv_desktop_canvas_pan_zoom_selection_and_material_actions(tv_site, web_engine, tmp_path):
    origin, auth, workflow, _ = tv_site
    browser = web_engine.launch()
    try:
        page = tv_page(browser, origin, auth, 1440, 900)
        original_title = page.get_by_role("button", name="重命名 TV「未命名 TV」", exact=True)
        title_field = page.get_by_role("textbox", name="名称", exact=True)
        expect(page.get_by_role("heading", name="未命名 TV", exact=True)).to_be_visible()
        expect(title_field).to_have_count(0)
        original_title.click()
        expect(title_field).to_be_focused()
        title_field.fill("放弃本次改名")
        title_field.press("Escape")
        expect(title_field).to_have_count(0)
        expect(original_title).to_be_focused()
        original_title.press("Enter")
        title_field.fill("桌面画布")
        title_field.press("Enter")
        expect(page.get_by_role("heading", name="桌面画布", exact=True)).to_be_visible()
        expect(page.get_by_role("button", name="重命名 TV「桌面画布」", exact=True)).to_be_focused()
        box = page.locator(".tv-scene").bounding_box()
        assert box

        def add(kind, x, y):
            page.mouse.dblclick(x, y)
            choices = page.get_by_role("dialog", name="选择节点")
            expect(choices.get_by_role("button")).to_have_count(5)
            choices.get_by_role("button", name=kind, exact=True).click()

        left, top = 100, box["y"] + 115
        add("文本", left, top)
        text = canvas_node(page, "文本")
        bounds = text.bounding_box()
        assert bounds and abs(bounds["x"] - left) < 1 and abs(bounds["y"] - top) < 1
        page.locator(".react-flow__pane").evaluate("""element => {
          const clipboardData = new DataTransfer();
          clipboardData.setData('text/plain', '桌面粘贴的文本');
          element.dispatchEvent(new ClipboardEvent('paste', {bubbles: true, clipboardData}));
        }""")
        expect(text).to_contain_text("桌面粘贴的文本")

        add("图片", 420, top + 110)
        image = canvas_node(page, "图片")
        page.get_by_role("button", name="从资产库选择").click()
        page.get_by_role("button", name=re.compile(r"原始素材\.png")).click()
        expect(image.locator("img")).to_be_visible()
        page.get_by_role("button", name="预览").click()
        expect(page.get_by_role("dialog", name="原始素材.png")).to_be_visible()
        page.get_by_role("button", name="关闭", exact=True).click()
        expect(page.locator(".ui-overlay")).to_have_count(0)

        # 先用鼠标左键和中键平移，再以光标位置为中心缩放。
        drag(page, (900, 120), (970, 160))
        expect(text).to_be_visible()
        bounds = text.bounding_box()
        assert bounds and abs(bounds["x"] - (left + 70)) < 2
        drag(page, (970, 160), (900, 120), button="middle")
        bounds = text.bounding_box()
        assert bounds and abs(bounds["x"] - left) < 2

        def world_at(x, y):
            return page.locator(".react-flow__viewport").evaluate(
                """(view, [x, y]) => {
              const rect = view.closest('.tv-scene').getBoundingClientRect();
              const transform = new DOMMatrix(getComputedStyle(view).transform);
              return [(x - rect.left - transform.e) / transform.a,
                (y - rect.top - transform.f) / transform.d, transform.a];
            }""",
                [x, y],
            )

        x, y = 700, 400
        before = world_at(x, y)
        page.mouse.move(x, y)
        page.mouse.wheel(0, -120)
        expect(page.locator(".tv-zoom-value")).not_to_have_text("100%")
        after = world_at(x, y)
        assert (
            after[2] > before[2]
            and max(abs(a - b) for a, b in zip(before[:2], after[:2], strict=True)) < 1
        )
        page.mouse.wheel(0, 120)
        expect(page.locator(".tv-zoom-value")).to_have_text("100%")

        # 用 Ctrl 从平移切换到框选，再验证撤销和重做一次实际移动。
        page.keyboard.down("Control")
        expect(page.get_by_role("button", name="选择", exact=True)).to_have_attribute(
            "aria-pressed", "true"
        )
        page.mouse.move(40, top - 45)
        page.mouse.down()
        page.mouse.move(660, top + 285, steps=16)
        expect(page.locator(".react-flow__selection")).to_be_visible()
        opacity = page.locator(".react-flow__selection").evaluate("""box => {
          const context = document.createElement('canvas').getContext('2d');
          context.fillStyle = getComputedStyle(box).backgroundColor;
          context.fillRect(0, 0, 1, 1);
          return context.getImageData(0, 0, 1, 1).data[3];
        }""")
        assert 0 < opacity < 64
        page.mouse.up()
        page.keyboard.up("Control")
        expect(page.locator(".react-flow__node.selected")).to_have_count(2)
        batch = page.locator(".react-flow__nodesselection-rect")
        expect(batch).to_be_visible()
        expect(batch).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        selection_actions = page.get_by_role("region", name="选区操作")
        expect(selection_actions.get_by_role("button", name="将选中节点编组")).to_be_visible()
        selection_toolbar = selection_actions.bounding_box()
        selected_bounds = batch.bounding_box()
        top_gap = selected_bounds["y"] - selection_toolbar["y"] - selection_toolbar["height"]
        bottom_gap = selection_toolbar["y"] - selected_bounds["y"] - selected_bounds["height"]
        assert 0 <= max(top_gap, bottom_gap) <= 16
        for selected_node in (text, image):
            assert selected_node.evaluate("""node => {
              const body = node.querySelector('.tv-material-body');
              const rect = body.getBoundingClientRect();
              const top = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
              return body.contains(top);
            }""")
        prior = text.bounding_box()
        prior_image = image.bounding_box()
        assert prior and prior_image
        drag(page, (prior["x"] + 40, prior["y"] + 32), (prior["x"] + 90, prior["y"] + 60))
        moved = text.bounding_box()
        moved_image = image.bounding_box()
        assert moved and moved_image and 40 < moved["x"] - prior["x"] <= 50
        assert abs(moved_image["x"] - prior_image["x"] - (moved["x"] - prior["x"])) < 2
        page.get_by_role("button", name="撤销", exact=True).click()
        assert abs(text.bounding_box()["x"] - prior["x"]) < 2
        page.get_by_role("button", name="重做", exact=True).click()
        assert abs(text.bounding_box()["x"] - moved["x"]) < 2

        page.get_by_role("button", name="选择", exact=True).click()
        page.keyboard.down("Space")
        expect(page.get_by_role("button", name="平移", exact=True)).to_have_attribute(
            "aria-pressed", "true"
        )
        page.keyboard.up("Space")
        expect(page.get_by_role("button", name="选择", exact=True)).to_have_attribute(
            "aria-pressed", "true"
        )
        page.get_by_role("button", name="平移", exact=True).click()
        selection_actions.get_by_role("button", name="将选中节点编组").click()
        group = page.locator(".tv-group")
        expect(group).to_have_count(1)
        page.evaluate("document.documentElement.style.setProperty('--radius-default', '24px')")
        expect(group).to_have_css("border-radius", "24px")
        expect(group).not_to_have_css("background-color", "rgba(0, 0, 0, 0)")
        group_title = group.locator(".tv-group-title")
        expect(group_title).to_have_css("border-top-width", "0px")
        expect(group_title).to_have_css("border-radius", "24px")
        expect(group_title).to_have_css("inset-inline-start", "24px")
        member_count = group.locator("[aria-label='2 个节点']")
        expect(member_count).to_have_text("2")
        expect(member_count).to_have_css("opacity", "1")
        group_before = group.bounding_box()
        member_before = text.bounding_box()
        label = group.locator(".tv-group-label")
        assert label.bounding_box()["width"] < group_before["width"] / 2
        label.dblclick()
        group_name = group.get_by_role("textbox", name="重命名组")
        expect(group_name).to_be_focused()
        group_name.fill("镜头参考")
        group_name.press("Enter")
        expect(label).to_contain_text("镜头参考")
        page.screenshot(path=tmp_path / "tv-group.png", animations="disabled")
        x, y = center(group.locator(".tv-resize-corner.top.left"))
        drag(page, (x, y), (x - 35, y - 30))
        assert group.bounding_box()["width"] > group_before["width"] + 30
        assert text.bounding_box() == member_before
        page.get_by_role("button", name="贴合内容").click()
        assert group.bounding_box() == group_before
        assert text.bounding_box() == member_before

        x, y = center(group.locator(".tv-resize-corner.bottom.right"))
        drag(page, (x, y), (x, box["height"] - 45))
        group_toolbar = page.get_by_role("region", name="节点操作").bounding_box()
        assert group_toolbar["y"] + group_toolbar["height"] < group.bounding_box()["y"]
        page.get_by_role("button", name="贴合内容").click()

        # 拖动边框移动整个分组，在分组内框选可选中成员。
        x, y = center(group.locator(".tv-group-edge[data-side='right']"))
        drag(page, (x, y), (x + 45, y + 32))
        assert text.bounding_box()["x"] == pytest.approx(member_before["x"] + 45, abs=1)
        page.get_by_role("button", name="撤销", exact=True).click()
        x, y = center(label)
        drag(page, (x, y), (x + 30, y + 24))
        assert text.bounding_box()["x"] == pytest.approx(member_before["x"] + 30, abs=1)
        page.get_by_role("button", name="撤销", exact=True).click()
        assert text.bounding_box() == member_before
        choose = page.get_by_role("button", name="选择", exact=True)
        choose.click()
        expect(choose).to_have_attribute("aria-pressed", "true")
        start = (member_before["x"] + 36, member_before["y"] - 8)
        assert page.evaluate(
            "([x, y]) => document.elementFromPoint(x, y).matches('.react-flow__pane')", start
        )
        page.mouse.move(*start)
        page.mouse.down()
        page.mouse.move(member_before["x"] + 50, member_before["y"] + 24, steps=16)
        expect(page.locator(".react-flow__selection")).to_be_visible()
        page.mouse.up()
        expect(group).to_have_attribute("data-selected", "false")
        expect(text).to_have_class(re.compile(r"\bselected\b"))
        member_x, member_y = center(text.locator(".tv-material-body"))
        drag(page, (member_x, member_y), (member_x + 18, member_y + 16))
        assert text.bounding_box()["x"] == pytest.approx(member_before["x"] + 18, abs=1)
        assert group.bounding_box() == group_before
        page.get_by_role("button", name="撤销", exact=True).click()
        page.get_by_role("button", name="平移", exact=True).click()
        text.click(position={"x": 32, "y": 20})
        page.get_by_role("button", name="用此素材生成", exact=True).click()
        page.get_by_role("button", name=workflow["name"], exact=True).click()
        expect(canvas_node(page, "视频")).to_be_visible()
        expect(page.locator(".react-flow__edge")).to_have_count(1)
        actions = page.get_by_role("region", name="节点操作")
        generation = page.get_by_role("region", name="生成面板")
        expect(actions.get_by_role("button", name="上传素材")).to_be_visible()
        expect(actions.get_by_role("button", name="生成", exact=True)).to_have_count(0)
        expect(generation.get_by_role("button", name="生成", exact=True)).to_be_visible()
        expect(generation.get_by_role("list", name="参考内容")).to_contain_text("桌面粘贴的文本")
        generation.get_by_role("button", name=re.compile("^本次参数")).click()
        params = page.get_by_role("dialog", name="本次参数")
        expect(params.get_by_text("桌面粘贴的文本", exact=True)).to_be_visible()
        expect(params.get_by_text("缺少提示词", exact=True)).to_have_count(0)
        expect(params.get_by_text("缺少避免出现的内容", exact=True)).to_have_count(0)
        params.get_by_role("button", name="应用", exact=True).click()
        page.locator(".tv-scene").evaluate(
            """(scene, bytes) => {
              const dataTransfer = new DataTransfer();
              dataTransfer.items.add(new File([Uint8Array.from(bytes)], '拖入.png', {type:'image/png'}));
              scene.dispatchEvent(new DragEvent('drop', {bubbles:true, cancelable:true, dataTransfer,
                clientX:1050, clientY:490}));
            }""",
            list(image_bytes("blue")),
        )
        expect(canvas_node(page, "图片")).to_have_count(2)
        page.get_by_role("button", name="复制节点").click()
        expect(canvas_node(page, "图片")).to_have_count(3)
        page.get_by_role("button", name="删除节点").click()
        expect(canvas_node(page, "图片")).to_have_count(2)
        add("音频", 980, 550)
        page.get_by_label("上传素材", exact=True).set_input_files(
            {"name": "录音.wav", "mimeType": "audio/wav", "buffer": wav()}
        )
        audio = canvas_node(page, "音频")
        expect(audio.get_by_role("button", name="播放", exact=True)).to_be_visible()
        page.locator(".tv-scene").evaluate("""scene => {
          const dataTransfer = new DataTransfer();
          dataTransfer.setData('text/plain', '拖入画布的文字');
          scene.dispatchEvent(new DragEvent('drop', {bubbles:true, cancelable:true, dataTransfer,
            clientX:1030, clientY:730}));
        }""")
        expect(page.get_by_text("拖入画布的文字", exact=True)).to_be_visible()
        page.get_by_role("button", name="返回 TV", exact=True).click()
        page.get_by_role("link", name="桌面画布", exact=True).click()
        expect(page.locator(".react-flow__edge")).to_have_count(1)
        expect(page.locator(".tv-group")).to_have_count(1)
        page.mouse.move(1230, 700)
        expect(label).to_contain_text("镜头参考")
        expect(member_count).to_have_css("opacity", "0")
    finally:
        browser.close()


@pytest.mark.parametrize("width", [320, 390])
def test_tv_mobile_controls_and_run_parameters_fit_narrow_screen(tv_site, web_engine, width):
    origin, auth, workflow, _ = tv_site
    browser = web_engine.launch()
    try:
        page = tv_page(browser, origin, auth, width, 844, mobile=True)
        scene = page.locator(".tv-scene")
        full_canvas = {"x": 0, "y": 0, "width": width, "height": 844}
        assert scene.bounding_box() == full_canvas
        page.get_by_role("button", name="重命名 TV「未命名 TV」", exact=True).tap()
        field = page.get_by_role("textbox", name="名称", exact=True)
        expect(field).to_be_focused()
        title = "从首帧到尾帧的镜头参考与旁白校对——第二版"
        field.fill(title)
        page.get_by_role("button", name="添加节点").tap()
        expect(field).to_have_count(0)
        expect(page.get_by_role("heading", name=title, exact=True)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        node_picker = page.get_by_role("dialog", name="选择节点")
        expect(node_picker.get_by_role("button")).to_have_count(5)
        node_picker.get_by_role("button", name="视频", exact=True).tap()
        video = canvas_node(page, "视频")
        expect(video.locator(".tv-resize-corner")).to_have_count(4)
        actions = page.get_by_role("region", name="节点操作")
        generation = page.get_by_role("region", name="生成面板")
        for panel in (actions, generation):
            expect(panel).to_be_in_viewport(ratio=0.99)
            bounds = panel.bounding_box()
            assert (
                bounds
                and bounds["x"] >= 7
                and abs(bounds["x"] + bounds["width"] / 2 - width / 2) < 2
            )
        nav = page.get_by_role("navigation", name="画布导航")
        expect(nav).to_be_in_viewport(ratio=1)
        nav.get_by_role("button", name="小地图").tap()
        minimap = nav.get_by_role("img", name="小地图")
        expect(minimap).to_be_in_viewport(ratio=1)
        assert scene.bounding_box() == full_canvas
        tools = page.locator(".tv-editor-tools").bounding_box()
        assert actions.bounding_box()["y"] > tools["y"] + tools["height"]
        assert (
            generation.bounding_box()["y"] + generation.bounding_box()["height"]
            < (minimap.bounding_box()["y"])
        )
        nav.get_by_role("button", name="小地图").tap()
        nav.get_by_role("button", name="画布设置").tap()
        grid = page.get_by_role("dialog", name="画布设置")
        expect(grid).to_be_in_viewport(ratio=1)
        grid.get_by_role("radio", name="线", exact=True).tap()
        expect(page.locator(".react-flow__background-pattern.lines")).to_have_count(1)
        expect(page.locator(".react-flow__background pattern")).to_have_attribute("width", "48")
        nav.get_by_role("button", name="画布设置").tap()
        nav.get_by_role("button", name="快捷键").tap()
        help_dialog = page.get_by_role("dialog", name="快捷键")
        expect(help_dialog).to_be_in_viewport(ratio=0.99)
        help_dialog.get_by_text("上传到画布", exact=True).scroll_into_view_if_needed()
        expect(help_dialog.get_by_text("上传到画布", exact=True)).to_be_in_viewport()
        help_dialog.get_by_role("button", name="关闭", exact=True).tap()
        video_box = video.bounding_box()
        assert actions.bounding_box()["y"] + actions.bounding_box()["height"] < video_box["y"]
        assert generation.bounding_box()["y"] > video_box["y"] + video_box["height"]
        generation.get_by_role("button", name="选择工作流").tap()
        page.get_by_role("button", name=workflow["name"], exact=True).tap()
        page.get_by_role("button", name=re.compile("^本次参数")).tap()
        params = page.get_by_role("dialog", name="本次参数")
        expect(params.get_by_text("缺少提示词", exact=True)).to_be_visible()
        expect(params.get_by_text("缺少参考图", exact=True)).to_be_visible()
        expect(params.get_by_text("避免出现的内容", exact=True)).to_be_visible()
        expect(params.get_by_text("缺少避免出现的内容", exact=True)).to_have_count(0)
        params.get_by_role("spinbutton", name="时长").fill("3")
        expect(params.get_by_role("button", name="应用", exact=True)).to_be_enabled()
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        params.get_by_role("button", name="应用", exact=True).tap()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        page.reload()
        canvas_node(page, "视频").tap(position={"x": 24, "y": 25})
        page.get_by_role("button", name=re.compile("^本次参数")).tap()
        expect(params.get_by_role("spinbutton", name="时长")).to_have_value("3")
        params.get_by_role("button", name="关闭", exact=True).tap()
        page.get_by_role("button", name="添加节点").tap()
        node_picker.get_by_role("button", name="文本", exact=True).tap()
        text = canvas_node(page, "文本")
        expect(text).to_be_in_viewport(ratio=0.98)
        # 画布平移到目标位置时，在同一次读取中获取两个节点的位置。
        first, added = text.evaluate(
            "(added, first) => [first, added].map(node => node.getBoundingClientRect().toJSON())",
            video.element_handle(),
        )
        assert first["bottom"] <= added["top"]
        assert 0 <= added["left"] and added["right"] <= width
    finally:
        browser.close()


def test_tv_canvas_navigation_grid_and_zoom(tv_site, web_engine):
    origin, auth, _, _ = tv_site
    browser = web_engine.launch()
    try:
        page = tv_page(browser, origin, auth, 1440, 900)
        nav = page.get_by_role("navigation", name="画布导航")
        background = page.locator(".react-flow__background")
        frosted = re.compile(r"blur\([^)]+\) saturate\([^)]+\)")
        for selector in (".tv-editor-identity", ".tv-editor-tools", ".tv-navigation-controls"):
            expect(page.locator(selector)).to_have_css("backdrop-filter", frosted)
        expect(background).to_have_css("backdrop-filter", "none")
        assert background.bounding_box() == {"x": 0, "y": 0, "width": 1440, "height": 900}
        identity = page.locator(".tv-editor-identity").bounding_box()
        tools = page.locator(".tv-editor-tools").bounding_box()
        navigation = nav.bounding_box()
        assert 0 < identity["x"] < tools["x"] and identity["y"] == tools["y"] > 0
        assert navigation["x"] > 720 and 0 < 900 - navigation["y"] - navigation["height"] <= 24
        assert page.evaluate("""() => [[720, 24], [720, 880]].every(([x, y]) =>
            document.elementFromPoint(x, y).matches('.react-flow__pane'))""")
        slider = nav.get_by_role("slider", name="缩放滑杆")
        expect(slider).to_have_attribute("aria-valuenow", "100")
        grid_pattern = background.locator("pattern")
        expect(grid_pattern).to_have_attribute("width", "48")
        slider.press("ArrowRight")
        expect(slider).to_have_attribute("aria-valuenow", "101")
        assert float(grid_pattern.get_attribute("width")) == pytest.approx(48.48)
        track = nav.locator(".tv-zoom-slider").bounding_box()
        assert track
        drag(page, center(slider), (track["x"] + track["width"] / 2, center(slider)[1]))
        assert 200 <= int(slider.get_attribute("aria-valuenow")) <= 210
        page.emulate_media(reduced_motion="reduce")
        nav.get_by_role("button", name="重置视图").click()
        expect(slider).to_have_attribute("aria-valuenow", "100")

        scene = page.locator(".tv-scene").bounding_box()
        assert scene
        page.mouse.dblclick(860, scene["y"] + 360)
        page.get_by_role("dialog", name="选择节点").get_by_role("button", name="文本").click()
        text = canvas_node(page, "文本")
        expect(text).to_be_visible()
        before = text.bounding_box()
        nav.get_by_role("button", name="小地图").click()
        map_image = nav.get_by_role("img", name="小地图")
        expect(map_image).to_be_visible()
        map_nodes = map_image.locator(".react-flow__minimap-node")
        expect(map_nodes).to_have_count(1)
        radius = page.locator("html").evaluate(
            "root => getComputedStyle(root).getPropertyValue('--radius-default').trim()"
        )
        expect(nav.locator(".tv-minimap")).to_have_css("border-top-left-radius", radius)
        for attribute in ("rx", "ry"):
            assert float(map_nodes.get_attribute(attribute)) == float(radius.removesuffix("px"))
        map_x, map_y = center(map_image)
        drag(page, (map_x, map_y), (map_x + 30, map_y + 10))
        assert abs(text.bounding_box()["x"] - before["x"]) > 40
        nav.get_by_role("button", name="适合画布").click()
        expect(text).to_be_in_viewport(ratio=0.99)

        settings = nav.get_by_role("button", name="画布设置")
        settings.click()
        grid = page.get_by_role("dialog", name="画布设置")
        expect(grid.get_by_role("radio", name="点", exact=True)).to_be_checked()
        grid.get_by_role("radio", name="线", exact=True).click()
        expect(page.locator(".react-flow__background-pattern.lines")).to_have_count(1)
        grid.get_by_role("radio", name="空白", exact=True).click()
        expect(page.locator(".react-flow__background")).to_have_count(0)
        page.keyboard.press("Escape")
        expect(grid).to_be_hidden()
        expect(page.locator(".react-flow__node.selected")).to_have_count(0)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        page.reload()
        expect(text).to_be_visible()
        expect(page.locator(".react-flow__background")).to_have_count(0)
        settings.click()
        expect(grid.get_by_role("radio", name="空白", exact=True)).to_be_checked()
        grid.get_by_role("radio", name="点", exact=True).click()
        expect(page.locator(".react-flow__background-pattern.dots")).to_have_count(1)
    finally:
        browser.close()


@pytest.mark.parametrize(("width", "height"), [(1440, 900), (320, 640)], ids=["desktop", "mobile"])
def test_tv_group_title_frame_and_wire_keep_their_screen_size(
    tv_site, web_engine, width, height, tmp_path
):
    origin, auth, _, client = tv_site
    mobile = width == 320
    group_node = node("group", name="第一场 · 林间小屋", x=48, y=260, width=1360, height=700)
    first = node("text", name="角色参考", text="角色", parentId=group_node["id"], x=80, y=144)
    second = node("text", name="成品参考", text="镜头", parentId=group_node["id"], x=940, y=380)

    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        save_canvas(
            client, tv, [group_node, first, second], [edge(first, second)]
        ).raise_for_status()
        page.reload()
        nav = page.get_by_role("navigation", name="画布导航")
        zoom = nav.get_by_role("slider", name="缩放滑杆")
        group = page.locator(".tv-group")
        title = group.locator(".tv-group-title")
        label = title.get_by_role("button", name=re.compile("第一场 · 林间小屋"))
        wire = page.locator(".react-flow__edge-path")

        def screen_sizes():
            return group.evaluate("""group => {
                const viewport = group.closest('.react-flow__viewport');
                const title = group.querySelector('.tv-group-title');
                const scale = node => new DOMMatrixReadOnly(getComputedStyle(node).transform).a;
                const font = Number.parseFloat(getComputedStyle(title).fontSize);
                const spread = [...getComputedStyle(group).boxShadow.matchAll(/([\\d.]+)px/g)].at(-1);
                const stroke = getComputedStyle(viewport.querySelector('.react-flow__edge-path')).strokeWidth;
                return [
                    font * scale(title) * scale(viewport),
                    Number(spread[1]) * scale(viewport),
                    Number.parseFloat(stroke) * scale(viewport),
                ];
            }""")

        def set_zoom(key, percent):
            zoom.press(key)
            expect(zoom).to_have_attribute("aria-valuenow", str(percent))
            page.wait_for_function(
                """([group, scale]) => {
                    const viewport = group.closest('.react-flow__viewport');
                    const painted = new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a;
                    return Math.abs(painted - scale) < 0.001;
                }""",
                arg=[group.element_handle(), percent / 100],
            )

        expect(label).to_be_visible()
        expect(group).not_to_have_css("background-color", "rgba(0, 0, 0, 0)")
        expect(title).not_to_have_css("background-color", "rgba(0, 0, 0, 0)")
        normal_color = title.evaluate("element => getComputedStyle(element).color")
        assert screen_sizes() == pytest.approx([14, 1, 1], abs=0.1)

        set_zoom("Home", 10)
        expect(label).to_be_in_viewport(ratio=0.99)
        assert screen_sizes() == pytest.approx([14, 1, 1], abs=0.1)
        group_box = group.bounding_box()
        blank = (
            group_box["x"] + group_box["width"] * 0.55,
            group_box["y"] + group_box["height"] * 0.16,
        )
        assert page.evaluate(
            "([x, y]) => document.elementFromPoint(x, y).matches('.react-flow__pane')", blank
        )
        if not mobile or web_engine.name == "chromium":
            (touch_drag if mobile else drag)(page, blank, (blank[0] - 20, blank[1] + 16))
            page.wait_for_function(
                "([group, x]) => group.getBoundingClientRect().x < x - 12",
                arg=[group.element_handle(), group_box["x"]],
            )

        (label.tap if mobile else label.click)()
        expect(group).to_have_attribute("data-selected", "true")
        expect(title).not_to_have_css("color", normal_color)
        expect(label).to_have_css(
            "color", title.evaluate("element => getComputedStyle(element).color")
        )
        expect(label).to_have_css(
            "background-color",
            title.evaluate("element => getComputedStyle(element).backgroundColor"),
        )
        assert group.evaluate("""element => {
            const style = getComputedStyle(element);
            return style.getPropertyValue('--tv-group-border').trim()
                === style.getPropertyValue('--color-accent').trim();
        }""")
        x, y, hit_x, hit_y = wire.evaluate("""path => {
            const length = path.getTotalLength() / 2;
            const matrix = path.getScreenCTM();
            const center = path.getPointAtLength(length).matrixTransform(matrix);
            const next = path.getPointAtLength(length + 1).matrixTransform(matrix);
            const dx = next.x - center.x, dy = next.y - center.y;
            const offset = 6 / Math.hypot(dx, dy);
            return [
                Math.round(center.x), Math.round(center.y),
                center.x - dy * offset, center.y + dx * offset,
            ];
        }""")
        painted = page.screenshot(
            path=tmp_path / "tv-group-zoomed-out.png", animations="disabled", scale="css"
        )
        wire.evaluate("path => path.style.visibility = 'hidden'")
        background = page.screenshot(animations="disabled", scale="css")
        wire.evaluate("path => path.style.removeProperty('visibility')")
        pixels = ImageChops.difference(
            Image.open(BytesIO(painted)).convert("RGB"),
            Image.open(BytesIO(background)).convert("RGB"),
        ).crop((x - 2, y - 2, x + 3, y + 3))
        assert pixels.getchannel("G").getextrema()[1] >= 80

        (page.touchscreen.tap if mobile else page.mouse.click)(hit_x, hit_y)
        expect(page.locator(".react-flow__edge")).to_have_class(re.compile(r"\bselected\b"))

        set_zoom("End", 400)
        assert screen_sizes() == pytest.approx([14, 1, 1], abs=0.1)
        fit = nav.get_by_role("button", name="适合画布")
        (fit.tap if mobile else fit.click)()
        expect(label).to_be_in_viewport(ratio=0.99)
        top = page.locator(".tv-editor-top").bounding_box()
        assert title.bounding_box()["y"] >= top["y"] + top["height"]


@pytest.mark.parametrize("width", [1440, 320], ids=["desktop", "mobile"])
def test_tv_group_swatch_palette_saves_and_restores_colors(tv_site, web_engine, width, tmp_path):
    origin, auth, _, client = tv_site
    mobile = width == 320
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 760, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        first = node("group", name="道具参考", x=30, y=294, width=246, height=196)
        second = node("group", name="风格参考", color="green", x=30, y=556, width=246, height=116)
        child = node("text", text="镜头提示", x=16, y=48, width=152, parentId=first["id"])
        save_canvas(client, tv, [first, second, child]).raise_for_status()
        page.reload()

        group = page.locator(".tv-group").filter(has_text="道具参考")
        other_group = page.locator(".tv-group").filter(has_text="风格参考")
        title = group.locator(".tv-group-label")
        trigger = page.get_by_role("button", name="分组颜色", exact=True)
        palette = page.get_by_role("dialog", name="分组颜色", exact=True)
        blue = palette.get_by_role("radio", name="蓝色", exact=True)
        default = palette.get_by_role("radio", name="默认灰色", exact=True)

        def activate(control):
            (control.tap if mobile else control.click)()

        def group_colors(region):
            return region.evaluate("""group => {
                const title = group.querySelector('.tv-group-title');
                return [getComputedStyle(group).backgroundColor, getComputedStyle(title).backgroundColor];
            }""")

        def save_color(control, value):
            with page.expect_response(
                lambda response: (
                    response.request.method == "PUT" and urlsplit(response.url).path == path
                )
            ) as saved:
                activate(control)
            assert saved.value.ok
            assert [node["color"] for node in saved.value.json()["graph"]["nodes"]] == [
                value,
                "green",
                None,
            ]
            expect(page.locator(".tv-save-status")).to_have_text("已保存")

        default_colors = group_colors(group)
        expect(trigger).to_have_count(0)
        if mobile:
            activate(title)
        else:
            x, y = center(title)
            page.mouse.move(x, y)
            page.mouse.down()
            expect(group).to_have_attribute("data-selected", "true")
            expect(trigger).to_be_visible()
            page.mouse.up()
        expect(group).to_have_attribute("data-selected", "true")
        activate(trigger)
        expect(palette).to_be_in_viewport(ratio=0.99)
        expect(palette.get_by_role("radio")).to_have_count(10)
        expect(default).to_be_checked()
        assert blue.bounding_box()["height"] >= (44 if mobile else 34)
        save_color(blue, "blue")
        expect(palette).to_be_hidden()
        expect(trigger.locator(".tv-group-swatch")).to_have_attribute("data-group-color", "blue")

        page.reload()
        expect(group).to_have_attribute("data-group-color", "blue")
        expect(group).to_have_attribute("data-selected", "false")
        blue_colors = group_colors(group)
        green_colors = group_colors(other_group)
        assert all(
            len(set(values)) == 3
            for values in zip(default_colors, blue_colors, green_colors, strict=True)
        )
        page.screenshot(path=tmp_path / "tv-group-colors.png", animations="disabled")
        activate(title)
        activate(trigger)
        expect(blue).to_be_checked()
        page.screenshot(path=tmp_path / "tv-group-palette.png", animations="disabled")
        save_color(default, None)
        expect(group).not_to_have_attribute("data-group-color", re.compile(".+"))
        save_color(page.get_by_role("button", name="撤销", exact=True), "blue")
        expect(group).to_have_attribute("data-group-color", "blue")

        editor_url = page.url
        page.goto(origin)
        activate(page.get_by_role("button", name=f"账户 {auth['username']}", exact=True))
        radius = page.get_by_role("group", name="圆角（实验性）")
        increase = radius.get_by_role("menuitem", name="增大圆角", exact=True)
        for _ in range(8):
            activate(increase)
        expect(radius.locator("output")).to_have_text("8 px")
        page.goto(editor_url)
        activate(title)
        activate(trigger)
        for surface in (
            group,
            group.locator(".tv-group-title"),
            page.locator(".tv-group-actions"),
            trigger.locator(".tv-group-swatch"),
            palette,
            blue.locator(".tv-group-swatch"),
        ):
            expect(surface).to_have_css("border-top-left-radius", "8px")
        page.screenshot(path=tmp_path / "tv-group-rounded.png", animations="disabled")


def test_tv_keyboard_copy_group_and_selection(tv_site, web_engine):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        tv_id = page.url.rsplit("/", 1)[-1]
        path = f"/api/v1/tvs/{tv_id}"
        tv = client.get(path).raise_for_status().json()
        text = node("text", x=180, y=170, text="剪贴板中的提示词")
        picture = node("image", x=510, y=170, assetId=asset(client, image_bytes("orange")))
        save_canvas(client, tv, [text, picture], [edge(text, picture)]).raise_for_status()
        page.reload()
        text_card, image_card = canvas_node(page, "文本"), canvas_node(page, "图片")
        expect(image_card.locator("img")).to_be_visible()

        text_card.click()
        image_card.click(modifiers=["Shift"])
        selection = page.locator(".react-flow__node.selected")
        expect(selection).to_have_count(2)
        page.keyboard.press("Escape")
        expect(selection).to_have_count(0)
        page.keyboard.press("Control+a")
        expect(selection).to_have_count(2)
        page.keyboard.press("Control+g")
        group = page.locator(".tv-group")
        expect(group).to_have_count(1)

        modifier = "Meta" if page.evaluate("/Mac/.test(navigator.platform)") else "Control"
        page.keyboard.press(f"{modifier}+c")
        page.mouse.move(1010, 500)
        page.keyboard.press(f"{modifier}+v")
        nodes = page.locator(".react-flow__node")
        expect(nodes).to_have_count(6)
        expect(page.locator(".react-flow__edge")).to_have_count(2)
        expect(image_card.locator("img")).to_have_count(2)
        expect(text_card.get_by_text("剪贴板中的提示词")).to_have_count(2)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        copied = client.get(path).raise_for_status().json()["graph"]
        new_nodes = [
            item for item in copied["nodes"] if item["id"] not in (text["id"], picture["id"])
        ]
        copied_edge = next(item for item in copied["edges"] if item["target"] != picture["id"])
        clone_source = next(item for item in new_nodes if item["id"] == copied_edge["source"])
        clone_target = next(item for item in new_nodes if item["id"] == copied_edge["target"])
        assert clone_source["parentId"] == clone_target["parentId"]
        original_group = next(
            item["parentId"] for item in copied["nodes"] if item["id"] == text["id"]
        )
        assert clone_source["parentId"] not in (None, original_group)

        page.keyboard.press("Control+Shift+g")
        expect(group).to_have_count(1)
        expect(nodes).to_have_count(5)
        page.keyboard.press("Control+z")
        expect(group).to_have_count(2)
        page.keyboard.press("Control+Shift+z")
        expect(group).to_have_count(1)
        page.keyboard.press("Control+z")
        page.keyboard.press("Control+y")
        expect(group).to_have_count(1)
        page.keyboard.press("Backspace")
        expect(nodes).to_have_count(3)
        expect(page.locator(".react-flow__edge")).to_have_count(1)
        page.keyboard.press("Control+a")
        page.keyboard.press("Delete")
        expect(nodes).to_have_count(0)


def test_tv_single_finger_marquee_exposes_grouping_in_narrow_editor(tv_site, web_engine, tmp_path):
    if web_engine.name != "chromium":
        pytest.skip("Touch drag input uses Chromium's browser protocol")
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 390, 844, mobile=True)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        first = node("text", x=46, y=227, text="片头")
        second = node("text", x=82, y=417, text="片尾")
        save_canvas(client, tv, [first, second], [edge(first, second)]).raise_for_status()
        page.reload()
        expect(canvas_node(page, "文本")).to_have_count(2)
        page.get_by_role("button", name="选择", exact=True).tap()
        touch_drag(page, (25, 200), (313, 544))
        selection_actions = page.get_by_role("region", name="选区操作")
        expect(selection_actions).to_be_in_viewport()
        selection_actions.get_by_role("button", name="将选中节点编组").tap()
        group = page.locator(".tv-group")
        expect(group).to_have_attribute("data-selected", "true")
        page.evaluate("document.documentElement.style.setProperty('--radius-default', '24px')")
        expect(group).to_have_css("border-radius", "24px")
        expect(group.locator(".tv-group-title")).to_have_css("inset-inline-start", "24px")
        page.screenshot(path=tmp_path / "tv-group.png", animations="disabled")
        actions = page.get_by_role("region", name="节点操作")
        actions.get_by_role("button", name="解散选中的组").tap()
        expect(group).to_have_count(0)
        expect(canvas_node(page, "文本")).to_have_count(2)
        expect(page.locator(".react-flow__edge")).to_have_count(1)
