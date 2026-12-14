"""从个人 TV 和团队素材库验证实时编辑、单次手势撤销与 PNG 导出。"""

from contextlib import contextmanager
from io import BytesIO
from uuid import uuid4

import pytest
from PIL import Image
from playwright.sync_api import expect
from test_prompt_library_browser import button
from test_team_spaces import open_space_picker
from test_tv import choice, edge, node, published, save_canvas
from test_tv_browser import drag, touch_drag, tv_page
from test_tv_browser import tv_site as tv_site


def assert_floating_canvas(editor):
    window = editor.bounding_box()
    header = editor.locator("header").bounding_box()
    viewport = editor.get_by_role("group", name="画布", exact=True)
    rect = viewport.bounding_box()
    assert rect["y"] == pytest.approx(header["y"] + header["height"], abs=1)
    assert rect["x"] == pytest.approx(window["x"], abs=1)
    assert rect["width"] == pytest.approx(window["width"], abs=1)
    assert rect["y"] + rect["height"] == pytest.approx(window["y"] + window["height"], abs=1)
    canvas = viewport.locator("canvas")
    view_width, view_height = viewport.evaluate("el => [el.clientWidth, el.clientHeight]")
    expect(canvas).to_have_css("width", f"{view_width}px")
    expect(canvas).to_have_css("height", f"{view_height}px")
    assert canvas.bounding_box() == pytest.approx(rect, abs=1)
    dock = editor.locator(".canvas-view-controls")
    controls = dock.bounding_box()
    assert 0 <= rect["x"] + rect["width"] - (controls["x"] + controls["width"]) <= 16
    assert 0 <= rect["y"] + rect["height"] - (controls["y"] + controls["height"]) <= 16
    status = dock.get_by_role("status", name="输出尺寸")
    assert status.evaluate("""el => {
        const r = el.getBoundingClientRect();
        return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          ?.closest('.canvas-editor-viewport');
    }""")


@contextmanager
def editing_workspace(tv_site, web_engine, width, team, image, *, from_node=False):
    origin, auth, _, client = tv_site
    scope = {}
    prefix = "/api/v1"
    if team:
        group = client.post("/api/v1/teams", json={"name": "图片编辑组"}).raise_for_status().json()
        scope["workspace_team"] = group["id"]
        prefix += "/teams/" + group["id"]
    stream = BytesIO()
    image.save(stream, "PNG")
    source = (
        client.put(
            f"{prefix}/assets/{uuid4()}",
            params={"filename": "样图.png", "save_to_library": True},
            content=stream.getvalue(),
        )
        .raise_for_status()
        .json()
    )
    tv_path = None
    with web_engine.launch() as browser:
        if team:
            page = browser.new_page(
                base_url=origin,
                viewport={"width": width, "height": 800},
                locale="zh-CN",
                has_touch=True,
                service_workers="block",
            )
            assert page.request.post("/api/v1/auth/login", data=auth, headers={"Origin": origin}).ok
            page.goto("/workspace/assets")
            open_space_picker(page).get_by_role("button", name="图片编辑组", exact=True).click()
            page.get_by_role("button", name="预览 样图.png", exact=True).click()
        else:
            page = tv_page(
                browser, origin, auth, width, 850, mobile=width <= 700, service_workers="block"
            )
            tv_path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
            tv = client.get(tv_path).raise_for_status().json()
            save_canvas(
                client, tv, [node("image", x=150, y=150, assetId=source["id"])], []
            ).raise_for_status()
            page.reload()
            if not from_node:
                page.locator(".tv-material-body").dblclick()
        yield client, scope, page, source, tv_path, stream.getvalue()


def save_new_images(page, editor, team, count=1):
    if team:
        label = "另存为新素材" if count == 1 else f"分别保存 {count} 张图片"
        editor.get_by_role("button", name=label, exact=True).click()
        return
    editor.get_by_role("button", name="保存到画布", exact=True).click()
    label = "新建节点并连线" if count == 1 else f"新建 {count} 个节点并连线"
    page.get_by_role("menuitem", name=label, exact=True).click()


def expect_editor_closed(page):
    # 保存菜单打开时编辑器暂时对辅助技术隐藏，等弹框实际卸载后再检查写入结果。
    expect(page.locator(".media-edit-dialog")).to_have_count(0)


def assert_result_connections(graph, source_asset_id, result_asset_ids):
    nodes = {n["assetId"]: n["id"] for n in graph["nodes"]}
    assert set(nodes) == {source_asset_id, *result_asset_ids}
    assert len(graph["edges"]) == len(result_asset_ids)
    assert {(e["source"], e["target"]) for e in graph["edges"]} == {
        (nodes[source_asset_id], nodes[asset]) for asset in result_asset_ids
    }


