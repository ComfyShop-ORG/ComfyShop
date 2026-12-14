"""在浏览器中验证 TV 的常规入口、画布手势和共享参数面板。"""

import json
import re
import subprocess
import sys
from io import BytesIO
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
from zipfile import ZipFile

import pytest
from helpers import report_inventory, serve_test_app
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
from test_reference_inputs import fixed_reference_workflow, qwen_reference_workflow
from test_tv import (
    choice,
    edge,
    node,
    publish_result,
    published,
    reference_workflow,
    save_canvas,
    start,
    wav,
)

from comfyshop_api.services.inputs import field_id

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


def open_tv_gallery(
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
    return page


def tv_page(
    browser, origin, auth, width, height, *, mobile=False, service_workers="allow", density=1
):
    page = open_tv_gallery(
        browser,
        origin,
        auth,
        width,
        height,
        mobile=mobile,
        service_workers=service_workers,
        density=density,
    )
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


def expect_tv_toolbar_spacing(page, control_size):
    panels = page.locator(".tv-panel-tools")
    expect(panels.get_by_role("button")).to_have_count(4)
    expect(panels.get_by_role("button", name="全部功能", exact=True)).to_be_visible()
    for button in panels.get_by_role("button").all():
        assert button.bounding_box()["width"] == pytest.approx(control_size)
        assert not button.inner_text().strip()
    for group in [panels, page.locator(".tv-navigation-controls")]:
        controls = group.locator("button, .tv-zoom-slider")
        boxes = [control.bounding_box() for control in controls.all()]
        assert all(box and abs(box["height"] - control_size) < 1 for box in boxes)
        for left, right in zip(boxes, boxes[1:], strict=False):
            if abs(left["y"] - right["y"]) < 1:
                assert right["x"] - left["x"] - left["width"] == pytest.approx(4, abs=0.5)


def displayed_prompt(text):
    # 正文用断行控制字符把引用维持在一行，按读到的内容断言。
    spacing = r"[\u2060\u202f]*"
    return re.compile(
        r"^"
        + spacing
        + spacing.join(r"[ \u00a0]" if ch == " " else re.escape(ch) for ch in text)
        + spacing
        + r"$"
    )


@pytest.mark.parametrize("route, endpoint", [("/projects", "projects"), ("/tv", "tvs")])
def test_record_cards_fit_their_column_width(tv_site, web_engine, route, endpoint):
    origin, auth, _, client = tv_site
    name = "画廊封面"
    client.post(f"/api/v1/{endpoint}", json={"name": name}).raise_for_status()
    with web_engine.launch() as browser:
        page = open_tv_gallery(browser, origin, auth, 1320, 850)
        page.goto(origin + route)
        card = page.get_by_role("link", name=name, exact=True)
        summary = card.locator(".project-card-summary")
        arrow = card.locator(".project-card-title svg")
        expect(summary).to_have_css("padding-top", "16px")
        expect(arrow).to_be_visible()
        page.get_by_role("button", name=f"账户 {auth['username']}", exact=True).click()
        page.get_by_role("menuitem", name="瀑布流密度（实验性）").press("ArrowRight")
        page.get_by_role("menuitemradio", name="最紧凑", exact=True).click()
        expect(summary).to_have_css("padding-top", "12px")
        expect(arrow).to_be_hidden()
        page.set_viewport_size({"width": 375, "height": 850})
        expect(summary).to_have_css("padding-top", "12px")
        expect(arrow).to_be_hidden()


@pytest.mark.parametrize("width", [1280, 320])
def test_tv_management_uses_the_workspace_record_flow(tv_site, web_engine, width, tmp_path):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 844, mobile=width < 700)
        url = page.url
        canvas = page.locator(".tv-flow")
        expect(canvas).to_have_attribute("data-grid-style", "dots")
        page.get_by_role("button", name="画布设置", exact=True).click()
        page.get_by_role("radio", name="线", exact=True).click()
        expect(canvas).to_have_attribute("data-grid-style", "lines")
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
        page.get_by_role("link", name="返回 TV", exact=True).click()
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


def test_tv_canvas_settings_are_local_to_the_browser_and_tv(tv_site, web_engine):
    origin, auth, _, client = tv_site
    first, second = [
        client.post("/api/v1/tvs", json={"name": name}).raise_for_status().json()
        for name in ("第一张画布", "第二张画布")
    ]
    switches = ("网格吸附", "仅显示选中节点连线", "始终显示节点名称和图标")
    writes = []

    def open_settings(page):
        page.get_by_role("button", name="画布设置", exact=True).click()
        return page.get_by_role("dialog", name="画布设置", exact=True)

    def check(panel, grid, enabled=()):
        expect(panel.get_by_role("radio", name=grid, exact=True)).to_be_checked()
        for name in switches:
            expect(panel.get_by_role("switch", name=name)).to_have_attribute(
                "aria-checked", "true" if name in enabled else "false"
            )

    def record_write(request):
        if request.method in {"PUT", "PATCH", "POST"} and "/api/v1/tvs/" in request.url:
            writes.append((request.method, urlsplit(request.url).path))

    with web_engine.launch() as browser:
        page = open_tv_gallery(browser, origin, auth, 1280, 800)
        other = open_tv_gallery(browser, origin, auth, 390, 800, mobile=True)
        for tab in (page, other):
            tab.on("request", record_write)
            tab.get_by_role("link", name=first["name"], exact=True).click()

        panel = open_settings(page)
        check(panel, "点")
        panel.get_by_role("radio", name="线", exact=True).click()
        for name in switches:
            panel.get_by_role("switch", name=name).click()
        check(panel, "线", switches)
        page.reload()
        check(open_settings(page), "线", switches)

        other_panel = open_settings(other)
        check(other_panel, "点")
        other_panel.get_by_role("radio", name="空白", exact=True).click()
        other_panel.get_by_role("switch", name=switches[1]).click()
        other.reload()
        check(open_settings(other), "空白", (switches[1],))

        page.goto(f"{origin}/tv/{second['id']}")
        check(open_settings(page), "点")
        page.goto(f"{origin}/tv/{first['id']}")
        check(open_settings(page), "线", switches)
        assert not writes
        for tv in (first, second):
            saved = client.get(f"/api/v1/tvs/{tv['id']}").raise_for_status().json()
            assert (saved["revision"], saved["graph"]) == (tv["revision"], tv["graph"])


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
    image_node = node("image", assetId=reference)
    text_node = node("text", x=400, y=320, text="参考备注")
    first = (
        save_canvas(owner, first, [image_node, text_node], [edge(image_node, text_node)])
        .raise_for_status()
        .json()
    )
    path = f"/api/v1/tvs/{first['id']}"
    first = (
        owner.put(
            path,
            json={
                "name": first["name"],
                "description": first["description"],
                "revision": first["revision"],
                "graph": {
                    **first["graph"],
                    "savedViews": [
                        {"id": str(uuid4()), "name": "参考区", "x": 220, "y": 160, "zoom": 0.5}
                    ],
                },
            },
        )
        .raise_for_status()
        .json()
    )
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
        expect(page.get_by_role("button", name="全部功能", exact=True)).to_have_count(0)
        wires = page.locator(".react-flow__edge")
        expect(wires).to_have_count(1)
        settings = page.get_by_role("button", name="画布设置", exact=True)
        settings.tap()
        settings_panel = page.get_by_role("dialog", name="画布设置", exact=True)
        settings_panel.get_by_role("radio", name="线", exact=True).tap()
        settings_panel.get_by_role("switch", name="网格吸附").tap()
        expect(page.locator(".tv-flow")).to_have_attribute("data-snap-to-grid", "true")
        captions = settings_panel.get_by_role("switch", name="始终显示节点名称和图标")
        expect(captions).not_to_be_checked()
        captions.tap()
        expect(canvas_node(page, "图片").locator(".tv-caption-label")).to_be_visible()
        settings_panel.get_by_role("switch", name="仅显示选中节点连线").tap()
        expect(wires).to_have_count(0)
        settings.tap()
        expect(settings_panel).to_be_hidden()
        page.get_by_role("button", name="画布视角", exact=True).tap()
        views = page.get_by_role("dialog", name="画布视角", exact=True)
        expect(views.get_by_role("button", name="保存当前视角")).to_have_count(0)
        expect(views.get_by_role("button", name="「参考区」的操作")).to_have_count(0)
        views.get_by_role("button", name="参考区", exact=True).tap()
        expect(views).to_be_hidden()
        expect(page.locator(".react-flow__viewport")).to_have_css(
            "transform", "matrix(0.5, 0, 0, 0.5, 50, 342)"
        )
        assert owner.get(path).raise_for_status().json()["revision"] == first["revision"]
        page.get_by_role("button", name="节点定位", exact=True).tap()
        locator = page.get_by_role("region", name="节点定位", exact=True)
        entry = locator.get_by_role("button", name="私有参考图.png", exact=True)
        assert entry.locator("img").evaluate(
            "async image => { await image.decode(); return image.naturalWidth; }"
        )
        entry.tap()
        expect(locator).to_be_hidden()
        expect(canvas_node(page, "图片")).to_have_class(re.compile(r"\bselected\b"))
        expect(wires).to_have_count(1)
        slider = page.get_by_role("slider", name="缩放滑杆")
        slider.press("Home")
        expect(slider).to_have_attribute("aria-valuenow", "10")
        page.get_by_role("button", name="节点定位", exact=True).press("Shift+Digit2")
        expect(slider).not_to_have_attribute("aria-valuenow", "10")
        expect(canvas_node(page, "图片")).to_be_in_viewport(ratio=0.99)
        assert (
            owner.get(path).raise_for_status().json()["graph"]["viewport"]
            == first["graph"]["viewport"]
        )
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
        page.get_by_role("link", name="共享画布二", exact=True).click()
        settings.tap()
        expect(captions).not_to_be_checked()
        page.goto(f"{base}/tv/{first['id']}")
        expect(canvas_node(page, "图片").locator(".tv-caption-label")).to_be_visible()
        settings.tap()
        expect(captions).to_be_checked()


@pytest.mark.parametrize("width,height", [(1440, 900), (320, 480)], ids=["desktop", "mobile"])
def test_tv_default_workflow_cards_use_the_whole_surface(
    tv_site, web_engine, width, height, tmp_path
):
    origin, auth, alternate, client = tv_site
    fields = [{"name": "prompt", "kind": "string", "label": "提示词", "default": "山间云海"}]
    video = published(
        client,
        "tv-cuts",
        [*fields, {"name": "duration", "kind": "integer", "label": "时长", "default": 5}],
    )
    image = published(client, "tv-image", fields, operation="image")
    text = (
        client.post(
            "/api/v1/workflows",
            json={"name": "文本生成", "graph": {"1": {"class_type": "PreviewText", "inputs": {}}}},
        )
        .raise_for_status()
        .json()
    )
    defaults_path = "/api/v1/tvs/default-workflows"
    seeded = {"text": text, "image": image, "audio": alternate}
    for kind, workflow in seeded.items():
        client.put(
            f"{defaults_path}/{kind}", json={"selection": choice(workflow)}
        ).raise_for_status()
    canvas = client.post("/api/v1/tvs", json={"name": "分镜草稿"}).raise_for_status().json()
    canvas_path = f"/api/v1/tvs/{canvas['id']}"

    mobile = width == 320
    with web_engine.launch() as browser:
        page = open_tv_gallery(browser, origin, auth, width, height, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")

        def activate(control):
            (control.tap if mobile else control.click)()

        open_settings = page.get_by_role("button", name="默认工作流", exact=True)
        settings = page.get_by_role("dialog", name="默认工作流", exact=True)
        activate(open_settings)
        expect(settings).to_have_css("border-radius", "0px")
        page.keyboard.press("Escape")
        expect(open_settings).to_be_focused()

        if mobile:
            activate(page.get_by_role("button", name="显示与语言", exact=True))
            activate(page.get_by_role("menuitem", name="切换为浅色", exact=True))
        activate(page.get_by_role("button", name=f"账户 {auth['username']}", exact=True))
        radius = page.get_by_role("group", name="圆角（实验性）")
        increase = radius.get_by_role("menuitem", name="增大圆角", exact=True)
        for _ in range(8):
            activate(increase)
        page.keyboard.press("Escape")

        activate(open_settings)
        expect(settings).to_be_in_viewport(ratio=1)
        expect(settings).to_have_css("border-radius", "8px")
        cards = settings.locator(".tv-default-workflow-cards")
        expect(cards).to_have_css("display", "grid")
        assert cards.evaluate(
            "grid => getComputedStyle(grid).gridTemplateColumns.split(' ').length"
        ) == (1 if mobile else 2)
        expect(settings.get_by_role("group")).to_have_count(4)

        heading = settings.get_by_role("heading", name="默认工作流", exact=True)
        help_button = settings.get_by_role("button", name="默认工作流提示", exact=True)
        help_popup = page.get_by_role("tooltip").filter(
            has_text="用于当前空间尚未选定工作流的节点。"
        )
        expect(heading).to_be_focused()
        expect(help_popup).to_be_hidden()
        activate(help_button)
        expect(help_popup).to_be_in_viewport(ratio=1)
        expect(help_popup).to_have_css("backdrop-filter", "none")
        page.keyboard.press("Escape")
        expect(help_popup).to_be_hidden()
        expect(settings).to_be_visible()

        page.evaluate("localStorage.setItem('comfyshop.glass', '100')")
        page.reload()
        activate(open_settings)
        expect(settings).to_have_css("backdrop-filter", "blur(48px) saturate(0.45)")
        activate(help_button)
        expect(help_popup).to_be_in_viewport(ratio=1)
        expect(help_popup).to_have_css("backdrop-filter", "blur(48px) saturate(0.45)")
        page.keyboard.press("Escape")

        video_card = settings.get_by_role("group", name="视频", exact=True)
        choose = video_card.get_by_role("button", name="选择工作流", exact=True)
        activate(choose)
        picker = page.get_by_role("dialog", name="选择工作流", exact=True)
        expect(picker.get_by_text("仅显示可输出视频的工作流。", exact=True)).to_be_visible()
        expect(picker.get_by_role("button", name=image["name"], exact=True)).to_have_count(0)
        activate(picker.get_by_role("button", name=video["name"], exact=True))
        change_default = video_card.get_by_role("button", name=re.compile("^更换工作流"))
        expect(change_default).to_contain_text(video["name"])
        expect(change_default).to_have_css("border-radius", "8px")
        clear = video_card.get_by_role("button", name="清除视频默认工作流", exact=True)
        expect(clear).to_be_enabled()
        assert change_default.bounding_box() == video_card.bounding_box()
        if mobile:
            for control in (help_button, clear):
                box = control.bounding_box()
                assert box["width"] >= 44 and box["height"] >= 44
        else:
            page.mouse.move(width / 2, height - 10)
            idle_fill = change_default.evaluate(
                "button => getComputedStyle(button).backgroundColor"
            )
            change_default.hover(position={"x": 32, "y": 28})
            expect(change_default).not_to_have_css("background-color", idle_fill)
            hover_fill = change_default.evaluate(
                "button => getComputedStyle(button).backgroundColor"
            )
            clear.hover()
            expect(change_default).to_have_css("background-color", hover_fill)
            expect(clear).to_have_css("background-color", hover_fill)
            change_default.hover(position={"x": 32, "y": 28})
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        page.screenshot(path=tmp_path / "tv-default-workflows.png")
        page.keyboard.press("Escape")
        expect(open_settings).to_be_focused()

        card = page.get_by_role("link", name="分镜草稿", exact=True)
        activate(card)

        def add_video():
            activate(page.get_by_role("button", name="添加节点", exact=True))
            activate(
                page.get_by_role("dialog", name="选择节点").get_by_role(
                    "button", name="视频", exact=True
                )
            )
            expect(page.locator(".tv-save-status")).to_have_text("已保存")

        panel = page.get_by_role("region", name="生成面板")
        change = panel.get_by_role("button", name=re.compile("^更换工作流"))
        parameters = panel.get_by_role("button", name=re.compile("^本次参数"))
        add_video()
        expect(change).to_contain_text(video["name"])
        activate(parameters)
        params = page.get_by_role("dialog", name="本次参数")
        expect(params.get_by_text("提示词", exact=True).first).to_be_visible()
        page.keyboard.press("Escape")
        untouched = client.get(canvas_path).raise_for_status().json()
        assert untouched["graph"]["nodes"][0]["workflow"] is None and not untouched["tasks"]

        activate(parameters)
        params.get_by_role("spinbutton", name="时长", exact=True).fill("3")
        activate(params.get_by_role("button", name="应用", exact=True))
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        applied = client.get(canvas_path).raise_for_status().json()
        node_workflow = applied["graph"]["nodes"][0]["workflow"]
        assert node_workflow["versionId"] == video["versionId"]
        assert node_workflow["values"]["duration"] == 3 and not applied["tasks"]

        activate(change)
        replacement = page.get_by_role("dialog", name="更换工作流", exact=True)
        activate(replacement.get_by_role("button", name=alternate["name"], exact=True))
        expect(change).to_contain_text(alternate["name"])
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        after_change = client.get(canvas_path).raise_for_status().json()
        assert after_change["graph"]["nodes"][0]["workflow"]["versionId"] == alternate["versionId"]

        add_video()
        expect(change).to_contain_text(video["name"])
        with page.expect_response(lambda r: r.url.endswith("/generate")) as submitted:
            activate(panel.get_by_role("button", name="生成", exact=True))
        assert submitted.value.status == 201, submitted.value.text()
        assert submitted.value.json()["inputValues"]["prompt"] == "山间云海"
        after_run = client.get(canvas_path).raise_for_status().json()
        assert len(after_run["tasks"]) == 1
        assert after_run["graph"]["nodes"][1]["workflow"]["versionId"] == video["versionId"]

        activate(page.get_by_role("link", name="返回 TV", exact=True))
        activate(open_settings)
        expect(change_default).to_contain_text(video["name"])
        activate(clear)
        expect(choose).to_be_enabled()
        defaults = client.get(defaults_path).raise_for_status().json()["defaults"]
        assert {kind: flow["versionId"] for kind, flow in defaults.items()} == {
            kind: flow["versionId"] for kind, flow in seeded.items()
        }
        activate(settings.get_by_role("button", name="关闭", exact=True))
        activate(card)
        add_video()
        activate(panel.get_by_role("button", name="选择工作流", exact=True))
        expect(picker).to_be_visible()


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


@pytest.mark.parametrize("width", [1280, 320])
def test_tv_batch_generation_retries_only_failed_nodes(tv_site, web_engine, width, tmp_path):
    origin, auth, _, client = tv_site
    workflow = published(
        client,
        "tv-generation-batch",
        [{"name": "prompt", "kind": "string", "label": "提示词", "default": "海报"}],
        operation="image",
    )
    targets = [
        node(
            "image",
            name=name,
            width=80,
            height=80,
            x=40 + 115 * (i % 2),
            y=240 + 115 * (i // 2),
            workflow=choice(workflow, values={"prompt": name}),
        )
        for i, name in enumerate(["海面", "山林", "排队中"])
    ]
    source = node("text", text="不提交", x=155, y=355)
    with web_engine.launch() as browser:
        page = tv_page(
            browser, origin, auth, width, 840, mobile=width == 320, service_workers="block"
        )
        page.emulate_media(reduced_motion="reduce")
        tv_id = page.url.rsplit("/", 1)[-1]
        path = f"/api/v1/tvs/{tv_id}"
        tv = client.get(path).raise_for_status().json()
        doc = save_canvas(client, tv, [*targets, source]).raise_for_status().json()
        start(client, doc, targets[2], workflow).raise_for_status()
        page.reload()
        expect(canvas_node(page, "海面")).to_be_visible()
        page.get_by_role("button", name="选择", exact=True).click()
        drag(page, (24, 226), (260, 456))
        expect(page.locator(".react-flow__node.selected")).to_have_count(4)
        page.get_by_role("button", name="批量操作").click()
        dialog = page.get_by_role("dialog", name="批量操作")
        generate = dialog.get_by_role("button", name="批量生成")
        expect(generate).to_have_text("批量生成 (2)")
        expect(generate).to_be_in_viewport(ratio=1)
        page.screenshot(path=tmp_path / "tv-batch-generation.png", animations="disabled")
        requests = []

        def submit(route):
            request = route.request
            requests.append((request.url.split("/")[-2], request.post_data_json["requestKey"]))
            if len(requests) == 1:
                route.fulfill(status=502, json={"detail": "工作机暂时不可用"})
            else:
                route.continue_()

        page.route(f"**{path}/nodes/*/generate", submit)
        generate.click()
        expect(dialog.get_by_role("alert")).to_contain_text("海面")
        expect(generate).to_have_text("批量生成 (1)")
        generate.click()
        expect(dialog.get_by_role("alert")).to_have_count(0)
        expect(generate).to_have_text("批量生成 (0)")
        expect(generate).to_be_disabled()
        assert [key for key, _ in requests] == [targets[i]["id"] for i in (0, 1, 0)]
        assert requests[0] == requests[2] and requests[0][1] != requests[1][1]
        history = (
            client.get("/api/v1/tasks", params={"tv_id": tv_id}).raise_for_status().json()["items"]
        )
        assert len(history) == 3
        assert all(task["status"] == "queued" for task in history)
        assert sorted(task["inputValues"]["prompt"] for task in history) == sorted(
            n["name"] for n in targets
        )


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
        prompt = panel.get_by_role("textbox", name="提示词", exact=True)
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
    ["横向流程", "分支归拢", "流程分行", "同源对比", "纵向流程", "紧凑网格"],
    ids=["horizontal", "branches", "rows", "comparison", "vertical", "grid"],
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
        rearrange_members = panel.get_by_role("switch", name="同时重排组内节点", exact=True)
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
            expect(rearrange_members).not_to_be_checked()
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
        expect(rearrange_members).not_to_be_checked()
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
        original_nodes = {item["id"]: item for item in original["nodes"]}
        for item in (group, video, note, prompt):
            before = original_nodes[item["id"]]
            after = arranged_nodes[item["id"]]
            assert dict(after, x=before["x"], y=before["y"]) == before
        assert arranged_nodes[first["id"]] == original_nodes[first["id"]]
        assert arranged_nodes[last["id"]] == original_nodes[last["id"]]
        arranged_group = arranged_nodes[group["id"]]
        arranged_video = arranged_nodes[video["id"]]
        arranged_prompt = arranged_nodes[prompt["id"]]
        if layout in {"横向流程", "分支归拢", "流程分行", "同源对比"}:
            assert arranged_group["x"] + arranged_group["width"] < arranged_video["x"]
            assert arranged_prompt["x"] < arranged_video["x"]
            if layout == "流程分行":
                assert (
                    arranged_nodes[note["id"]]["y"] > arranged_group["y"] + arranged_group["height"]
                )
        elif layout == "纵向流程":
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
                    "description": tv["description"],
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
        original_group, _, *original_members, _ = original["graph"]["nodes"]
        result_group, _, *result_members, _ = result["graph"]["nodes"]
        assert result_members == original_members
        assert dict(result_group, x=original_group["x"], y=original_group["y"]) == original_group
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


@pytest.mark.parametrize("grouped", [False, True], ids=["root", "group-members"])
def test_tv_arrange_selection_uses_column_and_spacing_options(tv_site, web_engine, grouped):
    origin, auth, _, client = tv_site
    wide = node("image", name="横图", x=120, y=250, width=168, height=96)
    tall = node("image", name="竖图", x=470, y=320, width=92, height=160)
    unselected = node("video", name="独立视频", x=950, y=410, width=180, height=120)
    nodes = [wide, tall, unselected]
    if grouped:
        group = node("group", name="候选素材", x=120, y=170, width=680, height=460)
        wide.update(x=52, y=54, parentId=group["id"])
        tall.update(x=340, y=180, parentId=group["id"])
        unselected.update(x=495, y=260, parentId=group["id"])
        nodes.append(group)
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 760)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        original = (
            save_canvas(
                client, client.get(path).raise_for_status().json(), nodes, [edge(wide, tall)]
            )
            .raise_for_status()
            .json()["graph"]
        )
        page.reload()
        moving_node = canvas_node(page, "竖图")
        original_transform = moving_node.evaluate("node => getComputedStyle(node).transform")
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
            rearrange_members = panel.get_by_role("switch", name="同时重排组内节点", exact=True)
            expect(rearrange_members).to_have_count(int(grouped))
            panel.get_by_role("radio", name="紧凑网格").click()
            compact = panel.get_by_role("radio", name="紧凑", exact=True)
            compact.click()
            if preset == "宽松":
                compact.press("ArrowRight")
                page.keyboard.press("ArrowRight")
                expect(panel.get_by_role("radio", name=preset, exact=True)).to_be_focused()
            expect(panel.get_by_role("radio", name=preset, exact=True)).to_be_checked()
            choose("重排范围", "仅选中节点")
            expect(panel.get_by_text("2 个节点", exact=True)).to_be_visible()
            expect(rearrange_members).to_have_count(0)
            choose("列数", "1 列")
            if preset == "紧凑":
                panel.get_by_role("radio", name="原始布局", exact=True).click()
                expect(moving_node).to_have_css("transform", original_transform)
                # 局部预览要实际经过中间位置，连线跟随，预览本身不能保存图。
                page.evaluate(
                    """id => {
                    const node = document.querySelector('.react-flow__node[data-id="' + id + '"]');
                    const wire = document.querySelector('.react-flow__edge-path');
                    window.previewSamples = { positions: new Set(), wires: new Set() };
                    const record = () => {
                        window.previewSamples.positions.add(node.style.transform);
                        window.previewSamples.wires.add(wire.getAttribute('d'));
                    };
                    record();
                    const observer = new MutationObserver(record);
                    observer.observe(node, {attributes: true, attributeFilter: ['style']});
                    observer.observe(wire, {attributes: true, attributeFilter: ['d']});
                }""",
                    tall["id"],
                )
                panel.get_by_role("radio", name="重排预览", exact=True).click()
                page.wait_for_function(
                    "window.previewSamples.positions.size > 2 && window.previewSamples.wires.size > 2"
                )
                assert client.get(path).raise_for_status().json()["graph"] == original
            panel.get_by_role("button", name="应用重排").click()
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
            saved = client.get(path).raise_for_status().json()["graph"]
            assert saved["viewport"] == original["viewport"]
            assert saved["nodes"][2:] == original["nodes"][2:]
            a, b = sorted(saved["nodes"][:2], key=lambda item: item["y"])
            assert a["x"] == b["x"] == min(wide["x"], tall["x"])
            assert b["y"] - a["y"] - a["height"] == gap
            undo = page.get_by_role("button", name="撤销", exact=True)
            undo.click()
            expect(undo).to_be_disabled()
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
            assert client.get(path).raise_for_status().json()["graph"]["nodes"] == original["nodes"]


@pytest.mark.parametrize("width", [1280, 320])
def test_tv_focus_and_batch_materials(tv_site, web_engine, width, tmp_path):
    origin, auth, _, client = tv_site
    picture = image_bytes("orange")
    image = asset(client, picture, "参考.png")
    nodes = [
        node("image", name="第一张", assetId=image, x=35, y=231, width=96, height=96),
        node("image", name="复用图片", assetId=image, x=174, y=231, width=96, height=96),
        node("text", name="说明", text="一段文字", x=35, y=371),
        node("image", x=2600, y=2100),
    ]
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 840, mobile=width == 320)
        page.emulate_media(reduced_motion="reduce")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        save_canvas(client, tv, nodes).raise_for_status()
        page.reload()
        expect(canvas_node(page, "第一张")).to_be_visible()
        page.get_by_role("button", name="选择", exact=True).click()
        drag(page, (22, 224), (281, 450))
        selected = page.locator(".react-flow__node.selected")
        expect(selected).to_have_count(3)
        page.get_by_role("button", name="适合画布", exact=True).click()
        page.wait_for_function(
            "() => document.querySelector('.react-flow__node.selected').getBoundingClientRect().width < 50"
        )
        before = selected.first.bounding_box()["width"]
        focus_selection = page.get_by_role("button", name="聚焦选中", exact=True)
        expect(focus_selection).to_have_attribute("aria-keyshortcuts", "Shift+2")
        focus_selection.click()
        expect(selected).to_have_count(3)
        page.wait_for_function(
            "w => document.querySelector('.react-flow__node.selected').getBoundingClientRect().width > w",
            arg=before,
        )
        for item in selected.all():
            expect(item).to_be_in_viewport(ratio=0.99)
        scene = page.locator(".tv-scene")
        viewport = page.locator(".react-flow__viewport")
        focused = viewport.evaluate("el => getComputedStyle(el).transform")
        scene.press("Control+0")
        expect(viewport).not_to_have_css("transform", focused)
        scene.press("Shift+Digit2")
        expect(viewport).to_have_css("transform", focused)
        scene.press("Control+0")
        page.get_by_role("button", name=re.compile(r"^缩放 \d+%$")).click()
        menu = page.get_by_role("dialog", name="缩放选项")
        menu.get_by_role("button", name="聚焦选中", exact=True).click()
        expect(viewport).to_have_css("transform", focused)
        expect(selected).to_have_count(3)
        page.get_by_role("button", name="批量操作").click()
        dialog = page.get_by_role("dialog", name="批量操作")
        save = dialog.get_by_role("button", name="批量存入资产库")
        expect(save).to_be_in_viewport(ratio=1)
        page.screenshot(path=tmp_path / "tv-batch.png", animations="disabled")
        with page.expect_download() as download:
            dialog.get_by_role("button", name="打包下载 ZIP").click()
        with ZipFile(download.value.path()) as archive:
            assert archive.namelist() == ["1-参考.png", "2-说明.txt"]
            assert archive.read("1-参考.png") == picture
            assert archive.read("2-说明.txt").decode() == "一段文字"
        save.click()
        expect(dialog.get_by_role("status")).to_have_text("已存入资产库 2 份")
        expect(save).to_be_disabled()
        library = client.get("/api/v1/assets").raise_for_status().json()["items"]
        assert sorted(item["filename"] for item in library) == [
            "原始素材.png",
            "参考.png",
            "说明.txt",
        ]


