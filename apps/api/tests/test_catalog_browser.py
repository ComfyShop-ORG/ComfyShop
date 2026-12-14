import re
from io import BytesIO
from itertools import pairwise
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from helpers import publish_image_workflow, serve_test_app
from PIL import Image
from playwright.sync_api import expect
from test_outputs import flac as flac
from test_outputs import run_group
from test_worker import claim_body, image_bytes, setup_job
from test_workspace_sharing import PASSWORD, create_workflow, register_account

WEB_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"


def test_image_tool_and_run_form_in_landscape(settings, web_engine, authenticated):
    with (
        serve_test_app(settings.model_copy(update={"static_dir": WEB_DIST})) as (address, owner),
        web_engine.launch() as browser,
    ):
        register_account(owner, "tool-browser")
        publish_image_workflow(authenticated)
        page = browser.new_page(
            base_url=address,
            locale="zh-CN",
            has_touch=True,
            is_mobile=True,
            viewport={"width": 740, "height": 360},
            reduced_motion="reduce",
        )
        assert page.request.post(
            "/api/v1/auth/login",
            data={"username": "tool-browser", "password": PASSWORD},
            headers={"Origin": address},
        ).ok
        page.goto("/")
        card = page.get_by_role("button", name="场景扩展", exact=True)
        expect(card.locator(".media-placeholder")).to_be_visible()
        card.tap()
        dialog = page.get_by_role("dialog", name="场景扩展")
        setup = dialog.get_by_role("link", name="接入工作机")
        for width, height in [(740, 360), (667, 320), (844, 390)]:
            page.set_viewport_size({"width": width, "height": height})
            expect(setup).to_be_in_viewport(ratio=1)
            assert dialog.locator(".workflow-edit-scroll").bounding_box()["height"] >= height / 3
            info = dialog.get_by_text("工作流信息", exact=True)
            info.scroll_into_view_if_needed()
            expect(info).to_be_in_viewport(ratio=1)


@pytest.mark.parametrize(
    ("width", "height", "expected_columns"),
    [(1320, 850, (4, 5, 6, 7, 8)), (320, 640, (2, 2, 2, 2, 2)), (320, 220, (2, 2, 2, 2, 2))],
    ids=["desktop", "mobile", "short-mobile"],
)
def test_workflow_gallery_density_follows_the_browser_preference(
    settings, graph, web_engine, width, height, expected_columns
):
    username = "gallery-layout"
    mobile = width == 320
    with (
        serve_test_app(settings.model_copy(update={"static_dir": WEB_DIST})) as (address, owner),
        web_engine.launch() as browser,
    ):
        register_account(owner, username)
        for index in range(10):
            create_workflow(owner, graph, f"布局工作流 {index + 1}")
        page = browser.new_page(
            base_url=address,
            locale="zh-CN",
            viewport={"width": width, "height": height},
            has_touch=mobile,
            is_mobile=mobile,
            reduced_motion="reduce",
        )
        assert page.request.post(
            "/api/v1/auth/login",
            data={"username": username, "password": PASSWORD},
            headers={"Origin": address},
        ).ok
        page.goto("/workspace/workflows")
        feed = page.locator('.media-feed[aria-label="我的工作流"]')
        account = page.get_by_role("button", name=f"账户 {username}", exact=True)
        menu = page.get_by_role("menu", name=f"账户 {username}", exact=True)
        setting = menu.get_by_role("menuitem", name="瀑布流密度（实验性）", exact=True)
        submenu = page.get_by_role("menu", name="瀑布流密度（实验性）", exact=True)
        choices = submenu.get_by_role("menuitemradio")
        labels = ["最宽松（默认）", "宽松", "适中", "紧凑", "最紧凑"]

        def open_density():
            account.click()
            if mobile:
                setting.tap()
                expect(menu).to_have_count(0)
                expect(page.get_by_role("menu")).to_have_count(1)
            else:
                setting.press("ArrowRight")
                expect(setting).to_have_attribute("aria-expanded", "true")
                expect(menu.get_by_role("menuitemradio")).to_have_count(0)
            expect(choices).to_have_text(labels)
            expect(submenu).to_be_in_viewport(ratio=1)
            if not mobile:
                parent_bounds = menu.bounding_box()
                submenu_bounds = submenu.bounding_box()
                assert parent_bounds and submenu_bounds
                assert submenu_bounds["x"] + submenu_bounds["width"] <= parent_bounds["x"] + 1

        def choose_density(index):
            if mobile:
                choices.nth(index).tap()
            else:
                choices.nth(index).press("Enter")
            expect(submenu).to_be_hidden()
            expect(menu).to_be_hidden()

        def expect_columns(columns, gap):
            page.wait_for_function(
                """({ feed, columns, gap }) => {
                    const cards = [...feed.querySelectorAll('[role="listitem"]')]
                        .map(item => item.getBoundingClientRect());
                    const left = [...new Set(cards.map(card => card.left))].sort((a, b) => a - b);
                    const expectedWidth = Math.floor((feed.clientWidth - (columns - 1) * gap) / columns);
                    return left.length === columns
                        && left.slice(1).every((value, i) => value - left[i] === expectedWidth + gap)
                        && cards.every(card => card.width === expectedWidth);
                }""",
                arg={"feed": feed.element_handle(), "columns": columns, "gap": gap},
            )
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

        expect_columns(expected_columns[0], 12)
        open_density()
        expect(choices.first).to_have_attribute("aria-checked", "true")
        if height == 220:
            assert submenu.evaluate("menu => menu.scrollHeight > menu.clientHeight")
            choices.last.scroll_into_view_if_needed()
            expect(choices.last).to_be_in_viewport(ratio=1)
        if mobile:
            back = submenu.get_by_role("menuitem", name="返回账号菜单", exact=True)
            back.tap()
            expect(setting).to_be_focused()
            setting.press("ArrowRight")
            expect(back).to_be_focused()
            back.press("Escape")
            expect(setting).to_be_focused()
            setting.tap()
            expect(submenu).to_be_visible()
        else:
            choices.first.press("ArrowLeft")
            expect(submenu).to_be_hidden()
            expect(setting).to_be_focused()
            setting.press("ArrowRight")
            expect(choices.first).to_be_visible()
        for index, gap in enumerate((10, 8, 6, 4), start=1):
            choose_density(index)
            expect_columns(expected_columns[index], gap)
            open_density()
            expect(choices.nth(index)).to_have_attribute("aria-checked", "true")

        page.reload()
        expect_columns(expected_columns[-1], 4)
        open_density()
        expect(choices.last).to_have_attribute("aria-checked", "true")
        choose_density(0)
        expect_columns(expected_columns[0], 12)
        page.reload()
        expect_columns(expected_columns[0], 12)

        if not mobile:
            page.set_viewport_size({"width": 1920, "height": 850})
            expect_columns(5, 12)
            account.click()
            page.get_by_role("menuitemcheckbox", name="全宽布局（实验性）").click()
            expect_columns(6, 12)
            open_density()
            choose_density(4)
            expect_columns(10, 4)