@pytest.mark.parametrize("width", [1280, 320])
def test_tv_image_edit_shortcuts(tv_site, web_engine, width, tmp_path):
    image = Image.new("RGB", (512, 320), "seagreen")
    with editing_workspace(tv_site, web_engine, width, False, image, from_node=True) as workspace:
        client, _, page, _, path, _ = workspace
        page.set_default_timeout(6000)
        page.locator(".tv-material-body").click()
        for tool, panel in [
            ("旋转与翻转", "方向"),
            ("标注", "标注"),
            ("图片裁剪", "裁剪"),
            ("智能扩图", "智能扩图"),
        ]:
            button(page, "全部功能").click()
            tools = page.get_by_role("dialog" if width <= 700 else "region", name="全部功能")
            button(tools, tool).click()
            editor = page.get_by_role("dialog", name="图片编辑", exact=True)
            if tool == "智能扩图":
                surface = editor.get_by_role("region", name=panel)
                expect(surface.get_by_role("group", name="调整扩图边界")).to_be_visible()
                expect(button(surface, "生成")).to_be_disabled()
                page.screenshot(path=tmp_path / "outpaint.png", animations="disabled")
            else:
                expect(page.get_by_role("dialog", name=panel, exact=True)).to_be_in_viewport()
                page.screenshot(path=tmp_path / f"{panel}.png", animations="disabled")
                page.keyboard.press("Escape")
                button(editor, "关闭").click()
                expect_editor_closed(page)
        assert len(client.get(path).json()["graph"]["nodes"]) == 1
        assert not client.get("/api/v1/tasks").json()["items"]


@pytest.mark.parametrize("width", [1280, 320])
def test_tv_grid_tools_export_selected_cells(tv_site, web_engine, width, tmp_path):
    image = Image.new("RGB", (805, 507), "orange")
    image.paste("green", (0, 0, 201, 126))
    mobile = width == 320
    with editing_workspace(tv_site, web_engine, width, False, image, from_node=True) as workspace:
        client, _, page, _, path, _ = workspace
        prior_ids = {a["id"] for a in client.get("/api/v1/assets").json()["items"]}
        page.set_default_timeout(6000)
        if not mobile:
            page.locator(".tv-material-body").click()
        button(page, "全部功能").click()
        panel = page.get_by_role("dialog" if mobile else "region", name="全部功能")
        expect(panel).to_be_visible()
        if not mobile:
            expect(panel.locator("footer .tv-reference-trigger")).to_be_in_viewport()
        panel.get_by_label("搜索功能").fill("宫格")
        expect(button(panel, "局部重绘")).to_have_count(0)
        panel.get_by_label("搜索功能").fill("")
        button(panel, "宫格切分").click()
        for label in ("2×2", "3×3", "4×4", "5×5", "自定义"):
            expect(button(panel, label)).to_be_visible()
        page.screenshot(path=tmp_path / "tools.png", animations="disabled")
        if not mobile:
            button(panel, "展开").click()
            button(panel, "固定侧栏").click()
            expect(panel).to_have_attribute("data-wide", "true")
            bounds = panel.bounding_box()
            assert (
                bounds["y"] + bounds["height"]
                <= page.locator(".tv-editor-bottom").bounding_box()["y"] + 1
            )
            page.screenshot(path=tmp_path / "expanded.png", animations="disabled")
        assert panel.evaluate("e=>e.scrollWidth <= e.clientWidth")
        button(panel, "4×4").click()
        if mobile:
            button(page, "使用 样图.png").click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        expect(editor.locator(".image-edit-tile")).to_have_count(16)
        button(editor, "裁剪").click()
        crop = page.get_by_role("dialog", name="裁剪", exact=True)
        button(crop, "取消全选").click()
        expect(crop.get_by_text("已选 0 / 16 格")).to_be_visible()
        page.keyboard.press("Escape")
        for cell in ("第 1 行第 1 列", "第 4 行第 4 列"):
            button(editor, cell).click()
            expect(button(editor, cell)).to_have_attribute("aria-pressed", "true")
        page.screenshot(path=tmp_path / "grid.png", animations="disabled")
        save_new_images(page, editor, False, 2)
        expect_editor_closed(page)
        expect(page.locator(".react-flow__node")).to_have_count(4 if mobile else 3)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        graph = client.get(path).json()["graph"]
        assert len(graph["edges"]) == 2
        assert len({e["source"] for e in graph["edges"]}) == 1
        exported = [
            a for a in client.get("/api/v1/assets").json()["items"] if a["id"] not in prior_ids
        ]
        assert len(exported) == 2
        cells = {"1,1/4,4": (0, 0, 201, 126), "4,4/4,4": (603, 380, 805, 507)}
        for record in exported:
            with Image.open(BytesIO(client.get(record["media"]["src"]).content)) as tile:
                expected = image.crop(cells.pop(tile.info["ComfyShop grid"]))
                assert tile.size == expected.size
                assert tile.convert("RGB").tobytes() == expected.tobytes()
        if mobile:
            button(page, "全部功能").click()
        expect(button(panel, "最近使用 · 宫格切分")).to_be_visible()
        button(panel, "关闭").click()
        button(page, "撤销").click()
        expect(page.locator(".react-flow__node")).to_have_count(2 if mobile else 1)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert not client.get(path).json()["graph"]["edges"]