@pytest.mark.parametrize("width,height", [(1440, 760), (320, 480)])
def test_tv_alignment_menu_distributes_nodes_and_undoes_once(tv_site, web_engine, width, height):
    origin, auth, _, client = tv_site
    mobile = width < 700
    first = node("image", name="画面一", x=58, y=219, width=80, height=80)
    middle = node("image", name="画面二", x=133, y=257, width=80, height=84)
    last = node("image", name="画面三", x=208, y=331, width=80, height=80)
    links = [edge(first, middle), edge(middle, last)]
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        original = (
            save_canvas(
                client, client.get(path).raise_for_status().json(), [first, middle, last], links
            )
            .raise_for_status()
            .json()
        )
        page.reload()
        selected = page.locator(".react-flow__node.selected")
        align = page.get_by_role("button", name="对齐", exact=True)
        menu = page.get_by_role("menu", name="对齐", exact=True)
        distribute = menu.get_by_role("menuitem", name="垂直等间距", exact=True)
        if mobile:
            expect(canvas_node(page, "画面三")).to_be_visible()
            page.get_by_role("button", name="选择", exact=True).tap()
            (touch_drag if web_engine.name == "chromium" else drag)(page, (26, 226), (269, 361))
        else:
            canvas_node(page, "画面一").click()
            canvas_node(page, "画面二").click(modifiers=["Shift"])
            align.press("ArrowDown")
            expect(distribute).to_be_disabled()
            page.keyboard.press("Escape")
            expect(menu).to_be_hidden()
            expect(align).to_be_focused()
            expect(selected).to_have_count(2)
            canvas_node(page, "画面三").click(modifiers=["Shift"])

        expect(selected).to_have_count(3)
        if mobile:
            assert align.bounding_box()["height"] >= 44
        (align.tap if mobile else align.click)()
        expect(menu).to_be_in_viewport(ratio=1)
        if mobile:
            assert distribute.evaluate("(element) => element.offsetHeight") >= 44
            assert menu.evaluate("(element) => element.scrollHeight > element.clientHeight")
        with page.expect_response(
            lambda response: (
                response.request.method == "PUT" and urlsplit(response.url).path == path
            )
        ) as saved:
            (distribute.tap if mobile else distribute.click)()
        expect(menu).to_be_hidden()
        assert saved.value.ok
        updated = saved.value.json()
        assert updated["revision"] == original["revision"] + 1
        assert updated["graph"]["viewport"] == original["graph"]["viewport"]
        assert updated["graph"]["edges"] == links
        a, b, c = updated["graph"]["nodes"]
        assert [a["x"], b["x"], c["x"]] == [first["x"], middle["x"], last["x"]]
        assert b["y"] - a["y"] - a["height"] == c["y"] - b["y"] - b["height"]
        expect(selected).to_have_count(3)
        undo = page.get_by_role("button", name="撤销", exact=True)
        (undo.tap if mobile else undo.click)()
        expect(undo).to_be_disabled()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert client.get(path).raise_for_status().json()["graph"] == original["graph"]


def test_tv_aligns_group_frames_and_selected_members(tv_site, web_engine):
    origin, auth, _, client = tv_site
    first_group = node("group", name="片头组", x=160, y=230, width=420, height=340)
    second_group = node("group", name="片尾组", x=750, y=305, width=350, height=300)
    a = node("image", name="片头一", x=36, y=56, width=92, height=80, parentId=first_group["id"])
    b = node(
        "image", name="片头二", x=168, y=180, width=124, height=102, parentId=first_group["id"]
    )
    c = node("image", name="片尾一", x=58, y=70, width=98, height=84, parentId=second_group["id"])
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 760)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        original = (
            save_canvas(
                client,
                client.get(path).raise_for_status().json(),
                [first_group, second_group, a, b, c],
                [edge(a, b), edge(b, c)],
            )
            .raise_for_status()
            .json()["graph"]
        )
        page.reload()
        frames = page.locator(".tv-group-title")
        frames.filter(has_text="片头组").click()
        frames.filter(has_text="片尾组").click(modifiers=["Shift"])
        align = page.get_by_role("button", name="对齐", exact=True)

        def apply(mode):
            align.click()
            expect(page.get_by_role("menuitem", name="水平等间距")).to_be_disabled()
            expect(page.get_by_text("等间距需要至少 3 个节点", exact=True)).to_be_visible()
            page.get_by_role("menuitem", name=mode, exact=True).click()
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
            saved = client.get(path).raise_for_status().json()["graph"]
            assert saved["edges"] == original["edges"]
            return saved["nodes"]

        frames_aligned = apply("顶对齐")
        assert frames_aligned == [
            original["nodes"][0],
            {**original["nodes"][1], "y": first_group["y"]},
            *original["nodes"][2:],
        ]
        undo = page.get_by_role("button", name="撤销", exact=True)
        undo.click()
        expect(undo).to_be_disabled()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        canvas_node(page, "片头一").click()
        canvas_node(page, "片尾一").click(modifiers=["Shift"])
        expect(align).to_have_count(0)
        page.keyboard.press("Escape")
        canvas_node(page, "片头一").click()
        canvas_node(page, "片头二").click(modifiers=["Shift"])
        members_aligned = apply("左对齐")
        assert members_aligned == [
            *original["nodes"][:3],
            {**original["nodes"][3], "x": a["x"]},
            original["nodes"][4],
        ]
        undo.click()
        expect(undo).to_be_disabled()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert client.get(path).raise_for_status().json()["graph"] == original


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
        page = tv_page(browser, origin, auth, width, 480 if mobile else 760, mobile=mobile)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        original = save_canvas(client, tv, [group, *members], links).raise_for_status().json()
        page.reload()

        def activate(control):
            (control.tap if mobile else control.click)()

        arrange = page.get_by_role("button", name="重排节点", exact=True)
        panel = page.get_by_role("complementary", name="重排节点")
        apply = panel.get_by_role("button", name="应用重排", exact=True)
        rearrange_members = panel.get_by_role("switch", name="同时重排组内节点", exact=True)
        activate(arrange)
        expect(rearrange_members).not_to_be_checked()
        expect(rearrange_members).to_be_in_viewport(ratio=1)
        activate(apply)
        expect(panel).to_be_hidden()
        expect(page.get_by_role("button", name="撤销", exact=True)).to_be_disabled()
        assert client.get(path).raise_for_status().json()["graph"] == original["graph"]

        activate(arrange)
        activate(panel.get_by_text("同时重排组内节点", exact=True))
        expect(rearrange_members).to_be_checked()
        activate(panel.get_by_role("radio", name="纵向流程", exact=True))
        expect(rearrange_members).to_be_checked()
        activate(panel.get_by_role("radio", name="横向流程", exact=True))
        expect(rearrange_members).to_be_checked()
        activate(apply)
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
        expect(caption.locator("svg")).to_be_hidden()
        expect(title).to_be_hidden()
        if mobile:
            times.first.tap()
        else:
            body.hover(position={"x": 4, "y": 4})
        expect(title).to_be_visible()
        expect(caption.locator("svg")).to_be_visible()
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
        small = node("audio", name="矮录音", assetId=source, x=40, y=377, height=80)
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
        assert first_box["height"] == 120 and card_box["height"] == 80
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
        assert added["kind"] == "audio" and added["height"] is None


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
        toolbar = page.locator(".tv-editor-top").bounding_box()
        first_group = page.locator(".tv-group").filter(has_text=group["name"]).bounding_box()
        toolbar_bottom = toolbar["y"] + toolbar["height"]
        assert toolbar_bottom < first_group["y"]
        start = (width - 28, (toolbar_bottom + first_group["y"]) / 2)
        assert page.evaluate(
            "([x, y]) => document.elementFromPoint(x, y).matches('.react-flow__pane')", start
        )
        pan(page, start, (start[0] - 245, start[1]))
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
        expect_tv_toolbar_spacing(page, 44 if width == 320 else 34)
        page.get_by_role("button", name=re.compile("^重命名 TV")).click()
        page.get_by_role("textbox", name="名称").fill("海报 TV")
        page.get_by_role("link", name="总览", exact=True).click()
        expect(page.get_by_role("heading", name="海报 TV", exact=True)).to_be_visible()
        expect(page.get_by_role("link", name="总览", exact=True)).to_have_attribute(
            "aria-current", "page"
        )
        header = page.locator(".tv-document-header")
        controls = [
            header.get_by_label("返回 TV", exact=True),
            header.get_by_role("button", name="切换 TV", exact=True),
            header.get_by_role("button", name="TV 操作", exact=True),
            header.get_by_role("link", name="画布", exact=True),
            header.get_by_role("link", name="总览", exact=True),
        ]
        overview_positions = [center(control) for control in controls]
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
        for control, position in zip(controls, overview_positions, strict=True):
            assert center(control) == pytest.approx(position, abs=1)
        header.get_by_role("link", name="总览", exact=True).click()
        expect(page.get_by_role("tab", name="参考素材", exact=True)).to_have_attribute(
            "aria-selected", "true"
        )


def test_tv_fits_offscreen_nodes_on_open_without_overwriting_saved_viewport(tv_site, web_engine):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        desktop = tv_page(browser, origin, auth, 1440, 900)
        path = f"/api/v1/tvs/{desktop.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        saved = {"x": 40, "y": 20, "zoom": 0.95}
        tv["graph"]["viewport"] = saved
        save_canvas(client, tv, [node("image", x=604, y=378)]).raise_for_status()

        phone = open_tv_gallery(browser, origin, auth, 390, 844, mobile=True)
        writes = []
        phone.on("request", lambda req: writes.append(req) if req.method == "PUT" else None)
        phone.get_by_role("link", name="未命名 TV", exact=True).tap()
        expect(canvas_node(phone, "图片")).to_be_in_viewport(ratio=0.98)

        desktop.reload()
        card = canvas_node(desktop, "图片")
        expect(card).to_be_in_viewport(ratio=0.98)
        assert card.bounding_box()["x"] == pytest.approx(604 * saved["zoom"] + saved["x"], abs=1)
        assert not writes
        assert client.get(path).json()["graph"]["viewport"] == saved

        with phone.expect_request(
            lambda req: req.method == "PUT" and req.url.endswith("/viewport")
        ):
            phone.get_by_role("button", name=re.compile(r"^缩放 \d+%$")).tap()
            phone.get_by_role("button", name="重置视图", exact=True).tap()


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
        left_count = page.get_by_role("button", name=re.compile("^第一组")).locator(
            ".tv-node-count"
        )
        right_count = page.get_by_role("button", name=re.compile("^第二组")).locator(
            ".tv-node-count"
        )
        expect(left_count).to_have_text("1")
        expect(right_count).to_have_text("0")
        expect(right_count).to_have_css("opacity", "1")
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
        expect(card).to_have_class(re.compile(r"\bselected\b"))
        expect(left_count).to_have_text("0")
        expect(right_count).to_have_text("1")
        assert (moved["x"], moved["y"]) == pytest.approx((source["x"], source["y"]), abs=1)
        assert saved["edges"] == [wire]

        undo = page.get_by_role("button", name="撤销", exact=True)
        (undo.tap if mobile else undo.click)()
        expect(line).to_have_attribute("d", shape)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert client.get(path).raise_for_status().json()["graph"] == tv["graph"]


