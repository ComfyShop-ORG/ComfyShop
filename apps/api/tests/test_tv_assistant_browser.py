"""从 TV 入口驱动浏览器和本地 API，仅向模型传输层注入受控回复。"""

import base64
import json
import re
import subprocess
from contextlib import contextmanager
from copy import deepcopy
from io import BytesIO

import pytest
from helpers import CATALOG, report_inventory, serve_test_app
from httpx import Client
from official_test_support import (
    AUTH,
    OWNER,
    TOKEN,
    asset,
    complete_official_outputs,
    image_bytes,
    register,
    workflow_body,
)
from PIL import Image
from playwright.sync_api import expect
from pydantic import SecretStr
from test_frame_browser import connect_image_machine
from test_media_edit_browser import upload_edit_source
from test_prompt_library_browser import button
from test_tv import choice, edge, node, published, reference_workflow, save_canvas, start
from test_tv_assistant import answer, canvas, functions
from test_tv_assistant import inference as inference
from test_tv_browser import WEB_DIST, open_tv_gallery
from test_worker import claim_body

from comfyshop_api.services.inputs import field_id
from comfyshop_official_worker.atlas_cloud import ADAPTER


@pytest.fixture(scope="module")
def assistant_dist(tmp_path_factory):
    directory = tmp_path_factory.mktemp("assistant-dist")
    subprocess.run(
        [
            "pnpm",
            "exec",
            "vite",
            "build",
            "--manifest",
            "--outDir",
            str(directory),
        ],
        cwd=WEB_DIST.parent,
        check=True,
    )
    return directory


@pytest.fixture
def studio(assistant_dist, settings, inference, web_engine):
    with assistant_app(assistant_dist, settings, web_engine) as test_app:
        yield test_app


@contextmanager
def assistant_app(assistant_dist, settings, web_engine):
    settings.static_dir = assistant_dist
    settings.official_owner = OWNER
    settings.worker_service_tokens["official"] = SecretStr(TOKEN)
    settings.menu_languages = "zh,zh-tw,en,ja,ko"
    with serve_test_app(settings) as (origin, client), web_engine.launch() as browser:
        register(client, OWNER)
        auth = register(client, "cine")
        path = canvas(client)
        yield client, path, origin, browser, auth


def open_editor(studio, width, nodes=(), edges=(), *, service_workers="allow"):
    client, path, origin, browser, auth = studio
    if nodes:
        save_canvas(client, client.get(path).json(), nodes, edges).raise_for_status()
    page = open_tv_gallery(
        browser,
        origin,
        auth,
        width,
        870,
        mobile=width <= 700 and browser.browser_type.name != "firefox",
        service_workers=service_workers,
    )
    page.goto(origin + "/tv/" + path.split("/")[-1])
    return page


@pytest.mark.parametrize("width", [1280, 320])
def test_role_studio_browse_and_place(studio, width, inference):
    """浏览和引用都不运行工作流；整套图片在同一个组里持久化。"""
    client, path, *_ = studio
    page = open_editor(studio, width)
    page.set_default_timeout(7500)
    writes = []
    page.on(
        "request",
        lambda req: writes.append(req.url) if req.method in {"PUT", "POST"} else None,
    )
    button(page, "全部功能").click()
    button(page, "角色造型室").click()
    dialog = page.get_by_role("dialog", name="角色造型室", exact=True)
    button(dialog, "官方角色").click()
    button(dialog, "林见微").click()
    footer = dialog.locator("footer:visible")
    expect(footer.get_by_role("button")).to_have_text(["整套放入画布", "保存到画布", "用作参考"])
    assert footer.evaluate(
        "(el) => el.scrollWidth <= el.clientWidth && "
        "new Set([...el.querySelectorAll('button')].map(b => b.offsetTop)).size === 1"
    )
    button(dialog, "表情").click()
    button(dialog, "开怀").click()
    expect(dialog.locator("figure img")).to_have_attribute("alt", "开怀")
    button(dialog, "用作参考").click()
    expect(dialog.locator("figure img")).to_have_attribute("alt", "林见微 · 开怀")
    assert not writes
    button(dialog, "官方角色").click()
    button(dialog, "莫斯先生").click()
    with page.expect_response(
        lambda r: r.request.method == "PUT" and r.url.endswith(path), timeout=20000
    ) as save:
        button(dialog, "整套放入画布").click()
    assert save.value.ok
    graph = client.get(path).raise_for_status().json()["graph"]
    (group,) = [n for n in graph["nodes"] if n["kind"] == "group"]
    members = [n for n in graph["nodes"] if n.get("parentId") == group["id"]]
    assert len({n["assetId"] for n in members}) == 19
    assert {"正面", "侧面", "背面", "全套服装", "中性正脸", "强忍"} <= {n["name"] for n in members}
    assert not any(url.endswith("/generate") for url in writes)
    assert not inference[0]


def open_script_tool(page):
    button(page, "全部功能").click()
    button(page, "剧本设定器").click()
    dialog = page.get_by_role("dialog", name="剧本设定器", exact=True)
    expect(dialog).to_be_visible()
    return dialog


@pytest.mark.parametrize("width", [1280, 360])
def test_script_setup(studio, width, inference, tmp_path):
    calls, replies = inference
    page = open_editor(studio, width)
    page.set_default_timeout(4200)
    dialog = open_script_tool(page)
    primary = dialog.get_by_role("group", name="题材", exact=True)
    expect(button(primary, "玄幻修仙")).to_have_attribute("aria-pressed", "true")
    expect(button(dialog, "剧本结构 20 集")).to_be_visible()
    expect(dialog.locator(".tv-script-option[data-auto=true]")).to_have_count(5)
    expect(button(dialog, "确认")).to_be_in_viewport(ratio=1)
    page.screenshot(path=tmp_path / "settings.png", animations="disabled")
    requirements = dialog.get_by_role("textbox", name="补充要求")
    requirements.fill("她下山找失踪的妹妹。第一集结尾出现妹妹的剑。")
    picks = dialog.locator(".tv-script-presets button")
    expect(picks).to_have_count(8)
    values = [
        (
            "玄幻修仙",
            "男频",
            "修士、天才",
            "架空",
            "器物金手指、收集升级、扮猪吃虎",
            "东方玄幻 3D",
            90,
        ),
        (
            "都市现实",
            "女频",
            "打工人、不完美成长型",
            "现代",
            "亲历行业细节、真实成长",
            "都市写实",
            15,
        ),
        ("末世科幻", "男频", "小人物、专业型", "末世", "基建生存、专业碾压", "工业质感", 70),
        (
            "文旅非遗",
            "泛人群",
            "小人物、专业型",
            "架空、古代",
            "文化元素新用、风格混搭、视觉奇观",
            "国风壁画",
            1,
        ),
        (
            "古装言情",
            "女频",
            "王爷、大小姐、腹黑",
            "古代",
            "先婚后爱、马甲大佬、双向救赎",
            "柔光古装言情",
            70,
        ),
        ("惊悚怪谈", "泛人群", "小人物", "现代", "规则禁忌、单元解谜", "暗黑恐怖", 35),
        ("家庭伦理", "女频", "女强、黑莲花", "现代", "重生复仇、真假千金", "都市写实", 70),
        ("玄幻修仙", "女频", "小人物、福宝", "架空", "团宠被爱、收集升级", "唯美国风 3D", 70),
    ]
    for i, (genre, audience, roles, era, hooks, style, count) in enumerate(values):
        picks.nth(i).click()
        expect(button(primary, genre)).to_have_attribute("aria-pressed", "true")
        paired = dialog.locator(".tv-script-wheel[data-side=fusion] [aria-pressed=true]")
        expected = {1: "职场行业", 7: "古装言情"}.get(i)
        if expected:
            expect(paired).to_have_text(expected)
        else:
            expect(paired).to_have_count(0)
        expect(dialog.locator(".tv-script-option span[title]")).to_have_text(
            [audience, roles, era, hooks, style, f"{count} 集"]
        )
    fusion = dialog.get_by_role("group", name="融合题材", exact=True)
    expect(button(fusion, "古装言情")).to_have_attribute("aria-pressed", "true")
    expect(button(fusion, "玄幻修仙")).to_be_disabled()
    page.screenshot(path=tmp_path / "fusion.png", animations="disabled")
    button(dialog, "移除融合题材").click()
    button(dialog, "融合题材").click()
    expect(button(fusion, "都市现实")).to_have_attribute("aria-pressed", "true")
    dialog.get_by_role("switch").click()
    expect(picks).to_have_count(0)
    button(dialog, "目标受众 女频").click()
    panel = page.get_by_role("dialog", name="目标受众", exact=True)
    button(panel, "男频").click()
    expect(button(panel, "银发")).to_be_disabled()
    page.keyboard.press("Escape")
    expect(button(dialog, "目标受众 女频、男频")).to_be_visible()
    button(dialog, "画风 唯美国风 3D").click()
    style_panel = page.get_by_role("dialog", name="画风", exact=True)
    expect(style_panel.locator(".tv-script-style-list button")).to_have_count(22)
    page.screenshot(path=tmp_path / "styles.png", animations="disabled")
    style_panel.get_by_placeholder("搜索画风...").fill("动漫")
    expect(style_panel.locator(".tv-script-style-list button")).to_have_count(2)
    button(style_panel, "自定义").click()
    style_panel.get_by_placeholder("请输入你的想法...").fill("水墨留白")
    page.keyboard.press("Escape")
    expect(button(dialog, "画风 水墨留白")).to_be_visible()
    button(dialog, "剧本结构 70 集").click()
    structure = page.get_by_role("dialog", name="剧本结构", exact=True)
    slider = structure.get_by_role("slider")
    slider.press("End")
    button(structure, "英雄旅程").click()
    page.keyboard.press("Escape")
    expect(button(dialog, "剧本结构 100 集 · 英雄旅程")).to_be_visible()
    expect(requirements).to_have_value("她下山找失踪的妹妹。第一集结尾出现妹妹的剑。")
    assert not calls
    replies.append(answer("## 第一集 · 归途\n\n夜，山门外。她在门前放下了剑。"))
    button(dialog, "确认").click()
    expect(dialog).to_have_count(0)
    assistant = page.locator(".tv-assistant")
    expect(assistant.locator("header h2")).to_be_focused()
    expect(assistant).to_contain_text("她在门前放下了剑", timeout=10000)
    assert len(calls) == 1
    messages = calls[0]["messages"]
    request = messages[-1]["content"]
    assert request.splitlines() == [
        "请按以下设定写出剧本正文，允许编辑时写入画布。",
        "题材 · 玄幻修仙",
        "融合题材 · 都市现实",
        "目标受众 · 女频、男频",
        "角色设定 · 小人物、福宝",
        "时代背景 · 架空",
        "核心看点 · 团宠被爱、收集升级",
        "画风 · 水墨留白",
        "剧本结构 · 100 集 · 英雄旅程",
        "补充要求 · 她下山找失踪的妹妹。第一集结尾出现妹妹的剑。",
    ]
    expect(assistant.locator("[data-role=user]")).to_have_text(request)
    scene = json.loads(messages[-2]["content"].removeprefix("画布数据\n"))
    skill = (
        WEB_DIST.parents[2]
        / "integrations/skills/comfyshop/skills/comfyshop-screenwriting/SKILL.md"
    )
    assert scene["skill"] == skill.read_text()
    assert assistant.evaluate("e => e.scrollWidth <= e.clientWidth")
    page.screenshot(path=tmp_path / "script-chat.png", animations="disabled")
    client, path, *_ = studio
    assert not client.get(path).json()["graph"]["nodes"]


def test_script_setup_media_preferences(studio):
    _, path, origin, browser, auth = studio
    page = open_tv_gallery(browser, origin, auth, 600, 620)
    page.emulate_media(reduced_motion="reduce")
    page.goto(origin)
    button(page, "账户 cine").click()
    control = page.get_by_role("group", name="圆角（实验性）")
    for _ in range(14):
        control.get_by_role("menuitem", name="增大圆角").press("Enter")
    page.get_by_role("slider", name="玻璃强度（实验性）").press("End")
    page.goto(origin + "/tv/" + path.split("/")[-1])
    dialog = open_script_tool(page)
    for selector in [
        ".tv-script-rank",
        ".tv-script-wheel .tv-script-art",
        ".tv-script-picture .tv-script-art",
    ]:
        expect(dialog.locator(selector).first).to_have_css("border-top-left-radius", "14px")
    expect(dialog.locator(".tv-script-rank").first).not_to_have_css("backdrop-filter", "none")
    params = dialog.locator(".tv-script-params")
    fuse = button(dialog, "融合题材")
    box = fuse.bounding_box()
    assert box["y"] + box["height"] <= params.bounding_box()["y"]
    fuse.click()
    primary = dialog.get_by_role("group", name="题材", exact=True)
    button(primary, "玄幻修仙").press("ArrowDown")
    expect(button(primary, "古装言情")).to_be_focused()
    expect(dialog.locator(".tv-script-picture .tv-script-art").first).to_have_css(
        "animation-name", "none"
    )
    expect(dialog.locator(".tv-script-picture .tv-script-art").last).to_have_css(
        "border-top-left-radius", "14px"
    )
    box = primary.bounding_box()
    assert box["y"] + box["height"] <= params.bounding_box()["y"]
    button(dialog, "剧本结构 20 集").click()
    expect(page.locator(".tv-script-episodes output")).to_have_css("border-top-left-radius", "14px")
    page.keyboard.press("Escape")
    button(dialog, "画风 自动").click()
    panel = page.get_by_role("dialog", name="画风", exact=True)
    button(panel, "自定义").click()
    panel.locator("input[type=file]").set_input_files(
        {"name": "ref.png", "mimeType": "image/png", "buffer": image_bytes("blue", (200, 120))}
    )
    reference = panel.get_by_role("img", name="上传风格参考图")
    expect(reference).to_have_css("border-top-left-radius", "14px")
    remove = button(panel, "移除 上传风格参考图")
    expect(remove).not_to_have_css("backdrop-filter", "none")
    remove.click()
    expect(reference).to_have_count(0)


def test_script_setup_tile_edges(studio):
    """用四周都有邻图的末世题材核对封面、小头像和主图的取样边界。"""
    dialog = open_script_tool(open_editor(studio, 1280))
    preset = dialog.locator(".tv-script-presets button").nth(2)
    preset.click()
    genre = button(dialog, "末世科幻")
    with Image.open(WEB_DIST.parent / "src/assets/script-themes.webp") as sheet:
        step = sheet.width // 6
        side = step - 4
        for item in [preset, genre, dialog.locator(".tv-script-picture")]:
            canvas = item.locator("canvas")
            expect(canvas).to_have_attribute("width", str(side))
            encoded = canvas.evaluate("c => c.toDataURL().split(',')[1]")
            with Image.open(BytesIO(base64.b64decode(encoded))) as tile:
                assert tile.size == (side, side)
                for offset in range(side):
                    for edge in (0, side - 1):
                        for x, y in [(edge, offset), (offset, edge)]:
                            pixel = sheet.getpixel((step + 2 + x, step + 2 + y))
                            assert tile.getpixel((x, y))[:3] == pytest.approx(pixel, abs=1)


def test_script_setup_limits(studio, inference):
    page = open_editor(studio, 1280)
    dialog = open_script_tool(page)
    button(dialog, "其他").click()
    other = dialog.get_by_placeholder("输入其他题材类型...")
    expect(other).to_have_attribute("maxlength", "20")
    other.fill("林间奇遇")
    for title, count, limit in [
        ("目标受众", 6, 2),
        ("角色设定", 26, 5),
        ("时代背景", 10, 2),
        ("核心看点", 31, 3),
    ]:
        button(dialog, f"{title} 自动").click()
        panel = page.get_by_role("dialog", name=title, exact=True)
        choices = panel.get_by_role("button")
        expect(choices).to_have_count(count)
        for i in range(limit):
            choices.nth(i).click()
        expect(choices.nth(limit)).to_be_disabled()
        for i in range(limit):
            choices.nth(i).click()
        expect(choices.nth(limit)).to_be_enabled()
        page.keyboard.press("Escape")
        expect(button(dialog, f"{title} 自动")).to_be_visible()
    button(dialog, "剧本结构 20 集").click()
    structure = page.get_by_role("dialog", name="剧本结构", exact=True)
    expect(structure.locator(".tv-script-structures button")).to_have_count(8)
    structure.get_by_role("slider").press("Home")
    button(structure, "三幕式").click()
    button(structure, "五幕式").click()
    expect(button(structure, "三幕式")).to_have_attribute("aria-pressed", "false")
    button(structure, "五幕式").click()
    page.keyboard.press("Escape")
    expect(button(dialog, "剧本结构 1 集")).to_be_visible()
    button(dialog, "取消").click()
    expect(dialog).to_have_count(0)
    expect(button(page, "画布助手")).to_have_attribute("aria-expanded", "false")
    assert not inference[0]


def open_panel(page):
    toggle = page.locator(".tv-view-controls button[aria-expanded]")
    expect(toggle).to_be_attached()
    if toggle.get_attribute("aria-expanded") == "false":
        toggle.click()
    panel = page.locator(".tv-assistant")
    expect(panel.get_by_role("textbox")).to_be_visible()
    return panel


@pytest.mark.parametrize("width", [1440, 375])
def test_selected_context_and_reply(studio, width, inference, tmp_path):
    calls, queue = inference
    queue.append(
        answer(
            "## 雨巷\n\n**行人**\n\n|镜头|动作|\n|---|---|\n|1|回头|\n\n![x](https://invalid.test/pixel) <img src=x>"
        )
    )
    first = node("text", name="原稿", text="雨落在青石上", x=22, y=230)
    second = node("text", name="旁注", text="禁止泄漏的旁注", x=22, y=480)
    page = open_editor(studio, width, [first, second])
    page.locator(".react-flow__node").first.click()
    page.keyboard.press("Control+a")
    panel = open_panel(page)
    strip = panel.locator(".tv-reference-trigger")
    expect(strip).to_have_count(2)
    strip.first.click()
    button(page, "定位来源").click()
    if width == 375:
        expect(panel).to_be_hidden()
        open_panel(page)
    expect(strip).to_have_count(2)
    strip.last.click()
    button(page, "移除引用").click()
    expect(strip).to_have_count(1)
    field = panel.get_by_role("textbox")
    assert field.evaluate("e=>e.clientHeight >= 3*parseFloat(getComputedStyle(e).lineHeight)-1")
    field.fill("只讨论")
    field.press("Shift+Enter")
    field.dispatch_event("keydown", {"key": "Enter", "isComposing": True})
    expect(field).to_have_value("只讨论\n")
    assert not calls
    field.press("Enter")
    expect(panel.locator("strong")).to_have_text("行人")
    expect(panel.get_by_role("cell")).to_have_count(2)
    expect(panel.locator("[data-role=assistant] img")).to_have_count(0)
    assert len(calls) == 1
    sent = json.dumps(calls, ensure_ascii=False)
    assert "雨落在青石上" in sent and "禁止泄漏的旁注" not in sent
    assert panel.evaluate("e => e.scrollWidth <= e.clientWidth")
    page.screenshot(path=tmp_path / "chat.png")
    client, path, *_ = studio
    assert len(client.get(path).json()["graph"]["nodes"]) == 2


def test_width_and_viewport(studio):
    page = open_editor(studio, 1440)
    panel = open_panel(page)
    handle = panel.get_by_role("separator")
    view = page.locator(".react-flow__viewport")
    before = view.evaluate("el=>el.style.transform")
    start = panel.bounding_box()["width"]
    box = handle.bounding_box()
    page.mouse.move(box["x"] + 5, 310)
    page.mouse.down()
    page.mouse.move(box["x"] - 95, 310, steps=8)
    page.mouse.up()
    expect(panel).to_have_css("width", f"{start + 100:g}px")
    expect(page.locator(".tv-scene")).to_have_css("width", f"{1440 - start - 100:g}px")
    assert view.evaluate("el=>el.style.transform") == before
    page.reload()
    expect(panel.get_by_role("textbox")).to_be_visible()
    handle.press("ArrowLeft")
    expect(panel).to_have_css("width", f"{start + 116:g}px")
    page.set_viewport_size({"width": 375, "height": 844})
    expect(panel).to_have_css("width", "375px")
    page.set_viewport_size({"width": 1440, "height": 844})
    expect(panel).to_have_css("width", f"{start + 116:g}px")
    handle.press("Enter")
    expect(panel).to_have_css("width", f"{start:g}px")
    handle.press("ArrowRight")
    handle.dblclick()
    expect(panel).to_have_css("width", f"{start:g}px")


@pytest.mark.parametrize("width", [375, 1440])
def test_panel_remembers_each_canvas(studio, width, inference, tmp_path):
    client, path, origin, *_ = studio
    other = client.post("/api/v1/tvs", json={"name": "分镜"}).raise_for_status().json()
    page = open_editor(studio, width, [node("text", name="幕一", text="雨夜", x=90, y=280)])
    toggle = button(page, "画布助手")
    panel = page.locator(".tv-assistant")
    field = panel.get_by_role("textbox")
    start = client.get(path).json()["revision"]
    expect(toggle).to_have_attribute("aria-expanded", "false")
    page.locator(".react-flow__node").click()
    initial_view = page.locator(".react-flow__viewport").evaluate("el => el.style.transform")
    if width > 700:
        button(page, "资源侧栏").click()
    toggle.click()
    expect(field).to_be_visible()
    expect(panel.locator("header h2")).to_be_focused()
    if width > 700:
        left = page.get_by_role("region", name="资源侧栏").bounding_box()
        right = panel.bounding_box()
        canvas_box = page.locator(".tv-scene").bounding_box()
        assert right["y"] == 0
        assert right["height"] == page.viewport_size["height"]
        assert right["x"] + right["width"] == pytest.approx(width, abs=1)
        assert canvas_box["x"] + canvas_box["width"] == pytest.approx(right["x"], abs=1)
        assert left["x"] + left["width"] < right["x"]
        nav = page.locator(".tv-navigation-controls").bounding_box()
        assert nav["x"] + nav["width"] < right["x"]
        assert (
            page.locator(".react-flow__viewport").evaluate("el => el.style.transform")
            == initial_view
        )
    page.screenshot(path=tmp_path / f"tv-assistant-{width}.png", animations="disabled")
    if width <= 700:
        panel.locator(".tv-reference-trigger").click()
        button(page, "定位来源").click()
        expect(panel).to_be_hidden()
    page.reload()
    expect(field).to_be_visible()
    if width > 700:
        page.get_by_role("link", name="总览", exact=True).click()
        expect(panel).to_have_count(0)
        page.get_by_role("link", name="画布", exact=True).click()
        expect(field).to_be_visible()
        button(page, "切换 TV").click()
        page.get_by_role("menuitemradio", name="分镜", exact=True).click()
    else:
        page.goto(f"{origin}/tv/{other['id']}")
    expect(toggle).to_have_attribute("aria-expanded", "false")
    expect(panel).to_have_count(0)
    button(page, "切换 TV").click()
    page.get_by_role("menuitemradio", name="故事板", exact=True).click()
    expect(field).to_be_visible()
    button(panel, "关闭").click()
    expect(toggle).to_be_focused()
    expect(page.locator(".tv-scene")).to_have_css("width", f"{width}px")
    page.reload()
    expect(toggle).to_have_attribute("aria-expanded", "false")
    expect(panel).to_have_count(0)
    assert not inference[0]
    if width > 700:
        assert client.get(path).json()["revision"] == start