def test_tv_grid_tools_custom_and_odd_pixel_round_trip(tv_site, web_engine, tmp_path):
    # 非整数格宽、格高。每个像素唯一，拼回原图可同时发现遗漏、重叠和错位。
    image = Image.new("RGB", (81, 53))
    image.putdata([(x, y, (x + y) % 256) for y in range(53) for x in range(81)])
    with editing_workspace(tv_site, web_engine, 375, False, image, from_node=True) as workspace:
        client, _, page, _, path, _ = workspace
        page.set_default_timeout(7000)
        page.locator(".tv-material-body").click()
        button(page, "图片工具").click()
        button(page, "宫格切分").click()
        button(page, "自定义").click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        crop = page.get_by_role("dialog", name="裁剪", exact=True)
        button(crop, "5×5").click()
        button(crop, "按编号选格").click()
        button(crop, "第 5 行第 5 列").click()
        expect(crop.get_by_text("已选 24 / 25 格")).to_be_visible()
        page.screenshot(path=tmp_path / "pick-tiles.png", animations="disabled")
        button(crop, "全选").click()
        page.keyboard.press("Escape")
        editor.get_by_role("slider", name="第 1 条竖线").press("ArrowRight")
        editor.get_by_role("slider", name="第 4 条横线").press("ArrowUp")
        save_new_images(page, editor, False, 25)
        expect_editor_closed(page)
        expect(page.locator(".react-flow__node")).to_have_count(26)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        graph = client.get(path).json()["graph"]
        rebuilt = Image.new("RGB", image.size)
        xs, ys = (0, 17, 32, 48, 64, 81), (0, 10, 21, 31, 41, 53)
        for node in graph["nodes"][1:]:
            record = client.get("/api/v1/assets/" + node["assetId"]).raise_for_status().json()
            with Image.open(BytesIO(client.get(record["media"]["src"]).content)) as tile:
                pos, grid = tile.info["ComfyShop grid"].split("/")
                assert grid == "5,5"
                row, column = (int(n) - 1 for n in pos.split(","))
                assert tile.size == (xs[column + 1] - xs[column], ys[row + 1] - ys[row])
                rebuilt.paste(tile.convert("RGB"), (xs[column], ys[row]))
        assert rebuilt.tobytes() == image.tobytes()


def test_crop_handles_clear_zoom_controls_in_landscape(tv_site, web_engine):
    with editing_workspace(
        tv_site, web_engine, 667, True, Image.new("RGB", (1280, 800))
    ) as workspace:
        page = workspace[2]
        page.set_viewport_size({"width": 667, "height": 320})
        page.get_by_role("button", name="图片编辑", exact=True).click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        handles = editor.locator(".image-frame-handle")
        expect(handles).to_have_count(8)
        for width, height in [(667, 320), (740, 360), (844, 390)]:
            page.set_viewport_size({"width": width, "height": height})
            page.wait_for_function(
                """() => {
                const handles = document.querySelectorAll('.image-edit-stage .image-frame-handle');
                return handles.length === 8 && [...handles].every(handle => {
                    const r = handle.getBoundingClientRect();
                    return handle.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
                });
            }""",
                timeout=3000,
            )