@pytest.mark.parametrize(
    ("width", "radius", "glass"), [(1280, 0, 0), (1280, 12, 100), (390, 0, 50), (390, 24, 100)]
)
def test_tv_text_node_opens_one_editor_from_toolbar_and_preview(
    tv_site, web_engine, tmp_path, width, radius, glass
):
    origin, auth, _, client = tv_site
    mobile = width < 700
    text = "清晨，第一班列车缓缓进站。站台上，值班员收起手里的报纸，抬头看向车厢。"
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 800, mobile=mobile, service_workers="block")
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        source = node("text", name="开场台词", x=20 if mobile else 300, y=260, text=text)
        save_canvas(client, client.get(path).json(), [source]).raise_for_status()
        editor_url = page.url
        page.goto(origin)
        page.get_by_role("button", name=f"账户 {auth['username']}", exact=True).click()
        increase = page.get_by_role("menuitem", name="增大圆角", exact=True)
        for _ in range(radius):
            increase.press("Enter")
        if glass != 50:
            page.get_by_role("menuitem", name="玻璃强度（实验性）", exact=True).press("Enter")
            page.keyboard.press("End" if glass else "Home")
        page.goto(editor_url)
        blur = "blur(48px) saturate(0.45)" if glass > 50 else "none"
        card = page.get_by_role("article", name="开场台词", exact=True)
        card.click()
        actions = page.get_by_role("region", name="节点操作", exact=True)
        edit = actions.get_by_role("button", name="编辑", exact=True)
        expect(actions).to_have_css("border-radius", f"{radius}px")
        expect(actions).to_have_css("backdrop-filter", blur)
        actions.screenshot(path=tmp_path / f"tv-text-actions-{width}.png", animations="disabled")
        edit.click()
        editor = page.get_by_role("dialog", name="编辑文本 · 开场台词", exact=True)
        field = editor.get_by_role("textbox", name="文本", exact=True)
        expect(field).to_be_focused()
        expect(field).to_have_value(text)
        expect(editor).to_have_css("border-radius", "0px" if mobile else f"{radius}px")
        expect(editor).to_have_css("backdrop-filter", blur)
        expect(field).to_have_css("border-radius", f"{radius}px")
        expect(editor.get_by_role("button", name="应用")).to_have_css(
            "border-radius", f"{radius}px"
        )
        expect(editor).to_have_attribute("data-fullscreen", str(mobile).lower())
        expect(page.locator('[role="dialog"]:visible')).to_have_count(1)
        expect(editor.get_by_role("button", name="应用")).to_be_in_viewport(ratio=1)
        editor.screenshot(path=tmp_path / f"tv-text-editor-{width}.png", animations="disabled")
        if not mobile:
            editor.get_by_role("button", name="全屏", exact=True).click()
        expect(editor).to_have_attribute("data-fullscreen", "true")
        expect(editor).to_have_css("border-radius", "0px")
        assert field.bounding_box()["height"] > 800 * 0.75
        field.fill("放弃此次修改")
        field.press("Escape")
        expect(editor).to_have_count(0)
        expect(edit).to_be_focused()
        expect(card).to_contain_text(text)

        actions.get_by_role("button", name="预览", exact=True).click()
        preview = page.get_by_role("dialog", name="开场台词", exact=True)
        expect(preview.locator("pre")).to_have_text(text)
        expect(preview).to_have_css("border-radius", f"{radius}px")
        expect(preview).to_have_css("backdrop-filter", blur)
        expect(preview.get_by_role("button", name="文本拆段")).to_be_visible()
        preview.screenshot(path=tmp_path / f"tv-text-preview-{width}.png", animations="disabled")
        preview.get_by_role("button", name="编辑", exact=True).click()
        expect(preview).to_have_count(0)
        expect(field).to_be_focused()
        updated = "第一行\n    保留缩进" + "\n下一段" * 80
        field.fill(updated)
        with page.expect_response(
            lambda r: r.url.endswith(path) and r.request.method == "PUT"
        ) as saved:
            if mobile:
                editor.get_by_role("button", name="应用").click()
            else:
                field.press("Control+Enter")
        assert saved.value.json()["graph"]["nodes"][0]["text"] == updated
        expect(page.get_by_role("dialog")).to_have_count(0)
        expect(card).to_contain_text(updated)
        actions.get_by_role("button", name="预览", exact=True).click()
        body = preview.locator("pre")
        expect(body).to_have_js_property("textContent", updated)
        assert body.evaluate("el => el.scrollHeight > el.clientHeight")
        expect(preview.get_by_role("button", name="关闭")).to_be_in_viewport(ratio=1)
        if glass > 50:
            page.emulate_media(contrast="more")
            expect(preview).to_have_css("backdrop-filter", "none")


def test_tv_long_text_scrolls_on_hover_and_short_text_zooms_canvas(tv_site, web_engine):
    origin, auth, _, client = tv_site
    workflow = published(
        client,
        "hover-text",
        [{"name": "prompt", "kind": "string", "default": "写一份拍摄分镜"}],
        operation="audio",
        output_kind="text",
    )
    story = "清晨，第一班列车进站。站台上，值班员收起报纸。\n" * 20 + "abcdefg" * 60
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1230, 760, service_workers="block")
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        manual = node("text", name="手动输入", text=story, x=180, y=280)
        generated = node("text", name="工作流生成", workflow=choice(workflow), x=500, y=280)
        short = node("text", name="短文本", text="车站的清晨", x=815, y=280)
        saved = save_canvas(client, client.get(path).json(), [manual, generated, short])
        job = start(client, saved.raise_for_status().json(), generated, workflow)
        complete_official_outputs(
            client, job.raise_for_status().json(), [("脚本.txt", story.encode())]
        )
        page.reload()
        zoom = page.get_by_role("slider", name="缩放滑杆")
        expect(zoom).to_have_attribute("aria-valuenow", "100")
        short_box = canvas_node(page, "短文本").bounding_box()
        for name in ("手动输入", "工作流生成"):
            preview = canvas_node(page, name).locator(".tv-node-text")
            expect(preview).to_have_text(story)
            box = canvas_node(page, name).bounding_box()
            assert (box["width"], box["height"]) == (short_box["width"], short_box["height"])
            preview.hover()
            expect(preview).to_have_css("scrollbar-width", "none")
            assert preview.evaluate(
                """e => e.scrollHeight > e.clientHeight && e.scrollWidth <= e.clientWidth
                    && e.offsetWidth === e.clientWidth"""
            )
            page.mouse.wheel(0, -120)
            page.mouse.wheel(0, 3000)
            page.wait_for_function(
                "e => e.scrollTop + e.clientHeight >= e.scrollHeight - 1",
                arg=preview.element_handle(),
            )
            expect(zoom).to_have_attribute("aria-valuenow", "100")
            page.mouse.wheel(0, 120)
            position = preview.evaluate("e => e.scrollTop")
            page.mouse.move(95, 150)
            expect(preview).to_have_js_property("scrollTop", position)
            preview.hover()
            expect(preview).to_have_js_property("scrollTop", position)
            page.mouse.wheel(0, -3000)
            expect(preview).to_have_js_property("scrollTop", 0)
            expect(zoom).to_have_attribute("aria-valuenow", "100")
            expect(page.locator(".react-flow__node.selected")).to_have_count(0)

        canvas_node(page, "短文本").locator(".tv-node-text").hover()
        page.mouse.wheel(0, 100)
        expect(zoom).not_to_have_attribute("aria-valuenow", "100")


def test_tv_single_text_node_stays_visible_during_drag_and_save(tv_site, web_engine):
    origin, auth, _, _ = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        page.mouse.dblclick(300, 240)
        picker = page.get_by_role("dialog", name="选择节点")
        expect(picker.get_by_role("button")).to_have_count(6)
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


def test_tv_shows_only_direct_wires_for_the_canvas_selection(tv_site, web_engine):
    origin, auth, _, client = tv_site
    group = node("group", name="片头组", x=380, y=220, width=480, height=340)
    other_group = node("group", name="片尾组", x=650, y=630, width=445, height=195)
    start = node("image", name="起点", x=110, y=285, width=140, height=95)
    end = node("image", name="成片", x=1050, y=245, width=130, height=95)
    tail = node("image", name="归档", x=1230, y=510, width=125, height=95)
    first = node("image", name="片头素材", x=45, y=65, width=140, height=95, parentId=group["id"])
    second = node(
        "image", name="片头画面", x=265, y=185, width=135, height=95, parentId=group["id"]
    )
    third = node(
        "image", name="片尾素材", x=25, y=30, width=140, height=95, parentId=other_group["id"]
    )
    fourth = node(
        "image", name="片尾画面", x=250, y=75, width=140, height=95, parentId=other_group["id"]
    )
    incoming = edge(start, first)
    internal = edge(first, second)
    outgoing = edge(second, end)
    across_groups = edge(second, third)
    other_internal = edge(third, fourth)
    other_outgoing = edge(fourth, tail)
    direct = edge(start, end)
    downstream = edge(end, tail)
    links = [
        incoming,
        internal,
        outgoing,
        across_groups,
        other_internal,
        other_outgoing,
        direct,
        downstream,
    ]

    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        original = (
            save_canvas(
                client,
                client.get(path).raise_for_status().json(),
                [group, other_group, start, end, tail, first, second, third, fourth],
                links,
            )
            .raise_for_status()
            .json()
        )
        page.reload()
        wires = page.locator("svg.react-flow__edges > .react-flow__edge")
        settings = page.get_by_role("button", name="画布设置", exact=True)
        panel = page.get_by_role("dialog", name="画布设置", exact=True)
        show_selected = panel.get_by_role("switch", name="仅显示选中节点连线", exact=True)

        def expect_wires(*expected):
            expect(wires).to_have_count(len(expected))
            for link in expected:
                expect(page.get_by_test_id(f"rf__edge-{link['id']}")).to_have_count(1)

        expect_wires(*links)
        settings.click()
        expect(show_selected).not_to_be_checked()
        show_selected.click()
        expect(show_selected).to_be_checked()
        expect_wires()
        settings.click()
        expect(panel).to_be_hidden()

        canvas_node(page, "起点").click()
        expect_wires(incoming, direct)
        canvas_node(page, "成片").click(modifiers=["Shift"])
        expect_wires(incoming, direct, outgoing, downstream)
        page.keyboard.press("Escape")
        expect_wires()

        groups = page.locator(".tv-group-title")
        groups.filter(has_text="片头组").click()
        expect_wires(incoming, outgoing, across_groups)
        groups.filter(has_text="片尾组").click(modifiers=["Shift"])
        expect_wires(incoming, outgoing, across_groups, other_outgoing)
        page.keyboard.press("Escape")
        canvas_node(page, "片头素材").click()
        expect_wires(incoming, internal)
        canvas_node(page, "片头画面").click(modifiers=["Shift"])
        expect_wires(incoming, internal, outgoing, across_groups)

        settings.click()
        show_selected.click()
        expect_wires(*links)
        show_selected.click()
        expect_wires(incoming, internal, outgoing, across_groups)
        expect(page.get_by_role("button", name="撤销", exact=True)).to_be_disabled()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert client.get(path).raise_for_status().json()["revision"] == original["revision"]
        page.reload()
        settings.click()
        expect(show_selected).to_be_checked()
        expect_wires()


@pytest.mark.parametrize("width,height", [(1440, 760), (320, 480)])
def test_tv_filtered_wires_stay_interactive(tv_site, web_engine, width, height):
    origin, auth, _, client = tv_site
    mobile = width < 700
    source = node("image", name="起点", x=40, y=247, width=80, height=80)
    target = node("image", name="终点", x=205, y=255, width=80, height=80)
    link = edge(source, target)
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        save_canvas(
            client, client.get(path).raise_for_status().json(), [source, target], [link]
        ).raise_for_status()
        page.reload()
        wire = page.get_by_test_id(f"rf__edge-{link['id']}")
        expect(wire).to_have_count(1)

        settings = page.get_by_role("button", name="画布设置", exact=True)
        panel = page.get_by_role("dialog", name="画布设置", exact=True)
        show_selected = panel.get_by_role("switch", name="仅显示选中节点连线", exact=True)
        (settings.tap if mobile else settings.click)()
        expect(panel).to_be_in_viewport(ratio=1)
        expect_canvas_settings_above_navigation(page)
        (show_selected.tap if mobile else show_selected.click)()
        expect(show_selected).to_be_checked()
        expect(wire).to_have_count(0)
        (settings.tap if mobile else settings.click)()
        expect(panel).to_be_hidden()

        source_node = canvas_node(page, "起点")
        if not mobile:
            source_node.locator(".tv-material-body").hover()
            page.mouse.move(*center(source_node.locator(".tv-handle.source")))
            page.mouse.down()
            page.mouse.move(535, 370, steps=12)
            line = page.locator(".react-flow__connection-path")
            expect(line).to_have_attribute("d", re.compile(r"^M.+ C"))
            assert line.evaluate("path => getComputedStyle(path).stroke !== 'none'")
            page.mouse.up()
            picker = page.get_by_role("dialog", name="添加并连接节点")
            expect(picker).to_be_visible()
            pending = page.locator(".tv-pending-connection path")
            expect(pending).to_have_count(1)
            page.keyboard.press("Escape")
            expect(pending).to_have_count(0)
            expect(wire).to_have_count(0)

        (source_node.tap if mobile else source_node.click)()
        expect(wire).to_have_count(1)
        if mobile:
            midpoint = wire.locator(".react-flow__edge-path").evaluate("""path => {
                const point = path.getPointAtLength(path.getTotalLength() / 2);
                const translated = point.matrixTransform(path.getScreenCTM());
                return [translated.x, translated.y];
            }""")
            page.touchscreen.tap(*midpoint)
        else:
            wire.press("Delete")
            expect(source_node).to_be_visible()
            expect(wire).to_have_count(1)
            wire.press("Enter")
        expect(wire).to_have_class(re.compile(r"\bselected\b"))
        expect(source_node).to_have_class(re.compile(r"\bselected\b"))
        expect(page.get_by_role("region", name="节点操作", exact=True)).to_have_count(0)
        delete = page.get_by_role("button", name="删除连线", exact=True)
        expect(delete).to_be_visible()
        with page.expect_response(
            lambda response: (
                response.request.method == "PUT" and urlsplit(response.url).path == path
            )
        ) as saved:
            if mobile:
                delete.tap()
            else:
                page.keyboard.press("Delete")
        assert saved.value.ok
        updated = saved.value.json()["graph"]
        assert {item["id"] for item in updated["nodes"]} == {source["id"], target["id"]}
        assert updated["edges"] == []
        expect(wire).to_have_count(0)
        undo = page.get_by_role("button", name="撤销", exact=True)
        (undo.tap if mobile else undo.click)()
        expect(wire).to_have_count(1)
        expect(undo).to_be_disabled()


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
                    "description": tv["description"],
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
                page.locator(".tv-document-header").get_by_role(
                    "button", name="删除连线", exact=True
                )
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
            # 缩放画布将坐标转换为 CSS 像素时，Chromium 可能返回 43.99997。
            assert round(delete.bounding_box()["height"], 3) >= 44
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
            expect(picker.get_by_role("button")).to_have_count(6)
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
        expect(caption.locator("svg")).to_be_hidden()
        expect(caption.locator(".tv-caption-button")).to_be_hidden()
        image.focus()
        expect(caption.locator("svg")).to_be_visible()
        expect(caption.get_by_text("原始素材.png", exact=True)).to_be_visible()
        page.get_by_role("button", name="画布设置", exact=True).focus()
        expect(caption.locator("svg")).to_be_hidden()
        expect(caption.locator(".tv-caption-button")).to_be_hidden()
        page.mouse.move(*center(body))
        expect(caption.locator("svg")).to_be_visible()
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
@pytest.mark.parametrize(("width", "height"), [(1440, 900), (320, 568)], ids=["desktop", "mobile"])
def test_tv_sequence_preview_on_canvas(tv_site, web_engine, small_mp4, width, height, tmp_path):
    origin, auth, _, client = tv_site
    mobile = width == 320
    image = asset(client, image_bytes("darkorange", size=(96, 54)), "开场.png")
    video = asset(client, small_mp4, "镜头.mp4")
    ending = asset(client, image_bytes("cadetblue", size=(96, 54)), "片尾.png")
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        page.emulate_media(reduced_motion="reduce", color_scheme="dark")
        swipe = touch_drag if mobile and web_engine.name == "chromium" else drag

        def activate(button):
            (button.tap if mobile else button.click)()

        activate(page.get_by_role("button", name="添加节点"))
        picker = page.get_by_role("dialog", name="选择节点")
        activate(picker.get_by_role("button", name="顺序预览", exact=True))
        sequence = canvas_node(page, "顺序预览")
        dock = page.get_by_role("region", name="顺序预览时间轴", exact=True)
        play = dock.get_by_role("button", name="播放", exact=True)
        expect(sequence.get_by_text("连接图片或视频节点")).to_be_visible()
        expect(sequence.locator(".react-flow__handle.source")).to_have_count(0)
        expect(dock).to_be_visible()
        expect(play).to_be_disabled()
        expect(page.get_by_role("region", name="生成面板")).to_have_count(0)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")

        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        target = tv["graph"]["nodes"][0] | {
            "x": 150 if mobile else 570,
            "y": 205,
            "width": 142 if mobile else 320,
            "height": 90 if mobile else 230,
        }
        first, second, last = [
            node(kind, x=28 if mobile else 128, y=y, width=80 if mobile else 180, assetId=item)
            for kind, y, item in (
                # 320 px 时工具栏会换行，触控起点须在最后一行下方。
                ("image", 204 if mobile else 165, image),
                ("video", 280 if mobile else 290, video),
                ("image", 353 if mobile else 465, ending),
            )
        ]
        sources = [first, second, last]
        save_canvas(client, tv, [*sources, target]).raise_for_status()
        page.reload()

        for index, source in enumerate(sources, start=1):
            handle = page.locator(f'[data-id="{source["id"]}"] .react-flow__handle.source')
            swipe(page, center(handle), center(sequence.locator(".react-flow__handle.target")))
            expect(page.locator(".react-flow__edge .tv-wire")).to_have_count(index)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        original = client.get(path).raise_for_status().json()["graph"]["edges"]
        assert [item["source"] for item in original] == [item["id"] for item in sources]
        assert all(item["target"] == target["id"] for item in original)

        activate(sequence.get_by_role("article"))
        track = dock.locator(".tv-sequence-rail")
        clips = dock.locator(".tv-sequence-filmstrip")
        grip = dock.get_by_role("slider", name="播放位置", exact=True)
        frame = sequence.locator(".tv-sequence-node-preview")

        def sequence_size(ratio):
            page.wait_for_function(
                """([node, ratio]) => {
                    const { width, height } = node.getBoundingClientRect();
                    return width > 0 && Math.abs(height - width / ratio) < 1;
                }""",
                arg=[sequence.element_handle(), ratio],
            )
            return sequence.bounding_box()

        expect(clips).to_have_count(3)
        expect(frame.locator("img")).to_have_attribute("alt", "开场.png")
        original_size = sequence_size(16 / 9)
        expect(dock.locator("video")).to_have_count(0)
        expect(dock).to_be_in_viewport(ratio=0.99)
        expect(sequence).to_be_in_viewport(ratio=0.99)
        assert (
            sequence.bounding_box()["y"] + sequence.bounding_box()["height"]
            <= dock.bounding_box()["y"]
        )
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        if mobile:
            more = dock.get_by_role("button", name="节点操作", exact=True)
            for control in (
                play,
                grip,
                dock.get_by_role("button", name="开启声音", exact=True),
                more,
            ):
                assert control.bounding_box()["width"] >= 44
                assert control.bounding_box()["height"] >= 44
            activate(more)
            actions = page.get_by_role("region", name="节点操作", exact=True)
            expect(actions.get_by_role("button", name="复制节点", exact=True)).to_be_visible()
            expect(actions.get_by_role("button", name="删除节点", exact=True)).to_be_visible()
            page.keyboard.press("Escape")
            expect(actions).to_be_hidden()
            expect(dock).to_be_visible()

        activate(play)
        video_player = frame.get_by_label("镜头.mp4", exact=True)
        expect(video_player).to_be_visible(timeout=6000)
        page.wait_for_function(
            "video => !video.paused && video.currentTime > 0", arg=video_player.element_handle()
        )
        for dimension in ("width", "height"):
            assert sequence.bounding_box()[dimension] == pytest.approx(original_size[dimension])
        expect(frame.locator("img")).to_have_attribute("alt", "片尾.png", timeout=6000)
        activate(dock.get_by_role("button", name="暂停", exact=True))
        grip.press("Home")
        expect(frame.locator("img")).to_have_attribute("alt", "开场.png")
        video_x, video_y = center(clips.nth(1))
        grip_x, grip_y = center(grip)
        swipe(page, (grip_x, grip_y), (video_x, grip_y))
        expect(video_player).to_be_visible()
        page.wait_for_function(
            "video => video.paused && video.currentTime > 0.65 && video.currentTime < 1.35",
            arg=video_player.element_handle(),
        )
        for dimension in ("width", "height"):
            assert sequence.bounding_box()[dimension] == pytest.approx(original_size[dimension])

        for title in ("画布设置", "快捷键"):
            trigger = page.get_by_role("button", name=title, exact=True)
            position = grip.get_attribute("aria-valuenow")
            activate(trigger)
            dialog = page.get_by_role("dialog", name=title, exact=True)
            expect(dialog).to_be_visible()
            if title == "快捷键":
                expect(dialog.get_by_role("heading", name="节点与素材")).to_be_visible()
                timeline_help = dialog.locator("section").filter(
                    has=page.get_by_role("heading", name="顺序预览时间轴")
                )
                split_help = timeline_help.get_by_text("在播放头分割", exact=True)
                split_help.scroll_into_view_if_needed()
                expect(split_help).to_be_in_viewport()
                platform = page.evaluate("navigator.platform")
                primary = "⌘" if platform.startswith(("Mac", "iPhone", "iPad", "iPod")) else "Ctrl"
                expect(split_help.locator("..").locator("kbd")).to_have_text([primary, "B"])
                assert dialog.evaluate("el => el.scrollWidth === el.clientWidth")
            page.keyboard.press("Escape")
            expect(dialog).to_be_hidden()
            expect(trigger).to_be_focused()
            expect(dock).to_be_visible()
            expect(grip).to_have_attribute("aria-valuenow", position)

        saved_writes = []
        page.on(
            "request",
            lambda request: (
                saved_writes.append(request)
                if request.method == "PUT" and urlsplit(request.url).path == path
                else None
            ),
        )
        first_clip_x, first_clip_y = center(clips.first)
        swipe(page, (first_clip_x, first_clip_y), (first_clip_x + 16, first_clip_y))
        expect(clips.first).to_have_attribute("data-clip", original[0]["id"])
        assert center(clips.first)[0] == pytest.approx(first_clip_x, abs=1.0)

        swipe(page, (video_x, video_y), (first_clip_x - 12, video_y))
        expect(clips.first).to_have_attribute("data-clip", original[1]["id"])
        sequence_size(4 / 3)
        expect(clips.first).to_have_attribute("data-start", "0")
        assert clips.first.get_attribute("data-end") == clips.nth(1).get_attribute("data-start")
        expect(video_player).to_be_visible()
        assert video_player.evaluate("video => video.currentTime") == pytest.approx(1, abs=0.35)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert len(saved_writes) == 1
        graph = client.get(path).raise_for_status().json()["graph"]
        assert graph["edges"] == original
        saved = next(entry for entry in graph["nodes"] if entry["id"] == target["id"])
        assert saved["sequenceClips"] == [
            {"id": edge["id"], "edgeId": edge["id"], "inMs": 0, "outMs": None}
            for edge in (original[1], original[0], original[2])
        ]
        activate(page.get_by_role("button", name="撤销", exact=True))
        expect(clips.first).to_have_attribute("data-clip", original[0]["id"])
        sequence_size(16 / 9)
        activate(page.get_by_role("button", name="重做", exact=True))
        expect(clips.first).to_have_attribute("data-clip", original[1]["id"])
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        page.reload()
        sequence_size(4 / 3)
        activate(sequence.get_by_role("article"))
        expect(clips.first).to_have_attribute("data-clip", original[1]["id"])

        if mobile and web_engine.name == "chromium":
            ruler = track.locator(".timeline-editor-time-area-interact")
            grid = track.locator(".timeline-editor-edit-area .ReactVirtualized__Grid")
            bounds = track.bounding_box()
            y = center(ruler)[1]
            swipe(page, (bounds["x"] + 238, y), (bounds["x"] + 98, y))
            page.wait_for_function("grid => grid.scrollLeft > 5", arg=grid.element_handle())
            final_tick = track.get_by_text("0:08", exact=True).bounding_box()
            assert final_tick["x"] + final_tick["width"] <= bounds["x"] + bounds["width"]
            page.touchscreen.tap(bounds["x"] + 220, y)
            expect(frame.locator("img")).to_have_attribute("alt", "片尾.png")

        before_resize = sequence_size(4 / 3)
        if not mobile:
            enable_tv_grid_snap(page)
        corner = "top.left" if mobile else "bottom.right"
        x, y = center(sequence.locator(f".tv-resize-corner.{corner}"))
        swipe(page, (x, y), (x - 24, y - 12) if mobile else (x + 69, y + 18))
        assert sequence_size(4 / 3)["width"] > before_resize["width"] + 10
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        graph = client.get(path).raise_for_status().json()["graph"]
        resized = next(entry for entry in graph["nodes"] if entry["id"] == target["id"])
        assert resized["height"] == pytest.approx(resized["width"] * 3 / 4, abs=1)
        if not mobile:
            assert (resized["x"] + resized["width"]) % 24 == pytest.approx(0, abs=0.01)
        activate(page.get_by_role("button", name="撤销", exact=True))
        assert sequence_size(4 / 3)["width"] == pytest.approx(before_resize["width"], abs=1)

        page.screenshot(path=tmp_path / "tv-sequence.png", animations="disabled")
        if mobile:
            activate(page.get_by_role("button", name="收起时间轴", exact=True))
            expect(page.get_by_role("button", name="重排节点", exact=True)).to_be_visible()
        else:
            page.keyboard.press("Escape")
        expect(dock).to_have_count(0)
        expect(frame.locator("video")).to_have_count(0)

        editor_url = page.url
        page.goto(origin)
        if mobile:
            activate(page.get_by_role("button", name="显示与语言", exact=True))
            activate(page.get_by_role("menuitem", name="切换为浅色", exact=True))
        else:
            activate(page.get_by_role("button", name="切换为浅色", exact=True))
        activate(page.get_by_role("button", name=f"账户 {auth['username']}", exact=True))
        radius = page.get_by_role("group", name="圆角（实验性）")
        increase = radius.get_by_role("menuitem", name="增大圆角", exact=True)
        for _ in range(8):
            activate(increase)
        page.goto(editor_url)
        if mobile:
            # 时间轴收起后，保留的视口可使节点中心落在工具栏下，点仍露出的底部。
            article = sequence.get_by_role("article")
            box = article.bounding_box()
            article.tap(position={"x": box["width"] / 2, "y": box["height"] - 12})
        else:
            activate(sequence.get_by_role("article"))
        expect(page.locator("html")).to_have_attribute("data-theme", "light")
        expect(page.locator("html")).to_have_attribute("data-glass", "on")
        expect(dock).to_have_css("backdrop-filter", "none")
        expect(dock).to_have_css("border-radius", "8px")
        expect(clips.first).to_have_css("border-radius", "8px")
        expect(sequence.locator(".tv-material-body")).to_have_css("border-radius", "8px")
        expect(dock).to_be_in_viewport(ratio=0.99)
        page.screenshot(path=tmp_path / "tv-sequence-light.png", animations="disabled")