@pytest.mark.parametrize("theme", ["dark", "light"])
def test_catalog_category_and_navigation_use_underlines(settings, web_engine, theme):
    with (
        serve_test_app(settings.model_copy(update={"static_dir": WEB_DIST})) as (address, _),
        web_engine.launch() as browser,
    ):
        page = browser.new_page(
            base_url=address,
            viewport={"width": 1720, "height": 840},
            locale="zh-CN",
            reduced_motion="reduce",
        )
        page.goto("/")
        if theme == "light":
            page.get_by_role("button", name="切换为浅色", exact=True).click()
        expect(page.locator("html")).to_have_attribute("data-theme", theme)
        category = page.get_by_role("radio", name="图像工具", exact=True)
        category.click()
        expect(category).to_have_attribute("aria-checked", "true")
        expect(category).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        expect(category.locator(".active-mark")).to_be_visible()
        page.mouse.move(0, 0)
        expect(category).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        navigation = page.get_by_role("navigation", name="主导航")
        workflow_link = navigation.get_by_role("link", name="工作流", exact=True)
        expect(workflow_link).to_have_attribute("aria-current", "page")
        workflow_link.hover()
        expect(workflow_link).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        expect(workflow_link.locator(".active-mark")).to_be_visible()


@pytest.mark.parametrize(("width", "height"), [(1440, 900), (390, 844)], ids=["desktop", "mobile"])
def test_audio_cards_prefer_their_own_covers(
    authenticated, settings, graph, flac, web_engine, width, height
):
    publish_image_workflow(authenticated)
    name = "音频工作流"
    machine, task, _ = setup_job(authenticated, graph)
    workflow = f"/api/v1/workflows/{task['workflowId']}"
    authenticated.patch(workflow, json={"category": "audio", "name": name}).raise_for_status()
    worker = TestClient(authenticated.app, headers={"Authorization": "Bearer " + machine["apiKey"]})
    claim = claim_body()
    worker.post("/api/v1/worker/claim", json=claim).raise_for_status()
    execution, (artifact,) = run_group(
        authenticated, worker, task["id"], claim["leaseSecret"], media=[("flac", flac, "audio")]
    )
    assert artifact["media"]["kind"] == "audio" and artifact["media"]["thumbnail"] is None
    authenticated.post(workflow + "/publish").raise_for_status()

    assert (WEB_DIST / "index.html").is_file(), "请先构建网页再运行浏览器测试"
    with (
        serve_test_app(settings.model_copy(update={"static_dir": WEB_DIST})) as (address, guest),
        web_engine.launch() as browser,
    ):
        page = browser.new_page(
            base_url=address,
            viewport={"width": width, "height": height},
            locale="zh-CN",
            service_workers="block",
        )
        page.goto("/")
        card = page.get_by_role("button", name=name, exact=True)
        cover = card.locator(".media-card-surface > img")

        def expect_default(cover):
            expect(cover).to_be_visible()
            expect(cover).to_have_attribute("src", re.compile(r"/assets/audio-workflow-cover-"))
            assert (
                cover.evaluate("async img => { await img.decode(); return img.naturalWidth; }")
                == 768
            )

        assert guest.get(workflow).raise_for_status().json()["media"] is None
        expect_default(cover)

        # 用同页的无封面图像工具对照音频封面，卡片高度不同，标题和署名按底边对齐。
        tool = page.get_by_role("button", name="场景扩展", exact=True)
        placeholder = tool.locator(".media-placeholder")
        expect(placeholder).to_be_visible()

        def caption_layout(button):
            return button.evaluate("""card => {
                const caption = card.querySelector('.media-card-caption');
                const bounds = card.getBoundingClientRect();
                const style = getComputedStyle(caption);
                const rows = [...caption.children].map(row => {
                    const box = row.getBoundingClientRect();
                    return [box.left - bounds.left, bounds.bottom - box.top, box.height];
                });
                return [style.backgroundImage, style.padding, rows];
            }""")

        assert caption_layout(tool) == caption_layout(card)
        # 沿左内边距避开文字和图标，检查中性占位底部是否出现突亮的横线。容许渐变抖色。
        with Image.open(BytesIO(placeholder.screenshot(scale="css"))) as image:
            gray = image.convert("L")
            values = [gray.getpixel((6, y)) for y in range(gray.height * 2 // 3, gray.height - 8)]
            assert values[0] > values[-1]
            assert max(b - a for a, b in pairwise(values)) <= 2

        work = (
            authenticated.post(
                "/api/v1/works",
                json={
                    "id": str(uuid4()),
                    "title": name,
                    "executionId": execution["id"],
                    "artifactIds": [artifact["id"]],
                },
            )
            .raise_for_status()
            .json()
        )
        assert guest.get(workflow).raise_for_status().json()["media"]["kind"] == "audio"
        page.reload()
        expect_default(cover)

        image = (
            authenticated.put(
                f"/api/v1/assets/{uuid4()}", params={"filename": "cover.png"}, content=image_bytes()
            )
            .raise_for_status()
            .json()
        )
        updated = (
            authenticated.put(f"/api/v1/works/{work['id']}/cover", json={"assetId": image["id"]})
            .raise_for_status()
            .json()
        )
        cover_media = updated["coverImage"]
        page.reload()
        expect(cover).to_have_attribute("src", re.compile(re.escape(cover_media["src"])))
        assert cover.evaluate("async img => { await img.decode(); return img.naturalWidth; }") > 0
        assert caption_layout(tool) == caption_layout(card)

        broken_cover = re.compile(re.escape(cover_media["thumbnail"]["src"]))
        page.route(broken_cover, lambda route: route.fulfill(status=404))
        with page.expect_response(lambda r: broken_cover.search(r.url) and r.status == 404):
            page.reload()
        expect_default(cover)
        authenticated.patch(workflow, json={"category": "image"}).raise_for_status()
        page.reload()
        placeholder = card.locator(".media-placeholder")
        expect(placeholder).to_be_visible()
        bounds = placeholder.bounding_box()
        assert bounds and bounds["height"] == pytest.approx(
            bounds["width"] * cover_media["height"] / cover_media["width"], abs=1
        )
        page.unroute(broken_cover)
        authenticated.patch(workflow, json={"category": "audio"}).raise_for_status()

        login = page.request.post(
            "/api/v1/auth/login",
            data={"username": "owner", "password": "correct-horse-battery"},
            headers={"Origin": address},
        )
        assert login.ok, login.status
        page.goto(f"/workflows/{task['workflowId']}")
        dialog = page.locator(".workflow-dialog")
        results_tab = dialog.get_by_role("tab", name="我的结果")
        results_tab.click()
        result_card = dialog.locator(f"button[data-media-id='{execution['id']}']")
        result_cover = result_card.locator(".media-card-surface > img")
        expect_default(result_cover)

        updated_result = (
            authenticated.put(
                f"/api/v1/executions/{execution['id']}/cover", json={"assetId": image["id"]}
            )
            .raise_for_status()
            .json()
        )
        page.reload()
        results_tab.click()
        expect(result_cover).to_have_attribute(
            "src", re.compile(re.escape(updated_result["coverImage"]["src"]))
        )
        assert (
            result_cover.evaluate("async img => { await img.decode(); return img.naturalWidth; }")
            > 0
        )