@pytest.mark.parametrize(("width", "team"), [(1280, False), (320, True)])
def test_image_edit_from_workspace(tv_site, web_engine, width, team, tmp_path):
    image = Image.new("RGBA", (80, 40), "red")
    image.paste("blue", (40, 0, 80, 40))
    image.paste((0, 0, 0, 0), (20, 0, 30, 40))
    image.paste("yellow", (30, 0, 60, 8))
    with editing_workspace(tv_site, web_engine, width, team, image) as workspace:
        client, scope, page, source, tv_path, original_bytes = workspace
        writes = []
        page.on(
            "request",
            lambda r: writes.append((r.method, r.url)) if r.method in ("POST", "PUT") else None,
        )
        page.get_by_role("button", name="图片编辑", exact=True).click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)

        def click(name):
            editor.get_by_role("button", name=name, exact=True).click()

        def panel(name):
            popover = page.get_by_role("dialog", name=name, exact=True).and_(
                page.locator('[data-state="open"]')
            )
            if not popover.is_visible():
                click(name)
            expect(popover).to_be_visible()
            return popover

        def crop_ratio(name):
            panel("裁剪").get_by_role("radio", name=name, exact=True).click()

        def more(name):
            panel("更多操作").get_by_role("button", name=name, exact=True).click()

        def redo():
            if team:
                more("重做")
            else:
                click("重做")

        expect(editor).to_have_attribute("data-fullscreen", "false")
        expect(editor).to_have_accessible_description("样图.png")
        title = editor.get_by_role("heading", name="图片编辑", exact=True)
        assert title.bounding_box()["width"] <= 1
        assert editor.get_by_text("样图.png", exact=True).bounding_box()["width"] <= 1
        window = editor.bounding_box()
        assert window["width"] < width and window["height"] < page.viewport_size["height"]
        assert_floating_canvas(editor)
        click("全屏")
        expect(editor).to_have_attribute("data-fullscreen", "true")
        assert abs(editor.bounding_box()["width"] - width) <= 1
        assert_floating_canvas(editor)
        click("退出全屏")
        assert editor.bounding_box()["width"] == window["width"]
        dimensions = editor.get_by_role("status", name="输出尺寸")
        panel("缩放 100%").get_by_role("button", name="放大", exact=True).click()
        expect(dimensions).to_contain_text("80 × 40 px")
        panel("缩放 125%").get_by_role("button", name="适合画布").click()
        click("缩放 100%")
        handle = editor.get_by_role("button", name="调整右下角")
        handle.press("ArrowLeft")
        expect(dimensions).to_contain_text("79 × 40 px")
        handle.press("Control+z")
        expect(dimensions).to_contain_text("80 × 40 px")
        panel("方向").get_by_role("button", name="顺时针旋转 90°").click()
        crop_ratio("4:3")
        expect(dimensions).to_contain_text("40 × 30 px")
        click("撤销")
        click("撤销")
        expect(dimensions).to_contain_text("80 × 40 px")
        crop_ratio("1:1")
        expect(dimensions).to_contain_text("40 × 40 px")
        editor.get_by_role("group", name="画布", exact=True).press("Shift+ArrowLeft")
        expected = image.crop((10, 0, 50, 40))
        direction = panel("方向")
        horizontal = direction.get_by_role("button", name="水平翻转")
        vertical = direction.get_by_role("button", name="垂直翻转")
        if not team:
            horizontal.click()
            expect(horizontal).to_have_attribute("aria-pressed", "true")
            click("撤销")
            panel("方向")
            expect(horizontal).to_have_attribute("aria-pressed", "false")
            redo()
            expected = expected.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        panel("方向").get_by_role("button", name="顺时针旋转 90°").click()
        expected = expected.transpose(Image.Transpose.ROTATE_270)
        if team:
            vertical.click()
            horizontal.click()
            expected = expected.transpose(Image.Transpose.FLIP_TOP_BOTTOM).transpose(
                Image.Transpose.FLIP_LEFT_RIGHT
            )
        else:
            expect(horizontal).to_have_attribute("aria-pressed", "false")
        expect(vertical).to_have_attribute("aria-pressed", "true")
        panel("缩放").get_by_role("button", name="50%").click()
        expect(dimensions).to_contain_text("20 × 20 px")
        padding = panel("补边")
        slider = padding.get_by_role("slider", name="四周边距")
        click("补边")
        editor.get_by_role("button", name="调整右下角").press("ArrowRight")
        expect(dimensions).to_contain_text("22 × 22 px")
        click("撤销")
        expect(dimensions).to_contain_text("20 × 20 px")
        track = panel("补边").locator(".ui-slider-track").bounding_box()
        slider.hover()
        page.mouse.down()
        page.mouse.move(track["x"] + track["width"] / 2, track["y"] + track["height"] / 2, steps=8)
        expect(dimensions).not_to_contain_text("20 × 20 px")
        page.mouse.up()
        click("撤销")
        expect(dimensions).to_contain_text("20 × 20 px")
        panel("补边")
        for _ in range(3):
            slider.press("ArrowRight")
        expect(dimensions).to_contain_text("26 × 26 px")
        if team:
            padding.get_by_role("button", name="白色").click()
        more("查看原图")
        expect(dimensions).to_contain_text("80 × 40 px")
        more("查看原图")
        expect(dimensions).to_contain_text("26 × 26 px")
        click("撤销")
        redo()
        click("全屏")
        zoom_panel = panel("缩放 100%")
        page.keyboard.press("Escape")
        expect(zoom_panel).to_be_hidden()
        expect(editor).to_have_attribute("data-fullscreen", "true")
        page.keyboard.press("Escape")
        expect(editor).to_have_attribute("data-fullscreen", "false")
        expect(dimensions).to_contain_text("26 × 26 px")
        panel("方向")
        expect(vertical).to_have_attribute("aria-pressed", "true")
        click("方向")
        assert editor.locator("header").get_by_role("button", name="补边").is_visible()
        assert editor.evaluate("e => e.scrollWidth <= e.clientWidth")
        page.screenshot(path=tmp_path / "image-edit.png", animations="disabled")
        with page.expect_response(
            lambda r: "/assets/" in r.url and r.request.method == "PUT"
        ) as upload:
            save_new_images(page, editor, team)
        item = upload.value.json()
        expect(editor).to_be_hidden()
        if not team:
            expect(page.locator(".react-flow__node")).to_have_count(2)
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
            assert_result_connections(
                client.get(tv_path).json()["graph"], source["id"], {item["id"]}
            )
        assert len([url for method, url in writes if method == "PUT" and "/assets/" in url]) == 1
        assert not any("/tasks" in url or "/generate" in url for _, url in writes)
        assert client.get(source["media"]["src"]).content == original_bytes
        with Image.open(
            BytesIO(client.get(item["media"]["src"]).raise_for_status().content)
        ) as out:
            assert out.size == (26, 26)
            assert out.getpixel((0, 0)) == ((255, 255, 255, 255) if team else (0, 0, 0, 0))
            expected = expected.resize((20, 20), Image.Resampling.NEAREST)
            for x in (1, 6, 12, 18):
                for y in (1, 6, 12, 18):
                    assert out.getpixel((x + 3, y + 3)) == expected.getpixel((x, y))
        assert item["id"] in {
            v["id"] for v in client.get("/api/v1/assets", params=scope).json()["items"]
        }