@pytest.mark.parametrize("small_mp4", [True], indirect=True)
@pytest.mark.parametrize("width", [1280, 320])
def test_tv_sequence_export_preserves_timeline(
    tv_site, web_engine, small_mp4, width, settings, tmp_path
):
    origin, auth, _, client = tv_site
    mobile = width == 320
    video = node("video", x=28, y=182, width=80, assetId=asset(client, small_mp4, "镜头.mp4"))
    image = node(
        "image", x=28, y=252, width=80, assetId=asset(client, image_bytes("red"), "片头.png")
    )
    sequence = node("sequence", x=150 if mobile else 570, y=201, width=142, height=80)
    links = [edge(video, sequence), edge(image, sequence)]
    sequence["sequenceClips"] = [
        {"id": links[1]["id"], "edgeId": links[1]["id"], "inMs": 0, "outMs": 500},
        {"id": links[0]["id"], "edgeId": links[0]["id"], "inMs": 400, "outMs": 1000},
        {"id": str(uuid4()), "edgeId": links[1]["id"], "inMs": 1000, "outMs": 1400},
    ]
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 568 if mobile else 840, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        doc = client.get(path).raise_for_status().json()
        original = (
            save_canvas(client, doc, [video, image, sequence], links).raise_for_status().json()
        )
        page.reload()
        canvas_node(page, "顺序预览").get_by_role("article").click()
        export = page.get_by_role("button", name="导出视频", exact=True)
        expect(export).to_be_in_viewport(ratio=1)
        export.click()
        dialog = page.get_by_role("dialog", name="导出视频")
        for label, value in (("画面比例", "9:16"), ("分辨率", "480p"), ("帧率", "24 fps")):
            dialog.get_by_role("combobox", name=label).click()
            page.get_by_role("option", name=value, exact=True).click()
        if mobile:
            dialog.get_by_role("switch", name="保留视频原声").click()
        expect(dialog).to_contain_text("3 段 · 1.50 秒")
        assert dialog.evaluate("el => el.scrollWidth === el.clientWidth")
        page.screenshot(path=tmp_path / "tv-export.png", animations="disabled")
        with page.expect_download(timeout=18000) as result:
            dialog.get_by_role("button", name="下载 MP4").click()
            expect(dialog.get_by_role("button", name="下载 MP4")).to_be_visible(timeout=16000)
            assert not dialog.get_by_role("alert").all_text_contents()
        movie = result.value.path()
        info = json.loads(
            subprocess.check_output(
                [
                    settings.ffprobe,
                    "-v",
                    "error",
                    "-show_streams",
                    "-show_format",
                    "-of",
                    "json",
                    str(movie),
                ]
            )
        )
        assert float(info["format"]["duration"]) == pytest.approx(1.5, abs=0.06)
        tracks = {track["codec_type"]: track for track in info["streams"]}
        rendered = tracks["video"]
        assert (rendered["width"], rendered["height"], rendered["nb_frames"]) == (480, 854, "36")
        assert ("audio" in tracks) is not mobile
        if not mobile:
            # 图片区间应静音，只有裁切过的视频区间保留原声。
            samples = subprocess.check_output(
                [
                    settings.ffmpeg,
                    "-v",
                    "error",
                    "-i",
                    str(movie),
                    "-ac",
                    "1",
                    "-ar",
                    "8000",
                    "-f",
                    "u8",
                    "-",
                ]
            )
            peaks = [max(abs(v - 128) for v in samples[i : i + 800]) for i in (800, 5600, 10000)]
            assert peaks[0] <= 1 and peaks[1] > 5 and peaks[2] <= 1
        pixels = subprocess.check_output(
            [
                settings.ffmpeg,
                "-v",
                "error",
                "-i",
                str(movie),
                "-vf",
                "fps=2,crop=2:2,scale=1:1",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "-",
            ]
        )
        assert pixels[0] > 220 and pixels[5] > 220 and pixels[6] > 220
        with page.expect_response(
            lambda r: r.url.endswith(path) and r.request.method == "PUT", timeout=12000
        ) as saved:
            dialog.get_by_role("button", name="保存到画布").click()
        graph = saved.value.json()["graph"]
        assert graph["edges"] == original["graph"]["edges"]
        assert graph["nodes"][:-1] == original["graph"]["nodes"]
        new = graph["nodes"][-1]
        assert new["kind"] == "video"
        item = client.get(f"/api/v1/assets/{new['assetId']}").raise_for_status().json()
        assert item["savedAt"] and item["media"]["durationMs"] == pytest.approx(1500, abs=60)
        assert client.get(item["media"]["video"]).raise_for_status().content == movie.read_bytes()


@pytest.mark.parametrize("small_mp4", [True], indirect=True)
@pytest.mark.parametrize(("width", "height"), [(1440, 900), (320, 568)], ids=["desktop", "mobile"])
def test_tv_sequence_split_and_trim(tv_site, web_engine, small_mp4, width, height, tmp_path):
    origin, auth, _, client = tv_site
    mobile = width == 320
    video = node("video", x=28, y=182, width=80, assetId=asset(client, small_mp4, "镜头.mp4"))
    image = node(
        "image",
        x=28,
        y=252,
        width=80,
        assetId=asset(client, image_bytes("darkorange", size=(96, 54)), "片尾.png"),
    )
    sequence = node("sequence", x=150 if mobile else 570, y=201, width=142, height=80)
    links = [edge(video, sequence), edge(image, sequence)]
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")
        swipe = touch_drag if mobile and web_engine.name == "chromium" else drag

        def activate(control):
            (control.tap if mobile else control.click)()

        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        saved = client.get(path).raise_for_status().json()
        save_canvas(client, saved, [video, image, sequence], links).raise_for_status()
        page.reload()
        preview = canvas_node(page, "顺序预览")
        activate(preview.get_by_role("article"))
        dock = page.get_by_role("region", name="顺序预览时间轴", exact=True)
        grip = dock.get_by_role("slider", name="播放位置", exact=True)
        split = dock.get_by_role("button", name="在播放头分割", exact=True)
        clips = dock.locator(".tv-sequence-filmstrip")
        head = dock.get_by_role("slider", name="调整片头", exact=True)
        tail = dock.get_by_role("slider", name="调整片尾", exact=True)
        video_player = preview.locator(".tv-sequence-node-preview video")
        ending = preview.locator(".tv-sequence-node-preview img[alt='片尾.png']")
        play = dock.get_by_role("button", name="播放", exact=True)
        undo = page.get_by_role("button", name="撤销", exact=True)

        expect(split).to_be_disabled()
        expect(clips).to_have_count(2)
        original_video = video_player.element_handle()
        if mobile:
            for control in (split, head, tail):
                assert control.bounding_box()["width"] >= 44
                assert control.bounding_box()["height"] >= 44
        for _ in range(3):
            grip.press("ArrowRight")
        expect(split).to_be_enabled()
        activate(split)
        expect(clips).to_have_count(3)
        expect(split).to_be_disabled()
        left, right = clips.nth(0), clips.nth(1)
        expect(left).to_have_attribute("data-source-out", "750")
        expect(right).to_have_attribute("data-source-in", "750")
        activate(undo)
        expect(clips).to_have_count(2)
        expect(split).to_be_enabled()
        grip.press("Control+b")
        expect(clips).to_have_count(3)
        right_id = right.get_attribute("data-clip")
        assert right_id != links[0]["id"]
        assert video_player.evaluate("(element, original) => element === original", original_video)

        def drag_handle(handle, clip, milliseconds):
            start = int(clip.get_attribute("data-source-in"))
            end = int(clip.get_attribute("data-source-out"))
            pixels = clip.bounding_box()["width"]
            x, y = center(handle)
            swipe(page, (x, y), (x + milliseconds * pixels / (end - start), y))

        drag_handle(head, right, 200)
        trimmed_in = int(right.get_attribute("data-source-in"))
        assert trimmed_in == pytest.approx(950, abs=45)
        drag_handle(tail, right, -350)
        trimmed_out = int(right.get_attribute("data-source-out"))
        assert trimmed_out == pytest.approx(1650, abs=45)
        assert right.get_attribute("data-end") == clips.nth(2).get_attribute("data-start")
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        graph = client.get(path).raise_for_status().json()["graph"]
        assert graph["edges"] == links
        if mobile:
            assert graph["viewport"] == saved["graph"]["viewport"]
        persisted = next(item for item in graph["nodes"] if item["id"] == sequence["id"])
        assert persisted["sequenceClips"][1] == {
            "id": right_id,
            "edgeId": links[0]["id"],
            "inMs": trimmed_in,
            "outMs": trimmed_out,
        }

        activate(undo)
        expect(right).to_have_attribute("data-source-out", "2000")
        activate(page.get_by_role("button", name="重做", exact=True))
        expect(right).to_have_attribute("data-source-out", str(trimmed_out))
        tail.press("End")
        expect(right).to_have_attribute("data-source-out", "2000")
        activate(undo)
        expect(right).to_have_attribute("data-source-out", str(trimmed_out))
        right.press("Alt+ArrowLeft")
        expect(clips.first).to_have_attribute("data-clip", right_id)
        activate(undo)
        expect(right).to_have_attribute("data-clip", right_id)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        page.reload()
        activate(preview.get_by_role("article"))
        expect(right).to_have_attribute("data-source-in", str(trimmed_in))
        expect(right).to_have_attribute("data-source-out", str(trimmed_out))

        right.press("Enter")
        page.wait_for_function(
            "([video, start]) => Math.abs(video.currentTime - start) < 0.05",
            arg=[video_player.element_handle(), trimmed_in / 1000],
        )
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        expect(dock).to_be_in_viewport(ratio=0.99)
        page.screenshot(path=tmp_path / "tv-sequence-trim.png", animations="disabled")
        page.evaluate(
            """video => {
                const record = () => {
                    if (!video.isConnected) return;
                    window.lastTrimmedFrame = video.currentTime;
                    requestAnimationFrame(record);
                };
                record();
            }""",
            video_player.element_handle(),
        )
        activate(play)
        expect(ending).to_be_visible(timeout=1400)
        assert page.evaluate("window.lastTrimmedFrame") == pytest.approx(
            trimmed_out / 1000, abs=0.12
        )


def test_tv_sequence_keeps_room_for_portrait_media_on_narrow_canvas(tv_site, web_engine):
    origin, auth, _, client = tv_site
    portrait = node(
        "image",
        x=20,
        y=170,
        width=80,
        assetId=asset(client, image_bytes("orange", size=(72, 128)), "竖版.png"),
    )
    sequence = node("sequence", x=135, y=170, width=285, height=215)
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 320, 568, mobile=True)
        page.emulate_media(reduced_motion="reduce")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        save_canvas(client, tv, [portrait, sequence], [edge(portrait, sequence)]).raise_for_status()
        page.reload()
        card = canvas_node(page, "顺序预览")
        card.get_by_role("article").tap()
        dock = page.get_by_role("region", name="顺序预览时间轴")
        expect(dock).to_be_in_viewport(ratio=1)
        expect(card.locator(".tv-sequence-node-preview img")).to_be_visible()
        page.wait_for_function(
            """(node) => {
                const box = node.getBoundingClientRect();
                const top = document.querySelector('.tv-editor-top').getBoundingClientRect();
                const dock = document.querySelector('.tv-sequence-dock').getBoundingClientRect();
                return box.height >= 160 && box.top >= top.bottom && box.bottom <= dock.top;
            }""",
            arg=card.element_handle(),
        )


@pytest.mark.parametrize(("width", "height"), [(1440, 900), (320, 640)], ids=["desktop", "mobile"])
def test_tv_fixed_floating_panels_follow_glass_strength(tv_site, web_engine, width, height):
    origin, auth, _, client = tv_site
    mobile = width == 320
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        save_canvas(
            client,
            tv,
            [node("text", x=32, y=240, text="分镜"), node("image", x=340, y=300)],
        ).raise_for_status()
        page.reload()
        locator = page.get_by_role("region", name="节点定位", exact=True)
        arrangement = page.get_by_role("complementary", name="重排节点", exact=True)

        def check_panels(filter_value, alpha):
            for name, panel in [("节点定位", locator), ("重排节点", arrangement)]:
                trigger = page.get_by_role("button", name=name, exact=True)
                (trigger.tap if mobile else trigger.click)()
                expect(panel).to_have_css("backdrop-filter", filter_value)
                assert panel.evaluate("""element => {
                    const ctx = document.createElement('canvas').getContext('2d');
                    ctx.fillStyle = getComputedStyle(element).backgroundColor;
                    ctx.fillRect(0, 0, 1, 1);
                    return ctx.getImageData(0, 0, 1, 1).data[3];
                }""") == pytest.approx(alpha, abs=1)
                close = panel.get_by_role("button", name="关闭", exact=True)
                (close.tap if mobile else close.click)()
                expect(panel).to_be_hidden()

        check_panels("none", 255)
        for value, filter_value, alpha in (
            ("75", "blur(36px) saturate(0.5)", 218),
            ("100", "blur(48px) saturate(0.45)", 184),
        ):
            page.evaluate("value => localStorage.setItem('comfyshop.glass', value)", value)
            page.reload()
            check_panels(filter_value, alpha)
        page.emulate_media(contrast="more")
        page.reload()
        check_panels("none", 255)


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
        bounds = panel.bounding_box()
        navigation = nav.bounding_box()
        if mobile:
            assert bounds["y"] + bounds["height"] <= navigation["y"]
        else:
            assert bounds["x"] + bounds["width"] < navigation["x"]
            assert bounds["y"] + bounds["height"] == navigation["y"] + navigation["height"]

        search = panel.get_by_role("searchbox", name="搜索节点名称或文件名")
        list_view = panel.get_by_role("radio", name="列表展示")
        grid_view = panel.get_by_role("radio", name="宫格展示")
        image_entry = panel.get_by_role("button", name="机甲立绘", exact=True)
        video_entry = panel.get_by_role("button", name="镜头片段.mp4", exact=True)
        thumbnail = image_entry.locator(".tv-locator-thumb")
        expect(list_view).to_be_checked()
        locate_icon = image_entry.locator(".tv-locator-target").inner_html()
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
              return bar.width === '8px' && thumb.borderLeftWidth === '2px'
                && thumb.borderTopLeftRadius === '12px' && thumb.backgroundClip === 'padding-box';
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
        navigation_icons = {
            name: nav.get_by_role("button", name=name, exact=True).locator("svg").inner_html()
            for name in ("聚焦选中", "适合画布", "小地图")
        }
        assert navigation_icons["聚焦选中"] == locate_icon
        assert len(set(navigation_icons.values())) == len(navigation_icons)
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
        page.emulate_media(reduced_motion="reduce" if overview else "no-preference")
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
                inline = body.locator("video")
                expect(inline).to_have_count(0)
                if mobile:
                    page.get_by_role("button", name="适合画布", exact=True).tap()
                    body.tap()
                    expect(inline).to_have_count(0)
                    trigger = page.get_by_role("region", name="节点操作").get_by_role(
                        "button", name="预览", exact=True
                    )
                    trigger.tap()
                else:
                    if is_video:
                        cover = body.locator('img[data-loaded="true"]')
                        expect(cover).to_be_visible()
                        body.hover()
                        expect(inline).to_have_attribute("data-visible", "true")
                        expect(inline).to_have_js_property("muted", True)
                        expect(inline).to_have_js_property(
                            "currentSrc", f"{origin}/api/v1/assets/{video}/file"
                        )
                        expect(inline).to_have_css("object-fit", "contain")
                        assert inline.bounding_box() == body.bounding_box()
                        playing_inline = inline.element_handle()
                        page.wait_for_function(
                            "video => !video.paused && video.currentTime > 0.05", arg=playing_inline
                        )
                        page.mouse.move(0, 0)
                        expect(inline).to_have_count(0)
                        assert playing_inline.evaluate(
                            "video => video.paused && !video.hasAttribute('src')"
                        )
                        expect(cover).to_be_visible()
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
        # 固定上一层菜单尚在退场的时机，复现选完节点就立即拖线。
        animation = page.add_style_tag(
            content=".tv-node-menu[data-state='closed'] { animation-play-state: paused; }"
        )
        page.mouse.dblclick(160, 230)
        page.get_by_role("dialog", name="选择节点").get_by_role("button", name="文本").click()
        text = canvas_node(page, "文本")
        expect(text).to_be_visible()
        closing_menu = page.locator(".tv-node-menu[data-state='closed']")
        expect(closing_menu).to_have_count(1)
        assert closing_menu.evaluate("""menu => {
            const { x, y, width, height } = menu.getBoundingClientRect();
            return !!document.elementFromPoint(x + width / 2, y + height / 2)?.closest('.tv-scene');
        }""")
        start = center(text.locator(".tv-handle.source"))
        nodes = page.locator(".react-flow__node")
        edges = page.locator(".react-flow__edge")
        picker = page.get_by_role("dialog", name="添加并连接节点")
        pending = page.locator(".tv-pending-connection path")
        page.mouse.click(*start)
        expect(picker).to_be_hidden()
        drag(page, start, (640, 395))
        expect(picker.get_by_role("button")).to_have_count(4)
        expect(picker.get_by_role("button", name="文本", exact=True)).to_be_focused()
        expect(pending).to_have_count(1)
        animation.evaluate("style => style.remove()")
        page.keyboard.press("Escape")
        expect(picker).to_be_hidden()
        expect(pending).to_have_count(0)
        expect(nodes).to_have_count(1)
        expect(edges).to_have_count(0)

        drag(page, start, (640, 395))
        expect(picker).to_be_visible()
        page.mouse.click(850, 320)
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
        text_box = canvas_node(page, "文本").bounding_box()
        assert text_box["width"] == text_box["height"] == 232
        lines = page.locator(".react-flow__edge-path")
        expect(lines).to_have_count(2)
        endpoint = lines.first.evaluate("path => path.getPointAtLength(path.getTotalLength()).x")
        assert abs(endpoint - image["x"]) < 1