@pytest.mark.parametrize("width", [375, 1440])
def test_display_preferences(studio, width, inference, tmp_path):
    _, queue = inference
    client, path, origin, browser, auth = studio
    save_canvas(
        client, client.get(path).json(), [node("text", name="夜景", text="月光", x=12, y=220)]
    ).raise_for_status()
    page = open_tv_gallery(browser, origin, auth, width, 870, mobile=width < 700)
    radius = 0
    for theme in ("dark", "light"):
        for pixels, glass in [(0, 50), (14, 50), (24, 50), (24, 0), (24, 100), (0, 0)]:
            page.goto(origin)
            if page.locator("html").get_attribute("data-theme") != theme:
                if width < 700:
                    button(page, "显示与语言").click()
                    page.get_by_role("menuitem", name="切换为浅色").click()
                else:
                    button(page, "切换为浅色").click()
            page.get_by_role("button", name="账户 cine").click()
            control = page.get_by_role("group", name="圆角（实验性）")
            if radius > pixels:
                control.get_by_role("menuitem", name="恢复默认圆角").click()
                radius = 0
            for _ in range(pixels - radius):
                control.get_by_role("menuitem", name="增大圆角").press("Enter")
            radius = pixels
            slider = page.get_by_role("slider", name="玻璃强度（实验性）")
            slider.press("Home")
            for _ in range(glass // 10):
                slider.press("PageUp")
            expect(slider).to_have_attribute("aria-valuenow", str(glass))
            page.goto(origin + "/tv/" + path.split("/")[-1])
            page.locator(".react-flow__node").first.click()
            panel = open_panel(page)
            expect(page.locator("html")).to_have_attribute("data-theme", theme)
            queue.append(answer("月色"))
            field = panel.get_by_role("textbox")
            field.fill("讨论夜景")
            field.press("Enter")
            expect(panel.locator("[data-role=assistant]").last.locator(":scope > p")).to_have_text(
                "月色"
            )
            for part in (
                panel.locator("form"),
                button(panel, "发送"),
                panel.locator("[data-role=user]").last,
                panel.locator(".tv-reference-trigger"),
            ):
                expect(part).to_have_css("border-top-left-radius", f"{pixels}px")
            for trigger, role in [
                (button(panel, "切换对话"), "menu"),
                (button(panel, "执行引擎"), "menu"),
                (panel.get_by_role("combobox", name="审批模式"), "listbox"),
            ]:
                trigger.click()
                overlay = page.get_by_role(role)
                expect(overlay).to_have_css("border-top-left-radius", f"{pixels}px")
                expect(overlay).to_have_css(
                    "backdrop-filter",
                    {0: "none", 50: "blur(24px) saturate(0.55)", 100: "blur(48px) saturate(0.45)"}[
                        glass
                    ],
                )
                page.keyboard.press("Escape")
                expect(overlay).to_be_hidden()
            panel.locator(".tv-reference-trigger").click()
            card = page.locator(".tv-reference-card")
            expect(card).to_have_css("border-top-left-radius", f"{pixels}px")
            expect(card).to_have_css(
                "backdrop-filter",
                {0: "none", 50: "blur(24px) saturate(0.55)", 100: "blur(48px) saturate(0.45)"}[
                    glass
                ],
            )
            if glass == 100:
                page.screenshot(path=tmp_path / f"{theme}.png", animations="disabled")
                page.emulate_media(forced_colors="active")
                expect(card).to_have_css("backdrop-filter", "none")
                page.emulate_media(forced_colors="none")
            assert panel.evaluate("e => e.scrollWidth <= e.clientWidth")
            button(panel, "关闭").click()


def test_translated_header(studio):
    _, path, origin, browser, auth = studio
    page = open_tv_gallery(browser, origin, auth, 375, 844, mobile=True)
    for width in [320, 375, 1440]:
        page.set_viewport_size({"width": width, "height": 844})
        for lang in ["en", "ko", "ja", "zh-tw", "zh"]:
            page.context.add_cookies([{"name": "comfyshop.language", "value": lang, "url": origin}])
            page.goto(origin + "/tv/" + path.split("/")[-1])
            labels = json.loads(
                (WEB_DIST.parent / "src/app/locales" / (lang + ".json")).read_text()
            )
            button(page, labels["tv.assistant"]).click()
            header = page.locator(".tv-assistant > header")
            expect(header).to_be_visible()
            assert header.evaluate(
                "h=>h.scrollWidth<=h.clientWidth && Array.from(h.children).every(c=>c.scrollWidth<=c.clientWidth+1)"
            ), lang
            if width == 375:
                assert all(
                    element.bounding_box()["height"] >= 44
                    for element in header.get_by_role("button").all()
                )
            settings = page.locator(".assistant-settings")
            for setting, value, hint, description in [
                (
                    "assistantThinking",
                    "assistantHigh",
                    "assistantNextThinking",
                    "assistantHighHint",
                ),
                (
                    "assistantApproval",
                    "assistantAuto",
                    "assistantNextApproval",
                    "assistantAutoHint",
                ),
            ]:
                control = settings.get_by_role("combobox", name=labels["tv." + setting])
                expect(control).to_have_text(labels["tv." + value])
                control.click()
                menu = page.get_by_role("listbox")
                expect(menu).to_have_accessible_description(labels["tv." + hint])
                selected = menu.get_by_role("option", name=labels["tv." + value], exact=True)
                expect(selected).to_have_attribute("data-state", "checked")
                expect(selected).to_have_accessible_description(labels["tv." + description])
                bounds = menu.bounding_box()
                assert 0 <= bounds["x"] <= bounds["x"] + bounds["width"] <= width, lang
                page.keyboard.press("Escape")
            send = button(page, labels["tv.assistantSend"]).bounding_box()
            assert abs(send["height"] - send["width"]) <= 1, lang
            button(header, labels["common.close"]).click()


def choose_engine(page, panel, name):
    button(panel, "执行引擎").click()
    page.get_by_role("menuitemradio", name=name, exact=True).click()


def assert_pinned(page, panel):
    button(panel, "执行引擎").click()
    expect(page.get_by_role("menuitemradio").first).to_be_visible()
    for engine in ENGINES:
        expect(page.get_by_role("menuitemradio", name=engine, exact=True)).to_have_count(0)
    page.keyboard.press("Escape")


def select_setting(panel, label, value):
    panel.get_by_role("combobox", name=label).click()
    panel.page.get_by_role("option", name=value, exact=True).click()


@pytest.mark.parametrize("width", [375, 1440])
def test_chat_isolation_and_preferences(studio, width, inference, tmp_path):
    calls, replies = inference
    client, path, origin, *_ = studio
    page = open_editor(
        studio, width, [node("text", x=84, y=330, width=170, height=105, text="同一引用")]
    )
    page.locator(".react-flow__node").first.click()
    # 手机端选中素材会先移开底部生成面板，等视口保存完再观测会话操作。
    expect(page.locator(".tv-save-status")).to_have_text("已保存")
    writes = []
    page.on(
        "request", lambda req: writes.append(req.url) if req.method in ("PUT", "PATCH") else None
    )
    panel = open_panel(page)
    engine = button(panel, "执行引擎")
    auto = panel.get_by_role("combobox", name="审批模式")
    field = panel.get_by_role("textbox")
    history = button(panel, "切换对话")
    log = panel.get_by_role("log")
    expect(engine).to_have_text("AI SDK")
    engine.click()
    expect(page.get_by_role("menuitemradio").nth(2)).to_have_text(ENGINES[2])
    page.keyboard.press("Escape")
    select_setting(panel, "审批模式", "每次确认")
    select_setting(panel, "思考强度", "充分推敲")
    replies.extend([answer("雨巷"), answer("蓝天")])
    field.fill("写雨夜")
    choose_engine(page, panel, "Pi Agent Core")
    field.press("Enter")
    expect(log).to_contain_text("雨巷")
    field.fill("未发送的打算")
    assert_pinned(page, panel)
    button(panel, "新对话").click()
    expect(engine).to_have_text("Pi Agent Core")
    expect(auto).to_have_text("自动编辑")
    expect(panel.get_by_role("combobox", name="思考强度")).to_have_text("深入思考")
    expect(field).to_have_value("")
    expect(log).to_be_empty()
    choose_engine(page, panel, "Deep Agents JS")
    field.fill("写晴天")
    field.press("Enter")
    expect(log).to_contain_text("蓝天")
    assert_pinned(page, panel)
    assert "雨" not in json.dumps(
        [m for m in calls[-1]["messages"] if m["role"] == "user"], ensure_ascii=False
    )
    assert "未发送" not in json.dumps(calls, ensure_ascii=False)
    expect(panel.locator(".tv-reference-trigger")).to_have_count(1)
    history.click()
    choices = page.get_by_role("menuitemradio")
    expect(choices).to_have_text(["写晴天", "写雨夜"])
    expect(choices.first).to_be_checked()
    menu = page.get_by_role("menu", name="切换对话")
    area = panel.locator("form").bounding_box()
    assert all(abs(area[k] - menu.bounding_box()[k]) <= 1 for k in ("x", "width"))
    page.screenshot(path=tmp_path / "history.png", animations="disabled")
    choices.last.click()
    expect(log).to_contain_text("雨巷")
    expect(log).not_to_contain_text("蓝天")
    expect(field).to_have_value("未发送的打算")
    expect(engine).to_have_text("Pi Agent Core")
    expect(auto).to_have_text("每次确认")
    expect(panel.get_by_role("combobox", name="思考强度")).to_have_text("充分推敲")
    expect(panel.locator(".tv-reference-trigger")).to_have_count(1)
    page.reload()
    open_panel(page)
    expect(field).to_have_value("未发送的打算")
    expect(engine).to_have_text("Pi Agent Core")
    expect(auto).to_have_text("每次确认")
    expect(panel.get_by_role("combobox", name="思考强度")).to_have_text("充分推敲")
    assert_pinned(page, panel)
    expect(log).to_contain_text("雨巷")
    history.click()
    choices.filter(has_text="写晴天").click()
    expect(log).to_contain_text("蓝天")
    expect(engine).to_have_text("Deep Agents JS")
    expect(auto).to_have_text("自动编辑")
    expect(panel.get_by_role("combobox", name="思考强度")).to_have_text("深入思考")
    assert not writes
    page.goto(origin + "/tv/" + canvas(client).split("/")[-1])
    open_panel(page)
    expect(log).to_be_empty()
    expect(engine).to_have_text("AI SDK")
    assert len(calls) == 2
    assert len(client.get(path).json()["graph"]["nodes"]) == 1


@pytest.mark.parametrize(("version", "choice"), [(1, "deep"), (2, "ai"), (2, "pi")])
def test_existing_chat_keeps_selection(studio, inference, version, choice):
    client, path, *_ = studio
    user = client.get("/api/v1/auth/session").json()["user"]["id"]
    scope = json.dumps(["tvs", user, path.split("/")[-1], "assistant"], separators=(",", ":"))
    page = open_editor(studio, 1440)
    # 同一历史用量可以对应不同的当前选择。读取时不能据此改变选择或重放已保存的任务。
    snapshot = """async ([scope, version, choice]) => {
      const read = req => new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const open = indexedDB.open('comfyshop-tv-conversations', version);
      open.onupgradeneeded = () => {
        const db = open.result, id = crypto.randomUUID();
        const chats = db.createObjectStore('chats', {keyPath: ['scope', 'id']});
        chats.createIndex('scope', 'scope');
        db.createObjectStore('current').put(id, scope);
        const metrics = {engine: 'deep', requests: 2, interventions: 1, tools: 1, writes: 1,
          skips: 0, corrections: 0, input: 123, output: 45, firstWrite: 30, duration: 100};
        chats.add({scope, id, engine: choice, auto: false, version: 7,
          updated: 10, draft: '保留草稿', products: [], lastAttempt: metrics,
          generations: [{node: 'image', key: 'original', task: 'task', version: 'workflow',
            kind: 'image', status: 'queued', outputs: [], materials: [], verified: false,
            approval: {input: 'digest', cost: 'quote', previousTaskId: null}, run: 'batch'}],
          lines: [{id: 'q', role: 'user', text: '写雨夜'},
                  {id: 'a', role: 'assistant', text: '雨夜初稿', metrics}]});
      };
      const db = await read(open);
      try {
        const tx = db.transaction(['chats', 'current']);
        return [db.version, ...await Promise.all([read(tx.objectStore('current').get(scope)),
          read(tx.objectStore('chats').getAll())])];
      } finally { db.close(); }
    }"""
    before = page.evaluate(snapshot, [scope, version, choice])
    posts = []
    page.on("request", lambda req: posts.append(req.url) if req.method == "POST" else None)
    panel = open_panel(page)
    expect(panel.get_by_role("log")).to_contain_text("雨夜初稿")
    expect(panel.get_by_role("textbox")).to_have_value("保留草稿")
    expect(button(panel, "执行引擎")).to_have_text(ENGINES[("ai", "pi", "deep").index(choice)])
    expect(panel.get_by_role("combobox", name="审批模式")).to_have_text("每次确认")
    expect(panel.get_by_role("combobox", name="思考强度")).to_have_text("直接回答")
    receipt = panel.locator("[data-role=assistant] details")
    receipt.locator("summary").click()
    expect(receipt).to_contain_text("执行引擎 · Deep Agents JS")
    expect(receipt).not_to_contain_text("每次确认")
    expect(receipt).not_to_contain_text("直接回答")
    assert_pinned(page, panel)
    assert page.evaluate(snapshot, [scope, version, choice]) == before
    assert not inference[0] and not posts


def test_chat_lock_and_stop(studio, inference):
    page = open_editor(studio, 1440)
    panel = open_panel(page)
    received = []
    page.route("**/assistant", lambda route: received.append(route))
    field = panel.get_by_role("textbox")
    field.fill("稍后再试")
    with page.expect_request("**/assistant"):
        field.press("Enter")
    for control in (
        button(panel, "执行引擎"),
        panel.get_by_role("combobox", name="审批模式"),
        button(panel, "切换对话"),
        button(panel, "新对话"),
    ):
        expect(control).to_be_disabled()
    button(panel, "停止").click()
    expect(field).to_have_value("稍后再试")
    expect(panel).to_have_attribute("aria-busy", "false")
    assert_pinned(page, panel)
    page.reload()
    open_panel(page)
    assert_pinned(page, panel)
    assert len(received) == 1 and not inference[0]
    received[0].abort()


ENGINES = ["AI SDK", "Pi Agent Core", "Deep Agents JS"]


def add_text(slot, ref, text, source=1, index=1):
    return {
        "op": "add",
        "slot": slot,
        "ref": ref,
        "name": slot,
        "text": text,
        "source": source,
        "index": index,
    }


def edit_call(identifier, *commands, relation="new", expected=()):
    return functions(
        (
            identifier,
            "edit_canvas",
            {"relation": relation, "expected": list(expected), "commands": list(commands)},
        )
    )


def assistant_chat(studio, engine, width=1440):
    first = node(
        "text", name="原稿", text="雨夜里，邮差撑着伞。", x=80, y=300, width=172, height=102
    )
    page = open_editor(studio, width, [first])
    page.locator(".react-flow__node").first.click()
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    return page, panel, first


def send_text(panel, text):
    field = panel.get_by_role("textbox")
    field.fill(text)
    field.press("Enter")


@pytest.mark.parametrize("engine", ENGINES)
def test_script_setup_current_chat(studio, engine, inference):
    calls, replies = inference
    page, panel, node = assistant_chat(studio, engine)
    select_setting(panel, "审批模式", "只读")
    replies.extend(
        [
            answer("记住了主角的名字。"),
            model_tool("ask_user", question="故事从哪里开始？"),
            model_tool("read_skill", section="creation"),
            answer("第一场 · 傍晚，林中。小满摘下了面具。"),
        ]
    )
    send_text(panel, "主角叫小满。")
    expect(panel).to_contain_text("记住了主角的名字。", timeout=10000)
    field = panel.get_by_role("textbox")
    field.fill("保留这份未发送的草稿")
    dialog = open_script_tool(page)
    button(dialog, "其他").click()
    dialog.get_by_placeholder("输入其他题材类型...").fill("林间奇遇")
    button(dialog, "画风 自动").click()
    style = page.get_by_role("dialog", name="画风", exact=True)
    button(style, "自定义").click()
    style.locator("input[type=file]").set_input_files(
        {"name": "ref.png", "mimeType": "image/png", "buffer": image_bytes("blue", (1200, 600))}
    )
    expect(style.get_by_role("img", name="上传风格参考图")).to_be_visible()
    page.keyboard.press("Escape")
    expect(dialog).to_contain_text("参考图的缩略图")
    assert len(calls) == 1
    button(dialog, "确认").click()
    expect(panel).to_contain_text("故事从哪里开始？")
    expect(field).to_have_value("")
    messages = calls[1]["messages"]
    assert messages[1]["content"] == "主角叫小满。"
    assert not json.loads(messages[-2]["content"].removeprefix("画布数据\n"))["selection"]
    label, image, prompt = messages[-1]["content"]
    assert label["text"] == "本轮消息附带的参考图"
    data = image["image_url"]["url"].split(",")[1]
    with Image.open(BytesIO(base64.b64decode(data))) as attached:
        assert attached.format == "JPEG" and attached.size == (1024, 512)
    assert "题材 · 林间奇遇" in prompt["text"] and "目标受众 · 自动" in prompt["text"]
    assert "融合题材" not in prompt["text"] and "20 集" in prompt["text"]
    assert node["text"] not in str(messages) and "未发送的草稿" not in str(messages)
    assert "edit_canvas" not in {tool["function"]["name"] for tool in calls[1]["tools"]}
    waiting = open_script_tool(page)
    expect(button(waiting, "确认")).to_be_disabled()
    button(waiting, "取消").click()
    assert len(calls) == 2
    send_text(panel, "傍晚的树林。")
    expect(panel).to_contain_text("小满摘下了面具。")
    assert len(calls) == 4 and "comfyshop-creation" in tool_report(calls[-1])["document"]
    expect(field).to_have_value("保留这份未发送的草稿")
    expect(panel.locator(".tv-reference-trigger")).to_have_count(1)
    expect(button(panel, "执行引擎")).to_have_text(engine)
    page.reload()
    expect(panel).to_contain_text("小满摘下了面具。")
    expect(field).to_have_value("保留这份未发送的草稿")
    assert len(calls) == 4


@pytest.mark.parametrize(("count", "columns", "width"), [(5, 1, 1440), (80, 9, 1440), (80, 9, 390)])
def test_script_setup_episode_group(studio, inference, tmp_path, count, columns, width):
    """复用编剧技能给出的普通画布操作，覆盖跨批引用、组内顺序和外部连线。"""
    client, path, *_ = studio
    calls, replies = inference
    page = open_editor(studio, width)
    dialog = open_script_tool(page)
    button(dialog, "剧本结构 20 集").click()
    slider = page.get_by_role("slider", name="集数")
    slider.press("Home" if count == 5 else "End")
    for _ in range(4 if count == 5 else 20):
        slider.press("ArrowRight" if count == 5 else "ArrowLeft")
    page.keyboard.press("Escape")
    expect(button(dialog, f"剧本结构 {count} 集")).to_be_visible()

    overview = add_text(
        "script",
        -1,
        f"《山海驿》\n玄幻修仙 · {count} 集\n\n小满替山神送信，发现每封信都寄给明天的自己。",
        None,
    )
    commands = [overview | {"name": "剧本总览"}]
    for i in range(1, count + 1):
        title = f"第 {i} 集《第 {i} 封来信》"
        text = (
            f"{title}\n\n场 {i}-1  山海驿 · 清晨\n风铃响了。小满推开窗，檐下的白鹤衔着一封信。\n"
            f"小满：这次要送去哪里？\n信纸上浮出一行字。\n\n场 {i}-2  驿道 · 日\n"
            f"石阶上的第 {i} 盏灯亮了。小满打开灯罩，里面藏着她昨天寄出的信。"
        )
        commands.append(
            add_text("episode", -i - 1, text, -1 if i <= 40 else 1, i) | {"name": title}
        )
    replies.append(edit_call("start", *commands[:41]))
    if count > 40:
        replies.append(edit_call("continue", *commands[41:]))
    targets = list(range(2, count + 2))
    layout = {"mode": "column"} if columns == 1 else {"mode": "grid", "columns": columns}

    def position(call):
        group = tool_report(call)["effects"][-1]["group"]
        roots = [1, group]
        return edit_call(
            "position",
            {"op": "arrange", "mode": "branches", "spacing": "spacious", "targets": roots},
            {"op": "align", "alignment": "verticalCenter", "targets": roots},
        )

    replies.extend(
        [
            edit_call(
                "group",
                {"op": "arrange", **layout, "targets": targets},
                {"op": "group", "targets": targets, "name": "山海驿 · 分集剧本"},
            ),
            position,
            answer(f"已写入总览和 {count} 集剧本。"),
        ]
    )
    button(dialog, "确认").click()
    panel = page.locator(".tv-assistant")
    expect(panel).to_contain_text(f"已写入总览和 {count} 集剧本。", timeout=18000)
    assert len(calls) == (5 if count > 40 else 4)
    assert f"{count} 集" in calls[0]["messages"][-1]["content"]
    graph = client.get(path).json()["graph"]
    script, *episodes, group = graph["nodes"]
    assert script["kind"] == "text" and not script["parentId"]
    assert group["kind"] == "group" and script["x"] + script["width"] < group["x"]
    assert script["y"] + script["height"] / 2 == group["y"] + group["height"] / 2
    assert len(episodes) == len(graph["edges"]) == count
    assert [n["text"] for n in episodes] == [c["text"] for c in commands[1:]]
    assert all(n["parentId"] == group["id"] for n in episodes)
    assert {(e["source"], e["target"]) for e in graph["edges"]} == {
        (script["id"], n["id"]) for n in episodes
    }
    assert {(n["width"], n["height"]) for n in [script, *episodes]} == {
        (script["width"], script["height"])
    }
    xs, ys = (sorted({n[key] for n in episodes}) for key in ("x", "y"))
    assert len(xs) == columns and len(ys) == (count + columns - 1) // columns
    assert [(n["x"], n["y"]) for n in episodes] == [(x, y) for x in xs for y in ys][:count]
    assert all(b - a > script["width"] for a, b in zip(xs, xs[1:], strict=False))
    assert all(b - a > script["height"] for a, b in zip(ys, ys[1:], strict=False))
    if count == 80:
        assert group["width"] == group["height"]
    button(panel, "关闭").click()
    button(page, "适合画布").click()
    expect(page.locator(".tv-group")).to_be_in_viewport(ratio=0.99)
    first = page.locator(".tv-node-text").filter(has_text="第 1 集《")
    assert first.evaluate("el => el.scrollHeight > el.clientHeight")
    page.screenshot(path=tmp_path / "episodes.png", animations="disabled")


def test_script_setup_resume(studio, inference):
    calls, replies = inference
    page = open_editor(studio, 1280)
    dialog = open_script_tool(page)
    button(dialog, "画风 自动").click()
    style = page.get_by_role("dialog", name="画风", exact=True)
    button(style, "自定义").click()
    style.get_by_placeholder("请输入你的想法...").fill("不采用的画风")
    style.locator("input[type=file]").set_input_files(
        {"name": "ref.png", "mimeType": "image/png", "buffer": image_bytes("red", (120, 60))}
    )
    expect(style.get_by_role("img", name="上传风格参考图")).to_be_visible()
    button(style, "都市写实").click()
    page.keyboard.press("Escape")
    replies.extend([answer(""), answer(" "), answer("第一集 · 天光初现。")])
    button(dialog, "确认").click()
    panel = page.locator(".tv-assistant")
    resume = button(panel, "继续上次操作")
    expect(resume).to_be_visible(timeout=10000)
    prompt = calls[0]["messages"][-1]["content"]
    assert isinstance(prompt, str) and "画风 · 都市写实" in prompt and "不采用的画风" not in prompt
    page.reload()
    resume.click()
    expect(panel).to_contain_text("天光初现。")
    assert len(calls) == 3
    assert "comfyshop-screenwriting" in calls[-1]["messages"][-2]["content"]
    assert [m["content"] for m in calls[-1]["messages"]].count(prompt) == 1


@pytest.mark.parametrize("engine", ENGINES)
def test_native_transcript_preserves_model_text_and_incomplete_plan(studio, engine, inference):
    calls, replies = inference
    _, panel, _ = assistant_chat(studio, engine)
    step = functions(("p", "update_plan", {"remaining": ["生成并核实成品"]}))
    step["choices"][0]["message"]["content"] = "先检查原稿。"
    replies.extend([step, model_tool("inspect_canvas"), answer("只核对了画布")])
    send_text(panel, "检查当前画布，不要提交任务")
    expect(panel).to_contain_text("只核对了画布", timeout=10000)
    messages = calls[-1]["messages"]
    actions = [m for m in messages if m.get("tool_calls")]
    assert actions[0]["content"] == "先检查原稿。"
    assert json.loads(actions[0]["tool_calls"][0]["function"]["arguments"]) == {
        "remaining": ["生成并核实成品"]
    }
    assert [m["tool_call_id"] for m in messages if m["role"] == "tool"] == [
        "p",
        "call-inspect_canvas",
    ]
    assert tool_report(calls[-1])["nodes"][0]["hasContent"]
    panel.locator("summary").click()
    expect(panel.locator(".assistant-plan li[aria-current]")).to_have_text("生成并核实成品")


@pytest.mark.parametrize("engine", ENGINES)
def test_inventory_without_unselected_text(studio, engine, inference):
    calls, replies = inference
    group = node("group", name="有内容的组", width=500, height=380)
    empty = node("group", name="空组", x=800, width=500, height=380)
    first = node("text", name="同名", text="未选中的正文", parentId=group["id"])
    second = node("text", name="同名", text="  ", y=600)
    page = open_editor(studio, 1440, [group, empty, first, second])
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    replies.extend([model_tool("inspect_canvas"), answer("一组有成员，一组为空。")])
    send_text(panel, "核对同名文本和组，先别改动")
    expect(panel).to_contain_text("一组有成员，一组为空。", timeout=10000)
    nodes = tool_report(calls[-1])["nodes"]
    assert [n["members"] for n in nodes[:2]] == [1, 0]
    assert [n["hasContent"] for n in nodes[2:]] == [True, False]
    assert [n["nameCount"] for n in nodes] == [1, 1, 2, 2]
    assert "未选中的正文" not in json.dumps(calls, ensure_ascii=False)
    assert last_metrics(page)["writes"] == 0


@pytest.mark.parametrize("engine", ENGINES)
def test_native_edit_and_undo(studio, engine, inference):
    calls, replies = inference
    client, path, *_ = studio
    page, panel, first = assistant_chat(studio, engine)
    version = client.get(path).json()["revision"]
    replies.extend(
        [
            functions(("read-1", "inspect_canvas", {})),
            edit_call("write-1", add_text("character", -1, "邮差")),
            edit_call("write-2", add_text("prop", -1, "伞"), add_text("scene", -2, "街道")),
            answer("三项已保存"),
        ]
    )
    send_text(panel, "把角色、道具、场景从这篇故事中提出来，各连一个文字节点。")
    expect(panel.locator("[data-role=assistant]").last).to_contain_text("三项已保存", timeout=10000)
    assert len(calls) == 4
    tools = [m for m in calls[-1]["messages"] if m["role"] == "tool"]
    assert [item["tool_call_id"] for item in tools] == ["read-1", "write-1", "write-2"]
    assert json.loads(tools[0]["content"])["selection"][0]["text"] == first["text"]
    assert json.loads(tools[1]["content"])["written"]
    saved = client.get(path).json()
    assert saved["revision"] == version + 2
    data = saved["graph"]
    assert [n["text"] for n in data["nodes"]] == [first["text"], "邮差", "伞", "街道"]
    assert [(e["source"], e["target"]) for e in data["edges"]] == [
        (first["id"], n["id"]) for n in data["nodes"][1:]
    ]
    receipt = panel.locator("details")
    expect(receipt).not_to_have_attribute("open", "")
    receipt.locator("summary").click()
    expect(receipt).to_contain_text("character")
    button(page, "撤销").click()
    expect(page.locator(".tv-save-status")).to_have_text("已保存")
    expect(page.locator(".react-flow__node")).to_have_count(1)
    assert client.get(path).json()["graph"]["nodes"] == [data["nodes"][0]]


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("width", [375, 1440])
def test_manual_canvas_changes(studio, engine, width, inference, tmp_path):
    calls, replies = inference
    client, path, *_ = studio
    page, panel, _ = assistant_chat(studio, engine, width)
    select_setting(panel, "审批模式", "每次确认")
    proposal = edit_call("edit", add_text("character", -1, "邮差"))
    replies.extend([proposal, proposal, answer("修改完成")])
    send_text(panel, "建立人物节点")
    expect(button(panel, "确认执行")).to_be_visible()
    expect(button(panel, "执行引擎")).to_be_disabled()
    assert len(client.get(path).json()["graph"]["nodes"]) == 1
    page.screenshot(path=tmp_path / "confirm.png", animations="disabled")
    button(panel, "取消").click()
    expect(panel.get_by_role("textbox")).to_have_value("建立人物节点")
    assert len(calls) == 1
    assert len(client.get(path).json()["graph"]["nodes"]) == 1
    button(panel, "发送").click()
    button(panel, "确认执行").click()
    expect(panel.locator("[data-role=assistant]")).to_contain_text("修改完成")
    assert len(calls) == 3 and len(client.get(path).json()["graph"]["nodes"]) == 2


@pytest.mark.parametrize("engine", ENGINES)
def test_invalid_dependency_then_correct(studio, engine, inference):
    calls, replies = inference
    client, path, *_ = studio
    page, panel, _ = assistant_chat(studio, engine)
    broken = {"relation": "new", "commands": [{"op": "move", "ref": 55, "x": 30, "y": 45}]}
    bad_child = {"relation": "new", "commands": [add_text("scene", -1, "不应创建")]}
    replies.extend(
        [
            functions(("missing", "edit_canvas", broken), ("blocked", "edit_canvas", bad_child)),
            edit_call("fixed", add_text("character", -1, "邮差"), relation="correct"),
            answer("已修正"),
        ]
    )
    send_text(panel, "只做角色")
    expect(panel.locator("[data-role=assistant]")).to_contain_text("已修正")
    errors = [
        json.loads(m["content"])["error"] for m in calls[1]["messages"] if m["role"] == "tool"
    ]
    assert errors == ["missing_node", "dependency_failed"]
    assert [n["text"] for n in client.get(path).json()["graph"]["nodes"]][1:] == ["邮差"]
    assert len(calls) == 3
    page.reload()
    open_panel(page)
    expect(panel.locator("details")).to_have_count(1)
    assert len(calls) == 3


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("correct", [True, False])
def test_rejected_edit_at_budget_boundary(studio, inference, engine, correct):
    """读过现有内容并列计划后，首次写入的表单错误必须能交回 SDK 纠正一次。"""
    client, path, *_ = studio
    calls, replies = inference
    _, panel, _ = assistant_chat(studio, engine)
    command = add_text("scene", -1, "石板路")
    invalid = command | {"op_note": "多余字段"}
    replies.extend(
        [
            model_tool("inspect_canvas"),
            model_tool("update_plan", remaining=["补充场景"]),
            edit_call("invalid", invalid),
            edit_call("retry", command if correct else invalid),
            answer("已补充。"),
        ]
    )
    send_text(panel, "核对原文后补一个场景。")
    if correct:
        expect(panel).to_contain_text("已补充。", timeout=16000)
    else:
        expect(panel.get_by_role("alert")).to_contain_text("已停止", timeout=16000)
    assert "op_note" in tool_report(calls[3])["error"]
    assert len(calls) == (5 if correct else 4)
    assert len(client.get(path).json()["graph"]["nodes"]) == (2 if correct else 1)


@pytest.mark.parametrize("engine", ENGINES)
def test_repeated_call_budget(studio, engine, inference):
    calls, replies = inference
    client, path, *_ = studio
    _, panel, _ = assistant_chat(studio, engine)
    replies.extend([functions((f"read-{n}", "inspect_canvas", {})) for n in range(8)])
    send_text(panel, "检查一下")
    expect(panel.get_by_role("alert")).to_contain_text("已停止")
    assert len(calls) == 3
    assert len(client.get(path).json()["graph"]["nodes"]) == 1


@pytest.mark.parametrize("engine", ENGINES)
def test_revisit_different_evidence(studio, engine, inference):
    calls, replies = inference
    _, panel, _ = assistant_chat(studio, engine)
    replies.extend(
        [
            functions((f"read-{n}", "read_skill", {"section": topic}))
            for n, topic in enumerate(["visual", "creation", "visual", "creation"])
        ]
        + [answer("已对照两种依据")]
    )
    send_text(panel, "分别核对叙事和画面，回看前面的依据再比较。")
    expect(panel).to_contain_text("已对照两种依据", timeout=15000)
    assert len(calls) == 5


def test_workspace_controls_lazy_entry(studio, settings, inference, assistant_dist):
    settings.deepseek_user = "another"
    page = open_editor(studio, 1440, [node("text", text="未发送", x=380, y=300)])
    expect(page.locator(".react-flow__node")).to_be_visible()
    trigger = button(page, "画布助手")
    expect(trigger).to_have_count(0)
    manifest = json.loads((assistant_dist / ".vite/manifest.json").read_text())
    panel = manifest["src/features/tv/assistant/panel.tsx"]["file"]

    def loaded():
        return page.evaluate(
            "file=>performance.getEntriesByType('resource').some(r=>r.name.endsWith('/'+file))",
            panel,
        )

    assert not loaded()
    dialog = open_script_tool(page)
    expect(button(dialog, "确认")).to_be_disabled()
    expect(dialog).to_contain_text("当前账号未启用画布助手")
    button(dialog, "取消").click()
    assert not loaded() and not inference[0]
    settings.deepseek_user = "cine"
    page.reload()
    expect(trigger).to_be_visible()
    assert not loaded()
    open_panel(page)
    assert loaded() and not inference[0]
    settings.deepseek_user = "another"
    page.reload()
    expect(page.locator(".react-flow__node")).to_be_visible()
    expect(trigger).to_have_count(0)
    expect(page.locator(".tv-assistant")).to_have_count(0)
    assert not loaded()
    settings.deepseek_user = "cine"
    page.reload()
    expect(page.locator(".tv-assistant").get_by_role("textbox")).to_be_visible()
    assert not inference[0]


def test_lazy_engine_switch_preserves_results(studio, inference):
    calls, replies = inference
    client, path, *_ = studio
    page, panel, _ = assistant_chat(studio, ENGINES[0])

    def fetched(chunk):
        return page.evaluate(
            """prefix=>performance.getEntriesByType('resource').some(
          r=>new URL(r.name).pathname.startsWith('/assets/'+prefix+'-')&&r.name.endsWith('.js'))""",
            chunk,
        )

    assert not any(fetched(key) for key in ("ai", "pi", "deep"))
    first = add_text("character", -1, "邮差")
    replies.extend([edit_call("first", first), answer("角色已创建")])
    send_text(panel, "先写角色")
    expect(panel.locator("[data-role=assistant]")).to_contain_text("角色已创建")
    assert fetched("ai") and not fetched("pi")
    revision = client.get(path).json()["revision"]
    for i, chunk in enumerate(["pi", "deep"], 1):
        assert_pinned(page, panel)
        button(panel, "新对话").click()
        choose_engine(page, panel, ENGINES[i])
        assert not fetched(chunk) and len(calls) == 2 * i
        replies.extend([model_tool("inspect_canvas"), answer("只有原来的一项")])
        send_text(panel, "核对当前画布")
        expect(panel.locator("[data-role=assistant]")).to_contain_text("只有原来的一项")
        assert fetched(chunk) and len(calls) == 2 * i + 2
        assert "角色已创建" not in json.dumps(calls[-2], ensure_ascii=False)
        assert client.get(path).json()["revision"] == revision
        assert not tool_report(calls[-1])["products"]
        assert len(tool_report(calls[-1])["nodes"]) == 2
    button(panel, "切换对话").click()
    page.get_by_role("menuitemradio", name="先写角色").click()
    expect(button(panel, "执行引擎")).to_have_text(ENGINES[0])
    assert_pinned(page, panel)
    replies.extend(
        [edit_call("check", first | {"text": "邮差！"}, relation="resume"), answer("已核对")]
    )
    send_text(panel, "继续核对")
    expect(panel.locator("[data-role=assistant]").last).to_contain_text("已核对")
    assert "角色已创建" in json.dumps(calls[-2], ensure_ascii=False)
    assert not tool_report(calls[-1])["written"] and client.get(path).json()["revision"] == revision


def test_failed_engine_import_never_falls_back(studio, inference):
    calls, replies = inference
    page, panel, _ = assistant_chat(studio, ENGINES[1])
    page.route("**/assets/pi-*.js", lambda route: route.abort())
    send_text(panel, "讨论这幕")
    expect(panel.get_by_role("alert")).to_contain_text("新建对话")
    expect(panel.get_by_role("textbox")).to_have_value("讨论这幕")
    assert not calls
    assert_pinned(page, panel)
    button(panel, "新对话").click()
    choose_engine(page, panel, ENGINES[0])
    expect(panel.get_by_role("textbox")).to_have_value("")
    panel.get_by_role("textbox").fill("另问一次")
    replies.append(answer("雨夜"))
    button(panel, "发送").click()
    expect(panel.locator("[data-role=assistant]")).to_contain_text("雨夜")
    assert len(calls) == 1


@pytest.mark.parametrize("engine", ENGINES)
def test_stop_after_save_then_reload(studio, engine, inference):
    calls, replies = inference
    client, path, *_ = studio
    page, panel, _ = assistant_chat(studio, engine)
    replies.append(edit_call("one", add_text("character", -1, "邮差")))
    held = []

    def intercept(route):
        if route.request.post_data_json["rounds"]:
            held.append(route)
        else:
            route.continue_()

    page.route("**/assistant", intercept)
    with page.expect_request(
        lambda req: req.url.endswith("/assistant") and req.post_data_json["rounds"] != []
    ):
        send_text(panel, "人物后面还要写道具")
    button(panel, "停止").click()
    expect(panel.locator("[data-role=assistant]")).to_contain_text("已停止")
    held[0].abort()
    page.unroute("**/assistant", intercept)
    saved = client.get(path).json()
    assert len(saved["graph"]["nodes"]) == 2
    page.reload()
    open_panel(page)
    expect(button(panel, "执行引擎")).to_have_text(engine)
    expect(panel.locator("details")).to_have_count(1)
    assert len(calls) == 1
    replies.extend(
        [
            edit_call(
                "resume",
                add_text("character", -1, "邮差。"),
                add_text("prop", -2, "伞"),
                relation="resume",
            ),
            answer("已补齐"),
        ]
    )
    send_text(panel, "把刚才的做完")
    expect(panel.locator("[data-role=assistant]").last).to_contain_text("已补齐")
    result = client.get(path).json()
    assert result["revision"] == saved["revision"] + 1
    assert [n["text"] for n in result["graph"]["nodes"]][1:] == ["邮差", "伞"]


@pytest.mark.parametrize("engine", ENGINES)
def test_send_sampled_media(studio, inference, small_mp4, engine):
    client, *_ = studio
    calls, replies = inference
    image_id = asset(client, image_bytes("orange", (1500, 750)))
    movie_id = asset(client, small_mp4, "片段.mp4")
    nodes = [
        node("text", name="脚本", text="开场", x=10, y=320),
        node("image", name="灯光", assetId=image_id, x=400, y=320),
        node("video", name="片段", assetId=movie_id, x=780, y=320),
        node("text", name="注释", text="不选中不得读取", x=1080, y=320),
    ]
    page = open_editor(studio, 1440, nodes)
    page.locator(".react-flow__node").first.click()
    page.keyboard.press("Control+a")
    panel = open_panel(page)
    strip = panel.locator(".tv-reference-trigger")
    expect(strip).to_have_count(4)
    strip.last.click()
    button(page, "移除引用").click()
    expect(strip).to_have_count(3)
    choose_engine(page, panel, engine)
    assert not calls
    replies.append(answer("已检查取样"))
    send_text(panel, "根据画面给出建议")
    expect(panel).to_contain_text("已检查取样", timeout=12000)
    assert len(calls) == 1
    sent = json.dumps(calls, ensure_ascii=False)
    assert all(
        value not in sent for value in [image_id, movie_id, "不选中不得读取", "/api/v1/assets"]
    )
    assert "开场" in sent
    parts = calls[0]["messages"][-1]["content"]
    stamps = [p["text"] for p in parts if p["type"] == "text" and " ms" in p["text"]]
    assert len(stamps) == len(set(stamps)) == 2 and all(s.startswith("引用 3 @") for s in stamps)
    frames = [p["image_url"]["url"] for p in parts if p["type"] == "image_url"]
    assert len(frames) == 3
    for index, uri in enumerate(frames):
        header, data = uri.split(",")
        assert header == "data:image/jpeg;base64"
        with Image.open(BytesIO(base64.b64decode(data, validate=True))) as picture:
            assert picture.format == "JPEG"
            assert max(picture.size) <= 1024
            assert picture.width / picture.height == pytest.approx(
                2 if not index else 4 / 3, abs=0.01
            )


@pytest.mark.parametrize("width", [1280, 320])
def test_tv_image_prompt_uses_only_selected_output(studio, inference, width, tmp_path):
    client, path, *_ = studio
    calls, replies = inference
    workflow = assistant_workflow(client)
    source = node(
        "image", name="候选", workflow=choice(workflow, values={"prompt": "原始描述"}), x=50, y=280
    )
    other = node("text", name="旁注", text="这段话不能外发", x=460, y=300)
    tv = save_canvas(client, client.get(path).json(), [source, other]).raise_for_status().json()
    prior = start(client, tv, source, workflow).raise_for_status().json()
    complete_official_outputs(
        client,
        prior,
        [
            ("first.png", image_bytes("red")),
            ("second.png", image_bytes("blue", (1500, 750))),
        ],
    )
    connect_image_machine(client, {}, "qwen-inpaint", "重绘工作机")
    page = open_editor(studio, width)
    page.set_default_timeout(6000)
    page.locator(".react-flow__node").first.click()
    button(page, "下一份成品").click()
    expect(page.locator(".tv-save-status")).to_have_text("已保存")
    expect(page.locator(".tv-material[data-selected=true] .tv-caption-button")).to_have_text(
        source["name"]
    )
    page.screenshot(path=tmp_path / "toolbar.png", animations="disabled")
    button(page, "图片工具").click()
    expect(page.locator(".tv-tools-panel footer")).not_to_contain_text(source["name"])
    thumb = page.locator(".tv-tools-panel footer .tv-reference-trigger")
    expect(thumb).to_be_in_viewport()
    if width > 700:
        assistant = open_panel(page)
        expect(assistant.locator("footer")).not_to_contain_text(source["name"])
        other_thumb = assistant.locator(".tv-reference-trigger")
        expect(other_thumb).to_be_in_viewport()
        assert thumb.locator("img").get_attribute("src") == other_thumb.locator(
            "img"
        ).get_attribute("src")
    page.screenshot(path=tmp_path / "selected.png", animations="disabled")
    thumb.click()
    card = page.locator(".tv-reference-card[data-pinned]")
    expect(card.locator(".tv-reference-heading")).to_have_text(source["name"])
    expect(button(card, "查看原图")).to_be_visible()
    expect(button(card, "移除引用")).to_be_visible()
    button(card, "定位来源").click()
    if width <= 700:
        button(page, "图片工具").click()
    button(page, "图片提示词反推").click()
    dialog = page.get_by_role("dialog", name="图片提示词反推")
    expect(dialog).to_be_visible()
    expect(dialog.get_by_text(source["name"], exact=True)).to_be_visible()
    assert not calls
    replies.append(answer("蓝色画面"))
    button(dialog, "开始反推").click()
    output = dialog.get_by_role("textbox")
    expect(output).to_have_value("蓝色画面")
    assert len(calls) == 1 and not calls[0].get("tools")
    sent = json.dumps(calls, ensure_ascii=False)
    assert all(
        text not in sent for text in ("原始描述", "这段话不能外发", "/api/v1/", source["id"])
    )
    parts = calls[0]["messages"][-1]["content"]
    (uri,) = [p["image_url"]["url"] for p in parts if p["type"] == "image_url"]
    with Image.open(BytesIO(base64.b64decode(uri.split(",")[1], validate=True))) as frame:
        assert frame.format == "JPEG" and max(frame.size) <= 1024
        assert frame.getpixel((0, 0))[2] > 240
    output.fill("改为深蓝色")
    page.screenshot(path=tmp_path / "describe.png", animations="disabled")
    assert dialog.evaluate("e=>e.scrollWidth <= e.clientWidth")
    expect(button(dialog, "新建文本节点")).to_be_in_viewport()
    expect(dialog.get_by_role("heading", name="图片提示词反推")).to_be_in_viewport()
    assert len(client.get("/api/v1/tasks").json()["items"]) == 1
    if width > 700:
        button(dialog, "新建文本节点").click()
        expect(page.locator(".react-flow__node")).to_have_count(3)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        graph = client.get(path).json()["graph"]
        text = graph["nodes"][-1]
        assert text["text"] == "改为深蓝色"
        assert [(e["source"], e["target"]) for e in graph["edges"]] == [(source["id"], text["id"])]
        button(page, "撤销").click()
        expect(page.locator(".react-flow__node")).to_have_count(2)
    else:
        button(dialog, "用于重绘").click()
        panel = page.get_by_role("region", name="局部重绘")
        expect(panel.get_by_role("group", name="遮罩画布")).to_be_visible()
        page.screenshot(path=tmp_path / "inpaint.png", animations="disabled")
        field = panel.get_by_role("textbox", name="修改要求")
        expect(field).to_have_value("改为深蓝色")
        field.fill("")
        expect(field).to_have_value("")
        field.fill("改为藏青色")
        submit = button(panel, "生成")
        expect(submit).to_be_disabled()
        panel.get_by_role("group", name="遮罩画布").click()
        expect(submit).to_be_enabled()
        assert len(client.get("/api/v1/tasks").json()["items"]) == 1
        submit.click()
        expect(panel.get_by_text("排队中", exact=False).first).to_be_visible()
        tasks = client.get("/api/v1/tasks").json()["items"]
        assert len(tasks) == 2 and tasks[0]["status"] == "queued"
        assert tasks[0]["inputValues"][field_id("instruction", "string_b")] == "改为藏青色"
        history = client.get("/api/v1/tasks", params={"tv_id": tv["id"]}).raise_for_status().json()
        assert [task["id"] for task in history["items"]] == [task["id"] for task in tasks]
        assert client.get(path).json()["tasks"][source["id"]]["id"] == prior["id"]


@pytest.mark.parametrize("width", [1280, 320])
@pytest.mark.parametrize("small_mp4", [True], indirect=True)
def test_tv_video_prompt_samples_and_reuses_text(studio, inference, small_mp4, width, tmp_path):
    client, path, *_ = studio
    calls, replies = inference
    movie = asset(client, small_mp4, "参考片.mp4")
    generate = width > 700
    if generate:
        workflow = reference_workflow(client)
        client.put(
            "/api/v1/tvs/default-workflows/video", json={"selection": choice(workflow)}
        ).raise_for_status()
    source = node("video", name="参考片", assetId=movie, x=50, y=280)
    other = node("text", text="不发送这条旁注", x=470, y=300)
    page = open_editor(studio, width, [source, other])
    page.get_by_role("article", name="参考片", exact=True).click()
    button(page, "视频工具").click()
    button(page, "视频提示词反推").click()
    dialog = page.get_by_role("dialog", name="视频提示词反推")
    direction = dialog.get_by_role("radiogroup", name="反推内容")
    for label in ["完整描述", "人物动作", "镜头运动", "画面风格"]:
        expect(direction.get_by_role("radio", name=label)).to_be_in_viewport(ratio=1)
    expect(direction.get_by_role("radio", name="完整描述")).to_be_checked()
    expect(dialog.locator("video")).to_be_visible()
    expect(dialog.get_by_text("参考片", exact=True)).to_have_count(0)
    expect(dialog.locator(".tv-describe-frames button")).to_have_count(4)
    frames = dialog.locator(".tv-describe-frames img")
    expect(frames.first).to_have_css("object-fit", "cover")
    assert frames.evaluate_all("""images => {
        const rects = images.map(image => image.getBoundingClientRect());
        return rects.every((box, i) => box.width > 0 &&
            (!i || Math.abs(rects[i - 1].right - box.left) < 0.5));
    }""")
    count = dialog.get_by_role("slider", name="抽帧数量")
    expect(count).to_have_attribute("aria-valuenow", "4")
    expect(count).to_be_in_viewport(ratio=1)
    expect(button(dialog, "开始反推")).to_be_in_viewport(ratio=1)
    page.screenshot(path=tmp_path / "before.png", animations="disabled")
    assert dialog.evaluate("e=>e.scrollWidth <= e.clientWidth")
    help_button = button(dialog, "视频提示词反推提示")
    if width > 700:
        help_button.hover()
    else:
        help_button.tap()
    expect(page.locator(".ui-help")).to_contain_text("不会发送原视频和音轨")
    frame = button(dialog, "查看 0:01.250 的原画面")
    frame.click()
    expect(dialog.locator("video")).to_have_js_property("currentTime", 1.25)
    expect(dialog.locator("video")).to_have_js_property("paused", True)
    expect(frame).to_have_attribute("aria-pressed", "true")
    assert not calls
    replies.append(answer("蓝色背景，固定镜头"))
    button(dialog, "开始反推").click()
    prompt = dialog.get_by_role("textbox")
    expect(prompt).to_have_value("蓝色背景，固定镜头", timeout=12000)
    assert len(calls) == 1 and not calls[0].get("tools")
    sent = json.dumps(calls, ensure_ascii=False)
    assert all(
        value not in sent
        for value in [
            movie,
            source["id"],
            "不发送这条旁注",
            "参考片",
            "/api/v1/",
            "data:video",
            "data:audio",
        ]
    )
    parts = calls[0]["messages"][-1]["content"]
    stamps = [p["text"] for p in parts if p["type"] == "text" and " ms" in p["text"]]
    assert stamps == [f"引用 1 @ {ms} ms" for ms in (250, 750, 1250, 1750)]
    images = [p["image_url"]["url"] for p in parts if p["type"] == "image_url"]
    assert len(images) == len(stamps)
    for uri in images:
        with Image.open(BytesIO(base64.b64decode(uri.split(",")[1], validate=True))) as image:
            assert image.format == "JPEG" and max(image.size) <= 1024
            assert image.getpixel((0, 0))[2] > 240

    prompt.fill("暮蓝色背景，固定镜头")
    expect(button(dialog, "复制提示词")).to_be_enabled()
    page.screenshot(path=tmp_path / "result.png", animations="disabled")
    assert dialog.evaluate("e=>e.scrollWidth <= e.clientWidth")
    expect(dialog.get_by_role("heading", name="视频提示词反推")).to_be_in_viewport()
    expect(button(dialog, "新建文本节点")).to_be_in_viewport(ratio=1)
    expect(button(dialog, "用于视频生成")).to_be_in_viewport(ratio=1)
    button(dialog, "保存到提示词库").click()
    preset = page.get_by_role("dialog", name="保存到提示词库")
    expect(preset.get_by_role("textbox", name="提示词内容")).to_have_value("暮蓝色背景，固定镜头")
    button(preset, "关闭").click()

    direction.get_by_role("radio", name="镜头运动").click()
    expect(prompt).not_to_be_visible()
    assert len(calls) == 1
    replies.append(answer("镜头静止"))
    button(dialog, "开始反推").click()
    expect(prompt).to_have_value("镜头静止")
    assert len(calls) == 2
    second = calls[-1]["messages"][-1]["content"]
    assert "只描述镜头运动" in json.dumps(second, ensure_ascii=False)
    assert "暮蓝色背景" not in json.dumps(second, ensure_ascii=False)
    assert [p["image_url"]["url"] for p in second if p["type"] == "image_url"] == images
    direction.get_by_role("radio", name="完整描述").click()
    expect(prompt).to_have_value("暮蓝色背景，固定镜头")
    count.press("ArrowRight")
    expect(dialog.locator(".tv-describe-frames button")).to_have_count(5)
    expect(prompt).not_to_be_visible()
    count.press("ArrowLeft")
    expect(dialog.locator(".tv-describe-frames button")).to_have_count(4)
    expect(prompt).to_have_value("暮蓝色背景，固定镜头")
    button(dialog, "用于视频生成" if generate else "新建文本节点").click()
    expect(dialog).not_to_be_visible()
    expect(page.locator(".tv-save-status")).to_have_text("已保存")
    graph = client.get(path).json()["graph"]
    text, *targets = graph["nodes"][2:]
    assert text["kind"] == "text" and text["text"] == "暮蓝色背景，固定镜头"
    assert text["name"] == "视频提示词反推"
    edges = [(source["id"], text["id"])]
    if generate:
        (target,) = targets
        assert target["kind"] == "video" and target["assetId"] is None
        edges.append((text["id"], target["id"]))
        expect(page.locator(".react-flow__node.selected")).to_have_attribute(
            "data-id", target["id"]
        )
        panel = page.get_by_role("region", name="生成面板")
        panel.get_by_role("button", name="本次参数").click()
        params = page.get_by_role("dialog", name="本次参数")
        expect(params.locator(".tv-linked-text")).to_have_text("暮蓝色背景，固定镜头")
        button(params, "关闭").click()
    else:
        assert not targets
    assert [(e["source"], e["target"]) for e in graph["edges"]] == edges
    assert not client.get("/api/v1/tasks").json()["items"] and len(calls) == 2
    button(page, "撤销").click()
    expect(page.locator(".react-flow__node")).to_have_count(2)


@pytest.mark.parametrize("width, w, h", [(1280, 96, 64), (320, 64, 96)])
def test_tv_video_prompt_sends_all_50_frames(studio, inference, settings, tmp_path, width, w, h):
    # 逐帧变亮的两秒视频。检查模型实际收到的画面，避免仅扩大预览范围。
    clip = tmp_path / "ramp.mp4"
    subprocess.run(
        [
            settings.ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            f"color=black:s={w}x{h}:r=25:d=2,geq=lum='16+4*N':cb=128:cr=128",
            "-c:v",
            "libx264",
            "-crf",
            "1",
            str(clip),
        ],
        check=True,
    )
    calls, replies = inference
    movie = asset(studio[0], clip.read_bytes(), "渐亮.mp4")
    source = node("video", name="渐亮", assetId=movie, x=50, y=280)
    page = open_editor(studio, width, [source])
    page.get_by_role("article", name="渐亮", exact=True).click()
    button(page, "视频工具").click()
    button(page, "视频提示词反推").click()
    dialog = page.get_by_role("dialog", name="视频提示词反推")
    count = dialog.get_by_role("slider", name="抽帧数量")
    expect(count).to_have_attribute("aria-valuemin", "2")
    expect(count).to_have_attribute("aria-valuemax", "50")
    count.press("End")
    frames = dialog.locator(".tv-describe-frames button")
    expect(frames).to_have_count(50, timeout=15000)
    stamps = frames.all_text_contents()
    assert stamps == [f"0:{ms // 1000:02d}.{ms % 1000:03d}" for ms in range(20, 2000, 40)]
    frames.last.click()
    expect(dialog.locator("video")).to_have_js_property("currentTime", 1.98)
    expect(count).to_have_attribute("aria-valuenow", "50")
    expect(button(dialog, "开始反推")).to_be_in_viewport(ratio=1)
    assert dialog.evaluate("e=>e.scrollWidth<=e.clientWidth")
    page.screenshot(path=tmp_path / "fifty.png", animations="disabled")
    assert not calls
    replies.append(answer("画面逐渐变亮"))
    button(dialog, "开始反推").click()
    expect(dialog.get_by_role("textbox")).to_have_value("画面逐渐变亮")
    assert len(calls) == 1 and not calls[0].get("tools")
    parts = calls[0]["messages"][-1]["content"]
    images = [p["image_url"]["url"] for p in parts if p["type"] == "image_url"]
    assert len(images) == 12
    levels = []
    for i, uri in enumerate(images, 1):
        with Image.open(BytesIO(base64.b64decode(uri.split(",")[1], validate=True))) as image:
            assert image.format == "JPEG" and max(image.size) <= 1024
            across, down = image.width // w, image.height // h
            assert across == 1 or down == 1
            start = len(levels)
            for y in range(down):
                for x in range(across):
                    levels.append(image.getpixel((x * w + w // 2, y * h + h // 2))[0])
            assert f"{i}. " + ", ".join(stamps[start : len(levels)]) in parts[-1]["text"]
    assert len(levels) == 50 and levels == sorted(set(levels))


@pytest.fixture
def three_shots(settings, tmp_path):
    clip = tmp_path / "three.mp4"
    subprocess.run(
        [
            settings.ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=red:s=320x180:r=25:d=1[r];color=blue:s=320x180:r=25:d=1[b];"
            "color=yellow:s=320x180:r=25:d=1[y];[r][b][y]concat=n=3:v=1:a=0",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=450:duration=3",
            "-c:v",
            "libx264",
            "-c:a",
            "aac",
            str(clip),
        ],
        check=True,
    )
    return clip.read_bytes()


@pytest.mark.parametrize("width", [1440, 390])
def test_tv_shot_analysis(studio, inference, three_shots, tmp_path, width):
    client, path, *_ = studio
    calls, replies = inference
    movie = asset(client, three_shots, "三色参考.mp4")
    source = node("video", name="三色参考", assetId=movie, x=50, y=280)
    other = node("text", text="无关旁注", x=510, y=260)
    page = open_editor(studio, width, [source, other])
    page.set_default_timeout(6500)
    page.get_by_role("article", name="三色参考", exact=True).click()
    button(page, "视频工具").click()
    button(page, "逐帧拉片").click()
    dialog = page.get_by_role("dialog", name="逐帧拉片")
    expect(dialog.get_by_text("逐帧检测 · 75 帧")).to_be_visible()
    expect(button(dialog, "分析 3 镜")).to_be_in_viewport(ratio=1)
    expect(button(dialog, "写入画布 (3)")).to_be_disabled()
    assert dialog.evaluate("e=>e.scrollWidth<=e.clientWidth")
    page.screenshot(path=tmp_path / "before.png", animations="disabled")
    assert not calls
    video = dialog.locator("video")
    strip = dialog.locator(".tv-shot-strip")
    expect(dialog.get_by_role("radio", name="全片", exact=True)).to_be_checked()
    for timecode in ["0:00.000", "0:01.000", "0:02.000"]:
        expect(button(strip, f"查看 {timecode} 的原画面")).to_have_count(1)
    first_card = dialog.locator(".tv-shot-card").first
    expect(first_card.locator("img")).to_have_count(3)
    button(first_card, "查看 0:00.480 的原画面").click()
    expect(video).to_have_js_property("currentTime", 0.48)
    dialog.get_by_role("radio", name="逐帧", exact=True).click()
    expect(button(strip, "查看 0:00.480 的原画面")).to_have_attribute("aria-pressed", "true")
    assert strip.locator("button").count() < 25
    before = strip.evaluate("e=>e.scrollWidth")
    button(dialog, "放大").click()
    assert strip.evaluate("e=>e.scrollWidth") > before
    strip.evaluate("e=>e.scrollLeft=e.scrollWidth")
    last_frame = button(strip, "查看 0:00.960 的原画面")
    expect(last_frame.locator("img")).to_be_visible()
    last_frame.click()
    expect(video).to_have_js_property("currentTime", 0.96)
    expect(button(strip, "查看 0:01.000 的原画面")).to_have_count(0)
    button(dialog, "下一帧").click()
    expect(button(strip, "查看 0:01.000 的原画面")).to_have_attribute("aria-pressed", "true")
    button(dialog, "缩小").click()
    dialog.get_by_role("radio", name="全片", exact=True).click()
    assert not calls
    button(dialog, "镜头 2").click()
    expect(video).to_have_js_property("currentTime", 1)
    button(dialog, "播放").click()
    expect(video).to_have_js_property("paused", False)
    expect(video).to_have_js_property("paused", True)
    expect(video).to_have_js_property("currentTime", 1.96)
    button(dialog, "镜头 2").click()
    button(dialog, "上一帧").click()
    expect(video).to_have_js_property("currentTime", 0.96)
    button(dialog, "下一帧").click()
    expect(video).to_have_js_property("currentTime", 1)
    button(dialog, "合并前镜").click()
    expect(button(dialog, "分析 2 镜")).to_be_enabled()
    dialog.get_by_role("slider").press("Home")
    dialog.get_by_role("slider").press("ArrowRight")
    expect(video).to_have_js_property("currentTime", 0.04)
    dialog.get_by_role("slider").press("ArrowLeft")
    expect(video).to_have_js_property("currentTime", 0)
    button(dialog, "下一帧").click()
    expect(video).to_have_js_property("seeking", False)
    button(dialog, "添加切点").click()
    expect(button(dialog, "分析 3 镜")).to_be_enabled()
    expect(dialog.get_by_text("0:00.000 – 0:00.040")).to_be_visible()
    expect(first_card.locator(".tv-shot-thumbnail")).to_have_count(1)
    expect(button(strip, "查看 0:00.040 的原画面")).to_have_count(1)
    dialog.get_by_role("checkbox", name="选择镜头 2").click()
    button(dialog, "镜头 1").click()
    replies.extend(
        [
            answer('[{"id":1,"text":"漏掉一镜"}]'),
            answer('[{"id":3,"text":"黄色画面"},{"id":1,"text":"红色闪切"}]'),
        ]
    )
    button(dialog, "分析 2 镜").click()
    expect(dialog.get_by_role("alert")).to_contain_text("不匹配")
    assert len(calls) == 1
    notes = dialog.get_by_role("textbox", name="镜头分析")
    expect(notes).to_have_value("")
    button(dialog, "分析 2 镜").click()
    expect(notes).to_have_value("红色闪切")
    assert len(calls) == 2 and all(not c.get("tools") for c in calls)
    sent = json.dumps(calls, ensure_ascii=False)
    assert "comfyshop-shot-analysis" in sent
    assert all(
        x not in sent
        for x in [
            movie,
            source["id"],
            "三色参考",
            "无关旁注",
            "data:video",
            "data:audio",
            "/api/v1/",
        ]
    )
    parts = calls[0]["messages"][-1]["content"]
    assert [p["text"] for p in parts if p["type"] == "text" and " ms" in p["text"]] == [
        f"引用 1 @ {ms} ms" for ms in [20, 2020, 2500, 2980]
    ]
    assert len([p for p in parts if p["type"] == "image_url"]) == 4
    notes.fill("修订的短镜头")
    button(dialog, "镜头 3").click()
    expect(notes).to_have_value("黄色画面")
    page.screenshot(path=tmp_path / "analysis.png", animations="disabled")
    button(dialog, "写入画布 (2)").click()
    expect(dialog).to_have_count(0)
    expect(page.locator(".tv-group")).to_have_count(1)
    expect(page.locator(".tv-save-status")).to_have_text("已保存")
    graph = client.get(path).json()["graph"]
    original, comment, first, last, group = graph["nodes"]
    assert original["assetId"] == movie and comment["text"] == "无关旁注"
    assert first["parentId"] == last["parentId"] == group["id"] and first["y"] < last["y"]
    assert "修订的短镜头" in first["text"] and "0:02.000" in last["text"]
    assert {(e["source"], e["target"]) for e in graph["edges"]} == {
        (source["id"], n["id"]) for n in [first, last]
    }
    page.keyboard.press("Control+z")
    expect(page.locator(".tv-group")).to_have_count(0)
    assert len(calls) == 2


def test_tv_shot_long_portrait_strip(studio, inference, settings, tmp_path):
    # 十秒长镜后接 31 个仅一帧的切换，末帧超出首屏与首帧预热范围。
    video = tmp_path / "portrait.mp4"
    subprocess.run(
        [
            settings.ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=blue:s=90x160:r=25:d=11.24,drawbox=color=red:t=fill:enable='gte(n,250)*not(mod(n,2))'",
            "-c:v",
            "libx264",
            str(video),
        ],
        check=True,
    )
    client, *_ = studio
    original = asset(client, video.read_bytes(), "竖屏.mp4")
    page = open_editor(studio, 390, [node("video", name="竖屏", assetId=original, x=45, y=170)])
    page.get_by_role("article", name="竖屏", exact=True).click()
    button(page, "视频工具").click()
    button(page, "逐帧拉片").click()
    dialog = page.get_by_role("dialog", name="逐帧拉片")
    expect(button(dialog, "分析 32 镜")).to_be_enabled(timeout=15000)
    strip = dialog.locator(".tv-shot-strip")
    player = dialog.locator("video")
    dialog.get_by_role("radio", name="逐帧", exact=True).click()
    assert strip.locator("button").count() < 15
    strip.evaluate("e=>e.scrollLeft=e.scrollWidth")
    end = button(strip, "查看 0:09.960 的原画面")
    expect(end.locator("img")).to_be_visible()
    end.click()
    expect(player).to_have_js_property("currentTime", 9.96)
    expect(dialog.get_by_text("本镜 250 / 250 帧")).to_be_visible()
    dialog.get_by_role("radio", name="全片", exact=True).click()
    strip.evaluate("e=>e.scrollLeft=e.scrollWidth")
    final = button(strip, "查看 0:11.200 的原画面")
    image = final.locator("img")
    expect(image).to_be_visible()
    expect(image).to_have_css("object-fit", "contain")
    assert image.evaluate("""async e => {
      await e.decode();
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.drawImage(e,0,0,1,1);
      return e.naturalHeight>e.naturalWidth && ctx.getImageData(0,0,1,1).data[0]>220;
    }""")
    final.click()
    expect(player).to_have_js_property("currentTime", 11.2)
    dialog.get_by_role("radio", name="逐帧", exact=True).click()
    expect(strip.locator("button")).to_have_count(1)
    expect(button(strip, "查看 0:11.200 的原画面")).to_be_visible()
    assert not inference[0]


def test_tv_shot_reference_from_library(studio, inference, three_shots):
    client, path, *_ = studio
    original = upload_edit_source(client, "三色参考.mp4", three_shots)
    page = open_editor(studio, 1320)
    button(page, "全部功能").click()
    button(page, "逐帧拉片").click()
    button(page, "使用 三色参考.mp4").click()
    dialog = page.get_by_role("dialog", name="逐帧拉片")
    button(dialog, "镜头 2").click()
    expect(dialog.locator("video")).to_have_js_property("currentTime", 1)
    expect(page.locator(".tv-save-status")).to_have_text("已保存")
    uploads = []
    page.on(
        "request",
        lambda req: (
            uploads.append(req.url) if "/assets/" in req.url and req.method == "PUT" else None
        ),
    )
    for i, (label, kind) in enumerate(
        [("提取当前帧", "image"), ("提取原声", "audio"), ("提取片段", "video")], 1
    ):
        with page.expect_response(
            lambda r: r.url.endswith(path) and r.request.method == "PUT", timeout=14000
        ) as saved:
            button(dialog, label).click()
        graph = saved.value.json()["graph"]
        source, *refs = graph["nodes"]
        assert source["assetId"] == original["id"]
        assert len(uploads) == len(refs) == len(graph["edges"]) == i
        ref = refs[-1]
        assert ref["kind"] == kind
        assert graph["edges"][-1]["source"] == source["id"]
        assert graph["edges"][-1]["target"] == ref["id"]
        url = f"/api/v1/assets/{ref['assetId']}"
        if kind == "image":
            with Image.open(BytesIO(client.get(url + "/file").raise_for_status().content)) as image:
                assert image.size == (320, 180) and image.getpixel((0, 0))[2] > 220
        else:
            media = client.get(url).raise_for_status().json()["media"]
            assert media["durationMs"] == pytest.approx(1000, abs=65)
    button(dialog, "关闭").click()
    assert not inference[0]


@pytest.mark.parametrize("width", [1440, 320])
def test_tv_shot_display_preferences(studio, inference, three_shots, tmp_path, width):
    client, path, origin, browser, auth = studio
    movie = asset(client, three_shots, "三色参考.mp4")
    source = node("video", name="三色参考", assetId=movie, x=50, y=280)
    save_canvas(client, client.get(path).json(), [source]).raise_for_status()
    page = open_tv_gallery(browser, origin, auth, width, 854, mobile=width <= 700)
    for theme, pixels, glass in [("dark", 0, 0), ("light", 14, 50), ("dark", 24, 100)]:
        page.evaluate(
            """([theme,radius,glass])=>{
          localStorage.setItem('comfyshop.radius',radius+'px');
          localStorage.setItem('comfyshop.glass',glass);
          localStorage.setItem('comfyshop.theme',theme);
        }""",
            [theme, pixels, glass],
        )
        page.goto(origin + "/tv/" + path.split("/")[-1])
        expect(page.locator("html")).to_have_attribute("data-theme", theme)
        page.get_by_role("article", name="三色参考", exact=True).click()
        button(page, "视频工具").click()
        button(page, "逐帧拉片").click()
        dialog = page.get_by_role("dialog", name="逐帧拉片")
        expect(button(dialog, "分析 3 镜")).to_be_in_viewport(ratio=1)
        card = dialog.locator(".tv-shot-card").first
        video = dialog.locator("video")
        rail = dialog.locator(".tv-shot-strip .media-filmstrip-frames").first
        expect(rail.locator("img").first).to_be_visible()
        expect(card.locator("img")).to_have_count(3)
        for image in [card.locator("img").first, rail.locator("img").first]:
            expect(image).to_have_css("object-fit", "contain")
        for item in [
            dialog,
            video,
            card,
            card.locator("img").first,
            rail,
            dialog.get_by_role("textbox"),
            button(dialog, "分析 3 镜"),
        ]:
            expect(item).to_have_css("border-top-left-radius", f"{pixels}px")
        for item in [video, card, card.locator("img").first, rail]:
            expect(item).to_have_css("backdrop-filter", "none")
        expect(dialog).to_have_css(
            "backdrop-filter", "none" if glass <= 50 else "blur(48px) saturate(0.45)"
        )
        assert dialog.evaluate(
            """d=>[d,...d.querySelectorAll('header,.tv-shot-main,.tv-shot-card,footer')].every(e=>e.scrollWidth<=e.clientWidth+1)"""
        )
        page.screenshot(path=tmp_path / f"{theme}-{glass}.png", animations="disabled")
        button(dialog, "全屏").click()
        expect(dialog).to_have_css("border-top-left-radius", "0px")
        expect(video).to_have_css("border-top-left-radius", "0px")
        expect(card).to_have_css("border-top-left-radius", f"{pixels}px")
        page.keyboard.press("Escape")
        expect(button(dialog, "全屏")).to_be_visible()
        if glass == 100:
            page.emulate_media(forced_colors="active")
            expect(dialog).to_have_css("backdrop-filter", "none")
        button(dialog, "关闭").click()
    assert not inference[0]


def test_tv_shot_team_sampled_review(studio, inference, three_shots):
    client, _, origin, browser, auth = studio
    team = client.post("/api/v1/teams", json={"name": "拉片组"}).raise_for_status().json()["id"]
    scope = {"workspace_team": team}
    path = canvas(client, **scope)
    movie = upload_edit_source(client, "原片.mp4", three_shots, "/api/v1/teams/" + team)
    source = node("video", name="原片", assetId=movie["id"], x=50, y=265)
    save_canvas(
        client, client.get(path, params=scope).json(), [source], scope=scope
    ).raise_for_status()
    page = open_tv_gallery(browser, origin, auth, 390, 840, mobile=True)
    page.add_init_script("Object.defineProperty(window, 'VideoDecoder', {value:undefined})")
    page.goto(origin + "/tv/" + path.split("/")[-1] + "?space=" + team)
    page.get_by_role("article", name="原片", exact=True).click()
    button(page, "视频工具").click()
    button(page, "逐帧拉片").click()
    dialog = page.get_by_role("dialog", name="逐帧拉片")
    expect(dialog.get_by_text("抽样 18 帧")).to_be_visible()
    expect(dialog.get_by_role("status").filter(has_text="可能漏掉短镜头")).to_be_visible()
    expect(dialog.get_by_role("radio", name="逐帧", exact=True)).to_have_count(0)
    dialog.get_by_role("radio", name="样本", exact=True).click()
    button(dialog, "下个样本").click()
    expect(button(dialog.locator(".tv-shot-strip"), "查看 0:00.167 的原画面")).to_have_attribute(
        "aria-pressed", "true"
    )
    button(dialog, "取消选择").click()
    dialog.get_by_role("checkbox", name="选择镜头 1").click()
    calls, replies = inference
    replies.append(answer('[{"id":1,"text":"固定机位"}]'))
    with page.expect_request(lambda r: path + "/assistant" in r.url) as request:
        button(dialog, "分析 1 镜").click()
    assert "workspace_team=" + team in request.value.url
    expect(dialog.get_by_role("textbox")).to_have_value("固定机位")
    with page.expect_response(
        lambda r: "/api/v1/teams/" + team + "/assets/" in r.url and r.request.method == "PUT"
    ):
        button(dialog, "提取当前帧").click()
    expect(button(dialog, "写入画布 (1)")).to_be_enabled()
    button(dialog, "写入画布 (1)").click()
    expect(page.locator(".tv-group")).to_have_count(1)
    expect(page.locator(".tv-save-status")).to_have_text("已保存")
    data = client.get(path, params=scope).raise_for_status().json()
    nodes = data["graph"]["nodes"]
    assert [n["kind"] for n in nodes] == ["video", "image", "text", "group"]
    assert nodes[2]["parentId"] == nodes[3]["id"] and "固定机位" in nodes[2]["text"]
    assert len(calls) == 1 and not data["tasks"]


def test_tv_video_prompt_from_library_retries_on_demand(studio, inference, small_mp4):
    client, path, *_ = studio
    calls, replies = inference
    source = upload_edit_source(client, "短片.mp4", small_mp4)
    page = open_editor(studio, 1280)
    button(page, "全部功能").click()
    button(page, "视频提示词反推").click()
    button(page, "使用 短片.mp4").click()
    dialog = page.get_by_role("dialog", name="视频提示词反推")
    dialog.get_by_role("radio", name="人物动作").click()
    count = dialog.get_by_role("slider", name="抽帧数量")
    count.press("End")
    expect(dialog.locator(".tv-describe-frames button")).to_have_count(50, timeout=15000)
    count.press("Home")
    expect(dialog.locator(".tv-describe-frames button")).to_have_count(2)
    assert not calls
    replies.extend([answer(""), answer("主体静止"), answer("纯蓝色调")])
    start_button = button(dialog, "开始反推")
    start_button.click()
    expect(dialog.get_by_role("alert")).to_contain_text("重试")
    assert len(calls) == 1
    start_button.click()
    expect(dialog.get_by_role("textbox")).to_have_value("主体静止")
    assert "人物动作" in json.dumps(calls[1], ensure_ascii=False)
    parts = calls[1]["messages"][-1]["content"]
    assert len([p for p in parts if p["type"] == "image_url"]) == 2
    assert [p["text"] for p in parts if p["type"] == "text" and " ms" in p["text"]] == [
        "引用 1 @ 50 ms",
        "引用 1 @ 150 ms",
    ]
    dialog.get_by_role("radio", name="画面风格").click()
    start_button.click()
    expect(dialog.get_by_role("textbox")).to_have_value("纯蓝色调")
    assert len(calls) == 3 and "画面风格" in json.dumps(calls[2], ensure_ascii=False)
    button(dialog, "关闭").click()
    expect(page.locator(".tv-save-status")).to_have_text("已保存")
    (original,) = client.get(path).json()["graph"]["nodes"]
    assert original["assetId"] == source["id"]


def test_over_limit_retains_input(studio, inference):
    image_id = asset(studio[0], image_bytes("red"))
    nodes = [
        node("image", assetId=image_id, name=f"画面{i}", x=20 + 280 * i, y=300) for i in range(13)
    ]
    page = open_editor(studio, 375, nodes)
    page.locator(".react-flow__node").first.click()
    page.keyboard.press("Control+a")
    panel = open_panel(page)
    expect(panel.locator(".tv-reference-trigger")).to_have_count(13)
    send_text(panel, "理解这些图片")
    expect(panel).to_contain_text("最多可发送 12")
    expect(panel).to_contain_text("画面12")
    expect(panel.get_by_role("textbox")).to_have_value("理解这些图片")
    assert not inference[0]


@pytest.mark.parametrize("engine", ENGINES)
def test_storyboard_then_manual_group(studio, inference, engine, tmp_path):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, script = assistant_chat(studio, engine)
    commands = []
    for i in [3, 2, 1, 4, 5]:
        commands.append(add_text("shot", -i, f"分镜{i}", index=i))
        commands.append(add_text("last", -10 - i, f"尾帧{i}", -i))
        commands.append(add_text("first", -5 - i, f"首帧{i}", -i))
    goals = [{key: entry[key] for key in ("source", "slot", "index")} for entry in commands]
    commands.append({"op": "arrange", "mode": "branches", "targets": "all", "fitText": True})
    replies.extend([edit_call("split", *commands, expected=goals), answer("故事板排好了")])
    send_text(panel, "拆成五镜，每镜各写首尾帧，按分镜顺序排列全图。")
    expect(panel).to_contain_text("故事板排好了", timeout=12000)
    data = client.get(path).json()["graph"]
    assert len(data["nodes"]) == 16 and len(data["edges"]) == 15
    nodes = {n["text"]: n for n in data["nodes"]}
    pairs = {(e["source"], e["target"]) for e in data["edges"]}
    shots = [nodes[f"分镜{i}"] for i in range(1, 6)]
    prior = None
    for i, shot in enumerate(shots, 1):
        a, b = nodes[f"首帧{i}"], nodes[f"尾帧{i}"]
        assert (script["id"], shot["id"]) in pairs
        assert {(shot["id"], a["id"]), (shot["id"], b["id"])} <= pairs
        assert nodes[script["text"]]["x"] < shot["x"] < a["x"] == b["x"]
        assert a["y"] + a["height"] <= b["y"] and a["y"] <= shot["y"] <= b["y"]
        assert prior is None or prior <= a["y"]
        prior = b["y"] + b["height"]
    select_shots(page, panel, shots)
    replies.extend(
        [
            edit_call("group", {"op": "group", "targets": "selection", "name": "五镜"}),
            answer("五镜已编组"),
        ]
    )
    send_text(panel, "只把我现在选中的编组")
    expect(panel).to_contain_text("五镜已编组")
    assert len(calls) == 4
    verify_group(client.get(path).json()["graph"], data, shots)
    page.screenshot(path=tmp_path / "story.png")
    button(page, "撤销").click()
    expect(page.locator(".react-flow__node")).to_have_count(16)
    expect(page.locator(".tv-save-status")).to_have_text("已保存")
    page.reload()
    expect(page.locator(".react-flow__node")).to_have_count(16)
    restored = client.get(path).json()["graph"]
    assert restored["nodes"] == data["nodes"] and restored["edges"] == data["edges"]


def select_shots(page, panel, shots):
    button(page, "适合画布").click()
    for i, shot in enumerate(shots):
        item = page.locator(f'.react-flow__node[data-id="{shot["id"]}"]')
        item.click(modifiers=["Shift"] if i else [], timeout=5000)
    expect(panel.locator(".tv-reference-trigger")).to_have_count(len(shots))


def verify_group(grouped, data, shots):
    assert len(grouped["nodes"]) == 17 and grouped["edges"] == data["edges"]
    (group,) = [n for n in grouped["nodes"] if n["kind"] == "group"]
    assert {n["id"] for n in grouped["nodes"] if n["parentId"] == group["id"]} == {
        n["id"] for n in shots
    }


def column_chat(studio, engine, *, distinct_names=True):
    client, path, *_ = studio
    root = node("text", name="外部", text="保持原位", x=15, y=310)
    group = node("group", name="雨夜", x=400, y=250, width=800, height=500)
    leaves = [
        node(
            "text",
            name=f"片段{i}" if distinct_names else "片段",
            text=("雨中小巷里的行人。" * i + "\n") * i,
            x=40 + i * 10,
            y=i * 40,
            width=208,
            height=85,
            parentId=group["id"],
        )
        for i in range(1, 7)
    ]
    page = open_editor(studio, 1440, [root, group, *leaves], [edge(root, n) for n in leaves])
    before = client.get(path).json()["graph"]
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    order = [8, 5, 4, 6, 3, 7]
    return page, panel, group, before, order


def verify_column(page, group, before, order, after):
    assert after["edges"] == before["edges"] and after["nodes"][0] == before["nodes"][0]
    assert after["nodes"][1]["name"] == "雨夜"
    items = sorted(
        [n for n in after["nodes"] if n["parentId"] == group["id"]], key=lambda n: n["y"]
    )
    assert [n["id"] for n in items] == [before["nodes"][i - 1]["id"] for i in order]
    assert len({n["x"] for n in items}) == 1
    assert all(a["y"] + a["height"] < b["y"] for a, b in zip(items, items[1:], strict=False))
    button(page, "适合画布").click()
    for n in items:
        p = page.locator(f'.react-flow__node[data-id="{n["id"]}"] .tv-material-body > p')
        expect(p).to_be_visible()
        assert p.evaluate(
            "e=>e.scrollHeight<=e.parentElement.clientHeight+1 && e.scrollWidth<=e.parentElement.clientWidth+1"
        ), n["name"]


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("distinct_names", [False, True])
def test_group_column_text_fit(studio, inference, engine, distinct_names):
    page, panel, group, before, order = column_chat(studio, engine, distinct_names=distinct_names)
    targets = [before["nodes"][i - 1]["name"] for i in order] if distinct_names else order
    if not distinct_names:
        inference[1].append(
            edit_call("ambiguous", {"op": "arrange", "mode": "column", "targets": ["片段"]})
        )
    inference[1].extend(
        [
            edit_call(
                "column", {"op": "arrange", "mode": "column", "targets": targets, "fitText": True}
            ),
            answer("已排为一列"),
        ]
    )
    send_text(panel, "按六、三、二、四、一、五顺序自适应并排成一列")
    expect(panel).to_contain_text("已排为一列", timeout=12000)
    if not distinct_names:
        assert tool_report(inference[0][1])["error"] == "use_ref_for_missing_or_ambiguous_name"
    assert last_metrics(page)["writes"] == 1
    verify_column(page, group, before, order, studio[0].get(studio[1]).json()["graph"])
    assert tool_report(inference[0][-1])["effects"][-1]["objects"] == order


def frames_chat(studio, engine):
    prompts = [
        node("text", name="首帧", text="清晨的纸船", x=80, y=200),
        node("text", name="尾帧", text="黄昏的纸船", x=80, y=520),
    ]
    page = open_editor(studio, 1440, prompts)
    page.locator(".react-flow__node").first.click()
    page.keyboard.press("Control+a")
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    return page, panel, prompts


def verify_bindings(prompts, targets, graph, workflow):
    for source, target in zip(prompts, targets, strict=True):
        settings = target["workflow"]
        assert (
            settings["versionId"] == workflow["versionId"]
            and settings["workflowId"] == workflow["id"]
        )
        assert settings["values"] == {"ratio": "16:9"}
        assert {
            "id": settings["bindings"]["prompt"],
            "source": source["id"],
            "target": target["id"],
        } in graph["edges"]


def assistant_workflow(client, key="tv-story-frames"):
    body = workflow_body(
        key,
        [
            {
                "name": "prompt",
                "kind": "string",
                "label": "提示词",
                "default": "",
                "multiline": True,
            },
            {
                "name": "ratio",
                "kind": "choice",
                "label": "比例",
                "choices": ["1:1", "16:9", "3:2", "9:16"],
                "default": "1:1",
            },
        ],
        operation="image",
        config={"parameters": {"prompt": "prompt", "ratio": "ratio"}},
    )
    body["name"] = body["graph"]["name"] = (
        "Qwen 2.1 测试文生图" if key == "tv-story-frames" else key
    )
    return (
        client.post("/api/v1/workflows", params={"initialize": "true"}, headers=AUTH, json=body)
        .raise_for_status()
        .json()
    )


def fail_frame(client, task):
    claim = claim_body() | {"adapters": [ADAPTER]}
    job = (
        client.post("/api/v1/worker/services/official/claim", headers=AUTH, json=claim)
        .raise_for_status()
        .json()
    )
    assert job["task"]["id"] == task["id"]
    client.post(
        f"/api/v1/worker/tasks/{task['id']}/fail",
        headers=AUTH | {"X-Task-Lease": claim["leaseSecret"]},
        json={"error": {"code": "requestRejected", "args": [403]}},
    ).raise_for_status()


def model_tool(name, /, **params):
    return functions(("call-" + name, name, params))


def tool_report(call):
    return json.loads([m["content"] for m in call["messages"] if m["role"] == "tool"][-1])


def test_assistant_character_set_one_task_grouped_by_actual_outputs(studio, inference, graph):
    from test_tv_results import native_results, result_nodes

    client, path, origin, *_ = studio
    calls, replies = inference
    machine = client.post("/api/v1/machines", json={"name": "角色测试"}).raise_for_status().json()
    catalog = deepcopy(CATALOG)
    catalog["nodes"]["CustomCombo"] = {"inputs": {}}
    template = WEB_DIST.parent / "src/features/tv/studio/character.json"
    graph["bundle"] = json.loads(template.read_text())["bundle"]
    graph["2"]["inputs"]["mode"] = ["bundle", 1]
    graph["save"] = {"class_type": "SaveImage", "inputs": {"images": ["2", 0]}}
    name = "角色造型室 · Qwen Image 2.1 × SeedVR2"
    with Client(
        base_url=origin, headers={"Authorization": "Bearer " + machine["apiKey"]}
    ) as worker:
        report_inventory(worker, catalog)
        client.post("/api/v1/workflows", json={"name": name, "graph": graph}).raise_for_status()
        page = open_editor(studio, 1440)
        panel = open_panel(page)
        requests = []
        page.on(
            "request", lambda r: requests.append(r.post_data_json) if "/generate" in r.url else None
        )
        target = {
            "kind": "image",
            "name": "守塔人",
            "newIndex": 1,
            "values": {field_id("1", "text"): "橙衣守塔人"},
        }
        replies.extend(
            [
                model_tool("read_skill", section="character-studio"),
                model_tool("find_workflows", scope="mine", search="角色造型室"),
                model_tool("inspect_workflow", option=1),
                model_tool("bind_workflow", option=1, targets=[target]),
                model_tool("generate", targets=[1], waitForOutputs=True),
                model_tool("inspect_sources", targets=[1, 2, 3], versions=[1], visuals=True),
                answer("三张分别是红、绿、蓝。"),
            ]
        )
        send_text(panel, "帮我创造一个橙衣守塔人，直接出整套。")
        expect(panel).to_contain_text("确认提交 1 个任务", timeout=15000)
        assert not requests
        with page.expect_response(lambda r: r.url.endswith("/generate")) as accepted:
            button(panel, "确认执行").click()
        task = accepted.value.json()
        assert requests[0]["resultGroup"] == "角色造型室"
        files = [
            ("save", "images", f"{color}.png", image_bytes(color))
            for color in ("red", "green", "blue")
        ]
        artifacts = native_results(worker, task, files)
        expect(panel).to_contain_text("角色造型室 · 3 张图片", timeout=15000)
        expect(panel).to_contain_text("三张分别是红、绿、蓝。")
        result = tool_report(calls[-2])["results"][0]
        assert result["inputsVerified"] and result["outputs"] == 3
        assert len(result["resultGroup"]["members"]) == 3
        page.reload()
        expect(page.locator(".react-flow__node")).to_have_count(4)
        saved = client.get(path).raise_for_status().json()
        assert set(result_nodes(saved)) == {a["id"] for a in artifacts}
        assert len(requests) == len(saved["tasks"]) == 1

        # 同组的外部素材没有读取授权。刷新后的编号由保存的节点顺序决定。
        frame = next(n for n in saved["graph"]["nodes"] if n["kind"] == "group")
        outsider = node("text", text="未授权正文", parentId=frame["id"])
        nodes = [*saved["graph"]["nodes"], outsider]
        saved = save_canvas(client, saved, nodes).raise_for_status().json()
        page.reload()
        panel = open_panel(page)
        replies.extend([model_tool("inspect_sources", targets=[len(nodes)]), answer("需要授权。")])
        send_text(panel, "看看同组的新素材。")
        expect(panel).to_contain_text("需要授权。")
        report = tool_report(calls[-1])
        assert report["error"] == "outside_reference_scope"
        assert "未授权正文" not in str(report)

        # 解组后继续核对已有图片，漏看原目标时不得声称已经审过整套。
        members = list(result_nodes(saved).values())
        save_canvas(client, saved, [n | {"parentId": None} for n in members]).raise_for_status()
        page.reload()
        panel = open_panel(page)
        replies.extend(
            [
                model_tool("check_tasks", targets=[1]),
                model_tool("inspect_sources", targets=[2, 3], versions=[1], visuals=True),
                answer("这一轮看完了全部三张。"),
            ]
        )
        send_text(panel, "解组后核对原任务，再看另两张。")
        expect(panel).to_have_attribute("aria-busy", "false", timeout=15000)
        assert tool_report(calls[-2])["results"][0]["outputs"] == 3
        assert all(row["history"][0]["visual"] for row in tool_report(calls[-1])["targets"])
        expect(panel).not_to_contain_text("这一轮看完了全部三张。")
        assert len(requests) == 1

        worker.headers.pop("X-Task-Lease", None)
        replies.extend(
            [
                model_tool("generate", targets=[1], mode="variant", waitForOutputs=True),
                model_tool("inspect_sources", targets=[1], versions=[1, 2], output=2),
                answer("已核对两版的第二张。"),
            ]
        )
        send_text(panel, "同一角色再出一套，核对两版的第二张。")
        with page.expect_response(lambda r: r.url.endswith("/generate")) as accepted:
            button(panel, "确认执行").click()
        native_results(worker, accepted.value.json(), files)
        expect(panel).to_have_attribute("aria-busy", "false", timeout=15000)
        second = tool_report(calls[-2])["results"][0]
        assert second["version"] == 2 and second["outputs"] == 3
        first_item, second_item = tool_report(calls[-1])["targets"][0]["history"]
        assert first_item["outputCount"] == second_item["outputCount"] == 3
        assert first_item["member"] != second_item["member"]
        assert not first_item["latestTask"] and second_item["latestTask"]
        assert len(requests) == 2


def test_large_canvas_inspection_preserves_counts_and_references(studio, inference):
    calls, replies = inference
    nodes = [
        node(
            "text",
            name=f"分镜头 {i + 1} · 海岛灯塔",
            text="风平浪静",
            x=i % 50 * 512,
            y=i // 50 * 560,
        )
        for i in range(2010)
    ]
    edges = [edge(n, dst) for i, n in enumerate(nodes) for dst in nodes[i + 1 : i + 3]]
    page = open_editor(studio, 1440, nodes, edges)
    panel = open_panel(page)
    replies.extend([model_tool("inspect_canvas", focus=[len(nodes)]), answer("已核对最后一格")])
    send_text(panel, "核对节点、连线总数和最后一格。")
    expect(panel).to_contain_text("已核对最后一格", timeout=20000)
    scene = json.loads(calls[0]["messages"][-2]["content"].removeprefix("画布数据\n"))
    assert scene["nodeCount"] == len(nodes) and scene["edgeCount"] == len(edges)
    assert tool_report(calls[-1])["nodes"][-1]["ref"] == len(nodes)
    replies.extend(
        [model_tool("inspect_canvas", offset=scene["nextOffset"]), answer("已核对下一页")]
    )
    send_text(panel, "继续核对下一页")
    expect(panel).to_contain_text("已核对下一页", timeout=20000)
    following = tool_report(calls[-1])
    assert following["nodes"][0]["ref"] == scene["nodes"][-1]["ref"] + 1
    assert following["edges"][0] != scene["edges"][-1]

    # 翻页仅影响助手的上下文，页外的目标也可直接编辑、保存并重开。
    replies.extend(
        [edit_call("link", {"op": "connect", "source": 1, "target": len(nodes)}), answer("已连线")]
    )
    send_text(panel, "把第一个节点连到最后一个节点，保留所有其他连线。")
    expect(panel).to_contain_text("已连线", timeout=20000)
    assert tool_report(calls[-1])["written"]
    page.reload()
    open_panel(page)
    client, path, *_ = studio
    graph = client.get(path).raise_for_status().json()["graph"]
    assert len(graph["nodes"]) == len(nodes)
    assert len(graph["edges"]) == len(edges) + 1
    assert (nodes[0]["id"], nodes[-1]["id"]) in {(e["source"], e["target"]) for e in graph["edges"]}


@pytest.mark.parametrize("engine", ENGINES)
def test_native_parallel_reads_and_complete_dialogue(studio, inference, engine):
    client, path, *_ = studio
    calls, replies = inference
    workflow = assistant_workflow(client)
    page, panel, _ = frames_chat(studio, engine)
    long_reply = "镜头与构图。" * 850 + "最后一镜用雨滴收尾。"
    replies.extend(
        [
            answer(long_reply),
            functions(
                ("image", "find_workflows", {"search": "Qwen", "kind": "image"}),
                ("video", "find_workflows", {"search": "emptyvideo", "kind": "video"}),
            ),
            answer("只找到图片工作流"),
        ]
    )
    send_text(panel, "先写镜头")
    expect(panel).to_contain_text("最后一镜用雨滴收尾。", timeout=12000)
    before = client.get(path).json()
    # 挡住第一项的网络响应，第二项必须能由原生引擎同时发出。
    held = []

    def block(route):
        if "Qwen" in route.request.url:
            held.append(route)
        else:
            route.continue_()

    page.route("**/workflows?**", block)
    with page.expect_response(lambda r: "emptyvideo" in r.url, timeout=10000):
        send_text(panel, "按上一轮结尾，同时查询图片和视频工作流，不修改画布。")
    assert len(held) == 2 and len(calls) == 2
    for route in held:
        route.continue_()
    expect(panel).to_contain_text("只找到图片工作流", timeout=10000)
    messages = calls[-1]["messages"]
    assert any(m["role"] == "assistant" and m["content"] == long_reply for m in messages)
    results = [
        (m["tool_call_id"], json.loads(m["content"])) for m in messages if m["role"] == "tool"
    ]
    assert [k for k, _ in results] == ["image", "video"]
    assert results[0][1]["items"][0]["name"] == workflow["name"] and not results[1][1]["items"]
    assert client.get(path).json()["revision"] == before["revision"] and len(calls) == 3


@pytest.mark.parametrize("engine", ENGINES)
def test_mixed_tool_order(studio, inference, engine):
    client, path, *_ = studio
    workflow = assistant_workflow(client)
    calls, replies = inference
    _, panel, prompts = frames_chat(studio, engine)
    before = client.get(path).json()
    lookup = functions(
        ("catalog", "find_workflows", {"search": "Qwen", "kind": "image"}),
        ("canvas", "inspect_canvas", {}),
    )
    lookup["choices"][0]["message"]["content"] = "先查工作流和当前选区。"
    replies.extend([lookup, model_tool("inspect_workflow", option=1), answer("已核对两个输入")])
    send_text(panel, "查一下选中的提示词与 Qwen 工作流，先不要绑定。")
    expect(panel).to_contain_text("已核对两个输入", timeout=10000)
    assert len(calls) == 3
    reports = [m for m in calls[1]["messages"] if m["role"] == "tool"]
    assert [m["tool_call_id"] for m in reports] == ["catalog", "canvas"]
    assert json.loads(reports[0]["content"])["items"][0]["name"] == workflow["name"]
    assert [n["text"] for n in json.loads(reports[1]["content"])["selection"]] == [
        n["text"] for n in prompts
    ]
    assert tool_report(calls[2])["ok"]
    after = client.get(path).json()
    assert after["graph"] == before["graph"] and not after["tasks"]


@pytest.mark.parametrize("engine", ENGINES)
def test_native_seed_binding(studio, inference, engine, graph):
    client, path, origin, *_ = studio
    machine = client.post("/api/v1/machines", json={"name": "纸船"}).raise_for_status().json()
    catalog = deepcopy(CATALOG)
    catalog["nodes"]["KSampler"]["inputs"]["seed"]["maximum"] = str(2**64 - 1)
    with Client(
        base_url=origin, headers={"Authorization": "Bearer " + machine["apiKey"]}
    ) as worker:
        report_inventory(worker, catalog)
    graph["3"] = {"class_type": "SaveImage", "inputs": {"images": ["2", 0]}}
    client.post("/api/v1/workflows", json={"name": "纸船", "graph": graph}).raise_for_status()
    seed, steps = field_id("2", "seed"), field_id("2", "steps")
    calls, replies = inference
    _, panel, _ = frames_chat(studio, engine)

    def bind(last, field=steps):
        targets = [
            {"source": 1, "kind": "image", "values": {seed: 73011201, field: 20}},
            {"source": 2, "kind": "image", "values": {seed: last}},
        ]
        return functions((f"bind-{last}", "bind_workflow", {"option": 1, "targets": targets}))

    replies.extend(
        [
            model_tool("find_workflows", search="纸船", kind="image"),
            model_tool("inspect_workflow", option=1),
            bind(2**64),
            lambda _: bind(
                2**64 - 1,
                next(f["label"] for f in tool_report(calls[2])["fields"] if f["id"] == steps),
            ),
            functions(("read-back", "inspect_workflow", {"target": 4})),
            answer("种子已绑定"),
        ]
    )
    send_text(panel, "两帧用纸船工作流，种子分别为 73011201 和允许的最大值，先不生成")
    expect(panel).to_contain_text("种子已绑定", timeout=15000)
    assert next(f for f in tool_report(calls[2])["fields"] if f["id"] == seed)["integerAsString"]
    seed_label = next(f["label"] for f in tool_report(calls[2])["fields"] if f["id"] == seed)
    assert tool_report(calls[3])["error"] == f"invalid_range {seed} {seed_label} integer"
    assert [item["target"] for item in tool_report(calls[4])["bound"]] == [3, 4]
    message = next(m for m in reversed(calls[4]["messages"]) if m.get("tool_calls"))
    args = json.loads(message["tool_calls"][0]["function"]["arguments"])
    assert args["targets"][1]["values"][seed] == str(2**64 - 1)
    tv = client.get(path).raise_for_status().json()
    first, last = tv["graph"]["nodes"][2:]
    assert first["workflow"]["values"] == {seed: "73011201", steps: 20}
    assert last["workflow"]["values"] == {seed: str(2**64 - 1)}
    saved = tool_report(calls[4])["bound"]
    assert saved[0]["values"] == first["workflow"]["values"]
    assert saved[1]["values"] == tool_report(calls[5])["values"] == last["workflow"]["values"]
    assert saved[1]["bindings"] == tool_report(calls[5])["bindings"]
    assert not tv["tasks"]


@pytest.mark.parametrize("engine", ENGINES)
def test_linked_prompt_requires_explicit_append(studio, inference, engine):
    client, path, *_ = studio
    assistant_workflow(client)
    calls, replies = inference
    page, panel, prompts = frames_chat(studio, engine)
    source = prompts[0]["text"]
    target = {"source": 1, "kind": "image", "name": "纸船"}

    def bind(key, **changes):
        return functions((key, "bind_workflow", {"option": 1, "targets": [target | changes]}))

    replies.extend(
        [
            model_tool("find_workflows", search="Qwen", kind="image"),
            model_tool("inspect_workflow", option=1),
            bind("two-drafts", values={"prompt": source + "。"}),
            bind("linked", values={"prompt": source}),
            bind("explicit", target=3, values={"prompt": "柔光"}, appendPrompt=True),
            answer("只追加柔光。"),
        ]
    )
    send_text(panel, "用首帧连线，只在原文后追加柔光，不要提交。")
    expect(panel).to_contain_text("只追加柔光。", timeout=15000)
    assert tool_report(calls[3])["error"] == "linked_prompt_conflict prompt source 1"
    for call, length in ((calls[4], 0), (calls[5], 2)):
        receipt = tool_report(call)["bound"][0]
        assert receipt["prompts"] == [{"field": "prompt", "source": 1, "inlineChars": length}]
        assert source not in str(receipt)
    doc = client.get(path).json()
    assert len(doc["graph"]["nodes"]) == 3 and not doc["tasks"]
    assert doc["graph"]["nodes"][-1]["workflow"]["values"]["prompt"] == "柔光"
    assert last_metrics(page)["writes"] == 2


@pytest.mark.parametrize("engine", ENGINES)
def test_workflow_pair_receipt_and_retry(studio, inference, engine, tmp_path):
    client, path, *_ = studio
    workflow = assistant_workflow(client)
    calls, replies = inference
    page, panel, prompts = frames_chat(studio, engine)
    replies.extend(
        [
            model_tool("read_skill", section="generation"),
            model_tool("find_workflows", search="Qwen", kind="image"),
            model_tool("inspect_workflow", option=1),
            model_tool(
                "bind_workflow",
                option=1,
                targets=[
                    {
                        "source": i,
                        "name": n["name"] + "图",
                        "kind": "image",
                        "bindings": [{"field": "prompt", "source": i}],
                        "values": {"ratio": "16:9", "prompt": n["text"]},
                    }
                    for i, n in enumerate(prompts, 1)
                ],
            ),
            answer("两项已绑定"),
        ]
    )
    requests = []

    def lost(route):
        requests.append(route.request.post_data_json)
        response = route.fetch()
        assert response.status == 201
        if len(requests) == 1:
            route.abort()
        else:
            route.fulfill(response=response)

    page.route("**/generate", lost)
    send_text(panel, "只绑定 16:9 的 Qwen 2.1 文生图，不要生成")
    expect(panel).to_contain_text("两项已绑定", timeout=13000)
    graph = client.get(path).json()["graph"]
    assert len(graph["nodes"]) == 4 and len(graph["edges"]) == 2
    assert not requests and not client.get(path).json()["tasks"]
    assert "生成与重跑" in tool_report(calls[1])["document"]
    assert tool_report(calls[2])["items"][0]["name"] == workflow["name"]
    assert len(tool_report(calls[3])["fields"]) == 2
    assert [item["target"] for item in tool_report(calls[4])["bound"]] == [3, 4]
    assert all(item["values"] == {"ratio": "16:9"} for item in tool_report(calls[4])["bound"])
    targets = graph["nodes"][2:]
    verify_bindings(prompts, targets, graph, workflow)
    generate = model_tool("generate", targets=[3, 4])
    replies.extend([generate, answer("两个任务已受理")])
    send_text(panel, "现在生成首帧和尾帧")
    expect(panel).to_contain_text("确认提交 2 个任务")
    expect(panel).to_contain_text("按供应商实际用量计费")
    page.screenshot(path=tmp_path / "charge.png")
    assert not requests
    button(panel, "确认执行").click()
    expect(panel.locator("[data-role=assistant] > p").last).to_contain_text(
        "尾帧图 · 排队中", timeout=10000
    )
    assert len(requests) == 2 and len({r["requestKey"] for r in requests}) == 2
    metric = last_metrics(page)
    assert metric["writes"] == 2 and metric["interventions"] == 1
    tasks = client.get(path).json()["tasks"]
    assert len(tasks) == len({t["id"] for t in tasks.values()}) == 2
    for i, target in enumerate(targets):
        task = tasks[target["id"]]
        assert task["status"] == "queued"
        assert task["inputValues"] == {"prompt": prompts[i]["text"], "ratio": "16:9"}
        key = requests[i]["requestKey"]
        assert client.get(f"{path}/nodes/{target['id']}/runs/{key}").json()["id"] == task["id"]
        assert client.get(f"{path}/nodes/{targets[1 - i]['id']}/runs/{key}").status_code == 409
    assert [r["status"] for r in tool_report(calls[-1])["results"]] == ["queued", "queued"]
    complete_official_outputs(client, tasks[targets[0]["id"]], [("first.png", image_bytes("gold"))])
    fail_frame(client, tasks[targets[1]["id"]])
    page.reload()
    panel = open_panel(page)
    replies.extend(
        [
            generate,
            model_tool("record_review", target=4, note="未取得可用画面，建议核对输入后再补跑。"),
            answer("两张都已经出图"),
        ]
    )
    send_text(panel, "刚才的任务继续，不要重复提交")
    # 后续核验与历史快照独立，上一轮只知道受理，不能把后来失败倒写回去。
    expect(panel.locator("[data-role=assistant]").nth(1)).to_contain_text("尾帧图 · 排队中")
    expect(panel).to_have_attribute("aria-busy", "false", timeout=10000)
    expect(panel.locator("[data-role=assistant] > p").last).to_contain_text(
        "尾帧图 · 失败", timeout=10000
    )
    expect(panel).to_contain_text("未取得可用画面，建议核对输入后再补跑。")
    expect(panel).not_to_contain_text("两张都已经出图")
    results = tool_report(calls[-2])["results"]
    assert [(r["status"], r["outputs"]) for r in results] == [("succeeded", 1), ("failed", 0)]
    assert [r["sessionTaskCount"] for r in results] == [1, 1]
    assert len(requests) == 2
    replies.extend(
        [model_tool("generate", targets=[3, 4], mode="retry_failed"), answer("已补跑尾帧")]
    )
    send_text(panel, "补跑失败的那一张")
    expect(panel).to_contain_text("确认提交 1 个任务")
    button(panel, "确认执行").click()
    expect(panel.locator("[data-role=assistant] > p").last).to_contain_text("尾帧图 · 排队中")
    retried = client.get(path).json()["tasks"]
    assert len(requests) == 3 and len({r["requestKey"] for r in requests}) == 3
    assert retried[targets[0]["id"]]["id"] == tasks[targets[0]["id"]]["id"]
    retry = retried[targets[1]["id"]]
    assert retry["id"] != tasks[targets[1]["id"]]["id"]
    complete_official_outputs(client, retry, [("last.png", image_bytes("navy"))])
    replies.extend([model_tool("check_tasks"), answer("最近的任务已核验")])
    send_text(panel, "新的结果都出来了吗")
    expect(panel).to_have_attribute("aria-busy", "false", timeout=10000)
    expect(panel.locator("[data-role=assistant] > p").last).to_contain_text("尾帧图 · 已完成")
    assert [
        (r["target"], r["status"], r["outputs"]) for r in tool_report(calls[-1])["results"]
    ] == [
        (4, "succeeded", 1),
    ]
    assert tool_report(calls[-1])["results"][0]["sessionTaskCount"] == 2
    assert len(requests) == 3


def test_team_public_workflow_mobile_cancel(studio, inference, tmp_path):
    client, _, origin, browser, auth = studio
    workflow = assistant_workflow(client)
    team = client.post("/api/v1/teams", json={"name": "测试剧组"}).raise_for_status().json()["id"]
    scope = {"workspace_team": team}
    path = canvas(client, **scope)
    script = node("text", name="参考稿", text="纸船", x=45, y=245)
    save_canvas(
        client, client.get(path, params=scope).json(), [script], scope=scope
    ).raise_for_status()
    page = open_tv_gallery(browser, origin, auth, 375, 870, mobile=True)
    page.goto(origin + "/tv/" + path.split("/")[-1] + "?space=" + team)
    page.locator(".react-flow__node").first.click()
    panel = open_panel(page)
    seen = []
    page.on("request", lambda req: seen.append(req.url))
    calls, queue = inference
    queue.extend(
        [
            model_tool("find_workflows", search="Qwen", kind="image"),
            model_tool("inspect_workflow", option=1),
            model_tool("bind_workflow", option=1, targets=[{"source": 1, "name": "首帧"}]),
            model_tool("generate", targets=[2]),
        ]
    )
    send_text(panel, "绑定并生成首帧")
    expect(panel).to_contain_text("确认提交 1 个任务", timeout=11000)
    assert panel.evaluate("e=>e.scrollWidth<=e.clientWidth")
    assert len(calls) == 4
    assert any("scope=public" in u and "workspace_team=" not in u for u in seen)
    assert any("scope=mine" in u and "workspace_team=" + team in u for u in seen)
    assert all(
        "workspace_team=" + team in u for u in seen if "/assistant?" in u or "/service-inputs?" in u
    )
    page.screenshot(path=tmp_path / "mobile-charge.png")
    button(panel, "取消").click()
    expect(panel).to_have_attribute("aria-busy", "false")
    data = client.get(path, params=scope).json()
    assert data["graph"]["nodes"][1]["workflow"]["versionId"] == workflow["versionId"]
    assert not data["tasks"] and not any("/generate" in url for url in seen)


@pytest.mark.parametrize("engine", ENGINES)
def test_decision_blocks_speculative_write(studio, inference, engine):
    client, path, *_ = studio
    calls, replies = inference
    _, panel, _ = assistant_chat(studio, engine)
    before = client.get(path).json()
    ask = {
        "question": "采用哪种视角？",
        "options": [
            {"label": "主观视角", "reason": "呈现人物的感受。"},
            {"label": "全景", "reason": "交代空间关系。"},
        ],
    }
    premature = {"relation": "new", "commands": [add_text("shot", -1, "不应预写")]}
    replies.extend(
        [
            functions(("q", "ask_user", ask), ("early", "edit_canvas", premature)),
            answer("还没有修改画布"),
        ]
    )
    send_text(panel, "视角待定，请等我决定后再写。")
    expect(panel).to_contain_text("还没有修改画布", timeout=10000)
    reports = [json.loads(m["content"]) for m in calls[1]["messages"] if m["role"] == "tool"]
    assert [m["error"] for m in reports] == ["ask_separately", "dependency_failed"]
    assert client.get(path).json()["graph"] == before["graph"]


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("width", [1440, 375])
def test_plan_and_decision(studio, inference, engine, width, tmp_path):
    calls, replies = inference
    page, panel, _ = assistant_chat(studio, engine, width)
    replies.extend(
        [
            functions(
                ("p", "update_plan", {"remaining": ["确定视角", "完成分镜"]}),
                (
                    "q",
                    "ask_user",
                    {
                        "question": "采用哪种视角？",
                        "options": [
                            {"label": "主观视角", "reason": "能呈现邮差在雨中的感受。"},
                            {"label": "全景", "reason": "交代巷子和路人的空间关系。"},
                        ],
                    },
                ),
            ),
            functions(("p2", "update_plan", {"done": ["确定视角"], "remaining": ["完成分镜"]})),
            edit_call("shot", add_text("shot", -1, "巷口，初雨。")),
            functions(("p3", "update_plan", {"done": ["确定视角", "完成分镜"], "remaining": []})),
            answer("分镜已保存"),
        ]
    )
    send_text(panel, "需要我决定视角后再完成分镜")
    options = panel.locator(".assistant-options")
    expect(options).to_be_visible(timeout=9000)
    expect(button(panel, "执行引擎")).to_be_disabled()
    expect(panel.locator('[aria-current="step"]')).to_have_text("确定视角")
    expect(options.get_by_role("button").first).to_contain_text("推荐")
    expect(options).to_contain_text("雨中的感受")
    assert panel.evaluate("e=>e.scrollWidth<=e.clientWidth")
    assert len(calls) == 1
    page.screenshot(path=tmp_path / "decision.png")
    if width == 375:
        field = panel.get_by_role("textbox")
        field.fill("从屋檐俯拍")
        button(panel, "发送").click()
    else:
        options.get_by_role("button").first.click()
    expect(panel).to_contain_text("分镜已保存")
    assert tool_report(calls[1])["answer"] == ("从屋檐俯拍" if width == 375 else "主观视角")
    assert len(calls) == 5
    assert tool_report(calls[-1])["plan"]["done"] == ["确定视角", "完成分镜"]
    assert len(studio[0].get(studio[1]).json()["graph"]["nodes"]) == 2
    expect(panel.locator("details")).not_to_have_attribute("open", "")
    panel.locator("summary").click()
    expect(panel.locator(".assistant-plan li")).to_have_count(2)
    expect(panel.locator(".assistant-plan li[aria-current]")).to_have_count(0)
    # 工具说明里有“引用时”等词，校验完整的本地耗时格式，防止计时信息进入模型请求。
    duration = re.compile(r"用时\s*\d+(?:\.\d+)?\s*秒")
    expect(panel.locator("details")).to_contain_text(duration)
    assert not duration.search(json.dumps(calls, ensure_ascii=False))


@pytest.mark.parametrize("engine", ENGINES)
def test_drafts_follow_real_nodes(studio, inference, engine, tmp_path):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, source = assistant_chat(studio, engine)
    replies.extend(
        [
            model_tool(
                "show_drafts",
                drafts=[
                    {"source": 1, "name": name, "text": body}
                    for name, body in [
                        ("人物", "背着布包的邮差"),
                        ("道具", "透明的雨伞"),
                        ("地点", "无人的小巷"),
                    ]
                ],
            ),
            answer("三份草稿"),
        ]
    )
    send_text(panel, "先给我三份草稿")
    items = panel.locator(".assistant-drafts")
    expect(items).to_contain_text("透明的雨伞", timeout=10000)
    assert len(client.get(path).json()["graph"]["nodes"]) == 1
    items.get_by_role("button", name="添加到画布").first.click()
    expect(items).to_contain_text("已添加")
    assert len(client.get(path).json()["graph"]["nodes"]) == 2
    button(items, "全部添加").click()
    expect(items).not_to_have_attribute("open", "")
    stored = client.get(path).json()["graph"]
    assert len(stored["nodes"]) == 4 and len(stored["edges"]) == 3
    assert all(e["source"] == source["id"] for e in stored["edges"])
    button(page, "撤销").click()
    expect(items).to_have_attribute("open", "")
    expect(items.get_by_role("button", name="添加到画布")).to_have_count(2)
    expect(page.locator(".tv-save-status")).to_have_text("已保存")
    page.reload()
    open_panel(page)
    expect(items.get_by_role("button", name="添加到画布")).to_have_count(2)
    page.screenshot(path=tmp_path / "drafts.png")
    button(items, "全部添加").click()
    expect(items).not_to_have_attribute("open", "")
    assert len(client.get(path).json()["graph"]["nodes"]) == 4
    assert len(calls) == 2


@pytest.mark.parametrize("engine", ENGINES)
def test_refresh_and_resume_once(studio, inference, engine):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, source = assistant_chat(studio, engine)
    expected = [{"source": 1, "slot": slot, "index": 1} for slot in ("character", "prop", "scene")]
    replies.append(edit_call("first", add_text("character", -1, "邮差"), expected=expected))
    pending = []

    def block(route):
        if route.request.post_data_json["rounds"]:
            pending.append(route)
        else:
            route.continue_()

    page.route("**/assistant", block)
    with page.expect_request(
        lambda req: req.url.endswith("/assistant") and req.post_data_json["rounds"] != []
    ):
        send_text(panel, "提取三种内容并连线")
    assert len(calls) == 1
    partial = client.get(path).json()
    assert len(partial["graph"]["nodes"]) == 2
    second = page.context.new_page()
    second.goto(page.url)
    other = open_panel(second)
    expect(button(other, "执行引擎")).to_have_text(engine)
    expect(button(other, "执行引擎")).to_be_disabled()
    button(other, "停止").click()
    expect(other.get_by_role("alert")).to_contain_text("另一个标签页")
    button(other, "继续上次操作").click()
    expect(other.get_by_role("alert")).to_contain_text("另一个标签页")
    assert len(calls) == 1
    second.close()
    page.reload()
    assert len(pending) == 1
    pending[0].abort()
    page.unroute("**/assistant", block)
    open_panel(page)
    expect(panel).to_contain_text("上次操作中断")
    expect(button(panel, "执行引擎")).to_be_disabled()
    expect(button(panel, "执行引擎")).to_have_text(engine)
    assert len(calls) == 1
    replies.extend(
        [
            edit_call(
                "resume",
                add_text("character", -1, "改写的邮差"),
                add_text("prop", -2, "伞"),
                add_text("scene", -3, "雨巷"),
                relation="resume",
                expected=expected,
            ),
            answer("补了两项"),
        ]
    )
    button(panel, "继续上次操作").click()
    expect(panel).to_contain_text("补了两项", timeout=9000)
    expect(button(panel, "继续上次操作")).to_have_count(0)
    data = client.get(path).json()
    assert data["revision"] == partial["revision"] + 1
    assert [n["text"] for n in data["graph"]["nodes"]] == [source["text"], "邮差", "伞", "雨巷"]
    assert len(data["graph"]["edges"]) == 3 and len(calls) == 3
    assert "雨夜里" in json.dumps(calls[1], ensure_ascii=False)
    metric = last_metrics(page)
    assert metric["engine"] == ("ai", "pi", "deep")[ENGINES.index(engine)]
    assert metric["writes"] == 1 and metric["requests"] == 2 and not metric["interventions"]


@pytest.mark.parametrize("engine", ENGINES)
def test_interrupted_phase_keeps_tools(studio, inference, engine):
    client, path, *_ = studio
    calls, replies = inference
    _, panel, _ = assistant_chat(studio, engine)
    replies.extend(
        [
            edit_call(
                "write",
                add_text("character", -1, "邮差"),
                expected=[{"slot": "character", "source": 1, "index": 1}],
            ),
            answer(""),
            answer(" "),
        ]
    )
    send_text(panel, "写一个人物节点，接着写道具")
    resume = button(panel, "继续上次操作")
    expect(resume).to_be_visible(timeout=10000)
    # 已建好当前明确的节点，仍有其他创作目标。恢复不关闭工具。
    assert len(calls) == 3 and "tools" in calls[-1] and calls[-2] == calls[-1]
    before = client.get(path).json()
    assert len(before["graph"]["nodes"]) == 2
    replies.extend(
        [
            edit_call("after", add_text("character", -1, "邮差"), add_text("prop", -2, "布包")),
            answer("已核对邮差并补上道具"),
        ]
    )
    resume.click()
    expect(panel).to_contain_text("已核对邮差并补上道具")
    assert len(calls) == 5 and "tools" in calls[-1]
    assert [n["text"] for n in client.get(path).json()["graph"]["nodes"][1:]] == ["邮差", "布包"]


@pytest.mark.parametrize("engine", ENGINES)
def test_independent_creations_decision_and_drafts(studio, inference, engine):
    client, path, *_ = studio
    calls, replies = inference
    _, panel, _ = assistant_chat(studio, engine)
    replies.extend(
        [
            edit_call("hero", add_text("character", -1, "邮差")),
            functions(("draft-a", "show_drafts", {"drafts": [{"name": "甲案", "text": "船夫"}]})),
            functions(("draft-b", "show_drafts", {"drafts": [{"name": "乙案", "text": "店主"}]})),
            model_tool("ask_user", question="另一位是谁？"),
            edit_call("other", add_text("配角", -1, "店主")),
            answer("保存了两位角色"),
        ]
    )
    send_text(panel, "先写主角，给我两个方案，选完再落图")
    expect(panel).to_contain_text("另一位是谁？", timeout=12000)
    expect(panel.locator(".assistant-drafts")).to_contain_text("店主")
    assert len(client.get(path).json()["graph"]["nodes"]) == 2
    send_text(panel, "选店主，继续")
    expect(panel).to_contain_text("保存了两位角色")
    replies.extend(
        [edit_call("villain", add_text("character", -1, "反派")), answer("独立角色已保存")]
    )
    send_text(panel, "再加反派")
    expect(panel).to_contain_text("独立角色已保存")
    assert [n["text"] for n in client.get(path).json()["graph"]["nodes"][1:]] == [
        "邮差",
        "店主",
        "反派",
    ]
    assert tool_report(calls[-1])["written"]


@pytest.mark.parametrize("engine", ENGINES)
def test_plan_can_reopen_and_follow_batch_evidence(studio, inference, engine):
    calls, replies = inference
    _, panel, _ = assistant_chat(studio, engine)
    replies.extend(
        [
            functions(("start", "update_plan", {"remaining": ["甲", "乙"]})),
            functions(("early", "update_plan", {"done": ["甲"], "remaining": ["乙"]})),
            edit_call("b", add_text("道具", -1, "信封"), add_text("场景", -2, "海边")),
            functions(("batch", "update_plan", {"done": ["甲", "乙"], "remaining": []})),
            functions(("done-b", "update_plan", {"done": ["乙"], "remaining": ["甲"]})),
            functions(("reopen", "update_plan", {"done": [], "remaining": ["乙", "甲"]})),
            answer("重新检查乙"),
        ]
    )
    send_text(panel, "并行规划，先做乙，再列为待核实")
    expect(panel).to_contain_text("重新检查乙", timeout=12000)
    assert tool_report(calls[2])["error"] == "plan_requires_receipts"
    assert tool_report(calls[4])["plan"]["done"] == ["甲", "乙"]
    assert tool_report(calls[5])["plan"]["done"] == ["乙"]
    assert tool_report(calls[-1])["plan"] == {"done": [], "remaining": ["乙", "甲"]}


@pytest.mark.parametrize("engine", ENGINES)
def test_changed_canvas_stops_recovery(studio, inference, engine):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, _ = assistant_chat(studio, engine)
    replies.extend(
        [
            edit_call(
                "single",
                add_text("character", -1, "邮差"),
                expected=[{"slot": s, "source": 1, "index": 1} for s in ("character", "prop")],
            ),
            answer("只有一项"),
        ]
    )
    send_text(panel, "要人物和道具")
    expect(button(panel, "继续上次操作")).to_be_visible(timeout=10000)
    partial = client.get(path).json()
    graph = partial["graph"]
    graph["nodes"][0]["text"] = "已手动改写"
    saved = save_canvas(client, partial, graph["nodes"], graph["edges"]).raise_for_status().json()
    page.reload()
    open_panel(page)
    button(panel, "继续上次操作").click()
    expect(panel.get_by_role("alert")).to_contain_text("请重新选择目标")
    assert len(calls) == 2 and client.get(path).json()["revision"] == saved["revision"]


@pytest.mark.parametrize("engine", ENGINES)
def test_invalid_assistant_body_and_access_loss(studio, inference, settings, engine):
    client, path, *_ = studio
    calls, replies = inference
    _, panel, _ = assistant_chat(studio, engine)
    replies.extend([answer(" "), answer("重试后收到")])
    send_text(panel, "先说说怎么对齐")
    expect(panel).to_contain_text("重试后收到")
    assert len(calls) == 2
    before = client.get(path).json()
    settings.deepseek_user = "another"
    send_text(panel, "添加新镜头")
    expect(panel.get_by_role("alert")).to_be_visible()
    expect(panel.get_by_role("textbox")).to_have_value("添加新镜头")
    assert len(calls) == 2 and client.get(path).json()["revision"] == before["revision"]


def last_metrics(page):
    # 从持久化边界核验。只返回本轮计数，不输出正文、素材、标识或账号。
    return page.evaluate("""async () => {
      const read = request => new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const db = await read(indexedDB.open('comfyshop-tv-conversations'));
      try {
        const chats = await read(db.transaction('chats').objectStore('chats').getAll());
        const latest = chats.sort((a, b) => b.updated - a.updated)[0];
        return latest.lastAttempt ?? latest.lines.at(-1)?.metrics;
      } finally {
        db.close();
      }
    }""")


@pytest.mark.parametrize("engine", ENGINES)
def test_duplicate_delivery_and_variant(studio, inference, engine):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, source = assistant_chat(studio, engine)
    start = client.get(path).json()["revision"]
    descriptions = [
        add_text("character", -1, "邮差"),
        add_text("prop", -2, "伞"),
        add_text("scene", -3, "小巷"),
    ]
    goals = [{"source": 1, "slot": command["slot"], "index": 1} for command in descriptions]
    layout = {"op": "arrange", "mode": "branches", "targets": "all"}
    changed = [c | {"text": c["text"] + "！"} for c in descriptions]
    replies.extend(
        [
            edit_call("original", *descriptions, layout, expected=goals),
            edit_call("redelivered", *changed, layout, expected=goals),
            answer("共三项"),
        ]
    )
    send_text(panel, "把稿子里的角色、道具、场景各建一份，从原稿连过去并按分支排好全图。")
    expect(panel).to_contain_text("共三项", timeout=12000)
    assert len(calls) == 3 and tool_report(calls[-1])["written"] is False
    result = client.get(path).json()
    assert result["revision"] == start + 1
    graph = result["graph"]
    assert [n["text"] for n in graph["nodes"]] == [source["text"], "邮差", "伞", "小巷"]
    assert len(graph["edges"]) == 3
    metric = last_metrics(page)
    assert metric["requests"] == 3 and metric["tools"] == 2
    assert metric["writes"] == metric["skips"] == 1 and metric["interventions"] == 0
    assert metric["input"] is None and metric["output"] is None
    assert 0 <= metric["firstWrite"] <= metric["duration"]
    replies.extend(
        [edit_call("recheck", *changed, layout, expected=goals, relation="resume"), answer("已齐")]
    )
    send_text(panel, "接着弄完就好，别重复。")
    expect(panel).to_contain_text("已齐")
    assert client.get(path).json()["revision"] == start + 1
    metric = last_metrics(page)
    assert metric["writes"] == 0 and metric["firstWrite"] is None
    changed.append(add_text("shot", -4, "街角空镜"))
    goals.append({"source": 1, "slot": "shot", "index": 1})
    replies.extend(
        [
            edit_call("variation", *changed, expected=goals, relation="variant"),
            edit_call("repeat-variation", *changed, expected=goals, relation="variant"),
            answer("新版增加了一个分镜"),
        ]
    )
    send_text(panel, "原有三项各做一版，新版再加一个街角空镜。")
    expect(panel).to_contain_text("新版增加了一个分镜")
    metric = last_metrics(page)
    assert metric["writes"] == metric["skips"] == 1 and metric["corrections"] == 0
    final = client.get(path).json()
    assert final["revision"] == start + 2
    assert final["graph"]["nodes"][:4] == graph["nodes"]
    assert [n["text"] for n in final["graph"]["nodes"][4:]] == [c["text"] for c in changed]
    assert len(final["graph"]["edges"]) == 7
    assert {e["source"] for e in final["graph"]["edges"]} == {source["id"]}


@pytest.mark.parametrize("engine", ENGINES)
def test_storyboard_batch_count_and_order(studio, inference, engine):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, source = assistant_chat(studio, engine)
    start = client.get(path).json()["revision"]
    shots = [
        {"name": f"镜头{i}", "text": f"雨夜{i}", "first": f"起{i}", "last": f"止{i}"}
        for i in range(5)
    ]

    def story(key, items):
        return functions(
            (
                key,
                "write_storyboard",
                {"source": 1, "layout": {"mode": "branches"}, "count": 5, "shots": items},
            )
        )

    replies.extend(
        [
            story("short", shots[:3]),
            story("full", shots),
            story("repeat", shots),
            answer("五镜已交付"),
        ]
    )
    send_text(panel, "五个镜头，每镜都要首尾帧，照顺序连好，按分支排版。")
    expect(panel).to_contain_text("五镜已交付", timeout=12000)
    assert len(calls) == 4 and not tool_report(calls[1])["ok"]
    assert tool_report(calls[2])["written"] and not tool_report(calls[3])["written"]
    assert not {"complete", "missing"} & tool_report(calls[2]).keys()
    result = client.get(path).json()
    assert result["revision"] == start + 1
    data = result["graph"]
    assert len(data["nodes"]) == 16 and len(data["edges"]) == 15
    edges = {(e["source"], e["target"]) for e in data["edges"]}
    last = -1
    for i in range(5):
        shot, a, b = data["nodes"][1 + i * 3 : 4 + i * 3]
        assert {(source["id"], shot["id"]), (shot["id"], a["id"]), (shot["id"], b["id"])} <= edges
        assert shot["text"] == f"雨夜{i}" and last < a["y"] <= shot["y"] <= b["y"]
        last = b["y"] + b["height"]
    metric = last_metrics(page)
    assert metric["writes"] == metric["skips"] == metric["corrections"] == 1


@pytest.mark.parametrize("engine", ENGINES)
def test_storyboard_optional_frames(studio, inference, engine):
    client, path, *_ = studio
    _, replies = inference
    page, panel, source = assistant_chat(studio, engine)
    shots = [
        {"text": "庭院"},
        {"name": "进门", "text": "推门", "first": "门扉紧闭"},
        {"name": "落座", "text": "坐下", "last": "放下茶盏"},
    ]
    inputs = {"source": 1, "shots": shots}
    replies.extend(
        [
            functions(("mixed", "write_storyboard", inputs)),
            functions(("repeat", "write_storyboard", inputs)),
            answer("三镜已排好"),
        ]
    )
    send_text(panel, "只给中间一镜补独立开场，最后一镜补独立收尾。")
    expect(panel).to_contain_text("三镜已排好", timeout=12000)
    graph = client.get(path).json()["graph"]
    root, opening, door, first, seat, last = graph["nodes"]
    assert opening["name"] == "庭院"
    assert root["id"] == source["id"] and (root["x"], root["y"]) == (source["x"], source["y"])
    assert [first["text"], last["text"]] == ["门扉紧闭", "放下茶盏"]
    assert {(e["source"], e["target"]) for e in graph["edges"]} == {
        (root["id"], opening["id"]),
        (root["id"], door["id"]),
        (root["id"], seat["id"]),
        (door["id"], first["id"]),
        (seat["id"], last["id"]),
    }
    metric = last_metrics(page)
    assert metric["writes"] == metric["skips"] == 1


def test_production_split_points(assistant_dist):
    manifest = json.loads((assistant_dist / ".vite/manifest.json").read_text())
    tv = "src/features/tv/"
    panel = tv + "assistant/panel.tsx"
    timeline = tv + "tv-sequence-timeline.tsx"

    def bundle(*entries):
        visited = set()

        def include(key):
            if key in visited:
                return
            visited.add(key)
            for name in manifest[key].get("imports", []):
                include(name)

        for entry in entries:
            include(entry)
        return visited

    normal = bundle("index.html", tv + "tv-gallery.tsx", tv + "tv-editor-page.tsx")
    for entry in (panel, timeline):
        assert entry not in normal
        assert manifest[entry]["isDynamicEntry"] and manifest[entry]["css"]
    base = normal | bundle(panel)
    engines = {key: tv + "assistant/" + key + ".ts" for key in ("ai", "pi", "deep")}
    for engine, entry in engines.items():
        assert manifest[entry]["isDynamicEntry"] and entry not in base
        extra = bundle(entry) - base
        assert set(engines.values()) & extra == {entry}
        sizes = []
        for key in extra:
            raw = assistant_dist / manifest[key]["file"]
            br = raw.with_name(raw.name + ".br")
            sizes.append((raw.stat().st_size, (br if br.is_file() else raw).stat().st_size))
        print("TV_BYTES", engine, sum(v[0] for v in sizes), sum(v[1] for v in sizes))


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("damaged", [False, True])
def test_named_material_receipt(studio, inference, engine, damaged):
    client, path, *_ = studio
    reference_workflow(client)
    calls, replies = inference
    prompt = node("text", name="运镜", text="  逆光跟拍  ", x=60, y=240)
    workflow = assistant_workflow(client)
    blue = node(
        "image", name="场景", workflow=choice(workflow, values={"prompt": "蓝色"}), x=300, y=240
    )
    red = node(
        "image", name="角色", assetId=asset(client, image_bytes("red"), "角色.png"), x=640, y=240
    )
    initial = (
        save_canvas(client, client.get(path).json(), [prompt, blue, red]).raise_for_status().json()
    )
    prior = start(client, initial, blue, workflow).raise_for_status().json()
    complete_official_outputs(client, prior, [("场景.png", image_bytes("blue"))])
    page = open_editor(studio, 1440)
    inputs = []
    page.on(
        "response",
        lambda r: (
            inputs.append(r) if r.request.method == "PUT" and r.url.endswith("/input") else None
        ),
    )
    page.locator(".react-flow__node").first.click()
    page.keyboard.press("Control+a")
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    target = {
        "source": 1,
        "kind": "video",
        "name": "运镜片段",
        "appendPrompt": True,
        "values": {"prompt": "保留 @[角色] 的颜色，采用 @[场景] 的环境"},
        "bindings": [
            {"field": "prompt", "source": 1},
            {"field": "image_1", "source": 3},
            {"field": "image_2", "source": 2},
        ],
        "references": {"prompt": {"角色": 3, "场景": 2}},
    }
    replies.extend(
        [
            model_tool("find_workflows", search="tv-prompt-references", kind="video"),
            model_tool("inspect_workflow", option=1),
            model_tool("bind_workflow", option=1, targets=[target]),
            answer("引用已绑定"),
        ]
    )
    send_text(panel, "把角色作为首张参考，场景作为第二张，绑定两张图和运镜文字。")
    expect(panel).to_contain_text("引用已绑定", timeout=12000)
    saved = client.get(path).json()
    assert list(saved["tasks"]) == [blue["id"]] and len(saved["graph"]["edges"]) == 3
    output = saved["graph"]["nodes"][3]
    links = {e["source"]: e["id"] for e in saved["graph"]["edges"]}
    assert output["workflow"]["promptReferences"] == {
        "prompt": {"角色": links[red["id"]], "场景": links[blue["id"]]}
    }
    requests = []

    def receive(route):
        requests.append(route.request.post_data_json["requestKey"])
        response = route.fetch()
        assert response.status == 201
        body = response.json()
        if damaged:
            body["inputValues"]["prompt"] = "逆光跟拍\n保留 @Image2 的颜色，采用 @Image1 的环境"
        route.fulfill(response=response, json=body)

    page.route("**/generate", receive)
    replies.append(model_tool("generate", targets=[4]))
    if not damaged:
        replies.append(answer("已核对输入并提交"))
    send_text(panel, "生成这个片段")
    expect(panel).to_contain_text("确认提交 1 个任务")
    assert not requests and not inputs
    button(panel, "确认执行").click()
    expect(panel).to_have_attribute("aria-busy", "false", timeout=10000)
    assert len(requests) == len(inputs) == 1
    task = client.get(path).json()["tasks"][output["id"]]
    assert task["inputValues"] == {
        "prompt": "逆光跟拍\n保留 @Image1 的颜色，采用 @Image2 的环境",
        "image_1": {"assetId": red["assetId"]},
        "image_2": {"assetId": inputs[0].json()["id"]},
    }
    if damaged:
        expect(panel.locator(".assistant-resume")).to_be_visible()
        panel.locator("details").last.locator("summary").click()
        expect(panel).to_contain_text("尚未核实")
        assert len(calls) == 5
        replies.extend([model_tool("check_tasks", targets=[4]), answer("已从画布核对")])
        send_text(panel, "再查一次，不要重新生成。")
        expect(panel.locator("[data-role=assistant] > p").last).to_contain_text("运镜片段 · 排队中")
        assert tool_report(calls[-1])["results"][0]["status"] == "queued"
        assert len(requests) == len(inputs) == 1
    else:
        expect(panel.locator("[data-role=assistant] > p").last).to_contain_text("运镜片段 · 排队中")
        assert tool_report(calls[-1])["results"][0]["inputsVerified"]


def bind_motion_steps(image, prompts):
    """第一条文字生成共用图片，后续各段运镜和图片一起输入视频工作流。"""
    targets = [
        {"source": ref, "kind": "video", "bindings": [{"field": "image_1", "source": image}]}
        for ref in prompts
    ]
    return [
        model_tool("find_workflows", search="Qwen 2.1 测试文生图", kind="image"),
        model_tool("inspect_workflow", option=1),
        model_tool("bind_workflow", option=1, targets=[{"source": 1, "kind": "image"}]),
        functions(
            ("search-film", "find_workflows", {"search": "tv-prompt-references", "kind": "video"})
        ),
        functions(("inspect-film", "inspect_workflow", {"option": 2})),
        functions(("bind-film", "bind_workflow", {"option": 2, "targets": targets})),
    ]


@pytest.mark.parametrize("engine", ENGINES)
def test_waiting_source_survives_refresh(studio, inference, engine):
    """本会话新建的未出图节点可按需回读，依赖未完成时下游不能提单。"""
    client, path, *_ = studio
    assistant_workflow(client)
    reference_workflow(client)
    page, panel, _ = frames_chat(studio, engine)
    calls, replies = inference
    replies.extend([*bind_motion_steps(3, [2]), answer("已连线，等待首帧。")])
    send_text(panel, "先排好首帧和视频工作流，首帧尚未生成，暂不提交。")
    expect(panel).to_contain_text("已连线，等待首帧。", timeout=14000)
    report = tool_report(calls[-1])
    assert report.get("waitingFor") == [{"source": 3, "status": "not_submitted"}], report
    before = client.get(path).json()
    assert len(before["graph"]["nodes"]) == 4 and not before["tasks"]
    page.reload()
    panel = open_panel(page)
    replies.extend(
        [
            model_tool("inspect_sources", targets=[3, 4]),
            model_tool("generate", targets=[4]),
            answer("先生成首帧。"),
        ]
    )
    send_text(panel, "核对刚才的绑定并尝试生成视频。")
    expect(panel).to_contain_text("先生成首帧。", timeout=14000)
    assert tool_report(calls[-2])["ok"]
    assert tool_report(calls[-1])["error"].startswith("source_without_output")
    assert client.get(path).json()["graph"] == before["graph"]
    assert not client.get(path).json()["tasks"]


@pytest.mark.parametrize("engine", ENGINES)
def test_video_rebind_keeps_target_and_rejects_template(studio, inference, engine):
    """切换工作流不能复制空的视频节点，也不能把内置示例当成用户的运镜。"""
    client, path, *_ = studio
    old = reference_workflow(client)
    new = published(
        client,
        "new-video-source",
        [
            {
                "name": "prompt",
                "kind": "string",
                "label": "运镜",
                "multiline": True,
                "default": "无关的服装示例",
            },
            {"name": "image", "kind": "image", "label": "参考图"},
        ],
        config={
            "parameters": {"prompt": "prompt"},
            "media": {"image": {"kind": "image", "fields": ["image"]}},
        },
    )
    source = node("image", name="首帧", assetId=asset(client, image_bytes("red"), "首帧.png"))
    target = node("video", name="跟拍", workflow=choice(old), x=400)
    link = edge(source, target)
    save_canvas(client, client.get(path).json(), [source, target], [link]).raise_for_status()
    page = open_editor(studio, 1440)
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    calls, replies = inference
    motion = "缓慢推近，保留环境声"

    def bind(name, **fields):
        return functions((name, "bind_workflow", {"option": 1, "targets": [fields]}))

    replies.extend(
        [
            model_tool("find_workflows", search="new-video-source", kind="video"),
            model_tool("inspect_workflow", option=1),
            bind("mistaken-new", source=1, kind="video"),
            bind("missing", target=2, source=1),
            bind("corrected", target=2, source=1, values={"运镜": motion}),
            answer("已原位改绑"),
        ]
    )
    send_text(panel, "原视频换新工作流，沿用首帧并设置运镜，不提交。")
    expect(panel).to_contain_text("已原位改绑", timeout=14000)
    assert tool_report(calls[3])["error"] == "use_existing_target 2"
    assert tool_report(calls[4])["error"] == "bind_prompt_or_set_value 运镜"
    data = client.get(path).json()
    graph = data["graph"]
    assert [n["id"] for n in graph["nodes"]] == [source["id"], target["id"]]
    assert graph["edges"] == [link] and not data["tasks"]
    binding = graph["nodes"][1]["workflow"]
    assert binding["versionId"] == new["versionId"] and binding["values"] == {"prompt": motion}
    assert binding["bindings"]["image"] == link["id"]


@pytest.mark.parametrize("engine", ENGINES)
def test_assistant_unlisted_machine_choice(studio, inference, engine, graph):
    client, path, origin, *_ = studio
    machine = client.post("/api/v1/machines", json={"name": "本地工作机"}).raise_for_status().json()
    catalog = deepcopy(CATALOG)
    catalog["nodes"]["KSampler"]["inputs"]["weights"] = {
        "kind": "choice",
        "choices": ["available.bin"],
    }
    graph["2"]["inputs"]["weights"] = "unlisted.bin"
    graph["3"] = {"class_type": "SaveImage", "inputs": {"images": ["2", 0]}}
    with Client(
        base_url=origin, headers={"Authorization": "Bearer " + machine["apiKey"]}
    ) as worker:
        report_inventory(worker, catalog)
    client.post(
        "/api/v1/workflows", json={"name": "原生模型测试", "graph": graph}
    ).raise_for_status()
    calls, replies = inference
    _, panel, _ = frames_chat(studio, engine)
    replies.extend(
        [
            model_tool("find_workflows", search="原生模型测试", kind="image"),
            model_tool("inspect_workflow", option=1),
            model_tool("bind_workflow", option=1, targets=[{"source": 1, "kind": "image"}]),
            model_tool("generate", targets=[3]),
            answer("当前工作机目录未列出模型。"),
        ]
    )
    send_text(panel, "用这个工作流生成首帧。")
    expect(panel).to_contain_text("当前工作机目录未列出模型。", timeout=15000)
    assert tool_report(calls[2])["unlistedChoices"] == 1
    assert tool_report(calls[4])["error"].startswith("unlisted_runtime_choices 1")
    assert not client.get(path).json()["tasks"]
    replies.extend([model_tool("generate", targets=[3], allowUnlisted=True)])
    send_text(panel, "我知道目录未列出模型，仍然尝试提交这项任务。")
    expect(panel).to_contain_text("工作机目录未列出 1 个选项", timeout=12000)
    button(panel, "取消").click()
    assert not client.get(path).json()["tasks"]


@pytest.mark.parametrize(
    ("engine", "advanced", "thinking", "effort"),
    [
        (ENGINES[0], "8", "快速思考", "low"),
        (ENGINES[1], "依次查询", "直接回答", "off"),
        (ENGINES[2], "保存后继续", "充分推敲", "max"),
    ],
)
def test_scoped_engine_options(studio, inference, engine, advanced, thinking, effort):
    calls, replies = inference
    page, panel, _ = assistant_chat(studio, engine, 375)
    button(panel, "执行引擎").click()
    page.get_by_role("menuitemradio", name=advanced, exact=True).click()
    select_setting(panel, "思考强度", thinking)
    select_setting(panel, "审批模式", "只读")
    first = model_tool("inspect_canvas")
    first["choices"][0]["message"]["reasoning_content"] = "private-fixture"
    if effort != "off":
        first["usage"] = {"completion_tokens_details": {"reasoning_tokens": 17}}
    replies.extend([first, answer("核对完毕")])
    send_text(panel, "检查当前画布")
    expect(panel).to_contain_text("核对完毕", timeout=12000)
    assert len(calls) == 2
    for call in calls:
        assert call.get("reasoning_effort", "off") == effort
        assert call["thinking"]["type"] == ("disabled" if effort == "off" else "enabled")
        tools = {r["function"]["name"] for r in call["tools"]}
        assert (
            "inspect_canvas" in tools and not {"generate", "edit_canvas", "export_sequence"} & tools
        )
    assert calls[-1]["messages"][-2].get("reasoning_content") == (
        None if effort == "off" else "private-fixture"
    )
    page.reload()
    open_panel(page)
    expect(panel).to_contain_text("核对完毕")
    expect(panel).not_to_contain_text("private-fixture")
    expect(panel.get_by_role("combobox", name="思考强度")).to_have_text(thinking)
    expect(panel.get_by_role("combobox", name="审批模式")).to_have_text("只读")
    button(panel, "执行引擎").click()
    expect(page.get_by_role("menu")).to_contain_text(f"本对话使用 {engine}。换引擎请新建对话。")
    expect(page.get_by_role("menuitemradio", name=advanced, exact=True)).to_be_checked()
    page.keyboard.press("Escape")
    # 历史里不留明文或可回传的密文。
    assert page.evaluate("""async () => {
       const read = r => new Promise((ok,fail)=>{ r.onsuccess=()=>ok(r.result); r.onerror=()=>fail(r.error) });
       const db = await read(indexedDB.open('comfyshop-tv-conversations'));
       try {
         const data = JSON.stringify(await read(db.transaction('chats').objectStore('chats').getAll()));
         return !data.includes('private-fixture') && !data.includes('continuation');
       } finally { db.close(); }
    }""")
    first_receipt = panel.locator("[data-role=assistant] details").first
    first_receipt.locator("summary").click()
    snapshot = f"本轮请求使用 {engine} · {thinking} · 只读"
    expect(first_receipt).to_contain_text(snapshot)
    expect(first_receipt).to_contain_text(advanced)
    if effort != "off":
        expect(first_receipt).to_contain_text("已报告的思考用量 17 Token")
    select_setting(panel, "思考强度", "深入思考")
    select_setting(panel, "审批模式", "每次确认")
    replies.append(answer("仅作讨论"))
    send_text(panel, "只用一句话回答。")
    expect(panel).to_contain_text("仅作讨论")
    assert len(calls) == 3 and calls[-1]["reasoning_effort"] == "high"
    page.reload()
    open_panel(page)
    second_receipt = panel.locator("[data-role=assistant] details").nth(1)
    expect(second_receipt.locator("summary")).to_have_text("本轮设置与用量")
    second_receipt.locator("summary").click()
    expect(second_receipt).to_contain_text(f"本轮请求使用 {engine} · 深入思考 · 每次确认")
    expect(second_receipt).to_contain_text("模型未报告思考用量")
    first_receipt.locator("summary").click()
    expect(first_receipt).to_contain_text(snapshot)
    button(panel, "新对话").click()
    expect(panel.get_by_role("combobox", name="思考强度")).to_have_text("深入思考")
    expect(panel.get_by_role("combobox", name="审批模式")).to_have_text("自动编辑")
    button(panel, "执行引擎").click()
    expect(page.get_by_role("menuitemradio", name=advanced, exact=True)).not_to_be_checked()


@pytest.mark.parametrize("limit", [8, 64])
def test_native_ai_step_limit(studio, inference, limit):
    calls, replies = inference
    page, panel, _ = assistant_chat(studio, ENGINES[0])
    button(panel, "执行引擎").click()
    expect(page.get_by_role("menuitemradio", name="64", exact=True)).to_be_checked()
    if limit == 8:
        page.get_by_role("menuitemradio", name="8", exact=True).click()
    else:
        page.keyboard.press("Escape")
    # 用不同尺寸的空间查询跨过旧上限，不触发相同回执的重放保护。
    replies.extend(
        functions((f"room-{i}", "inspect_canvas", {"room": {"width": 200 + i, "height": 320}}))
        for i in range(32)
    )
    replies.append(answer("已比较全部尺寸"))
    send_text(panel, "只比较一组候选画面尺寸的可用空间。")
    if limit == 8:
        expect(panel.get_by_role("alert")).to_contain_text("本轮执行上限", timeout=15000)
        assert len(calls) == 8
    else:
        expect(panel).to_contain_text("已比较全部尺寸", timeout=30000)
        assert len(calls) == 33
    assert last_metrics(page)["writes"] == 0


@pytest.mark.parametrize("engine", ENGINES)
def test_scoped_layout_only(studio, inference, engine):
    client, path, *_ = studio
    _, panel, _ = assistant_chat(studio, engine)
    select_setting(panel, "审批模式", "授权排版")
    calls, replies = inference
    replies.extend(
        [
            edit_call("add", add_text("character", -1, "邮差")),
            edit_call("order", {"op": "arrange", "targets": [1, 2], "mode": "column"}),
            edit_call("revise", {"op": "change", "ref": 2, "text": "修改内容"}),
            answer("排版和文字已更新"),
        ]
    )
    send_text(panel, "新增角色，调整两项位置，再改角色文字")
    confirm = panel.get_by_role("region", name="待确认的操作")
    expect(confirm).to_contain_text("本轮可继续调整这些节点的位置", timeout=12000)
    button(confirm, "确认执行").click()
    expect(confirm).to_contain_text("修改", timeout=12000)
    assert len(calls) == 3 and client.get(path).json()["graph"]["nodes"][1]["text"] == "邮差"
    button(confirm, "确认执行").click()
    expect(panel).to_contain_text("排版和文字已更新")
    assert client.get(path).json()["graph"]["nodes"][1]["text"] == "修改内容"


@pytest.mark.parametrize("engine", ENGINES)
def test_storyboard_independent_layout(studio, inference, engine):
    client, path, *_ = studio
    _, replies = inference
    _, panel, source = assistant_chat(studio, engine)
    shots = [{"name": name, "text": name} for name in ["船", "桥", "月"]]
    replies.extend(
        [
            model_tool(
                "write_storyboard",
                source=1,
                count=3,
                shots=shots,
                layout={"mode": "grid", "columns": 2, "spacing": "compact", "fitText": True},
            ),
            answer("已按两列排版"),
        ]
    )
    send_text(panel, "原稿和三个镜头一共四格，排成两列紧凑网格")
    expect(panel).to_contain_text("已按两列排版", timeout=12000)
    graph = client.get(path).json()["graph"]
    assert len(graph["edges"]) == 3 and {e["source"] for e in graph["edges"]} == {source["id"]}
    assert len({n["x"] for n in graph["nodes"]}) == 2
    assert len({n["y"] for n in graph["nodes"]}) == 2


@pytest.mark.parametrize("engine", ENGINES)
def test_independent_workflow_targets(studio, inference, engine):
    client, path, *_ = studio
    assistant_workflow(client)
    calls, replies = inference
    _, panel, _ = assistant_chat(studio, engine)
    targets = [
        {
            "source": 1,
            "newIndex": i + 1,
            "name": label,
            "kind": "image",
            "values": {"ratio": "16:9"},
        }
        for i, label in enumerate(["蓝调", "暖调", "黑白"])
    ]
    args = {"option": 1, "targets": targets}
    replies.extend(
        [
            model_tool("find_workflows", search="Qwen", kind="image"),
            model_tool("inspect_workflow", option=1),
            functions(("create", "bind_workflow", args)),
            functions(("same", "bind_workflow", args)),
            answer("已绑定三个独立方向"),
        ]
    )
    send_text(panel, "从同一原稿接三个独立的图像对比目标，仅绑定，不生成")
    expect(panel).to_contain_text("已绑定三个独立方向", timeout=12000)
    assert not tool_report(calls[-1])["written"]
    data = client.get(path).json()
    assert (
        not data["tasks"] and len(data["graph"]["nodes"]) == 4 and len(data["graph"]["edges"]) == 3
    )
    assert [n["name"] for n in data["graph"]["nodes"][1:]] == ["蓝调", "暖调", "黑白"]
    replies.extend(
        [
            functions(
                *[(k, "find_workflows", {"scope": k}) for k in ["history", "favorites", "defaults"]]
            ),
            answer("已查目录"),
        ]
    )
    send_text(panel, "只查收藏、默认和画布实际使用记录")
    expect(panel).to_contain_text("已查目录", timeout=12000)
    rows = [json.loads(m["content"]) for m in calls[-1]["messages"] if m["role"] == "tool"]
    assert len(rows) == 3 and all(row["ok"] for row in rows)
    assert client.get(path).json()["revision"] == data["revision"]


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("width", [1440, 390])
def test_creative_skill_sections(studio, engine, width, inference):
    page, panel, _ = assistant_chat(studio, engine, width)
    calls, replies = inference
    sections = (
        "tv",
        "generation",
        "creation",
        "screenwriting",
        "storyboard",
        "shot-analysis",
        "character-studio",
        "visual",
        "sound",
        "editing",
    )
    replies.extend(
        [functions(("read-" + section, "read_skill", {"section": section})) for section in sections]
    )
    replies.append(answer("仅查阅创作资料。"))
    send_text(panel, "查一下画布、生成、叙事、剧本、分镜、视觉、声音和剪辑方法。只讨论。")
    expect(panel).to_contain_text("仅查阅创作资料。", timeout=20000)
    skills = WEB_DIST.parents[2] / "integrations/skills/comfyshop/skills"
    assert [tool_report(call)["document"] for call in calls[1:]] == [
        (skills / f"comfyshop-{section}/SKILL.md").read_text() for section in sections
    ]
    assert last_metrics(page)["writes"] == 0


@pytest.mark.parametrize("engine", ENGINES)
def test_corrected_inputs_and_independent_reads(studio, inference, engine):
    calls, replies = inference
    page, panel, _ = assistant_chat(studio, engine)
    invalid = add_text("direction", -1, "说明")
    replies.extend(
        [
            functions(
                (
                    "bad",
                    "edit_canvas",
                    {"relation": "new", "commands": [invalid | {"kind": "image"}]},
                ),
                ("guide", "read_skill", {"section": "tv"}),
            ),
            edit_call("other", invalid | {"kind": "image", "name": "试稿", "text": "新画面描述"}),
            edit_call(
                "correct", *(add_text("direction", -i, "稿" + str(i), 1, i) for i in range(1, 8))
            ),
            model_tool("inspect_sources", targets=list(range(1, 9))),
            answer("八项已核对。"),
        ]
    )
    send_text(panel, "保留原稿，新增七份文字稿并确认每份正文。")
    expect(panel).to_contain_text("八项已核对。", timeout=18000)
    results = [json.loads(m["content"]) for m in calls[1]["messages"] if m["role"] == "tool"]
    assert results[0]["error"].startswith("media_node_has_no_text_field") and results[1]["document"]
    assert len(tool_report(calls[-1])["targets"]) == 8 and last_metrics(page)["writes"] == 1


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("width", [375, 1440])
def test_spatial_edit_preserves_manual_placement_after_reload(studio, engine, width, inference):
    calls, replies = inference
    client, path, *_ = studio
    page, panel, _ = assistant_chat(studio, engine, width)
    replies.extend(
        [
            edit_call("notes", add_text("想法", -1, "风"), add_text("草图", -2, "光")),
            answer("两份写好了"),
        ]
    )
    send_text(panel, "关联两份创作笔记")
    expect(panel).to_contain_text("两份写好了", timeout=10000)
    saved = client.get(path).json()
    source, first, second = saved["graph"]["nodes"]
    first.update(x=second["x"] + 5, y=second["y"] + 4)
    save_canvas(client, saved, [source, first, second], saved["graph"]["edges"]).raise_for_status()
    page.reload()
    panel = open_panel(page)
    tidy = {"op": "tidy", "targets": [1, 2, 3], "reserveBelow": 42}
    replies.extend(
        [
            edit_call("text", {"op": "change", "ref": 3, "text": "从河底浮出的光。" * 24}),
            functions(("trial", "inspect_canvas", {"focus": [3], "preview": [tidy]})),
            model_tool("inspect_canvas", focus=[3], room={"width": 200, "height": 260, "near": 2}),
            edit_call("free", tidy),
            edit_call("again", tidy),
            functions(("inspect-again", "inspect_canvas", {"focus": [3]})),
            answer("已检查排版"),
        ]
    )
    send_text(panel, "扩写草图并整理周围，原稿和我移过的位置保持不变")
    expect(panel).to_contain_text("已检查排版", timeout=15000)
    proposal = tool_report(calls[-5])
    assert proposal["written"] is False and not proposal["preview"]["space"]["conflicts"]
    assert proposal["preview"]["space"]["wireLength"] > 0
    assert [n["ref"] for n in proposal["preview"]["changed"]] == [3]
    snapshot = tool_report(calls[-4])
    assert snapshot["space"]["conflicts"][0]["gap"] < 0
    assert snapshot["space"]["room"] and snapshot["space"]["view"]["width"] > 0
    assert [n.get("movable", False) for n in snapshot["nodes"]] == [False, False, True]
    assert snapshot["nodes"][2]["fitHeight"] > second["height"]
    assert tool_report(calls[-3])["written"] and not tool_report(calls[-2])["written"]
    result = tool_report(calls[-1])
    assert not result["space"]["conflicts"]
    assert result["nodes"][2]["height"] == second["height"]
    assert result["nodes"][2]["width"] == second["width"]
    assert all(result["nodes"][2][k] == v for k, v in proposal["preview"]["changed"][0].items())
    final = client.get(path).json()["graph"]
    assert final["nodes"][:2] == [source, first]
    assert final["edges"] == saved["graph"]["edges"]
    assert last_metrics(page)["writes"] == 2


@pytest.mark.parametrize("engine", ENGINES)
def test_inline_workflow_targets_without_upstream(studio, inference, engine):
    client, path, *_ = studio
    assistant_workflow(client)
    calls, replies = inference
    page = open_editor(studio, 1440)
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    targets = [
        dict(kind="image", newIndex=i, name=text, values={"ratio": "3:2", "prompt": text})
        for i, text in enumerate(["远帆", "浮岛"], 1)
    ]
    args = {"option": 1, "targets": targets}
    replies.extend(
        [
            model_tool("find_workflows", search="Qwen", kind="image"),
            model_tool("inspect_workflow", option=1),
            functions(
                (
                    "conflict",
                    "bind_workflow",
                    {"option": 1, "targets": [targets[0] | {"target": 1}]},
                )
            ),
            functions(("independent", "bind_workflow", args)),
            functions(("repeat", "bind_workflow", args)),
            answer("两个独立目标已就绪"),
        ]
    )
    send_text(panel, "直接把两套完整参数放在独立图片节点，不建文字，不提交。")
    expect(panel).to_contain_text("两个独立目标已就绪", timeout=14000)
    assert "choose_target_or_new_index" in tool_report(calls[3])["error"]
    assert tool_report(calls[4])["written"] and not tool_report(calls[5])["written"]
    result = client.get(path).json()
    assert not result["tasks"] and not result["graph"]["edges"]
    assert [n["workflow"]["values"] for n in result["graph"]["nodes"]] == [
        t["values"] for t in targets
    ]
    assert last_metrics(page)["writes"] == 1


@pytest.mark.parametrize("engine", ENGINES)
def test_truncated_call_never_retries_or_writes(studio, inference, engine):
    calls, replies = inference
    client, path, *_ = studio
    _, panel, _ = assistant_chat(studio, engine)
    response = edit_call("partial", add_text("character", -1, "未完成"))
    response["choices"][0]["finish_reason"] = "length"
    replies.append(response)
    send_text(panel, "写一个角色")
    expect(panel.get_by_role("alert")).to_contain_text("长度上限", timeout=15000)
    expect(panel.get_by_role("textbox")).to_have_value("写一个角色")
    assert len(calls) == 1 and len(client.get(path).json()["graph"]["nodes"]) == 1


@pytest.mark.parametrize("engine", ENGINES)
def test_read_only_layout_trial_rejects_content_edits(studio, inference, engine):
    client, path, *_ = studio
    calls, replies = inference
    _, panel, _ = assistant_chat(studio, engine)
    select_setting(panel, "审批模式", "只读")
    before = client.get(path).json()["graph"]
    replies.extend(
        [
            functions(
                ("unsafe", "inspect_canvas", {"preview": [{"op": "remove", "targets": [1]}]})
            ),
            model_tool("inspect_canvas", preview=[{"op": "move", "ref": 1, "x": 530, "y": 120}]),
            answer("只是试排"),
        ]
    )
    send_text(panel, "试试看放到右边，不要动实际画布")
    expect(panel).to_contain_text("只是试排", timeout=15000)
    assert "preview" in tool_report(calls[1])["error"]
    assert tool_report(calls[2])["preview"]["changed"][0]["x"] == 530
    assert not last_metrics(panel.page)["writes"] and client.get(path).json()["graph"] == before