@pytest.mark.parametrize(("width", "team"), [(1280, False), (320, True)])
def test_annotations_compare_and_grid_export(tv_site, web_engine, width, team):
    # 非对称渐变让颜色、局部马赛克、方向和宫格顺序都能用实际像素验证。
    image = Image.new("RGB", (96, 54))
    image.putdata(
        [(30 + x * 2, 24 + y * 3, (31 * x + 47 * y) % 255) for y in range(54) for x in range(96)]
    )
    sample = (69, 121, 173, 255)
    image.paste(sample[:3], (25, 18, 45, 31))
    with editing_workspace(tv_site, web_engine, width, team, image, from_node=True) as workspace:
        client, scope, page, source, tv_path, original_bytes = workspace
        if not team:
            page.locator(".tv-material-body").click()
        page.get_by_role("button", name="图片编辑", exact=True).click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        if not team:
            expect(page.locator(".tv-preview")).to_have_count(0)
        status = editor.get_by_role("status", name="输出尺寸")

        def button(parent, name):
            return parent.get_by_role("button", name=name, exact=True)

        def panel(name):
            layer = page.get_by_role("dialog", name=name, exact=True).and_(
                page.locator('[data-state="open"]')
            )
            if not layer.is_visible():
                button(editor, name).click()
            expect(layer).to_be_visible()
            return layer

        def number(parent, label, value):
            field = parent.get_by_role("spinbutton", name=label, exact=True)
            field.fill(str(value))
            field.press("Enter")

        def point(x, y):
            rect = editor.locator(".canvas-transparency").bounding_box()
            return rect["x"] + x * rect["width"], rect["y"] + y * rect["height"]

        def canvas_color(x, y):
            return editor.locator("canvas").evaluate(
                """async (c,[x,y]) => {
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const b=c.getBoundingClientRect();
                return [...c.getContext('2d').getImageData((x-b.x)*c.width/b.width,(y-b.y)*c.height/b.height,1,1).data];
            }""",
                point(x, y),
            )

        def compare():
            button(panel("更多操作") if team else editor, "滑动对比").click()

        panel("裁剪").get_by_role("radio", name="16:9").click()
        size = panel("缩放")
        expect(size).to_be_focused()
        button(size, "1920 × 1080").click()
        expect(status).to_contain_text("1920 × 1080 px")
        number(size, "宽度 (px)", 1280)
        expect(status).to_contain_text("1280 × 720 px")
        button(size, "锁定宽高比").click()
        number(size, "宽度 (px)", 81)
        number(size, "高度 (px)", 49)
        expect(status).to_contain_text("81 × 49 px")

        orientation = panel("方向")
        angle = orientation.get_by_role("slider", name="拉直角度")
        angle.hover()
        page.mouse.down()
        track = orientation.locator(".ui-slider-track").bounding_box()
        page.mouse.move(
            track["x"] + track["width"] * 0.53, track["y"] + track["height"] / 2, steps=6
        )
        expect(editor.locator('.image-edit-guides [data-grid-axis="columnCuts"]')).to_have_count(5)
        expect(editor.locator('.image-edit-guides [role="slider"]')).to_have_count(0)
        page.mouse.up()
        expect(editor.locator(".image-edit-guides")).to_have_count(0)
        button(editor, "撤销").click()
        angle = panel("方向").get_by_role("slider", name="拉直角度")
        expect(angle).to_have_attribute("aria-valuenow", "0")
        for _ in range(20):
            angle.press("ArrowRight")
        expect(angle).to_have_attribute("aria-valuenow", "2")

        padding = panel("补边")
        button(padding, "四边联动").click()
        button(editor, "补边").click()
        drag(page, point(1, 0.5), point(1.1, 0.5))
        expect(status).to_contain_text("89 × 49 px")
        button(editor, "撤销").click()
        right = editor.get_by_role("button", name="调整右边")
        right.press("ArrowRight")
        right.press("ArrowRight")
        editor.get_by_role("button", name="调整上边").press("ArrowUp")
        expect(status).to_contain_text("83 × 50 px")
        button(panel("补边"), "从图中吸色").click()
        assert tuple(canvas_color(0.35, 0.45)) == sample
        page.mouse.click(*point(0.35, 0.45))
        expect(editor.get_by_text("点击图片取色")).to_be_hidden()

        tone = panel("调色")
        labels = ("曝光", "对比度", "饱和度", "色温")
        expect(tone.get_by_role("slider")).to_have_count(len(labels))
        for steps, label in enumerate(labels, start=1):
            slider = tone.get_by_role("slider", name=label, exact=True)
            expect(slider).to_be_in_viewport()
            for _ in range(steps):
                slider.press("ArrowRight")
        button(editor, "调色").click()
        tone = panel("调色")
        for label, value in zip(labels, ("0.1 EV", "2%", "3%", "4%"), strict=True):
            expect(tone.get_by_role("slider", name=label)).to_have_attribute(
                "aria-valuetext", value
            )
        button(editor, "调色").click()

        for tool, y in (("箭头", 0.2), ("方框", 0.3), ("画笔", 0.45), ("马赛克", 0.65)):
            button(panel("标注"), tool).click()
            drag(page, point(0.1, y), point(0.45, y + 0.12))
        button(panel("标注"), "文字").click()
        page.mouse.click(*point(0.6, 0.54))
        entry = editor.get_by_role("textbox", name="文字", exact=True)
        entry.fill("TV")
        entry.press("Enter")
        expect(entry).to_be_hidden()

        compare()
        # 定位到滑动对比的原生键盘操作柄。
        divider = editor.locator('.comparison-divider[role="slider"]')
        expect(divider).to_have_attribute("aria-valuenow", "50")
        before = canvas_color(0.25, 0.45)
        (touch_drag if team and web_engine.name == "chromium" else drag)(
            page, point(0.5, 0.5), point(0.08, 0.5)
        )
        assert int(divider.get_attribute("aria-valuenow")) in range(5, 12)
        assert canvas_color(0.25, 0.45) != before
        divider.press("Home")
        expect(divider).to_have_attribute("aria-valuenow", "0")
        edited_sample = canvas_color(0.72, 0.35)
        panel("缩放 100%").get_by_role("button", name="放大").click()
        button(editor, "缩放 125%").click()
        expect(divider).to_have_attribute("aria-valuenow", "0")
        viewport = editor.get_by_role("group", name="画布", exact=True)
        viewport.focus()
        start_x, start_y = point(0.5, 0.5)
        before_x = divider.bounding_box()["x"]
        page.keyboard.down("Space")
        drag(page, (start_x, start_y), (start_x + 24, start_y + 12))
        page.keyboard.up("Space")
        assert divider.bounding_box()["x"] == pytest.approx(before_x + 24, abs=1)
        expect(divider).to_have_attribute("aria-valuenow", "0")
        viewport.press("0")
        compare()

        crop = panel("裁剪")
        button(crop, "2×2").click()
        button(editor, "裁剪").click()
        column = editor.get_by_role("slider", name="第 1 条竖线")
        expect(column).to_have_attribute("aria-valuenow", "41")
        slide_line = touch_drag if team and web_engine.name == "chromium" else drag
        slide_line(page, point(41 / 83, 0.2), point(29 / 83, 0.2))
        expect(column).to_have_attribute("aria-valuenow", "29")
        button(editor, "撤销").click()
        expect(column).to_have_attribute("aria-valuenow", "41")
        button(panel("更多操作") if team else editor, "重做").click()
        expect(column).to_have_attribute("aria-valuenow", "29")
        crop = panel("裁剪")
        number(crop, "行数", 3)
        button(editor, "裁剪").click()
        expect(column).to_have_attribute("aria-valuenow", "29")
        first_row = editor.get_by_role("slider", name="第 1 条横线")
        second_row = editor.get_by_role("slider", name="第 2 条横线")
        expect(editor.locator('.image-edit-guides [role="slider"]')).to_have_count(3)
        first_row.press("End")
        first_row.press("ArrowDown")
        expect(first_row).to_have_attribute("aria-valuenow", "32")
        expect(second_row).to_have_attribute("aria-valuenow", "33")
        button(editor, "撤销").click()
        expect(first_row).to_have_attribute("aria-valuenow", "16")
        viewport.press("+")
        slide_line(page, point(0.73, 16 / 50), point(0.73, 11 / 50))
        expect(first_row).to_have_attribute("aria-valuenow", "11")
        second_row.press("ArrowDown")
        expect(second_row).to_have_attribute("aria-valuenow", "34")
        viewport.press("0")
        # 第一次上传中断后重试，已经写入的格子保持同一标识。
        prior_ids = {a["id"] for a in client.get("/api/v1/assets", params=scope).json()["items"]}
        writes = []
        failed = [False]

        def interrupt(route):
            if route.request.method == "PUT":
                writes.append(route.request.url)
                if len(writes) == 2 and not failed[0]:
                    failed[0] = True
                    route.fulfill(status=503, json={"detail": "上传暂时中断"})
                    return
            route.continue_()

        page.route("**/assets/*", interrupt)
        save_new_images(page, editor, team, 6)
        expect(editor.get_by_role("alert")).to_be_visible()
        save_new_images(page, editor, team, 6)
        expect_editor_closed(page)
        assert len(set(writes)) == 6
        records = [
            r
            for r in client.get("/api/v1/assets", params=scope).json()["items"]
            if r["id"] not in prior_ids
        ]
        assert len(records) == 6
        rebuilt = Image.new("RGBA", (83, 50))
        for record in records:
            with Image.open(
                BytesIO(client.get(record["media"]["src"]).raise_for_status().content)
            ) as tile:
                pos, grid = tile.info["ComfyShop grid"].split("/")
                row, col = (int(n) - 1 for n in pos.split(","))
                assert grid == "3,2"
                assert record["filename"].endswith(f"-r{row + 1}-c{col + 1}.png")
                xs, ys = (0, 29, 83), (0, 11, 34, 50)
                x, y = xs[col], ys[row]
                assert tile.size == (xs[col + 1] - x, ys[row + 1] - y)
                rebuilt.paste(tile, (x, y))
        assert rebuilt.getpixel((82, 0)) == sample
        assert (
            max(abs(a - b) for a, b in zip(rebuilt.getpixel((59, 17)), edited_sample, strict=True))
            <= 40
        )
        assert any(r > 240 and g < 85 and b < 75 for r, g, b, _ in rebuilt.get_flattened_data())
        assert client.get(source["media"]["src"]).content == original_bytes
        if not team:
            expect(page.locator(".react-flow__node")).to_have_count(7)
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
            saved = client.get(tv_path).json()["graph"]
            assert_result_connections(saved, source["id"], {r["id"] for r in records})
            button(page, "撤销").click()
            expect(page.locator(".react-flow__node")).to_have_count(1)
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
            assert client.get(tv_path).json()["graph"]["edges"] == []
            button(page, "重做").click()
            expect(page.locator(".react-flow__node")).to_have_count(7)
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
            page.reload()
            expect(page.locator(".react-flow__node")).to_have_count(7)
            assert client.get(tv_path).json()["graph"]["edges"] == saved["edges"]