@pytest.mark.parametrize("width", [1440, 320])
@pytest.mark.parametrize("small_mp4", [True], indirect=True)
def test_tv_expanded_prompt_uses_bound_media_reference(
    tv_site, web_engine, width, small_mp4, sample_audio
):
    origin, auth, _, client = tv_site
    workflow = reference_workflow(client, with_audio_video=True)
    narrow = width < 700
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 900, mobile=narrow)
        tv = client.get(f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}").raise_for_status().json()
        image = node(
            "image",
            x=28,
            y=120,
            name="夜景人像",
            assetId=asset(client, image_bytes("blue", size=(64, 36)), "人像.png"),
        )
        source = node("text", x=28, y=400, text="保持夜景色调")
        clip = node("video", x=960, y=290, assetId=asset(client, small_mp4, "街景.mp4"))
        sound = node(
            "audio", x=960, y=490, assetId=asset(client, sample_audio("wav", 3), "旁白.wav")
        )
        target = node("video", x=48 if narrow else 620, y=320, workflow=choice(workflow))
        references = [source, image, clip, sound]
        links = [edge(item, target) for item in references]
        target["workflow"] = choice(
            workflow,
            values={"prompt": "已有 @[人像.png]"},
            bindings={"image_1": links[1]["id"]},
            promptReferences={"prompt": {"人像.png": links[1]["id"]}},
        )
        save_canvas(client, tv, [*references, target], links).raise_for_status()
        page.reload()
        video = page.locator(f".react-flow__node[data-id='{target['id']}']")
        (video.tap if narrow else video.click)()
        generation = page.get_by_role("region", name="生成面板")
        page.evaluate("document.documentElement.style.setProperty('--radius-default', '8px')")
        inline = generation.get_by_role("textbox", name="提示词", exact=True)
        expect(inline).to_have_value(displayed_prompt("已有 @参考图 1"))
        inline.fill("面板内 ")
        if narrow:
            generation.get_by_role("button", name="选择参考素材").tap()
        else:
            inline.press("@")
        candidates = page.get_by_role("listbox", name="选择参考素材")
        expect(candidates.get_by_role("option", name=re.compile("旁白.wav"))).to_have_count(0)
        thumbnail = candidates.get_by_role("option", name=re.compile("夜景人像")).locator("img")
        (thumbnail.tap if narrow else thumbnail.click)()
        expect(inline).to_have_value(displayed_prompt("面板内 @参考图 1"))
        expect(inline).to_be_focused()
        expect(page.get_by_role("listbox", name="选择参考素材")).to_be_hidden()
        generation.get_by_role("button", name="展开编辑").click()
        editor = page.get_by_role("dialog", name="提示词")
        expect(editor).to_be_in_viewport(ratio=1)
        prompt = editor.get_by_role("textbox", name="提示词", exact=True)
        expect(prompt).to_have_value(displayed_prompt("面板内 @参考图 1"))
        prompt.fill("保留 ")
        expect(editor.locator(".prompt-editor-references")).to_have_count(0)
        bounds = editor.bounding_box()
        assert bounds and bounds["width"] <= 700 and bounds["height"] < 450
        if narrow:
            editor.get_by_role("button", name="选择参考素材").click()
        else:
            prompt.press("@")
        options = page.get_by_role("listbox", name="选择参考素材")
        expect(options).to_be_in_viewport(ratio=1)
        picker = page.get_by_role("dialog").filter(has=options)
        expect(picker).to_have_css("backdrop-filter", "blur(24px) saturate(0.55)")
        page.evaluate("document.documentElement.style.setProperty('--ui-glass-strength', '100')")
        expect(picker).to_have_css("backdrop-filter", "blur(48px) saturate(0.45)")
        page.emulate_media(forced_colors="active")
        expect(picker).to_have_css("backdrop-filter", "none")
        expect(picker).to_have_css("border", re.compile(r"^1px solid "))
        page.emulate_media(forced_colors="none")
        expect(picker.locator(".prompt-reference-upstream")).to_contain_text("保持夜景色调")
        video_option = options.get_by_role("option", name=re.compile("街景.mp4"))
        expect(video_option).to_contain_text("参考视频 · 0:02")
        expect(video_option.locator("img")).to_have_attribute("data-loaded", "true")
        expect(video_option.locator(".prompt-reference-thumbnail")).to_have_css(
            "border-radius", "8px"
        )
        expect(options.get_by_role("option", name=re.compile("旁白.wav"))).to_have_count(0)
        options.get_by_role("option", name=re.compile("夜景人像")).click()
        expect(prompt).to_have_value(displayed_prompt("保留 @参考图 1"))
        prompt.press("Space")
        prompt.press("@")
        options.get_by_role("option", name=re.compile("夜景人像")).click()
        expect(prompt).to_have_value(displayed_prompt("保留 @参考图 1 @参考图 1"))
        marks = editor.locator(".prompt-input-highlight mark")
        expect(marks).to_have_count(2)
        expect(marks.first).to_have_css("box-shadow", "none")
        expect(marks.first).not_to_have_css("background-color", "rgba(0, 0, 0, 0)")
        if not narrow:
            page.mouse.move(*center(marks.first))
            hover = page.get_by_role("tooltip")
            expect(hover.get_by_text("人像.png", exact=True)).to_be_visible()
            expect(hover.locator("img")).to_have_attribute("data-loaded", "true")
            expect(prompt).to_be_focused()
            page.mouse.move(*center(editor.get_by_role("heading", name="提示词", exact=True)))
            expect(hover).to_be_hidden()
        highlighted = editor.locator(".prompt-input[data-highlighted]")
        expect(highlighted).to_have_css("border-radius", "8px")
        expect(highlighted).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        reference = editor.get_by_role("button", name="@参考图 1", exact=True)
        (reference.tap if narrow else reference.click)()
        summary = page.get_by_role("dialog", name="@参考图 1", exact=True)
        expect(summary).to_be_in_viewport(ratio=1)
        expect(summary.get_by_text("参考图 1", exact=True)).to_be_visible()
        expect(summary.get_by_text("人像.png", exact=True)).to_be_visible()
        expect(summary.locator("img")).to_have_attribute("data-loaded", "true")
        expect(summary.locator(".prompt-reference-thumbnail")).to_have_css("border-radius", "8px")
        assert summary.bounding_box()["height"] < 80
        page.keyboard.press("Escape")
        expect(summary).to_be_hidden()
        preview = editor.locator(".prompt-preview")
        trigger = preview.get_by_role("button", name="实际提示词", exact=True)
        expect(preview).to_have_css("border-radius", "8px")
        expect(trigger).to_have_css("border-top-width", "0px")
        expect(trigger).to_have_attribute("aria-expanded", "false")
        trigger.click()
        content = preview.locator(".ui-disclosure-content")
        expect(content).to_have_css("margin-top", "0px")
        expect(content).to_have_css("border-top-width", "1px")
        expect(preview).to_have_css("overflow", "hidden")
        expect(editor.get_by_text("保持夜景色调\n保留 @Image1 @Image1", exact=True)).to_be_visible()
        page.evaluate("document.documentElement.style.removeProperty('--radius-default')")
        expect(preview).to_have_css("border-radius", "0px")
        expect(highlighted).to_have_css("border-radius", "0px")
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        editor.get_by_role("button", name="应用", exact=True).click()
        expect(generation.get_by_role("textbox", name="提示词")).to_have_value(
            displayed_prompt("保留 @参考图 1 @参考图 1")
        )
        generation.get_by_role("button", name="本次参数").click()
        parameters = page.get_by_role("dialog", name="本次参数")
        expect(
            parameters.get_by_text("保持夜景色调\n保留 @Image1 @Image1", exact=True)
        ).to_be_visible()
        parameters.get_by_role("button", name="取消", exact=True).click()
        with page.expect_response(
            lambda response: (
                response.url.endswith("/generate") and response.request.method == "POST"
            )
        ) as response:
            generation.get_by_role("button", name="生成", exact=True).click()
        task = response.value.json()
        assert response.value.status == 201, task
        assert task["status"] == "queued"
        assert task["inputValues"]["prompt"] == "保持夜景色调\n保留 @Image1 @Image1"


@pytest.mark.parametrize("width", [1440, 320], ids=["desktop", "mobile"])
def test_conditional_fields_keep_input_and_focus_in_both_forms(tv_site, web_engine, width):
    origin, auth, _, client = tv_site
    workflow = published(
        client,
        "conditional-form",
        [
            {"name": "custom", "kind": "boolean", "label": "自定义尺寸", "default": False},
            {"name": "note", "kind": "string", "label": "尺寸备注", "default": "初始值"},
            {"name": "prompt", "kind": "string", "label": "提示词", "default": "风景"},
        ],
        layout=[
            {"fieldId": "custom", "section": "default"},
            {
                "fieldId": "note",
                "section": "default",
                "showWhen": {"fieldId": "custom", "value": True},
            },
            {"fieldId": "prompt", "section": "default"},
        ],
    )
    with web_engine.launch() as browser:
        page = open_tv_gallery(browser, origin, auth, width, 800, mobile=width == 320)
        page.goto(f"{origin}/workflows/{workflow['id']}")
        form = page.locator("form.run-fields")
        toggle = form.get_by_role("switch", name="自定义尺寸")
        note = form.get_by_role("textbox", name="尺寸备注", exact=True)
        expect(toggle).to_be_visible()
        expect(note).to_have_count(0)
        toggle.click()
        note.fill("保留草稿")
        toggle.focus()
        toggle.press("Space")
        expect(note).to_have_count(0)
        expect(toggle).to_be_focused()
        toggle.press("Space")
        expect(note).to_have_value("保留草稿")

        page.get_by_role("button", name="本次参数", exact=True).click()
        panel = page.get_by_role("dialog", name="本次参数")
        toggle = panel.get_by_role("switch", name="自定义尺寸")
        note = panel.get_by_role("textbox", name="尺寸备注", exact=True)
        expect(note).to_have_value("保留草稿")
        toggle.focus()
        toggle.press("Space")
        expect(note).to_have_count(0)
        toggle.press("Space")
        expect(note).to_have_value("保留草稿")
        expect(toggle).to_be_focused()


def test_workflow_prompt_reference_survives_parameter_dialog_and_reordering(tv_site, web_engine):
    origin, auth, _, client = tv_site
    workflow = reference_workflow(client)
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1280, 900)
        page.goto(f"{origin}/workflows/{workflow['id']}")
        form = page.locator("form.run-fields")
        for position, (name, color) in enumerate([("主体.png", "red"), ("背景.png", "blue")], 1):
            with page.expect_response(
                lambda response: (
                    "/api/v1/assets/" in response.url and response.request.method == "PUT"
                )
            ) as uploaded:
                form.locator(f"#input-image_{position}").set_input_files(
                    {"name": name, "mimeType": "image/png", "buffer": image_bytes(color)}
                )
            assert uploaded.value.ok
        page.get_by_role("button", name="本次参数", exact=True).click()
        parameters = page.get_by_role("dialog", name="本次参数")
        prompt = parameters.get_by_role("textbox", name="提示词", exact=True)
        prompt.fill("复用 ")
        prompt.press("@")
        page.get_by_role("option", name=re.compile("主体.png")).click()
        expect(prompt).to_have_value(displayed_prompt("复用 @参考图 1"))
        prompt.evaluate("input => input.setSelectionRange(3, input.value.length)")
        prompt.press("Backspace")
        expect(prompt).to_have_value("复用 ")
        prompt.press("ControlOrMeta+z")
        expect(prompt).to_have_value(displayed_prompt("复用 @参考图 1"))
        expect(parameters.locator(".prompt-input-highlight mark")).to_have_count(1)
        parameters.get_by_role("button", name="应用", exact=True).click()

        # 两张素材交换固定槽位时，检查缩略图的位移和字段按钮的焦点。
        move = form.get_by_role("button", name=re.compile("下移.*参考图 1"))
        move.focus()
        form.evaluate("""form => {
            window.referenceMoved = false;
            const observe = new MutationObserver(() => {
                if ([...form.querySelectorAll('.reference-preview')].some(el => {
                    const transform = getComputedStyle(el).transform;
                    return transform !== 'none' && Math.abs(new DOMMatrix(transform).m42) > 1;
                })) {
                    window.referenceMoved = true;
                    observe.disconnect();
                }
            });
            observe.observe(form, {subtree: true, childList: true, attributes: true, attributeFilter: ['style']});
        }""")
        move.press("Enter")
        page.wait_for_function("window.referenceMoved", timeout=4000)
        expect(move).to_be_focused()
        form.get_by_role("button", name="展开编辑", exact=True).click()
        editor = page.get_by_role("dialog", name="提示词")
        expect(editor.get_by_role("textbox", name="提示词", exact=True)).to_have_value(
            displayed_prompt("复用 @参考图 2")
        )
        page.mouse.move(*center(editor.locator(".prompt-input-highlight mark")))
        expect(page.get_by_role("tooltip").get_by_text("主体.png", exact=True)).to_be_visible()
        editor.get_by_role("button", name="实际提示词", exact=True).click()
        expect(editor.get_by_text("复用 @Image2", exact=True)).to_be_visible()
        editor.get_by_role("textbox", name="提示词", exact=True).fill("取消这次修改")
        editor.get_by_role("button", name="取消", exact=True).click()
        expect(form.get_by_role("textbox", name="提示词", exact=True)).to_have_value(
            displayed_prompt("复用 @参考图 2")
        )

        form.get_by_role("button", name="移除参考图 2", exact=True).click()
        page.get_by_role("button", name=re.compile("^本次参数")).click()
        parameters.get_by_role("button", name="重新绑定「主体.png」", exact=True).click()
        page.get_by_role("option", name=re.compile("背景.png")).click()
        expect(prompt).to_have_value(displayed_prompt("复用 @参考图 1"))
        parameters.get_by_role("button", name="应用", exact=True).click()
        with page.expect_response(
            lambda response: response.url.endswith("/tasks") and response.request.method == "POST"
        ) as response:
            page.get_by_role("button", name="生成", exact=True).click()
        task = response.value.json()
        assert response.value.status == 201, task
        assert task["inputValues"]["prompt"] == "复用 @Image1"


@pytest.mark.parametrize("width", [1440, 390], ids=["desktop", "mobile"])
def test_workflow_author_inserts_fixed_field_reference(tv_site, web_engine, width):
    origin, auth, _, client = tv_site
    workflow, _, catalog = fixed_reference_workflow(client)
    machine = (
        client.post("/api/v1/machines", json={"name": "固定素材工作机"}).raise_for_status().json()
    )
    with Client(
        base_url=origin, headers={"Authorization": "Bearer " + machine["apiKey"]}
    ) as worker:
        report_inventory(worker, catalog)
    with web_engine.launch() as browser:
        page = browser.new_page(
            viewport={"width": width, "height": 844}, locale="zh-CN", has_touch=width < 700
        )
        assert page.request.post(
            origin + "/api/v1/auth/login", data=auth, headers={"Origin": origin}
        ).ok
        page.goto(f"{origin}/workflows/{workflow['id']}")
        page.get_by_role("button", name="编辑参数", exact=True).click()
        parameters = page.get_by_role("dialog", name="编辑参数")
        parameters.get_by_role("button", name=re.compile(r"^提示词.*FrameEditor")).click()
        first, last = [
            parameters.locator(".ui-field", has_text=label).get_by_role("textbox")
            for label in ("载入首帧", "载入尾帧")
        ]
        save = parameters.get_by_role("button", name="保存", exact=True)
        first.fill("<Image {n}>")
        expect(save).to_be_disabled()
        first.fill("the first frame")
        last.fill("the last frame")
        for title, name in (("载入首帧", "首帧"), ("载入尾帧", "尾帧")):
            row = parameters.locator(
                ".parameter-row", has=page.locator(".parameter-row-trigger", has_text=title)
            )
            row.locator(".parameter-row-trigger").click()
            row.get_by_role("textbox", name="显示名称", exact=True).fill(name)
        assert parameters.evaluate("dialog => dialog.scrollWidth <= dialog.clientWidth")
        with page.expect_response(lambda r: r.url.endswith("/parameter-layout")) as saved:
            save.click()
        assert saved.value.ok, saved.value.text()

        form = page.locator("form.run-fields")
        for id_, name, color in (("1", "开头.png", "red"), ("2", "结尾.png", "blue")):
            with page.expect_response(
                lambda r: "/api/v1/assets/" in r.url and r.request.method == "PUT"
            ) as uploaded:
                form.locator(f"#input-{field_id(id_, 'image')}").set_input_files(
                    {"name": name, "mimeType": "image/png", "buffer": image_bytes(color)}
                )
            assert uploaded.value.ok
        form.get_by_role("button", name="展开编辑", exact=True).click()
        editor = page.get_by_role("dialog", name="提示词")
        prompt = editor.get_by_role("textbox", name="提示词", exact=True)
        prompt.fill("Move from to ")
        prompt.evaluate("input => input.setSelectionRange(10, 10)")
        prompt.press("@")
        page.get_by_role("option", name=re.compile("开头.png")).click()
        expect(prompt).to_have_value(displayed_prompt("Move from @首帧 to "))
        assert (
            prompt.evaluate(
                r"input => input.value.slice(0, input.selectionStart).replace(/[\u2060\u202f]/g, '')"
            )
            == "Move from @首帧"
        )
        prompt.evaluate("input => input.setSelectionRange(input.value.length, input.value.length)")
        if width < 700:
            editor.get_by_role("button", name="选择参考素材").click()
        else:
            prompt.press("@")
        page.get_by_role("option", name=re.compile("结尾.png")).click()
        marks = editor.locator(".prompt-input-highlight mark")
        expect(marks).to_have_count(2)
        assert marks.evaluate_all(
            "marks => marks.every(mark => mark.getClientRects().length === 1)"
        )
        editor.get_by_role("button", name="实际提示词", exact=True).click()
        expect(
            editor.get_by_text("Move from the first frame to the last frame", exact=True)
        ).to_be_visible()
        editor.get_by_role("button", name="应用", exact=True).click()
        expect(form.get_by_role("textbox", name="提示词", exact=True)).to_have_value(
            displayed_prompt("Move from @首帧 to @尾帧")
        )