@pytest.mark.parametrize(("width", "team"), [(1280, False), (320, True)])
def test_layers_compose_local_files_and_library_images(tv_site, web_engine, width, team, tmp_path):
    image = Image.new("RGB", (200, 120), "navy")
    with editing_workspace(tv_site, web_engine, width, team, image) as workspace:
        client, scope, page, source, _, _ = workspace
        requests = []
        page.on(
            "request",
            lambda r: requests.append(r.url) if r.method == "PUT" and "/assets/" in r.url else None,
        )
        page.get_by_role("button", name="图片编辑", exact=True).click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        layers = editor.get_by_role("button", name="图层", exact=True)
        layers.click()
        panel = page.get_by_role("dialog", name="图层", exact=True)
        active = panel.get_by_role("combobox", name="当前图层")

        def add(name, layer):
            stream = BytesIO()
            layer.save(stream, "PNG")
            panel.locator("input[type=file]").set_input_files(
                {"name": name, "mimeType": "image/png", "buffer": stream.getvalue()}
            )
            expect(active).to_contain_text(name)

        panel.get_by_role("button", name="从资产库选择", exact=True).click()
        picker = page.get_by_role("dialog", name="从资产库选择", exact=True)
        picker.get_by_role("button", name="使用 样图.png", exact=True).click()
        expect(active).to_contain_text("样图.png")
        panel.get_by_role("button", name="移除样图.png").click()
        expect(active).to_have_count(0)
        red = Image.new("RGBA", (100, 60), "red")
        red.paste((0, 0, 0, 0), (30, 20, 70, 40))
        add("红.png", red)
        add("绿.png", Image.new("RGB", (60, 40), "lime"))
        expect(active).to_contain_text("2 · 绿.png")
        panel.get_by_role("button", name="下移绿.png").click()
        expect(active).to_contain_text("1 · 绿.png")
        panel.get_by_role("button", name="顺时针旋转 90°").click()
        expect(panel.get_by_text("40 × 60 px")).to_be_visible()
        page.screenshot(path=tmp_path / "layers.png", animations="disabled")
        assert panel.evaluate("e=>e.scrollWidth<=e.clientWidth+1")
        page.keyboard.press("Escape")
        editor.get_by_role("button", name="撤销", exact=True).click()
        layers.click()
        expect(panel.get_by_text("60 × 40 px")).to_be_visible()
        opacity = panel.get_by_role("slider", name="不透明度")
        opacity.press("Home")
        for _ in range(5):
            opacity.press("PageUp")
        expect(opacity).to_have_attribute("aria-valuenow", "50")
        page.keyboard.press("Escape")
        assert not requests
        with page.expect_response(
            lambda r: r.request.method == "PUT" and "/assets/" in r.url
        ) as upload:
            save_new_images(page, editor, team)
        expect_editor_closed(page)
        result = upload.value.json()
        assert len(requests) == 1 and result["id"] != source["id"]
        with Image.open(BytesIO(client.get(result["media"]["src"]).content)) as out:
            rgb = out.convert("RGB")
            assert rgb.size == image.size
            assert rgb.getpixel((10, 10)) == (0, 0, 128)
            assert rgb.getpixel((75, 60)) == (255, 0, 0)
            assert rgb.getpixel((100, 60)) == pytest.approx((0, 128, 64), abs=1)
        assert not client.get("/api/v1/tasks", params=scope).json()["items"]