@pytest.mark.parametrize(
    ("width", "height", "image_y"),
    [(1440, 900, 535), (320, 900, 535), (320, 760, 430)],
    ids=["1440", "320", "320-short"],
)
def test_tv_material_actions_and_references_fit_the_canvas(
    tv_site, web_engine, width, height, image_y, tmp_path
):
    origin, auth, workflow, client = tv_site
    narrow = width < 700
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=narrow)
        page.emulate_media(reduced_motion="reduce")
        tv = client.get(f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}").raise_for_status().json()
        prompt = "画面保留海岸线。" * 28
        filename = "镜头衔接用的长文件名" * 10 + ".png"
        asset_id = asset(client, image_bytes("blue", size=(64, 36)), filename)
        text = node("text", x=28, y=205, text=prompt)
        image = node("image", x=28, y=image_y, assetId=asset_id)
        video = node(
            "video", x=42 if narrow else 620, y=330 if narrow else 116, workflow=choice(workflow)
        )
        save_canvas(
            client, tv, [text, image, video], [edge(text, video), edge(image, video)]
        ).raise_for_status()
        editor_url = page.url
        account = page.get_by_role("button", name=f"账户 {auth['username']}", exact=True)
        radius = page.get_by_role("group", name="圆角（实验性）")
        page.goto(origin)
        account.click()
        increase = radius.get_by_role("menuitem", name="增大圆角", exact=True)
        for _ in range(24):
            increase.press("Enter")
        expect(radius.locator("output")).to_have_text("24 px")
        page.goto(editor_url)

        generation = page.get_by_role("region", name="生成面板")
        source = canvas_node(page, "图片")
        (source.tap if narrow else source.click)()
        expect(generation).to_have_css("border-radius", "24px")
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
        if narrow:
            # 矮屏上图片名称靠近视频中心，从视频卡片露出的上半部点选。
            target.tap(position={"x": 64, "y": 48})
        else:
            target.click()
        expect(target).to_have_class(re.compile(r"\bselected\b"))
        actions = page.get_by_role("region", name="节点操作")
        expect(actions).to_be_in_viewport(ratio=0.99)
        expect(generation).to_be_in_viewport(ratio=0.99)
        expect(actions).to_have_css("backdrop-filter", "none")
        expect(generation).to_have_css("backdrop-filter", "none")
        action_box = actions.bounding_box()
        node_box = target.bounding_box()
        caption = target.locator(".tv-node-caption").bounding_box()
        assert action_box["y"] + action_box["height"] < caption["y"]
        panel_box = generation.bounding_box()
        assert panel_box["y"] > node_box["y"] + node_box["height"]
        tools = page.locator(".tv-editor-tools").bounding_box()
        if narrow:
            nav = page.get_by_role("navigation", name="画布导航").bounding_box()
            assert action_box["y"] > tools["y"] + tools["height"]
            assert panel_box["y"] + panel_box["height"] < nav["y"]
        else:
            assert action_box["y"] < tools["y"] + tools["height"]
            assert action_box["x"] + action_box["width"] <= tools["x"]

        strip = generation.locator(".tv-generation-references")
        reference_name = f"参考图 · {filename}"
        reference_image = strip.get_by_role("button", name=reference_name, exact=True)
        upstream = strip.get_by_role("button", name="提示词", exact=True)
        expect(strip.get_by_role("button")).to_have_count(2)
        expect(strip.get_by_role("button").first).to_have_accessible_name("提示词")
        assert upstream.bounding_box()["y"] == pytest.approx(
            reference_image.bounding_box()["y"], abs=1
        )
        expect(reference_image).to_have_css("width", "44px")
        expect(reference_image).to_have_css("height", "44px")
        expect(reference_image.locator("img")).to_have_attribute("data-loaded", "true")
        card = page.get_by_role("dialog", name=reference_name, exact=True)
        if narrow:
            reference_image.tap()
        else:
            reference_image.hover()
            expect(card.get_by_text(filename, exact=True)).to_be_visible()
            preview_box = card.bounding_box()
            thumb_box = reference_image.bounding_box()
            if preview_box["height"] + 12 <= thumb_box["y"]:
                assert preview_box["y"] < thumb_box["y"]
            else:
                expect(card).to_be_in_viewport(ratio=1)
            reference_image.click()
        for label in ("查看原图", "定位来源", "图片编辑"):
            expect(card.get_by_role("button", name=label, exact=True)).to_be_visible()
        expect(card).to_have_css("border-radius", "24px")
        expect(card.get_by_text("参考图", exact=True)).to_be_visible()
        assert card.get_by_text(filename, exact=True).evaluate(
            "el => el.scrollHeight <= el.clientHeight + 1"
        )
        expect(card.locator("img")).to_have_attribute("data-loaded", "true")
        photo = card.locator("img").bounding_box()
        assert photo["width"] / photo["height"] == pytest.approx(64 / 36, abs=0.02)
        assert card.evaluate("el => el.scrollWidth === el.clientWidth")
        page.keyboard.press("Escape")
        expect(card).to_be_hidden()
        expect(reference_image).to_be_focused()
        reference_image.press("Enter")
        expect(card).to_be_focused()
        page.keyboard.press("Escape")
        expect(card).to_be_hidden()

        (upstream.tap if narrow else upstream.click)()
        upstream_card = page.get_by_role("dialog", name="提示词", exact=True)
        expect(upstream_card.locator(".tv-reference-excerpt")).to_have_text(prompt)
        upstream_card.get_by_role("button", name="预览", exact=True).click()
        text_view = page.get_by_role("dialog").filter(has_text=prompt)
        expect(text_view).to_be_visible()
        text_view.get_by_role("button", name="关闭", exact=True).click()
        expect(upstream).to_be_focused()

        manual = "镜头缓慢推近。\n保持主体居中。"
        prompt_input = generation.get_by_role("textbox", name="提示词", exact=True)
        expect(prompt_input).to_have_attribute("rows", "2")
        expect(prompt_input).to_have_attribute("placeholder", prompt)
        expect(generation.get_by_text("提示词", exact=True)).to_have_count(0)
        mention_box = generation.get_by_role(
            "button", name="选择参考素材", exact=True
        ).bounding_box()
        expand_box = generation.get_by_role("button", name="展开编辑", exact=True).bounding_box()
        input_box = prompt_input.bounding_box()
        strip_box = strip.bounding_box()
        assert input_box["x"] == pytest.approx(strip_box["x"], abs=1)
        assert strip_box["x"] + strip_box["width"] <= mention_box["x"] < expand_box["x"]
        assert mention_box["y"] == pytest.approx(strip_box["y"], abs=1)
        assert strip_box["y"] + strip_box["height"] <= input_box["y"]
        assert expand_box["y"] == pytest.approx(mention_box["y"], abs=1)
        assert expand_box["y"] + expand_box["height"] <= input_box["y"]
        assert expand_box["x"] + expand_box["width"] == pytest.approx(
            input_box["x"] + input_box["width"], abs=1
        )
        (prompt_input.tap if narrow else prompt_input.click)()
        expect(prompt_input).to_be_focused()
        line_height, padding = prompt_input.evaluate("""input => {
            const style = getComputedStyle(input);
            return [parseFloat(style.lineHeight), parseFloat(style.paddingTop) + parseFloat(style.paddingBottom)];
        }""")
        for value, rows in (
            ("", 2),
            ("一行", 2),
            ("一\n二\n", 3),
            ("一\n二\n三\n四", 4),
            ("一\n二\n三\n四\n五", 5),
            ("移动镜头 " * 100, 5),
            ("删短", 2),
        ):
            prompt_input.fill(value)
            assert prompt_input.bounding_box()["height"] == pytest.approx(
                rows * line_height + padding, abs=2
            )
            if value.startswith("移动"):
                assert prompt_input.evaluate("""input => {
                    input.scrollTop = input.scrollHeight;
                    return input.scrollHeight > input.clientHeight && input.scrollTop > 0;
                }""")
                expect(
                    generation.get_by_role("button", name="生成", exact=True)
                ).to_be_in_viewport()
        # 当前工作流的图片只通过连线输入，@ 菜单没有可插入的引用。
        generation.get_by_role("button", name="选择参考素材", exact=True).click()
        expect(
            page.get_by_role("listbox", name="选择参考素材").get_by_role("option")
        ).to_have_count(0)
        expect(page.get_by_text("当前素材没有可插入的提示词引用", exact=True)).to_be_visible()
        page.keyboard.press("Escape")
        prompt_input.fill("保留 @")
        prompt_input.press("Enter")
        expect(prompt_input).to_have_value("保留 @\n")
        prompt_input.fill(manual)
        expect(prompt_input).to_have_value(manual)
        expect(page.get_by_role("dialog", name="提示词", exact=True)).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
        expect(generation).to_have_css("border-radius", "24px")
        expect(generation.locator(".tv-generation-footer")).to_have_css(
            "border-radius", "0px 0px 23px 23px"
        )
        expect(prompt_input).to_have_css("border-radius", "24px")
        expect(prompt_input).to_have_css("border-width", "0px")
        expect(prompt_input).to_have_css("outline-style", "none")
        expect(prompt_input).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        generation.screenshot(path=tmp_path / "tv-generation-rounded.png", animations="disabled")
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
        page.goto(origin)
        account.click()
        radius.get_by_role("menuitem", name="恢复默认圆角", exact=True).press("Enter")
        page.evaluate("localStorage.setItem('comfyshop.glass', '100')")
        page.goto(editor_url)
        (target.tap if narrow else target.click)()
        expect(prompt_input).to_have_value(manual)
        for panel in (actions, generation):
            expect(panel).to_have_css("backdrop-filter", "blur(48px) saturate(0.45)")
            expect(panel).to_be_in_viewport(ratio=0.99)
        expect(generation).to_have_css("border-radius", "0px")
        expect(prompt_input).to_have_css("border-radius", "0px")
        settings = page.get_by_role("button", name="画布设置", exact=True)
        (settings.tap if narrow else settings.click)()
        page.keyboard.press("Escape")
        expect(page.get_by_role("dialog", name="画布设置")).to_be_hidden()
        expect(settings).to_be_focused()
        expect(page.locator(".react-flow__node.selected")).to_have_count(0)
        expect(generation).to_be_hidden()


def test_tv_node_actions_fit_below_material_when_top_is_occupied(tv_site, web_engine):
    origin, auth, workflow, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        target = node("video", x=1060, y=110, workflow=choice(workflow))
        save_canvas(client, tv, [target]).raise_for_status()
        page.reload()
        card = canvas_node(page, "视频")
        bounds = card.bounding_box()
        card.click()
        actions = page.get_by_role("region", name="节点操作")
        generation = page.get_by_role("region", name="生成面板")
        expect(actions).to_be_in_viewport(ratio=1)
        expect(generation).to_be_in_viewport(ratio=1)
        toolbar = actions.bounding_box()
        assert card.bounding_box() == bounds
        assert toolbar["y"] >= bounds["y"] + bounds["height"]
        assert generation.bounding_box()["y"] >= toolbar["y"] + toolbar["height"]


@pytest.mark.parametrize("width", [1280, 320], ids=["desktop", "mobile"])
def test_tv_reference_cards_locate_each_material(
    tv_site, web_engine, sample_audio, small_mp4, width
):
    origin, auth, _, client = tv_site
    mobile = width == 320
    workflow = reference_workflow(client, with_audio_video=True, image_count=1)
    filename = {"image": "演员.png", "video": "转场.mp4", "audio": "台词.flac"}
    text = "镜头从台面推向窗边，人物继续说话。"
    sources = [
        node("text", name="分镜说明", x=1100, y=80, text=text),
        node(
            "image",
            name="定妆照",
            x=1450,
            y=80,
            assetId=asset(client, image_bytes("tan"), filename["image"]),
        ),
        node(
            "video",
            name="转场镜头",
            x=1800,
            y=80,
            assetId=asset(client, small_mp4, filename["video"]),
        ),
        node(
            "audio",
            name="值班员台词",
            x=2150,
            y=80,
            assetId=asset(client, sample_audio("flac", duration=4), filename["audio"]),
        ),
    ]
    target = node(
        "video", name="生成镜头", x=48 if mobile else 420, y=300, workflow=choice(workflow)
    )
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 820, mobile=mobile)
        page.emulate_media(reduced_motion="reduce")
        tv = client.get(f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}").raise_for_status().json()
        save_canvas(
            client, tv, [target, *sources], [edge(s, target) for s in sources]
        ).raise_for_status()
        page.reload()
        generation = page.get_by_role("region", name="生成面板")
        locator = page.get_by_role("button", name="节点定位", exact=True)
        for source in sources:
            if locator.get_attribute("aria-expanded") != "true":
                locator.click()
            page.get_by_role("region", name="节点定位").get_by_role(
                "button", name="生成镜头", exact=True
            ).click()
            if locator.get_attribute("aria-expanded") == "true":
                locator.click()
            kind = source["kind"]
            match = re.compile(re.escape(filename.get(kind, source["name"])) + "$")
            strip = generation.locator(".tv-generation-references")
            thumb = strip.get_by_role("button", name=match)
            more = strip.get_by_role("button", name=re.compile("^还有"))
            expect(thumb.or_(more).first).to_be_visible()
            if not thumb.is_visible():
                more.click()
                thumb = page.get_by_role("dialog", name="参考内容", exact=True).get_by_role(
                    "button", name=match
                )
            if mobile:
                thumb.tap()
            else:
                thumb.hover()
            card = page.get_by_role("dialog", name=match)
            locate = card.get_by_role("button", name="定位来源", exact=True)
            expect(card.get_by_text(source["name"], exact=True)).to_be_visible()
            expect(card.locator(".tv-reference-heading")).to_have_css("font-size", "12px")
            expect(card.locator(".tv-reference-meta")).to_have_css("font-size", "11px")
            expect(card.get_by_role("button").first).to_have_accessible_name("定位来源")
            expect(locate).to_have_class(re.compile(r"\bui-icon-button\b"))
            expect(card).to_be_in_viewport(ratio=0.99)
            if mobile:
                assert min(locate.bounding_box()["width"], locate.bounding_box()["height"]) >= 44
            if kind == "text":
                expect(card.locator(".tv-reference-excerpt")).to_have_text(text)
                expect(card.locator(".tv-reference-excerpt")).to_have_css("font-size", "12px")
            else:
                expect(card.locator(".tv-reference-filename")).to_have_css("font-size", "11px")
            if kind == "audio":
                expect(card.get_by_text("0:04", exact=True)).to_be_visible()
                expect(card.locator("audio, .audio-preview, .tv-reference-picture")).to_have_count(
                    0
                )
                assert card.bounding_box()["height"] < 125
            if kind in {"image", "video"}:
                expect(card.locator("img")).to_have_attribute("data-loaded", "true")
            if kind == "video":
                photo = thumb.locator("img").bounding_box()
                corner = thumb.locator(".tv-locator-play").bounding_box()
                assert photo["width"] == pytest.approx(42, abs=1)
                assert photo["height"] == pytest.approx(42, abs=1)
                assert photo["x"] < corner["x"] and photo["y"] < corner["y"]
                assert corner["x"] + corner["width"] <= photo["x"] + photo["width"]
                assert corner["y"] + corner["height"] <= photo["y"] + photo["height"]
            (locate.tap if mobile else locate.click)()
            selected = page.locator(f'.react-flow__node.selected[data-id="{source["id"]}"]')
            expect(selected).to_be_in_viewport(ratio=0.95)
            expect(card).to_be_hidden()
            expect(page.get_by_role("dialog", name="参考内容", exact=True)).to_be_hidden()
            expect(page.locator(".tv-preview")).to_have_count(0)


def test_tv_multiple_prompt_fields_expand_and_save_independently(tv_site, web_engine):
    origin, auth, _, client = tv_site
    workflow = published(
        client,
        "tv-two-prompts",
        [
            {"name": "prompt", "kind": "string", "label": "画面描述", "default": ""},
            {"name": "user_prompt", "kind": "string", "label": "镜头运动", "default": ""},
        ],
    )
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 320, 860, mobile=True)
        path = f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}"
        tv = client.get(path).raise_for_status().json()
        target = node("video", x=48, y=280, workflow=choice(workflow))
        save_canvas(client, tv, [target]).raise_for_status()
        page.reload()
        canvas_node(page, "视频").tap()
        panel = page.get_by_role("region", name="生成面板")
        expect(panel.get_by_role("list", name="参考内容")).to_have_count(0)
        for label, value in (("画面描述", "海岸"), ("镜头运动", "推近")):
            field = panel.locator(".prompt-editor").filter(
                has=page.get_by_role("textbox", name=label, exact=True)
            )
            expect(field.get_by_text(label, exact=True)).to_be_visible()
            field.get_by_role("button", name="展开编辑", exact=True).tap()
            dialog = page.get_by_role("dialog", name=label, exact=True)
            dialog.get_by_role("textbox", name=label, exact=True).fill(value)
            dialog.get_by_role("button", name="应用", exact=True).tap()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        values = (
            client.get(path).raise_for_status().json()["graph"]["nodes"][0]["workflow"]["values"]
        )
        assert values == {"prompt": "海岸", "user_prompt": "推近"}


def test_tv_qwen_reference_is_insertable_with_one_connected_image(tv_site, web_engine):
    origin, auth, _, client = tv_site
    workflow, catalog = qwen_reference_workflow(client)
    machine = (
        client.post("/api/v1/machines", json={"name": "Qwen 工作机"}).raise_for_status().json()
    )
    with Client(
        base_url=origin, headers={"Authorization": "Bearer " + machine["apiKey"]}
    ) as worker:
        report_inventory(worker, catalog)
    prompt_id = field_id("3", "prompt")
    portrait = node("image", x=1480, y=80, assetId=asset(client, image_bytes("blue"), "人像.png"))
    target = node(
        "image",
        name="玻璃上的雨",
        x=400,
        y=240,
        workflow=choice(
            workflow, machineId=machine["machine"]["id"], values={prompt_id: "保留人物"}
        ),
    )
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1280, 900)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        canvas = client.get(path).raise_for_status().json()
        save_canvas(client, canvas, [target, portrait], [edge(portrait, target)]).raise_for_status()
        page.reload()
        page.locator(f'.react-flow__node[data-id="{target["id"]}"]').click()
        panel = page.get_by_role("region", name="生成面板")
        panel.get_by_role("button", name="选择参考素材").click()
        options = page.get_by_role("listbox", name="选择参考素材").get_by_role("option")
        expect(options).to_have_count(1)
        expect(options).to_contain_text("人像.png")
        options.click()
        expect(panel.locator("mark")).to_have_text(displayed_prompt("@参考图 1"))
        expect(page.get_by_role("listbox")).to_be_hidden()
        with page.expect_response(
            lambda r: r.request.method == "POST" and r.url.endswith("/generate")
        ) as generated:
            panel.get_by_role("button", name="生成", exact=True).click()
        assert generated.value.ok, generated.value.text()
        values = generated.value.json()["inputValues"]
        assert "<image1>" in values[prompt_id]
        assert values[field_id("1", "image")]["assetId"] == portrait["assetId"]


@pytest.mark.parametrize("width", [1280, 375, 320])
def test_tv_reference_strip_drag_updates_parameters_and_generation(tv_site, web_engine, width):
    origin, auth, _, client = tv_site
    mobile = width < 700
    names = ["人像.png", "汽车.png"] if mobile else ["人像.png", "环境.png", "汽车.png"]
    workflow = reference_workflow(client, image_count=len(names))
    photos = [
        node("image", x=2000 - i * 300, y=80, assetId=asset(client, image_bytes(color), name))
        for i, (name, color) in enumerate(zip(names, ("red", "blue", "green"), strict=False))
    ]
    words = node("text", x=1800, y=400, name="镜头说明", text="保留自然光。")
    target = node(
        "video",
        x=48 if mobile else 420,
        y=295,
        workflow=choice(workflow, values={"prompt": "缓慢推近。"}),
    )
    sources = photos if mobile else [words, *photos]
    links = [edge(source, target) for source in sources]
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 900, mobile=mobile)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        tv = client.get(path).raise_for_status().json()
        saved = save_canvas(client, tv, [target, *sources], links).raise_for_status().json()
        page.reload()
        select = canvas_node(page, "视频")
        (select.tap if mobile else select.click)()
        panel = page.get_by_role("region", name="生成面板")
        strip = panel.get_by_role("list", name="参考内容")
        first = strip.get_by_role("button", name=f"参考图 1 · {names[0]}")
        last = strip.get_by_role("button", name=f"参考图 {len(photos)} · {names[-1]}")
        expect(last).to_be_visible()
        actions = panel.locator(".tv-prompt-heading .prompt-editor-actions").bounding_box()
        thumbnail = last.bounding_box()
        if width == 320:
            assert actions["y"] >= thumbnail["y"] + thumbnail["height"]
        else:
            assert actions["y"] == pytest.approx(thumbnail["y"], abs=1)
        (last.tap if mobile else last.click)()
        card = page.get_by_role("dialog", name=f"参考图 {len(photos)} · {names[-1]}")
        expect(card.get_by_role("button", name="定位来源")).to_be_visible()
        page.keyboard.press("Escape")
        expect(card).to_be_hidden()

        if not mobile:
            page.mouse.move(*center(last))
            page.mouse.down()
            page.mouse.move(*center(strip.get_by_role("button", name="提示词 · 镜头说明")), steps=8)
            expect(strip.locator("[data-insert]")).to_have_count(0)
            page.mouse.up()
            expect(page.locator("[data-dnd-dragging]")).to_have_count(0)
            expect(first).to_be_visible()
        with page.expect_response(lambda r: r.request.method == "PUT" and r.url.endswith(path)):
            if mobile and web_engine.name == "chromium":
                touch_drag(page, center(last), center(first))
            else:
                first_x, first_y = center(first)
                last_x, _ = center(last)
                page.mouse.move(*center(last))
                page.mouse.down()
                page.mouse.move(first_x, first_y, steps=12)
                expect(strip.locator('[data-insert="before"] button')).to_have_attribute(
                    "aria-label", f"参考图 1 · {names[0]}"
                )
                lifted = page.locator("[data-dnd-dragging] .tv-reference-trigger")
                expect(lifted).to_have_attribute("aria-label", f"参考图 {len(names)} · {names[-1]}")
                assert center(lifted)[0] == pytest.approx(first_x, abs=3)
                # 跟手的缩略图保持清晰，原位保留淡化的副本，松手前其他素材留在原位。
                clone = strip.locator('[data-dnd-placeholder="clone"]')
                expect(clone).to_be_visible()
                assert 0 < float(clone.evaluate("el => getComputedStyle(el).opacity")) < 1
                assert center(clone)[0] == pytest.approx(last_x, abs=1)
                assert center(first)[0] == pytest.approx(first_x, abs=1)
                assert client.get(path).json()["revision"] == saved["revision"]
                page.mouse.up()
        rotated = [names[-1], *names[:-1]]
        expect(strip.locator("[data-insert]")).to_have_count(0)
        expect(page.locator(".tv-reference-card[data-pinned], .tv-preview")).to_have_count(0)
        assert client.get(path).json()["graph"]["edges"] == links
        page.reload()
        (select.tap if mobile else select.click)()
        for i, name in enumerate(rotated, 1):
            expect(strip.get_by_role("button", name=f"参考图 {i} · {name}")).to_be_visible()
        panel.get_by_role("button", name="本次参数").click()
        parameters = page.get_by_role("dialog", name="本次参数")
        expect(parameters.locator(".tv-linked-media > span:last-child")).to_have_text(rotated)
        parameters.get_by_role("button", name="关闭").click()
        with page.expect_response(
            lambda r: r.request.method == "POST" and r.url.endswith("/generate")
        ) as generated:
            panel.get_by_role("button", name="生成", exact=True).click()
        assert generated.value.ok
        values = generated.value.json()["inputValues"]
        assert [values[f"image_{i}"]["assetId"] for i in range(1, len(photos) + 1)] == [
            photo["assetId"] for photo in [photos[-1], *photos[:-1]]
        ]