def test_solid_grid_keeps_separate_assets(tv_site, web_engine):
    image = Image.new("RGB", (4, 4), "teal")
    with editing_workspace(tv_site, web_engine, 1100, False, image) as workspace:
        client, _, page, _, _, _ = workspace
        page.get_by_role("button", name="图片编辑", exact=True).click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        editor.get_by_role("button", name="裁剪", exact=True).click()
        page.get_by_role("dialog", name="裁剪", exact=True).get_by_role(
            "button", name="2×2"
        ).click()
        save_new_images(page, editor, False, 4)
        expect_editor_closed(page)
        tiles = {
            item["filename"]: item
            for item in client.get("/api/v1/assets").json()["items"]
            if item["filename"].startswith("样图-edited-")
        }
        assert len({item["id"] for item in tiles.values()}) == 4
        for row in (1, 2):
            for col in (1, 2):
                record = tiles[f"样图-edited-r{row}-c{col}.png"]
                with Image.open(BytesIO(client.get(record["media"]["src"]).content)) as tile:
                    assert tile.size == (2, 2)
                    assert tile.convert("RGB").getcolors() == [(4, (0, 128, 128))]


@pytest.mark.parametrize("width", [1280, 320])
def test_image_node_shortcut_and_replace(tv_site, web_engine, width, tmp_path):
    image = Image.new("RGB", (80, 40), "navy")
    with editing_workspace(tv_site, web_engine, width, False, image, from_node=True) as workspace:
        client, _, page, asset, path, original_bytes = workspace
        workflow = published(
            client,
            "tv-edit-image",
            [{"name": "prompt", "kind": "string", "default": "海报"}],
            operation="image",
        )
        group = node("group", name="镜头组", x=12, y=170, width=240, height=180)
        source = node(
            "image",
            name="镜头",
            x=16,
            y=24,
            width=160,
            height=80,
            parentId=group["id"],
            assetId=asset["id"],
            workflow=choice(workflow),
        )
        before = node("text", text="说明", x=-260)
        after = node("image", x=420)
        tv = client.get(path).raise_for_status().json()
        original = (
            save_canvas(
                client,
                tv,
                [group, source, before, after],
                [edge(before, source), edge(source, after)],
            )
            .raise_for_status()
            .json()["graph"]
        )
        page.reload()
        card = page.get_by_role("article", name="镜头", exact=True)
        actions = page.get_by_role("region", name="节点操作", exact=True)
        pencil = actions.get_by_role("button", name="图片编辑", exact=True)
        mobile = width <= 700
        (card.tap if mobile else card.click)()
        expect(pencil).to_be_in_viewport(ratio=1)
        expect(
            actions.get_by_role("button", name="预览", exact=True).locator("+ button")
        ).to_have_accessible_name("图片编辑")
        expect(card.get_by_role("button", name="图片编辑")).to_have_count(0)
        if mobile:
            page.wait_for_function("""() => {
                const card = document.querySelector('.tv-material[data-selected="true"]');
                const actions = document.querySelector('.tv-node-actions');
                return card && actions && card.getBoundingClientRect().top >= actions.getBoundingClientRect().bottom;
            }""")
        page.screenshot(path=tmp_path / "tv-image-node.png", animations="disabled")
        activate = pencil.tap if mobile else pencil.click
        activate()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        expect(editor.get_by_role("status", name="输出尺寸")).to_contain_text("80 × 40 px")
        expect(page.locator(".tv-preview")).to_have_count(0)
        page.keyboard.press("Escape")
        expect_editor_closed(page)
        expect(pencil).to_be_focused()
        activate()
        editor.get_by_role("button", name="裁剪", exact=True).click()
        crop = page.get_by_role("dialog", name="裁剪", exact=True)
        crop.get_by_role("radio", name="1:1", exact=True).click()
        if mobile:
            editor.get_by_role("button", name="裁剪", exact=True).click()
            crop.get_by_role("button", name="2×2", exact=True).click()
            editor.get_by_role("button", name="裁剪", exact=True).click()
        expect(editor.get_by_role("status", name="输出尺寸")).to_contain_text("40 × 40 px")
        editor.get_by_role("button", name="保存到画布", exact=True).click()
        replace = page.get_by_role(
            "menuitem", name="用整图覆盖原节点" if mobile else "覆盖原节点", exact=True
        )
        expect(replace).to_be_in_viewport(ratio=1)
        page.screenshot(path=tmp_path / "tv-image-save-menu.png", animations="disabled")
        uploads = []
        page.on(
            "request",
            lambda r: uploads.append(r.url) if r.method == "PUT" and "/assets/" in r.url else None,
        )
        with page.expect_response(
            lambda r: r.request.method == "PUT" and "/assets/" in r.url
        ) as uploaded:
            replace.click()
        edited = uploaded.value.json()
        expect_editor_closed(page)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        saved = client.get(path).raise_for_status().json()["graph"]
        assert saved["nodes"] == [
            {**n, "assetId": edited["id"], "activeOutput": "input"}
            if n["id"] == source["id"]
            else n
            for n in original["nodes"]
        ]
        assert saved["edges"] == original["edges"]
        assert len(uploads) == 1 and edited["id"] != asset["id"]
        assert client.get(asset["media"]["src"]).content == original_bytes
        with Image.open(BytesIO(client.get(edited["media"]["src"]).content)) as exported:
            assert exported.size == (40, 40) and "ComfyShop grid" not in exported.info
        page.get_by_role("button", name="撤销", exact=True).click()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert client.get(path).json()["graph"]["nodes"] == original["nodes"]
        page.get_by_role("button", name="重做", exact=True).click()
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        assert client.get(path).json()["graph"]["nodes"] == saved["nodes"]
        client.put(path + "/archive", json={"archived": True}).raise_for_status()
        page.reload()
        expect(card).to_be_visible()
        (card.tap if mobile else card.click)()
        expect(actions.get_by_role("button", name="预览", exact=True)).to_be_visible()
        expect(pencil).to_have_count(0)