@pytest.mark.parametrize("width", [1280, 320])
def test_tv_reference_strip_browses_overflow_in_binding_order(tv_site, web_engine, width):
    origin, auth, _, client = tv_site
    count = 12
    workflow = reference_workflow(client, image_count=count)
    sources = [
        node(
            "image",
            x=960 + i * 280,
            y=200,
            assetId=asset(
                client, image_bytes((i * 15, 120, 80), size=(180, 320)), f"镜头{i + 1}.png"
            ),
        )
        for i in range(count)
    ]
    mobile = width < 700
    words = node("text", x=960, y=40, name="镜头说明", text="保持剪辑节奏")
    target = node("video", x=48 if mobile else 410, y=270)
    edges = [edge(source, target) for source in sources]
    target["workflow"] = choice(
        workflow, bindings={f"image_{i + 1}": link["id"] for i, link in enumerate(reversed(edges))}
    )
    names = ["提示词 · 镜头说明", *[f"参考图 {i + 1} · 镜头{count - i}.png" for i in range(count)]]
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 860, mobile=mobile)
        tv = client.get(f"/api/v1/tvs/{page.url.rsplit('/', 1)[-1]}").raise_for_status().json()
        save_canvas(
            client, tv, [*sources, words, target], [*edges, edge(words, target)]
        ).raise_for_status()
        page.reload()
        target_card = canvas_node(page, "视频")
        (target_card.tap if mobile else target_card.click)()
        strip = page.get_by_role("region", name="生成面板").locator(".tv-generation-references")
        more = strip.get_by_role("button", name=re.compile("^还有"))
        expect(more).to_be_visible()
        thumbs = strip.get_by_role("list").get_by_role("button")
        visible = thumbs.count()
        assert 0 < visible < len(names)
        expect(more).to_have_text(f"还有 {len(names) - visible} 项")
        assert strip.evaluate("row => row.scrollWidth === row.clientWidth")
        assert thumbs.evaluate_all("buttons => buttons.map(b => b.ariaLabel)") == names[:visible]
        expect(strip.get_by_role("list")).to_have_css("column-gap", "8px")
        (more.tap if mobile else more.click)()
        full = page.get_by_role("dialog", name="参考内容", exact=True)
        all_thumbs = full.get_by_role("list").get_by_role("button")
        expect(all_thumbs).to_have_count(len(names))
        assert all_thumbs.evaluate_all("buttons => buttons.map(b => b.ariaLabel)") == names
        last = all_thumbs.last
        preview = page.get_by_role("dialog", name=names[-1], exact=True)
        if mobile:
            last.tap()
        else:
            # macOS WebKit 默认用 Option-Tab 遍历按钮。
            tab_key = (
                "Alt+Tab" if sys.platform == "darwin" and web_engine.name == "webkit" else "Tab"
            )
            all_thumbs.nth(len(names) - 2).focus()
            page.keyboard.press(tab_key)
            expect(last).to_be_focused()
            expect(preview.get_by_text("镜头1.png", exact=True)).to_be_visible()
            last.press("Enter")
            page.keyboard.press(tab_key)
            expect(preview.get_by_role("button", name="定位来源")).to_be_focused()
        edit = preview.get_by_role("button", name="图片编辑", exact=True)
        expect(edit).to_be_visible()
        photo = preview.locator("img").bounding_box()
        assert photo["width"] / photo["height"] == pytest.approx(9 / 16, abs=0.02)
        assert photo["height"] > 170
        expect(preview).to_be_in_viewport(ratio=0.99)
        (edit.tap if mobile else edit.click)()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        expect(editor.get_by_role("button", name="裁剪", exact=True)).to_be_visible()
        expect(page.locator(".tv-reference-card")).to_have_count(0)
        page.keyboard.press("Escape")
        expect(editor).to_have_count(0)
        expect(preview).to_be_hidden()
        expect(last).to_be_focused()
        last.press("Enter")
        preview.get_by_role("button", name="查看原图").click()
        original = page.get_by_role("dialog", name="镜头1.png", exact=True)
        expect(original).to_be_visible()
        original.get_by_role("button", name="关闭", exact=True).click()
        expect(last).to_be_focused()
        page.keyboard.press("Escape")
        expect(full).to_be_hidden()
        expect(more).to_be_focused()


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
        assert title_field.evaluate(
            "e => e.selectionStart === e.value.length && e.selectionEnd === e.value.length"
        )
        title_field.press("Shift+ArrowLeft")
        assert title_field.evaluate("e => e.selectionEnd - e.selectionStart") == 1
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
            expect(choices.get_by_role("button")).to_have_count(6)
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
        expect(text).to_contain_text("桌面粘贴的文本")
        page.get_by_role("button", name="从资产库选择").click()
        page.get_by_role("button", name=re.compile(r"原始素材\.png")).click()
        expect(image.locator("img")).to_be_visible()
        page.get_by_role("region", name="节点操作").get_by_role(
            "button", name="预览", exact=True
        ).click()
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

        # 临时框选时，浏览器不能同时选中画布文字。
        page.keyboard.down("Space")
        expect(page.locator(".react-flow__pane.selection")).to_have_css("user-select", "none")
        drag(page, (660, top + 285), (40, top - 45))
        page.keyboard.up("Space")
        expect(page.locator(".react-flow__node.selected")).to_have_count(2)
        assert page.evaluate("window.getSelection().isCollapsed")
        page.mouse.click(40, top - 45)
        expect(page.locator(".react-flow__node.selected")).to_have_count(0)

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
        expect(group_title).to_have_css("box-shadow", "none")
        expect(group_title).to_have_css("background-color", "rgba(0, 0, 0, 0)")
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
        expect(member_count).to_be_visible()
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
        generation.get_by_role("list", name="参考内容").get_by_role("button").click()
        preview = page.get_by_role("dialog").filter(has=page.locator(".tv-reference-excerpt"))
        expect(preview.locator(".tv-reference-excerpt")).to_have_text("桌面粘贴的文本")
        page.keyboard.press("Escape")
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
        page.get_by_role("link", name="返回 TV", exact=True).click()
        page.get_by_role("link", name="桌面画布", exact=True).click()
        expect(page.locator(".react-flow__edge")).to_have_count(1)
        expect(page.locator(".tv-group")).to_have_count(1)
        page.mouse.move(1230, 700)
        expect(label).to_contain_text("镜头参考")
        expect(member_count).to_have_css("opacity", "1")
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
        expect(node_picker.get_by_role("button")).to_have_count(6)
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
        expect(page.locator(".react-flow__background-pattern.lines")).to_have_count(2)
        expect(page.locator(".tv-grid-minor pattern")).to_have_attribute("width", "48")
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
        for label in params.locator(".run-parameter-filters label").all():
            box = label.bounding_box()
            assert box["height"] >= 44
            checkbox = label.get_by_role("checkbox")
            label.tap(position={"x": box["width"] / 2, "y": 2})
            expect(checkbox).to_be_checked()
            label.tap(position={"x": box["width"] / 2, "y": box["height"] - 2})
            expect(checkbox).not_to_be_checked()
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


def test_tv_node_menu_keeps_its_anchor_while_closing(tv_site, web_engine):
    origin, auth, _, _ = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1280, 800)
        page.emulate_media(reduced_motion="no-preference")
        page.add_style_tag(
            content=".tv-node-menu[data-state='closed'] { animation-duration: 30s; }"
        )
        add = page.get_by_role("button", name="添加节点", exact=True)
        add.click()
        picker = page.locator(".tv-node-menu")
        expect(picker).to_have_attribute("data-state", "open")
        picker.evaluate("menu => Promise.all(menu.getAnimations().map(item => item.finished))")
        anchor = page.locator(".tv-add-anchor")
        location = anchor.bounding_box()
        assert location
        page.keyboard.press("Escape")
        expect(picker).to_have_attribute("data-state", "closed")
        assert anchor.bounding_box() == pytest.approx(location, abs=1)
        picker.evaluate("menu => menu.getAnimations().forEach(item => item.finish())")
        expect(picker).to_have_count(0)
        expect(add).to_be_focused()


@pytest.mark.parametrize(("width", "height"), [(1440, 900), (320, 640)], ids=["desktop", "mobile"])
def test_tv_canvas_views_save_jump_rename_and_undo(tv_site, web_engine, width, height):
    origin, auth, _, client = tv_site
    mobile = width == 320
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        nav = page.get_by_role("navigation", name="画布导航")
        trigger = nav.get_by_role("button", name="画布视角", exact=True)
        menu = page.get_by_role("dialog", name="画布视角", exact=True)
        save = menu.get_by_role("button", name="保存当前视角", exact=True)
        first = menu.get_by_role("button", name="视角 1", exact=True)
        more = menu.get_by_role("button", name="「视角 1」的操作", exact=True)
        rename = page.get_by_role("menuitem", name="重命名视角", exact=True)
        long_name = "第一场镜头素材" * 9

        def choose(control):
            if mobile:
                control.tap()
            else:
                control.click()

        def expect_view_row(view, actions, *, truncated):
            title = view.locator(".tv-canvas-view-name")
            check = view.locator(".tv-canvas-view-check")
            expect(check).to_be_visible()
            assert title.evaluate("name => name.scrollWidth > name.clientWidth") == truncated
            expect(title).to_have_css("text-overflow", "ellipsis")
            row, name_box, more_box, check_box = (
                locator.bounding_box() for locator in (view, title, actions, check)
            )
            assert row and name_box and more_box and check_box
            assert more_box["x"] - name_box["x"] - name_box["width"] == pytest.approx(4, abs=1)
            assert more_box["x"] + more_box["width"] <= check_box["x"]
            assert row["x"] + row["width"] - check_box["x"] - check_box["width"] == pytest.approx(
                16, abs=2
            )
            if mobile:
                assert (
                    actions.evaluate("button => Math.min(button.offsetWidth, button.offsetHeight)")
                    >= 44
                )

        choose(trigger)
        expect(menu).to_be_in_viewport(ratio=1)
        with page.expect_response(
            lambda response: (
                response.request.method == "PUT" and urlsplit(response.url).path == path
            )
        ) as saved:
            choose(save)
        views = saved.value.json()["graph"]["savedViews"]
        assert len(views) == 1
        assert views[0] == {
            "id": views[0]["id"],
            "name": "视角 1",
            "x": width / 2,
            "y": height / 2,
            "zoom": 1,
        }
        expect(first).to_have_attribute("aria-current", "true")
        expect_view_row(first, more, truncated=False)
        page.keyboard.press("Escape")
        expect(menu).to_be_hidden()
        expect(trigger).to_be_focused()

        slider = nav.get_by_role("slider", name="缩放滑杆")
        slider.press("Home")
        expect(slider).to_have_attribute("aria-valuenow", "10")
        choose(trigger)
        expect(first).not_to_have_attribute("aria-current", "true")
        choose(save)
        second = menu.get_by_role("button", name="视角 2", exact=True)
        expect(second).to_have_attribute("aria-current", "true")
        choose(more)
        expect(rename).to_be_visible()
        expect(second).to_have_attribute("aria-current", "true")
        page.keyboard.press("Escape")
        expect(rename).to_be_hidden()
        expect(menu).to_be_visible()
        choose(first)
        expect(menu).to_be_hidden()
        expect(page.locator(".react-flow__viewport")).to_have_css(
            "transform", "matrix(1, 0, 0, 1, 0, 0)"
        )

        choose(trigger)
        choose(more)
        choose(rename)
        name = menu.get_by_role("textbox", name="名称", exact=True)
        expect(name).to_be_focused()
        assert name.evaluate(
            "e => e.selectionStart === e.value.length && e.selectionEnd === e.value.length"
        )
        name.fill("临时名称")
        name.press("Escape")
        expect(more).to_be_focused()
        choose(more)
        choose(rename)
        name.fill(f"  {long_name}  ")
        choose(menu.get_by_role("button", name="保存名称", exact=True))
        final_name = menu.get_by_role("button", name=long_name, exact=True)
        final_actions = menu.get_by_role("button", name=f"「{long_name}」的操作", exact=True)
        expect(final_name).to_have_attribute("aria-current", "true")
        expect(final_name).to_have_attribute("title", long_name)
        expect_view_row(final_name, final_actions, truncated=True)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")

        page.evaluate("localStorage.setItem('comfyshop.glass', '100')")
        page.reload()
        if not mobile:
            page.set_viewport_size({"width": 1000, "height": 700})
        choose(trigger)
        expect(final_name).to_be_visible()
        if not mobile:
            choose(final_name)
            expect(page.locator(".react-flow__viewport")).to_have_css(
                "transform", "matrix(1, 0, 0, 1, -220, -100)"
            )
            choose(trigger)
        choose(final_actions)
        choose(page.get_by_role("menuitem", name="删除视角", exact=True))
        expect(menu).to_be_hidden()
        notice = page.locator(".ui-toast")
        expect(notice).to_contain_text(f"已删除视角「{long_name}」")
        expect(notice).to_have_css("backdrop-filter", "blur(48px) saturate(0.45)")
        choose(notice.get_by_role("button", name="撤销", exact=True))
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        persisted = client.get(path).raise_for_status().json()["graph"]["savedViews"]
        assert [view["name"] for view in persisted] == ["视角 2", long_name]

        if mobile:
            choose(trigger)
            for _ in range(6):
                choose(save)
            view_list = menu.get_by_role("list", name="画布视角", exact=True)
            assert view_list.evaluate(
                "list => { list.scrollTop = list.scrollHeight; return list.scrollTop > 0; }"
            )
            expect(menu).to_be_in_viewport(ratio=1)
            expect(save).to_be_in_viewport(ratio=1)
            assert page.evaluate("document.documentElement.scrollWidth === innerWidth")


def enable_tv_grid_snap(page):
    settings = page.get_by_role("button", name="画布设置", exact=True)
    settings.click()
    switch = page.get_by_role("switch", name="网格吸附", exact=True)
    expect(switch).not_to_be_checked()
    switch.click()
    expect(switch).to_be_checked()
    settings.click()
    expect(page.locator(".tv-save-status")).to_have_text("已保存")


def expect_canvas_settings_above_navigation(page):
    page.wait_for_function(
        """() => {
        const menu = document.querySelector('.tv-canvas-settings[data-state="open"]');
        const toolbar = document.querySelector('.tv-navigation-controls');
        if (!menu || !toolbar) return false;
        const bounds = menu.getBoundingClientRect();
        const anchor = toolbar.getBoundingClientRect();
        const gap = anchor.top - bounds.bottom;
        return menu.dataset.side === 'top' && gap > 4 && gap < 16
            && Math.abs(anchor.right - bounds.right) < 2;
    }""",
        timeout=2500,
    )


def test_tv_grid_snap_fits_narrow_screen_and_persists(tv_site, web_engine):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 320, 480, mobile=True)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        tv = client.get(path).raise_for_status().json()
        group = node("group", name="触控组", x=76, y=218, width=126, height=96)
        save_canvas(client, tv, [group]).raise_for_status()
        page.reload()
        settings = page.get_by_role("button", name="画布设置", exact=True)
        grid = page.get_by_role("dialog", name="画布设置", exact=True)
        switch = grid.get_by_role("switch", name="网格吸附", exact=True)
        minor = page.locator(".tv-grid-minor pattern")
        expect(minor).to_have_attribute("width", "48")
        settings.tap()
        expect(grid).to_be_in_viewport(ratio=1)
        expect_canvas_settings_above_navigation(page)
        # 模拟可视视口缩短，底栏移动时浮层应跟上。
        viewport = page.locator("html")
        viewport.evaluate("(root) => root.style.setProperty('--ui-viewport-height', '360px')")
        expect_canvas_settings_above_navigation(page)
        viewport.evaluate("(root) => root.style.removeProperty('--ui-viewport-height')")
        expect_canvas_settings_above_navigation(page)
        expect(switch).not_to_be_checked()
        switch.tap()
        expect(switch).to_be_checked()
        expect(minor).to_have_attribute("width", "24")
        expect(minor.locator("circle")).to_have_css("opacity", "1")
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        page.reload()
        settings.tap()
        expect(switch).to_be_checked()
        settings.tap()
        expect(grid).to_be_hidden()
        page.locator('.tv-group-edge[data-side="left"]').tap()
        handle = page.locator(".tv-resize-corner.bottom.right")
        x, y = center(handle)
        with page.expect_response(
            lambda response: (
                response.request.method == "PUT" and urlsplit(response.url).path == path
            )
        ) as saved:
            (touch_drag if web_engine.name == "chromium" else drag)(page, (x, y), (x + 29, y + 26))
        updated = saved.value.json()["graph"]["nodes"][0]
        assert (updated["x"] + updated["width"], updated["y"] + updated["height"]) == (240, 336)
        slider = page.get_by_role("slider", name="缩放滑杆")
        slider.press("Home")
        expect(minor.locator("circle")).to_have_css("opacity", "0")
        expect(page.locator(".tv-grid-major pattern")).to_have_attribute("width", "24")


def test_tv_grid_snap_moves_selection_and_preserves_group_members(tv_site, web_engine):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        tv = client.get(path).raise_for_status().json()
        first = node("text", name="开场说明", x=109.5, y=276.25, width=116, height=96)
        second = node("text", name="场景台词", x=297.75, y=316.5, width=116, height=96)
        group = node("group", name="第一组", x=728, y=240, width=366, height=240)
        member = node("text", name="组内节点", parentId=group["id"], x=37.5, y=58.25)
        tv = save_canvas(client, tv, [first, second, group, member]).raise_for_status().json()
        page.reload()
        enable_tv_grid_snap(page)

        def positions():
            return {
                item["id"]: (item["x"], item["y"])
                for item in client.get(path).raise_for_status().json()["graph"]["nodes"]
            }

        lead = canvas_node(page, first["name"])
        companion = canvas_node(page, second["name"])
        lead.locator(".tv-material-body").click()
        companion.locator(".tv-material-body").click(modifiers=["Shift"])
        expect(page.locator(".react-flow__node.selected")).to_have_count(2)
        start_x, start_y = center(lead.locator(".tv-material-body"))
        writes = []
        page.on("request", lambda req: writes.append(req) if req.method == "PUT" else None)
        page.mouse.move(start_x, start_y)
        page.mouse.down()
        page.mouse.move(start_x + 29, start_y + 39, steps=12)
        snapped = "matrix(1, 0, 0, 1, 144, 312)"
        expect(lead).to_have_css("transform", snapped)
        page.keyboard.down("Alt")
        expect(lead).not_to_have_css("transform", snapped)
        page.keyboard.up("Alt")
        expect(lead).to_have_css("transform", snapped)
        assert not writes
        page.mouse.up()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert len(writes) == 1
        moved = positions()
        assert moved[first["id"]] == (144, 312)
        assert moved[second["id"]] == (332.25, 352.25)
        page.get_by_role("button", name="撤销", exact=True).click()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert positions() == {item["id"]: (item["x"], item["y"]) for item in tv["graph"]["nodes"]}

        page.keyboard.press("Escape")
        title = page.get_by_role("button", name=re.compile("^第一组"))
        start_x, start_y = center(title)
        drag(page, (start_x, start_y), (start_x + 35, start_y + 31))
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        moved = positions()
        assert moved[group["id"]] == (768, 264)
        assert moved[member["id"]] == (member["x"], member["y"])

        member_card = canvas_node(page, member["name"])
        before = member_card.bounding_box()
        frame = page.locator(f'.react-flow__node[data-id="{group["id"]}"]')
        handle = frame.locator(".tv-resize-corner.top.left")
        start_x, start_y = center(handle)
        drag(page, (start_x, start_y), (start_x - 31, start_y - 47))
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert positions()[group["id"]] == (744, 216)
        assert member_card.bounding_box() == pytest.approx(before, abs=0.1)