@pytest.mark.parametrize("width", [1280, 320])
def test_image_loading_and_retry(tv_site, web_engine, width, tmp_path):
    image = Image.new("RGB", (800, 450), "steelblue")
    image.paste("orange", (360, 0, 800, 450))
    with editing_workspace(tv_site, web_engine, width, False, image, from_node=True) as workspace:
        _, _, page, source, _, _ = workspace
        held = []
        original = "**" + source["media"]["src"]
        page.route(original, lambda route: held.append(route), times=1)
        if width <= 700:
            page.get_by_role("button", name="适合画布", exact=True).tap()
        page.locator(".tv-material-body").click()
        trigger = page.get_by_role("button", name="图片编辑", exact=True)
        trigger.click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        expect(editor.get_by_role("progressbar", name="加载中")).to_be_visible()
        surface = editor.element_handle()
        status = editor.locator(".media-edit-load-status")
        expect(status.locator("img")).to_be_visible()
        page.wait_for_function(
            "img => img.naturalWidth > 0", arg=status.locator("img").element_handle()
        )
        bounds = editor.bounding_box()
        box = status.bounding_box()
        for axis, extent in [("x", "width"), ("y", "height")]:
            assert box[axis] + box[extent] / 2 == pytest.approx(
                bounds[axis] + bounds[extent] / 2, abs=1
            )
        dismiss = editor.get_by_role("button", name="关闭", exact=True).bounding_box()
        assert 0 <= bounds["x"] + bounds["width"] - dismiss["x"] - dismiss["width"] <= 24, (
            bounds,
            dismiss,
        )
        assert 0 <= dismiss["y"] - bounds["y"] <= 24, (bounds, dismiss)
        editor.screenshot(path=tmp_path / "loading.png", animations="disabled")
        editor.get_by_role("button", name="全屏", exact=True).click()
        expect(editor).to_have_attribute("data-fullscreen", "true")
        assert len(held) == 1
        held[0].fulfill(status=503)
        expect(editor.get_by_role("alert")).to_have_text("无法预览这张图片。")
        editor.get_by_role("button", name="重试", exact=True).click()
        expect(editor.get_by_role("status", name="输出尺寸")).to_contain_text("800 × 450")
        assert surface.evaluate("dialog => dialog.isConnected")
        expect(editor).to_have_attribute("data-fullscreen", "true")
        page.keyboard.press("Escape")
        expect(editor).to_have_attribute("data-fullscreen", "false")
        editor.get_by_role("button", name="关闭", exact=True).click()
        expect(trigger).to_be_focused()