@pytest.mark.parametrize(
    ("kind", "label", "ratio", "delta", "edge", "destination"),
    [
        ("image", "图片", 16 / 9, (30, 91), "bottom", 528),
        ("video", "视频", 4 / 3, (92, 15), "right", 816),
    ],
)
def test_tv_grid_snap_resizes_media_on_dominant_axis(
    tv_site, web_engine, request, kind, label, ratio, delta, edge, destination
):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        tv = client.get(path).raise_for_status().json()
        source = (
            asset(client, image_bytes("orange", size=(160, 90)), "吸附.png")
            if kind == "image"
            else asset(client, request.getfixturevalue("small_mp4"), "吸附.mp4")
        )
        media = node(kind, x=457.5, y=299.25, assetId=source)
        save_canvas(client, tv, [media]).raise_for_status()
        page.reload()
        enable_tv_grid_snap(page)
        card = canvas_node(page, label)
        card.locator(".tv-material-body").click()
        start_x, start_y = center(card.locator(".tv-resize-corner.bottom.right"))
        page.mouse.move(start_x, start_y)
        page.mouse.down()
        page.mouse.move(start_x + delta[0], start_y + delta[1], steps=12)
        page.wait_for_function(
            """([edge, value]) => Math.abs(document.querySelector('.react-flow__node').getBoundingClientRect()[edge] - value) < 0.1""",
            arg=[edge, destination],
        )
        page.keyboard.down("Alt")
        page.wait_for_function(
            """([edge, value]) => Math.abs(document.querySelector('.react-flow__node').getBoundingClientRect()[edge] - value) > 1""",
            arg=[edge, destination],
        )
        page.keyboard.up("Alt")
        page.mouse.up()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        resized = client.get(path).raise_for_status().json()["graph"]["nodes"][0]
        assert (resized["x"], resized["y"]) == (media["x"], media["y"])
        axis, dimension = ("y", "height") if edge == "bottom" else ("x", "width")
        assert resized[axis] + resized[dimension] == destination
        assert resized["width"] / resized["height"] == pytest.approx(ratio)
        page.reload()
        expect(card).to_be_visible()
        size = card.bounding_box()
        assert size[axis] + size[dimension] == pytest.approx(destination, abs=0.1)


def test_tv_grid_snap_places_new_pasted_and_dropped_nodes(tv_site, web_engine):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1440, 900)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        enable_tv_grid_snap(page)
        picker = page.get_by_role("dialog", name="选择节点", exact=True)

        def add_at(x, y):
            page.mouse.dblclick(x, y)
            picker.get_by_role("button", name="文本", exact=True).click()

        def nodes():
            return client.get(path).raise_for_status().json()["graph"]["nodes"]

        add_at(383, 273)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        first = nodes()[0]
        assert (first["x"], first["y"]) == (384, 264)
        page.keyboard.down("Alt")
        page.mouse.dblclick(673, 317)
        page.keyboard.up("Alt")
        picker.get_by_role("button", name="文本", exact=True).click()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        second = nodes()[1]
        assert (second["x"], second["y"]) == (673, 317)

        modifier = "Meta" if page.evaluate("/Mac/.test(navigator.platform)") else "Control"
        page.keyboard.press(f"{modifier}+a")
        page.keyboard.press(f"{modifier}+c")
        page.mouse.move(865, 610)
        page.keyboard.press(f"{modifier}+v")
        expect(page.locator(".react-flow__node")).to_have_count(4)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        copied, companion = nodes()[2:]
        assert copied["x"] % 24 == copied["y"] % 24 == 0
        assert (companion["x"] - copied["x"], companion["y"] - copied["y"]) == (289, 53)
        page.get_by_role("button", name="撤销", exact=True).click()
        expect(page.locator(".react-flow__node")).to_have_count(2)

        page.locator(".tv-scene").evaluate("""scene => {
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(new File(['从文件拖入'], '画布.txt', {type: 'text/plain'}));
            scene.dispatchEvent(new DragEvent('drop', {bubbles: true, cancelable: true,
                dataTransfer, clientX: 878, clientY: 505}));
        }""")
        expect(page.get_by_text("从文件拖入", exact=True)).to_be_visible()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        dropped = nodes()[-1]
        assert (dropped["x"], dropped["y"], dropped["text"]) == (888, 504, "从文件拖入")


def test_tv_canvas_navigation_grid_and_zoom(tv_site, web_engine):
    origin, auth, _, _ = tv_site
    browser = web_engine.launch()
    try:
        page = tv_page(browser, origin, auth, 1440, 900)
        nav = page.get_by_role("navigation", name="画布导航")
        background = page.locator(".tv-grid-minor")
        frosted = re.compile(r"blur\([^)]+\) saturate\([^)]+\)")
        for selector in (
            ".tv-editor-identity",
            ".tv-panel-tools",
            ".tv-editor-tools",
            ".tv-view-controls",
            ".tv-navigation-controls",
        ):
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
        nav.get_by_role("button", name=re.compile(r"^缩放 \d+%$")).click()
        options = page.get_by_role("dialog", name="缩放选项")
        options.get_by_role("button", name="重置视图").click()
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
        viewport = page.locator(".react-flow__viewport")
        fitted = viewport.evaluate("el => getComputedStyle(el).transform")
        scene_element = page.locator(".tv-scene")
        scene_element.press("Control+-")
        expect(viewport).not_to_have_css("transform", fitted)
        scene_element.press("Meta+0")
        expect(viewport).to_have_css("transform", fitted)
        slider.press("Home")
        nav.get_by_role("button", name="缩放 10%", exact=True).click()
        options.get_by_role("button", name="适合画布", exact=True).click()
        expect(viewport).to_have_css("transform", fitted)

        settings = nav.get_by_role("button", name="画布设置")
        settings.click()
        grid = page.get_by_role("dialog", name="画布设置")
        expect_canvas_settings_above_navigation(page)
        expect(grid.get_by_role("radio", name="点", exact=True)).to_be_checked()
        grid.get_by_role("radio", name="线", exact=True).click()
        expect(page.locator(".react-flow__background-pattern.lines")).to_have_count(2)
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
        expect(page.locator(".react-flow__background-pattern.dots")).to_have_count(2)
    finally:
        browser.close()


@pytest.mark.parametrize(("width", "height"), [(1440, 900), (320, 640)], ids=["desktop", "mobile"])
def test_tv_canvas_zoom_options(tv_site, web_engine, width, height, tmp_path):
    origin, auth, _, _ = tv_site
    mobile = width == 320
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=mobile)
        platform, primary = ("iPhone", "⌘") if mobile else ("Win32", "Ctrl")
        page.add_init_script(
            f"Object.defineProperty(navigator, 'platform', {{value: '{platform}'}})"
        )
        page.reload()
        page.emulate_media(reduced_motion="reduce")
        nav = page.get_by_role("navigation", name="画布导航")
        slider = nav.get_by_role("slider", name="缩放滑杆")
        trigger = nav.get_by_role("button", name=re.compile(r"^缩放 \d+%$"))
        menu = page.get_by_role("dialog", name="缩放选项")
        field = menu.get_by_role("spinbutton", name="缩放百分比")
        viewport = page.locator(".react-flow__viewport")
        scene = page.locator(".tv-scene")

        def activate(control):
            (control.tap if mobile else control.click)()

        activate(trigger)
        expect(menu).to_be_in_viewport(ratio=1)
        expect(menu.get_by_role("button", name="适合画布", exact=True)).to_be_disabled()
        expect(menu.get_by_role("button", name="聚焦选中", exact=True)).to_be_disabled()
        key_hint = menu.get_by_role("button", name="适合画布", exact=True).locator("kbd")
        expect(key_hint).to_have_text("⌘ 0" if mobile else "Ctrl + 0")
        expect(field).to_have_value("100")
        expect(menu).to_be_focused()
        assert page.evaluate("getSelection().toString()") == ""
        page.screenshot(path=tmp_path / f"tv-zoom-options-{width}.png", animations="disabled")
        if mobile:
            assert field.bounding_box()["height"] >= 44
        else:
            page.keyboard.press("Tab")
            expect(field).to_be_focused()
        field.fill("401")
        field.press("Enter")
        expect(menu).to_be_visible()
        expect(slider).to_have_attribute("aria-valuenow", "100")
        field.fill("137")
        field.press("Control+=")
        expect(slider).to_have_attribute("aria-valuenow", "100")
        activate(menu.get_by_role("button", name="应用缩放"))
        expect(trigger).to_have_text("137%")
        expect(menu).to_be_hidden()

        activate(trigger)
        expect(field).to_have_value("137")
        field.fill("87")
        field.press("Escape")
        expect(trigger).to_have_text("137%")
        if not mobile:
            expect(trigger).to_be_focused()
        for percent in (50, 200, 100):
            activate(trigger)
            activate(menu.get_by_role("button", name=f"缩放至 {percent}%", exact=True))
            expect(slider).to_have_attribute("aria-valuenow", str(percent))
        # 回到 100% 时，原来位于视口中央的坐标仍在中央。
        translation = viewport.evaluate("""el => {
            const { e, f } = new DOMMatrixReadOnly(getComputedStyle(el).transform);
            return [e, f];
        }""")
        assert translation == pytest.approx([0, 0], abs=0.01)
        scene.press("Meta+Shift+Equal")
        expect(trigger).to_have_text("120%")
        activate(trigger)
        activate(menu.get_by_role("button", name="缩小", exact=True))
        expect(trigger).to_have_text("100%")
        for percent, disabled in ((400, "放大"), (10, "缩小")):
            activate(trigger)
            field.fill(str(percent))
            field.press("Enter")
            expect(slider).to_have_attribute("aria-valuenow", str(percent))
            activate(trigger)
            expect(menu.get_by_role("button", name=disabled, exact=True)).to_be_disabled()
            field.press("Escape")
        activate(trigger)
        activate(menu.get_by_role("button", name="重置视图"))
        expect(viewport).to_have_css(
            "transform", f"matrix(1, 0, 0, 1, {width // 2}, {height // 2})"
        )
        scene.press("Shift+Digit2")
        expect(trigger).to_have_text("100%")
        activate(nav.get_by_role("button", name="快捷键", exact=True))
        help_dialog = page.get_by_role("dialog", name="快捷键")
        views = help_dialog.locator("section").filter(
            has=page.get_by_role("heading", name="视图与缩放")
        )
        for label, keys in (
            ("放大", [primary, "+"]),
            ("缩小", [primary, "-"]),
            ("适合画布", [primary, "0"]),
            ("聚焦选中", ["Shift", "2"]),
        ):
            row = views.get_by_text(label, exact=True).locator("..")
            expect(row.locator("kbd")).to_have_text(keys)


@pytest.mark.parametrize(
    ("width", "height", "style", "pattern_class"),
    [(1440, 900, "点", "dots"), (320, 640, "线", "lines")],
    ids=["desktop-dots", "mobile-lines"],
)
def test_tv_grid_stays_readable_at_low_zoom(
    tv_site, web_engine, width, height, style, pattern_class
):
    origin, auth, _, _ = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, height, mobile=width == 320)
        nav = page.get_by_role("navigation", name="画布导航")
        settings = nav.get_by_role("button", name="画布设置")
        settings.click()
        grid = page.get_by_role("dialog", name="画布设置")
        grid.get_by_role("radio", name=style, exact=True).click()
        settings.click()
        major_grid = page.locator(".tv-grid-major")
        minor_grid = page.locator(".tv-grid-minor")
        major_mark = major_grid.locator(f".{pattern_class}")
        minor_mark = minor_grid.locator(f".{pattern_class}")
        mark_size = "r" if pattern_class == "dots" else "stroke-width"
        expect(minor_mark).to_have_css("opacity", "1")
        expect(major_grid.locator("pattern")).to_have_attribute("width", "240")
        expect(major_mark).to_have_attribute(mark_size, "1")
        expect(page.get_by_role("link", name="React Flow attribution")).to_have_count(0)

        slider = nav.get_by_role("slider", name="缩放滑杆")
        slider.press("Home")
        expect(slider).to_have_attribute("aria-valuenow", "10")
        expect(minor_mark).to_have_css("opacity", "0")
        expect(major_mark).to_have_css("opacity", "1")
        expect(major_mark).to_have_attribute(mark_size, "1")
        expect(major_grid.locator("pattern")).to_have_attribute("width", "24")

        for _ in range(4):
            slider.press("PageUp")
        expect(slider).to_have_attribute("aria-valuenow", "50")
        expect(minor_mark).to_have_css("opacity", "0")
        slider.press("PageUp")
        expect(slider).to_have_attribute("aria-valuenow", "60")
        expect(minor_mark).to_have_css("opacity", "0.4")
        slider.press("End")
        expect(slider).to_have_attribute("aria-valuenow", "400")
        expect(minor_mark).to_have_css("opacity", "1")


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
        captions = page.locator(".tv-node-caption")
        expect(captions.locator("svg")).to_have_count(2)
        expect(captions.locator("svg:visible")).to_have_count(0)
        expect(captions.locator("button:visible")).to_have_count(0)
        settings = nav.get_by_role("button", name="画布设置")
        (settings.tap if mobile else settings.click)()
        toggle = page.get_by_role("switch", name="始终显示节点名称和图标")
        expect(toggle).not_to_be_checked()
        for visible_count in (2, 0, 2):
            (toggle.tap if mobile else toggle.click)()
            expect(captions.locator("svg:visible")).to_have_count(visible_count)
            expect(captions.locator("button:visible")).to_have_count(visible_count)
        (settings.tap if mobile else settings.click)()

        def screen_sizes():
            return group.evaluate("""group => {
                const viewport = group.closest('.react-flow__viewport');
                const title = group.querySelector('.tv-group-title');
                const scale = node => new DOMMatrixReadOnly(getComputedStyle(node).transform).a;
                const font = Number.parseFloat(getComputedStyle(title).fontSize);
                const spread = [...getComputedStyle(group).boxShadow.matchAll(/([\\d.]+)px/g)].at(-1);
                const stroke = getComputedStyle(viewport.querySelector('.react-flow__edge-path')).strokeWidth;
                const caption = viewport.querySelector('.tv-node-caption');
                const name = caption.querySelector('button');
                const icon = caption.querySelector('svg').getBoundingClientRect();
                return [
                    font * scale(title) * scale(viewport),
                    Number(spread[1]) * scale(viewport),
                    Number.parseFloat(stroke) * scale(viewport),
                    parseFloat(getComputedStyle(name).fontSize) * scale(caption) * scale(viewport),
                    icon.width, icon.height, name.getBoundingClientRect().left - icon.right,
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
        expect(title).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        normal_color = title.evaluate("element => getComputedStyle(element).color")
        expected_sizes = [12, 1, 1, 12, 16, 16, 4]
        assert screen_sizes() == pytest.approx(expected_sizes, abs=0.1)

        set_zoom("Home", 10)
        expect(label).to_be_in_viewport(ratio=0.99)
        expect(title.get_by_label("2 个节点")).to_have_css("opacity", "1")
        assert screen_sizes() == pytest.approx(expected_sizes, abs=0.1)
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
        expect(label).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        expect(title).to_have_css("box-shadow", "none")
        assert group.evaluate("""element => {
            const style = getComputedStyle(element);
            return style.getPropertyValue('--tv-group-border').trim()
                === style.getPropertyValue('--color-accent-ink').trim();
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
        assert screen_sizes() == pytest.approx(expected_sizes, abs=0.1)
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
                return [getComputedStyle(group).backgroundColor, getComputedStyle(title).color];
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


@pytest.mark.parametrize(
    ("in_panel", "width", "use_default"),
    [(False, 1280, False), (False, 390, False), (True, 1280, False), (False, 1280, True)],
    ids=["card", "mobile", "parameters", "default-workflow"],
)
def test_tv_image_tool_replaces_one_connection_and_respects_input_format(
    tv_site, web_engine, in_panel, width, use_default, tmp_path
):
    from test_inputs import picture

    origin, auth, _, client = tv_site
    workflow = published(
        client,
        "tv-jpeg-reference",
        [
            {"name": "reference", "kind": "image", "label": "参考图"},
        ],
        config={
            "media": {
                "image": {"kind": "image", "fields": ["reference"], "content_types": ["image/jpeg"]}
            }
        },
    )
    if use_default:
        client.put(
            "/api/v1/tvs/default-workflows/video", json={"selection": choice(workflow)}
        ).raise_for_status()
    source_id = asset(client, picture("green", size=(300, 280), format_="JPEG"), "人物.jpeg")
    initial_library = {row["id"] for row in client.get("/api/v1/assets").json()["items"]}
    assert source_id not in initial_library
    with web_engine.launch() as browser:
        page = tv_page(
            browser, origin, auth, width, 900, mobile=width < 700, service_workers="block"
        )
        url = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        tv = client.get(url).raise_for_status().json()
        source = node("image", x=500 if width < 700 else 25, y=200, assetId=source_id)
        target = node(
            "video",
            x=48 if width < 700 else 500,
            y=220,
            workflow=None if use_default else choice(workflow),
        )
        other = node("video", x=850, y=300, workflow=choice(workflow))
        main_edge, other_edge = edge(source, target), edge(source, other)
        saved = (
            save_canvas(client, tv, [source, target, other], [main_edge, other_edge])
            .raise_for_status()
            .json()
        )
        if not in_panel and width < 700:
            # 即使素材还没有缩略图，卡片也应能直接编辑原图。
            saved["assets"][source_id]["media"]["thumbnail"] = None
            page.route(
                f"**{url}",
                lambda route: (
                    route.fulfill(json=saved)
                    if route.request.method == "GET"
                    else route.continue_()
                ),
            )
        page.reload()
        page.locator(f'.react-flow__node[data-id="{target["id"]}"]').click()
        generation = page.get_by_role("region", name="生成面板")
        origin_panel = generation
        name = "参考图 · 人物.jpeg"
        reference = generation.get_by_role("button", name=name, exact=True)
        card = page.get_by_role("dialog", name=name, exact=True)
        if in_panel:
            generation.get_by_role("button", name=re.compile("^本次参数")).click()
            origin_panel = page.get_by_role("dialog", name="本次参数")
            origin_panel.get_by_role("button", name="图片编辑").click()
        else:
            if width >= 700:
                reference.hover()
                reference.click()
            else:
                reference.tap()
            if width < 700:
                expect(card.locator("img")).to_have_count(0)
                page.unroute(f"**{url}")
            card.get_by_role("button", name="图片编辑", exact=True).click()
        dialog = page.get_by_role("dialog", name="图片编辑", exact=True)
        expect(dialog.get_by_role("group", name="画布", exact=True)).to_be_visible()
        if not in_panel:
            expect(page.locator(".tv-reference-card")).to_have_count(0)
            page.keyboard.press("Escape")
            expect(dialog).to_have_count(0)
            expect(reference).to_be_focused()
            expect(page.locator(".tv-reference-card")).to_have_count(0)
            reference.press("Enter")
            card.get_by_role("button", name="图片编辑", exact=True).click()
        tools = dialog.get_by_role("group", name="图片编辑", exact=True)
        expect(tools.get_by_role("button")).to_have_count(8)
        assert not tools.inner_text().strip()
        assert dialog.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        if width >= 1200:
            assert (
                abs(
                    tools.bounding_box()["y"]
                    - dialog.get_by_role("button", name="撤销").bounding_box()["y"]
                )
                < 3
            )
        tools.get_by_role("button", name="AI 编辑").click()
        action = page.get_by_role("menuitem", name="局部重绘")
        expect(action).to_be_visible()
        assert action.evaluate(
            "e=>e.querySelector('span').getBoundingClientRect().left > e.querySelector('svg').getBoundingClientRect().right"
        )
        expect(page.locator(".tv-reference-card")).to_have_count(0)
        page.screenshot(path=tmp_path / "tv-image-edit.png", animations="disabled")
        page.keyboard.press("Escape")
        dialog.get_by_role("button", name="缩放", exact=True).click()
        page.get_by_role("dialog", name="缩放", exact=True).get_by_role(
            "button", name="50%"
        ).click()
        dialog.get_by_role("button", name="应用到输入").click()
        expect(dialog).to_have_count(0)
        assert not client.get("/api/v1/tasks").json()["items"]
        if in_panel:
            expect(origin_panel.locator(".tv-linked-media")).to_contain_text("人物-edited.jpeg")
            assert len(client.get(url).json()["graph"]["nodes"]) == 3
            origin_panel.get_by_role("button", name="应用", exact=True).click()
        with page.expect_response(
            lambda r: (
                r.url.endswith(f"/nodes/{target['id']}/generate") and r.request.method == "POST"
            )
        ) as downstream:
            generation.get_by_role("button", name="生成", exact=True).click()
        assert downstream.value.ok, downstream.value.text()
        saved = client.get(url).json()
        graph = saved["graph"]
        by_edge = {item["id"]: item for item in graph["edges"]}
        by_node = {item["id"]: item for item in graph["nodes"]}
        assert by_node[source["id"]]["assetId"] == source_id
        assert by_edge[other_edge["id"]] == other_edge
        replacement = by_node[by_edge[main_edge["id"]]["source"]]["assetId"]
        assert replacement == downstream.value.json()["inputValues"]["reference"]["assetId"]
        converted = saved["assets"][replacement]
        assert converted["contentType"] == "image/jpeg"
        assert (converted["media"]["width"], converted["media"]["height"]) == (150, 140)
        assert converted["savedAt"] is None
        assert {row["id"] for row in client.get("/api/v1/assets").json()["items"]} == (
            initial_library
        )
