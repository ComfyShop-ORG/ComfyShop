import re
from io import BytesIO
from pathlib import Path

import pytest
from helpers import report_inventory, serve_test_app, task_body
from httpx import Client
from PIL import Image
from playwright.sync_api import expect, sync_playwright
from test_languages import publish_work_result

WEB_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"


@pytest.fixture
def bilingual_app(settings, graph):
    credentials = {"username": "bilingual", "password": "bilingual-test-password"}
    configured = settings.model_copy(
        update={"static_dir": WEB_DIST, "menu_languages": "zh,en,zh-tw"}
    )
    with serve_test_app(configured) as (address, web):
        session = web.post("/api/v1/auth/register", json=credentials).raise_for_status().json()
        web.headers["X-CSRF-Token"] = session["csrfToken"]
        machine = (
            web.post("/api/v1/machines", json={"name": "Render node"}).raise_for_status().json()
        )
        workflow = (
            web.post(
                "/api/v1/workflows",
                json={
                    "name": "原文人像生成与光影风格、镜头焦段和面部细节的保真重绘",
                    "graph": graph,
                },
            )
            .raise_for_status()
            .json()
        )
        with Client(
            base_url=address,
            headers={"Authorization": "Bearer " + machine["apiKey"]},
            trust_env=False,
        ) as worker:
            report_inventory(worker)
            body = task_body(web, workflow, machine["machine"]["id"])
            _, execution, work, _ = publish_work_result(web, worker, workflow, body)
        yield address, credentials, workflow, execution, work


@pytest.mark.parametrize(
    "width", [1280, 1001, 800, 320], ids=["desktop", "laptop", "tablet", "mobile"]
)
def test_language_switch_keeps_paths_catalog_and_session(bilingual_app, width):
    address, credentials, workflow, _, _ = bilingual_app
    viewport = {"width": width, "height": 850}
    compact = width == 320
    with sync_playwright() as playwright, playwright.chromium.launch() as browser:
        context = browser.new_context(base_url=address, viewport=viewport, locale="zh-HK")
        page = context.new_page()
        page.goto("/?q=原文#catalog")
        expect(page.locator("html")).to_have_attribute("lang", "zh-TW")
        original_url = page.url
        card = page.get_by_role("button", name=workflow["name"], exact=True)
        expect(card).to_be_visible()
        title = card.locator(".media-card-caption strong")
        expect(title).to_have_css("white-space", "normal" if compact else "nowrap")
        if compact:
            assert title.evaluate(
                "title => title.clientHeight === Math.round(2 * parseFloat(getComputedStyle(title).lineHeight))"
            )
        display = "顯示與語言" if compact else "語言"
        page.get_by_role("button", name=display, exact=True).click()
        language_group = page.get_by_role("group", name="語言") if compact else page
        expect(language_group.get_by_role("menuitem")).to_have_text(
            ["简体中文", "English", "繁體中文（台灣）"]
        )
        page.get_by_role("menuitem", name="English", exact=True).click()
        expect(page.locator("html")).to_have_attribute("lang", "en")
        expect(page).to_have_url(original_url)
        expect(page.get_by_role("button", name=workflow["name"], exact=True)).to_be_visible()
        sort = page.get_by_role("combobox", name="Sort", exact=True)
        expect(sort).to_have_css("height", "44px" if compact else "40px")
        default_sort = sort.get_by_text("Last updated", exact=True)
        if compact:
            expect(sort).to_have_css("width", "44px")
            expect(default_sort).to_be_hidden()
            sort.click()
            page.get_by_role("option", name="Most popular", exact=True).click()
            expect(sort.get_by_text("Most popular", exact=True)).to_be_visible()
            sort.click()
            page.get_by_role("option", name="Last updated", exact=True).click()
            expect(default_sort).to_be_hidden()
            nav = page.get_by_role("navigation", name="Main navigation")
            assert nav.get_by_role("link").evaluate_all(
                """links => links.every(link => {
                    const label = document.createRange();
                    label.selectNodeContents(link.lastChild);
                    const text = label.getBoundingClientRect();
                    const box = link.getBoundingClientRect();
                    const style = getComputedStyle(link);
                    return box.width >= 44 && text.left >= box.left + parseFloat(style.paddingLeft) - 1
                        && text.right <= box.right - parseFloat(style.paddingRight) + 1;
                })"""
            )
        else:
            expect(default_sort).to_be_visible()
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/workspace/assets?view=library#files")
        expect(page.get_by_role("tab", name="Asset library")).to_have_attribute(
            "aria-selected", "true"
        )
        expect(page.locator(".account-button")).to_be_in_viewport(ratio=1)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        asset_url = page.url
        display = "Display and language" if compact else "Language"
        page.get_by_role("button", name=display, exact=True).click()
        page.get_by_role("menuitem", name="简体中文", exact=True).click()
        expect(page.get_by_role("tab", name="资产库")).to_have_attribute("aria-selected", "true")
        expect(page).to_have_url(asset_url)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        saved = context.storage_state()
        context.close()
        localized = browser.new_context(
            base_url=address, viewport=viewport, locale="ko-KR", storage_state=saved
        ).new_page()
        localized.goto("/workspace/assets")
        expect(localized.locator("html")).to_have_attribute("lang", "zh-CN")
        expect(localized.get_by_role("tab", name="资产库")).to_be_visible()


@pytest.mark.parametrize("width", [1280, 320], ids=["desktop", "mobile"])
@pytest.mark.parametrize("dismiss", ["escape", "outside"])
def test_dismissing_account_menu_preserves_page_scroll(bilingual_app, web_engine, width, dismiss):
    address, credentials, _, _, _ = bilingual_app
    with web_engine.launch() as browser:
        page = browser.new_page(
            base_url=address, viewport={"width": width, "height": 360}, locale="zh-CN"
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/skill")
        account = page.get_by_role("button", name="账户 bilingual")
        menu = page.get_by_role("menu", name="账户 bilingual")
        expect(account).to_be_visible()
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        scroll_before = page.evaluate("window.scrollY")
        assert scroll_before > 0
        button = account.bounding_box()
        assert button

        # 直接点吸顶按钮，避免 Playwright 在点击前自行滚动页面。
        page.mouse.click(button["x"] + button["width"] / 2, button["y"] + button["height"] / 2)
        expect(menu).to_be_in_viewport()
        expect(menu).to_be_focused()
        assert page.evaluate("window.scrollY") == pytest.approx(scroll_before, abs=1)
        if dismiss == "escape":
            page.keyboard.press("Escape")
        else:
            page.mouse.click(1, 1)
        expect(menu).to_be_hidden()
        expect(account).to_be_focused()
        assert page.evaluate("window.scrollY") == pytest.approx(scroll_before, abs=1)


@pytest.mark.parametrize("width", [1280, 320], ids=["desktop", "mobile"])
@pytest.mark.parametrize("theme", ["dark", "light"])
def test_glass_preference_in_account_menu_stays_in_browser(bilingual_app, web_engine, width, theme):
    address, credentials, workflow, _, _ = bilingual_app
    viewport = {"width": width, "height": 850}
    mobile = width == 320
    with web_engine.launch() as browser:
        page = browser.new_page(
            base_url=address,
            viewport=viewport,
            locale="zh-CN",
            has_touch=mobile,
            reduced_motion="reduce",
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/")
        root = page.locator("html")
        header = page.get_by_role("banner").first
        account = page.get_by_role("button", name="账户 bilingual")
        menu = page.get_by_role("menu", name="账户 bilingual")
        label = "玻璃强度（实验性）"
        glass = menu.get_by_role("slider", name=label, exact=True)
        row = menu.get_by_role("menuitem", name=label, exact=True)
        card = page.get_by_role("button", name=workflow["name"], exact=True)
        bookmark = page.locator(".workflow-card").filter(has=card).locator(".media-card-action")
        detail = page.get_by_role("dialog", name=workflow["name"], exact=True)
        if theme == "light":
            if width == 320:
                page.get_by_role("button", name="显示与语言", exact=True).click()
                page.get_by_role("menuitem", name="切换为浅色", exact=True).click()
            else:
                page.get_by_role("button", name="切换为浅色", exact=True).click()
        expect(root).to_have_attribute("data-theme", theme)
        expect(root).to_have_attribute("data-glass", "on")
        expect(header).to_have_css("backdrop-filter", "none")
        canvas = root.evaluate("(node) => getComputedStyle(node).backgroundColor")
        expect(header).to_have_css("background-color", canvas)

        def top_pixel():
            screenshot = page.screenshot(
                clip={"x": width // 2, "y": 0, "width": 1, "height": 1}, scale="css"
            )
            with Image.open(BytesIO(screenshot)) as image:
                return image.convert("RGB").getpixel((0, 0))

        glass_edge = top_pixel()

        def paint_color(surface, property_name="background-color"):
            return surface.evaluate(
                """(element, property) => {
                    const context = document.createElement('canvas').getContext('2d');
                    context.fillStyle = getComputedStyle(element).getPropertyValue(property);
                    context.fillRect(0, 0, 1, 1);
                    return [...context.getImageData(0, 0, 1, 1).data];
                }""",
                property_name,
            )

        def luminance(color):
            channels = [channel / 255 for channel in color]
            linear = [
                channel / 12.92 if channel <= 0.04045 else ((channel + 0.055) / 1.055) ** 2.4
                for channel in channels
            ]
            return sum(
                channel * weight
                for channel, weight in zip(linear, (0.2126, 0.7152, 0.0722), strict=True)
            )

        def expect_glass_palette(surface, tint, clear_mix):
            background = paint_color(surface)
            original = paint_color(surface, tint)
            assert background[:3] == pytest.approx(original[:3], abs=1)
            assert background[3] == pytest.approx(original[3] * (1 - clear_mix), abs=1)
            text = paint_color(surface, "--color-subtle")
            if clear_mix == 0:
                assert text == paint_color(surface, "--color-glass-subtle")
            # 纯白和纯黑经过背景滤镜后仍是文字对比度的边界。
            backdrop = 255 if theme == "dark" else 0
            alpha = background[3] / 255
            bg = luminance([channel * alpha + backdrop * (1 - alpha) for channel in background[:3]])
            fg = luminance(text[:3])
            assert (max(bg, fg) + 0.05) / (min(bg, fg) + 0.05) >= 4.5

        def expect_scrolled_header(material: str, clear_mix=0) -> None:
            page.set_viewport_size({"width": width, "height": 260})
            page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
            expect(header).to_have_attribute("data-scrolled", "")
            expect(root).to_have_css("scroll-padding-top", f"{header.bounding_box()['height']:g}px")
            expect(header).to_have_css("backdrop-filter", material)
            if material == "none":
                expect(header).to_have_css("background-color", canvas)
            else:
                expect_glass_palette(header, "--color-header-glass", clear_mix)
                assert paint_color(header, "--color-subtle") == paint_color(
                    header, "--color-glass-subtle"
                )
            assert top_pixel() == glass_edge
            page.evaluate("window.scrollTo(0, 0)")
            expect(header).not_to_have_attribute("data-scrolled", "")
            expect(header).to_have_css("backdrop-filter", "none")
            page.set_viewport_size(viewport)

        def open_account():
            if mobile:
                account.tap()
            else:
                account.press("ArrowDown")
            expect(glass).to_be_in_viewport()

        def expect_strength(value):
            expect(glass).to_have_attribute("aria-valuenow", str(value))
            expect(glass).to_have_attribute("aria-valuetext", f"{value}%")
            expect(row.locator("output")).to_have_text(f"{value}%")
            expect(root).to_have_attribute("data-glass", "on" if value else "off")
            assert root.evaluate("element => element.hasAttribute('data-glass-above-default')") is (
                value > 50
            )

        def choose_strength(value):
            if mobile:
                area = row.locator(".ui-slider").bounding_box()
                assert area and area["height"] >= 44
                x = min(area["width"] - 1, max(1, area["width"] * value / 100))
                page.touchscreen.tap(area["x"] + x, area["y"] + area["height"] / 2)
            else:
                row.press("Enter")
                expect(glass).to_be_focused()
                page.keyboard.press("End" if value == 100 else "Home")
                if value == 50:
                    for _ in range(5):
                        page.keyboard.press("PageUp")
                expect(glass).to_be_focused()
            expect_strength(value)

        default_header = "blur(16px) saturate(0.55)"
        default_menu = "blur(24px) saturate(0.55)"
        strongest_menu = "blur(48px) saturate(0.45)"
        surface = page.locator(".workflow-card").first
        sort_control = page.locator(".catalog-sort")
        expect(bookmark).to_have_css("backdrop-filter", "none")
        assert paint_color(bookmark)[3] == paint_color(bookmark, "--color-overlay")[3]
        expect_scrolled_header(default_header)
        open_account()
        expect_strength(50)
        expect(menu).to_have_css("backdrop-filter", default_menu)
        expect(menu).to_have_css("background-image", "none")
        expect_glass_palette(menu, "--color-popover-glass", 0)

        for value, header_filter, menu_filter in (
            (0, "none", "none"),
            (100, "blur(32px) saturate(0.45)", strongest_menu),
            (50, default_header, default_menu),
        ):
            choose_strength(value)
            for element in (surface, sort_control):
                expect(element).to_have_css("backdrop-filter", "none")
                assert paint_color(element)[3] == pytest.approx(
                    255 * (0.84 if value == 100 else 1), abs=1
                )
            expect(menu).to_have_css("backdrop-filter", menu_filter)
            if value:
                expect_glass_palette(menu, "--color-popover-glass", 0.16 if value == 100 else 0)
            else:
                assert paint_color(menu)[3] == 255
                page.keyboard.press("Escape")
                assert paint_color(bookmark)[3] == 255
            if value == 100:
                page.emulate_media(contrast="more")
                assert paint_color(surface)[3] == 255
                assert paint_color(sort_control)[3] == 255
                page.emulate_media(contrast="no-preference")
                page.keyboard.press("Escape")
                expect(bookmark).to_have_css(
                    "backdrop-filter", "blur(24px) saturate(0.45) brightness(0.6)"
                )
                sort_control.click()
                options = page.get_by_role("listbox")
                expect(options).to_have_css("backdrop-filter", strongest_menu)
                expect_glass_palette(options, "--color-popover-glass", 0.16)
                page.keyboard.press("Escape")
                (card.tap if mobile else card.click)()
                expect(detail).to_have_css("backdrop-filter", strongest_menu)
                expect_glass_palette(detail, "--color-dialog-glass", 0.16)
                close_detail = detail.get_by_role("button", name="关闭", exact=True)
                (close_detail.tap if mobile else close_detail.click)()
                expect(detail).to_be_hidden()
            page.reload()
            expect(root).to_have_attribute("data-theme", theme)
            expect_scrolled_header(header_filter, 0.04 if value == 100 else 0)
            open_account()
            expect_strength(value)
            expect(menu).to_have_css("backdrop-filter", menu_filter)

        if not mobile:
            row.press("Enter")
            page.keyboard.press("ArrowRight")
            expect_strength(51)
            page.keyboard.press("ArrowLeft")
            expect_strength(50)
            page.keyboard.press("Tab")
            expect(row).to_be_focused()
            page.keyboard.press("ArrowUp")
            expect(menu.get_by_role("menuitem", name="生成完成通知", exact=True)).to_be_focused()
        page.keyboard.press("Escape")
        expect(account).to_be_focused()
        expect(menu).to_be_hidden()

        page.emulate_media(contrast="more")
        expect_scrolled_header("none")
        open_account()
        expect(menu).to_have_css("backdrop-filter", "none")
        expect(menu).to_have_css("background-image", "none")
        expect_strength(50)
        assert paint_color(menu)[3] == 255
        page.emulate_media(contrast="no-preference", forced_colors="active")
        border = re.compile(r"^1px solid ")
        expect(menu).to_have_css("border", border)
        assert glass.evaluate(
            """thumb => {
                const row = thumb.closest('.account-glass-strength');
                const surface = row.hasAttribute('data-highlighted') ? row : row.closest('.account-menu');
                return getComputedStyle(thumb).backgroundColor !== getComputedStyle(surface).backgroundColor;
            }"""
        )
        page.keyboard.press("Escape")
        expect(menu).not_to_be_visible()
        page.get_by_role("combobox", name="排序", exact=True).click()
        options = page.get_by_role("listbox")
        expect(options).to_have_css("border", border)
        expect(options).to_have_css("backdrop-filter", "none")
        page.keyboard.press("Escape")
        expect(options).to_be_hidden()

        page.set_viewport_size({"width": width, "height": 260})
        height = header.bounding_box()["height"]
        page.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)")
        expect(header).to_have_attribute("data-scrolled", "")
        assert header.bounding_box()["height"] == height
        with Image.open(BytesIO(header.screenshot(scale="css"))) as image:
            assert image.getpixel((1, image.height - 1)) != image.getpixel((1, image.height - 2))
        page.evaluate("window.scrollTo(0, 0)")
        page.set_viewport_size(viewport)
        page.emulate_media(forced_colors="none")

        expect(card).to_have_css("backdrop-filter", "none")
        (card.tap if mobile else card.click)()
        expect(detail).to_be_visible()
        expect(detail).to_have_css("backdrop-filter", "none")


@pytest.mark.parametrize(("saved", "strength"), [("0", "0"), ("101", "50")])
def test_glass_preference_accepts_only_valid_strength(bilingual_app, web_engine, saved, strength):
    address, credentials, _, _, _ = bilingual_app
    with web_engine.launch() as browser:
        page = browser.new_page(base_url=address, locale="zh-CN")
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/")
        page.evaluate("value => localStorage.setItem('comfyshop.glass', value)", saved)
        page.reload()
        page.get_by_role("button", name="账户 bilingual").press("ArrowDown")
        glass = page.get_by_role("slider", name="玻璃强度（实验性）", exact=True)
        expect(glass).to_have_attribute("aria-valuenow", strength)
        expect(page.locator("html")).to_have_attribute(
            "data-glass", "off" if strength == "0" else "on"
        )


@pytest.mark.parametrize("width", [1280, 320], ids=["desktop", "mobile"])
def test_radius_preference_follows_browser_and_theme(bilingual_app, web_engine, width):
    address, credentials, workflow, _, _ = bilingual_app
    with web_engine.launch() as browser:
        page = browser.new_page(
            base_url=address, viewport={"width": width, "height": 740}, locale="zh-CN"
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/")
        root = page.locator("html")
        account = page.get_by_role("button", name="账户 bilingual")
        control = page.get_by_role("group", name="圆角（实验性）")
        size = control.locator("output")
        increase = control.get_by_role("menuitem", name="增大圆角", exact=True)
        decrease = control.get_by_role("menuitem", name="减小圆角", exact=True)
        reset = control.get_by_role("menuitem", name="恢复默认圆角", exact=True)
        card = page.get_by_role("button", name=workflow["name"], exact=True)
        expect(card).to_be_visible()
        default_radius = root.evaluate(
            "root => getComputedStyle(root).getPropertyValue('--radius-default').trim()"
        )
        pixels = 14
        expect(account).to_have_css("border-top-left-radius", default_radius)

        account.click()
        expect(reset).to_be_disabled()
        for step in range(int(default_radius.removesuffix("px")) + 1, pixels + 1):
            increase.press("Enter")
            expect(size).to_have_text(f"{step} px")
        increase.click()
        expect(size).to_have_text(f"{pixels + 1} px")
        decrease.click()
        expect(size).to_have_text(f"{pixels} px")
        for element in (
            page.get_by_role("menu", name="账户 bilingual"),
            page.locator(".media-card").first,
        ):
            expect(element).to_have_css("border-top-left-radius", f"{pixels}px")

        page.reload()
        expect(account).to_have_css("border-top-left-radius", f"{pixels}px")
        if width == 320:
            page.get_by_role("button", name="显示与语言", exact=True).click()
            page.get_by_role("menuitem", name="切换为浅色", exact=True).click()
        else:
            page.get_by_role("button", name="切换为浅色", exact=True).click()
        expect(root).to_have_attribute("data-theme", "light")
        expect(card).to_have_css("border-top-left-radius", f"{pixels}px")
        card.click()
        dialog = page.get_by_role("dialog", name=workflow["name"], exact=True)
        expect(dialog).to_have_css(
            "border-top-left-radius", "0px" if width == 320 else f"{pixels}px"
        )
        if width > 700:
            assert dialog.evaluate("""dialog => {
                const {left, right, top, bottom} = dialog.getBoundingClientRect();
                return [left + 1, right - 1].every(x => [top + 1, bottom - 1].every(y =>
                    !dialog.contains(document.elementFromPoint(x, y))
                ));
            }""")
        close = dialog.get_by_role("button", name="关闭", exact=True)
        expect(close).to_have_css("border-top-left-radius", f"{pixels}px")
        close.click()

        page.get_by_role("link", name="工作机", exact=True).click()
        machine = page.get_by_role("article").filter(has_text="Render node")
        expect(machine).to_have_css("border-radius", f"{pixels}px")
        expect(account.locator(".profile-avatar")).to_have_css("border-radius", f"{pixels}px")
        machine.get_by_role("button", name="Render node", exact=True).click()
        expect(page.locator(".machine-facts")).to_have_css("border-radius", f"{pixels}px")
        page.get_by_role("button", name="关闭", exact=True).click()

        page.get_by_role("link", name="我的", exact=True).click()
        page.get_by_role("tab", name="任务", exact=True).click()
        task = page.locator(".task-item").first
        expect(task).to_have_css("border-radius", f"{pixels}px")
        expect(task.locator(".task-thumbnail")).to_have_css("border-radius", f"{pixels}px")

        account.click()
        expect(size).to_have_text(f"{pixels} px")
        reset.press("Enter")
        expect(reset).to_be_disabled()
        expect(task).to_have_css("border-radius", default_radius)
        expect(page.get_by_role("menu", name="账户 bilingual")).to_have_css(
            "border-top-left-radius", default_radius
        )
        assert page.evaluate("localStorage.getItem('comfyshop.radius')") is None
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

        page.evaluate("localStorage.setItem('comfyshop.radius', '99px')")
        page.reload()
        expect(task).to_have_css("border-radius", "24px")
        account.click()
        expect(size).to_have_text("24 px")
        expect(increase).to_be_disabled()


@pytest.mark.parametrize("width", [2560, 320], ids=["wide-desktop", "mobile"])
def test_full_width_preference_follows_page_navigation(bilingual_app, web_engine, width):
    address, credentials, _, _, _ = bilingual_app
    with web_engine.launch() as browser:
        page = browser.new_page(
            base_url=address, viewport={"width": width, "height": 850}, locale="zh-CN"
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/")
        header = page.locator(".header-inner")
        main = page.get_by_role("main")
        account = page.get_by_role("button", name="账户 bilingual")
        full_width = page.get_by_role("menuitemcheckbox", name="全宽布局（实验性）")

        def expect_layout(max_width):
            available_width = page.locator("body").evaluate("body => body.clientWidth")
            expected = available_width if max_width == "none" else min(available_width, 1888)
            for container in (header, main):
                expect(container).to_have_css("max-width", max_width)
                expect(container).to_have_css("width", f"{expected}px")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

        expect_layout("1888px")
        account.click()
        expect(full_width).to_have_attribute("aria-checked", "false")
        full_width.click()
        expect_layout("none")

        page.get_by_role("link", name="我的", exact=True).click()
        assets = page.get_by_role("tab", name="资产库", exact=True)
        assets.click()
        expect(assets).to_have_attribute("aria-selected", "true")
        expect_layout("none")

        if width == 320:
            page.add_style_tag(content=":root { --ui-safe-left: 24px; --ui-safe-right: 20px; }")
            for container in (header, main):
                expect(container).to_have_css("padding-left", "24px")
                expect(container).to_have_css("padding-right", "20px")
        page.reload()
        expect(assets).to_have_attribute("aria-selected", "true")
        expect_layout("none")

        account.click()
        expect(full_width).to_have_attribute("aria-checked", "true")
        full_width.press("Enter")
        expect_layout("1888px")


@pytest.mark.parametrize("width", [1440, 320], ids=["desktop", "mobile"])
def test_workflow_fullscreen_preference_in_account_menu(bilingual_app, web_engine, width):
    address, credentials, workflow, _, _ = bilingual_app
    compact = width == 320
    path = f"{address}/workflows/{workflow['id']}"
    fullscreen_link = f"{path}?view=fullscreen"
    with web_engine.launch() as browser:
        page = browser.new_page(
            base_url=address,
            viewport={"width": width, "height": 640 if compact else 850},
            locale="zh-CN",
            reduced_motion="reduce",
            has_touch=compact,
            is_mobile=compact and web_engine.name != "firefox",
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.add_init_script("""Object.defineProperty(navigator, 'clipboard', {
          value: { writeText: async (text) => { window.copiedWorkflowLink = text; } },
        });""")
        page.goto("/")
        account = page.get_by_role("button", name="账户 bilingual", exact=True)
        preference = page.get_by_role(
            "menuitemcheckbox", name="工作流弹框默认全屏（实验性）", exact=True
        )
        card = page.get_by_role("button", name=workflow["name"], exact=True)
        dialog = page.get_by_role("dialog", name=workflow["name"], exact=True)

        def close_dialog():
            dialog.get_by_role("button", name="关闭", exact=True).click()
            expect(dialog).to_have_count(0)

        account.click()
        expect(preference).to_have_attribute("aria-checked", "false")
        preference.click()
        card.click()
        expect(dialog).to_have_attribute("data-fullscreen", "true")
        expect(page).to_have_url(path)
        page.reload()
        expect(dialog).to_have_attribute("data-fullscreen", "true")

        if compact:
            expect(dialog).to_have_css("width", "320px")
            expect(dialog).to_have_css("height", "640px")
            expect(dialog.get_by_role("button", name="退出全屏", exact=True)).to_have_count(0)
        else:
            expect(dialog).to_have_css("width", "1440px")
            dialog.get_by_role("button", name="复制工作流链接", exact=True).click()
            page.wait_for_function("() => Boolean(window.copiedWorkflowLink)")
            assert page.evaluate("window.copiedWorkflowLink") == fullscreen_link
            dialog.get_by_role("button", name="退出全屏", exact=True).click()
            expect(page).to_have_url(f"{path}?view=dialog")
            expect(dialog).to_have_css("width", "1240px")
            page.reload()
            expect(dialog).to_have_css("width", "1240px")

        close_dialog()
        card.click()
        expect(dialog).to_have_attribute("data-fullscreen", "true")
        close_dialog()

        account.click()
        expect(preference).to_have_attribute("aria-checked", "true")
        preference.press("Enter")
        card.click()
        expect(dialog).to_be_visible()
        expect(dialog).not_to_have_attribute("data-fullscreen", "true")
        if compact:
            expect(dialog).to_have_css("width", "320px")
            expect(dialog.get_by_role("button", name="全屏", exact=True)).to_have_count(0)
        else:
            expect(dialog).to_have_css("width", "1240px")
        page.goto(fullscreen_link)
        expect(dialog).to_have_attribute("data-fullscreen", "true")


@pytest.mark.parametrize("width", [1280, 320], ids=["desktop", "mobile"])
def test_work_and_version_links_are_shared_by_all_languages(bilingual_app, width):
    address, credentials, workflow, execution, work = bilingual_app
    with sync_playwright() as playwright, playwright.chromium.launch() as browser:
        for locale in ("zh-CN", "en"):
            page = browser.new_page(
                base_url=address, viewport={"width": width, "height": 850}, locale=locale
            )
            assert page.request.post(
                "/api/v1/auth/login", data=credentials, headers={"Origin": address}
            ).ok
            work_path = f"/workflows/{workflow['id']}?work={work['id']}"
            page.add_init_script(
                """Object.defineProperties(navigator, {
                  canShare: { value: () => true },
                  share: { value: (data) => { window.sharedLink = data; return Promise.resolve(); } },
                })"""
            )
            page.goto(work_path)
            expect(page.locator("html")).to_have_attribute("lang", locale)
            work_dialog = page.get_by_role("dialog", name=work["title"]).last
            expect(work_dialog).to_be_visible()
            share = "系统分享" if locale == "zh-CN" else "System share"
            work_dialog.get_by_role("button", name=share, exact=True).click()
            assert page.evaluate("window.sharedLink.url") == address + work_path
            expect(page).to_have_url(address + work_path)
            page.goto(f"/workflows/{workflow['id']}?version={workflow['versionId']}")
            workflow_dialog = page.get_by_role("dialog", name=workflow["name"], exact=True)
            expect(workflow_dialog).to_be_visible()
            workflow_dialog.get_by_role("button", name=share, exact=True).click()
            assert page.evaluate("window.sharedLink.title") == workflow["name"]
            page.goto(f"/workspace/results?result={execution['id']}")
            expect(page.get_by_role("dialog", name=workflow["name"])).to_be_visible()
            page.close()


@pytest.mark.parametrize(
    "width", [1200, 1024, 440, 320], ids=["desktop", "narrow-desktop", "mobile", "narrow-mobile"]
)
def test_workspace_filters_share_the_same_layout(bilingual_app, width, tmp_path):
    address, credentials, _, _, _ = bilingual_app
    mobile = width < 700
    with sync_playwright() as playwright, playwright.chromium.launch() as browser:
        page = browser.new_page(
            base_url=address,
            viewport={"width": width, "height": 850},
            locale="zh-CN",
            has_touch=mobile,
            is_mobile=mobile,
            reduced_motion="reduce",
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/workspace/workflows")
        tabs = page.get_by_role("tablist", name="我的内容")
        expect(tabs).to_be_visible()
        original = tabs.bounding_box()
        assert original
        control_height = 44 if mobile else 40
        for tab, control in (
            ("工作流", page.get_by_role("combobox", name="工作流分类")),
            ("作品", page.get_by_role("combobox", name="作品分类")),
            ("结果", page.get_by_role("searchbox", name="工作流名称")),
            ("任务", page.get_by_role("combobox", name="任务状态")),
        ):
            trigger = tabs.get_by_role("tab", name=tab, exact=True)
            trigger.click()
            expect(trigger).to_have_attribute("aria-selected", "true")
            expect(control).to_have_css("height", f"{control_height}px")
            assert tabs.bounding_box() == original
            visible_control = control.locator("..") if tab == "结果" else control
            position = visible_control.bounding_box()
            assert position
            if mobile:
                assert position["y"] == original["y"] + original["height"] + 16
            else:
                assert position["y"] == original["y"]
            if tab == "结果":
                date = page.get_by_label("生成日期", exact=True)
                expect(date).to_have_css("height", f"{control_height}px")
                date_label = date.get_by_text("生成日期", exact=True)
                if width == 320:
                    expect(date).to_have_css("width", "44px")
                    expect(date_label).to_be_hidden()
                    share = page.get_by_role("button", name="共享空间", exact=True).bounding_box()
                    assert share and share["y"] == position["y"]
                else:
                    expect(date_label).to_be_visible()
                date_position = date.bounding_box()
                assert date_position and date_position["y"] == position["y"]
                control.fill("原文")
                clear = page.get_by_role("button", name="清除筛选", exact=True)
                expect(clear).to_have_css("height", f"{control_height}px")
                if width >= 1200:
                    clear_position = clear.bounding_box()
                    assert clear_position and clear_position["y"] == position["y"]
                clear.click()
                expect(control).to_have_value("")
                expect(control).to_be_focused()
            if tab == "工作流":
                action = page.get_by_role("button", name="导入工作流", exact=True)
                expect(action).to_have_css("height", f"{control_height}px")
                action_position = action.bounding_box()
                assert action_position and action_position["y"] == position["y"]
                if width == 320:
                    expect(action).to_have_css("width", "44px")
                    expect(action.get_by_text("导入工作流", exact=True)).to_be_hidden()
                    expect(control).to_have_css("width", "44px")
                    assert tabs.get_by_role("tab").evaluate_all("""tabs => tabs.every(tab => {
                        const {width, height} = tab.getBoundingClientRect();
                        return width >= 44 && height >= 44 && tab.innerText.trim()
                            && tab.scrollWidth <= tab.clientWidth;
                    })""")
                    control.click()
                    page.get_by_role("option", name="图像工具", exact=True).click()
                    expect(control.get_by_text("图像工具", exact=True)).to_be_visible()
                if width == 1200:
                    label = action.get_by_text("导入工作流", exact=True)
                    toolbar = page.locator("main .tabbed-toolbar")
                    expect(label).to_be_visible()
                    expect(control.locator(".ui-compact-icon")).to_be_hidden()
                    toolbar.evaluate("bar => bar.style.maxWidth = '320px'")
                    expect(label).to_be_hidden()
                    toolbar.evaluate("bar => bar.style.removeProperty('max-width')")
                    expect(label).to_be_visible()
        status = page.get_by_role("combobox", name="任务状态")
        sharing = page.get_by_role("button", name="共享空间", exact=True)
        expect(sharing).to_have_css("height", f"{control_height}px")
        status_box = status.bounding_box()
        share_box = sharing.bounding_box()
        toolbar_box = page.locator("main .tabbed-toolbar").bounding_box()
        assert status_box and share_box and toolbar_box
        assert status_box["y"] == share_box["y"]
        assert status_box["x"] + status_box["width"] + 8 == pytest.approx(share_box["x"])
        assert share_box["x"] + share_box["width"] == pytest.approx(
            toolbar_box["x"] + toolbar_box["width"]
        )
        page.screenshot(path=tmp_path / "task-toolbar.png", animations="disabled")
        status.click()
        page.get_by_role("option", name="失败", exact=True).click()
        expect(page.get_by_text("没有符合筛选的任务")).to_be_visible()
        page.get_by_role("button", name="查看全部任务", exact=True).click()
        expect(status).to_have_text("全部状态")
        expect(status).to_be_focused()


@pytest.mark.parametrize("width", [1280, 320], ids=["desktop", "mobile"])
def test_search_fields_keep_only_a_keyboard_focus_mark(bilingual_app, web_engine, width):
    address, credentials, _, _, _ = bilingual_app
    with web_engine.launch() as browser:
        page = browser.new_page(
            base_url=address, viewport={"width": width, "height": 850}, locale="zh-CN"
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/workspace/results")

        def expect_search_focus(field, *, keyboard):
            expect(field).to_be_focused()
            control = field.locator("..")
            expect(control).to_have_css("box-shadow", "none")
            mark = control.evaluate("field => getComputedStyle(field, '::before').content")
            assert mark == ('""' if keyboard else "none")

        filter_input = page.get_by_role("searchbox", name="工作流名称", exact=True)
        filter_input.click()
        expect_search_focus(filter_input, keyboard=False)
        page.keyboard.press("Shift+Tab")
        expect(page.get_by_role("tab", name="结果", exact=True)).to_be_focused()
        page.keyboard.press("Tab")
        expect_search_focus(filter_input, keyboard=True)

        search = page.get_by_role("button", name="搜索", exact=True)
        dialog = page.get_by_role("dialog", name="搜索", exact=True)
        search_input = dialog.get_by_role("searchbox", name="搜索", exact=True)
        search.click()
        expect_search_focus(search_input, keyboard=False)
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        expect(search).to_be_focused()
        search.press("Enter")
        expect_search_focus(search_input, keyboard=True)


@pytest.mark.parametrize("width", [1280, 390], ids=["desktop", "mobile"])
def test_fast_keyboard_navigation_reaches_the_intended_control(bilingual_app, web_engine, width):
    address, credentials, _, _, _ = bilingual_app
    with web_engine.launch() as browser:
        page = browser.new_page(
            base_url=address, viewport={"width": width, "height": 850}, locale="zh-CN"
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/workspace/favorites")
        tabs = page.get_by_role("tablist", name="我的内容")
        tabs.get_by_role("tab", name="收藏", exact=True).focus()
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowRight")
        works = tabs.get_by_role("tab", name="作品", exact=True)
        expect(works).to_be_focused()
        expect(works).to_have_attribute("aria-selected", "true")
        expect(works).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        expect(works.locator(".active-mark")).to_be_visible()
        assert works.evaluate("""tab => {
            const mark = getComputedStyle(tab, '::before');
            return mark.content === '\"\"' && parseFloat(mark.insetBlockStart) < tab.offsetHeight / 2;
        }""")
        expect(page).to_have_url(f"{address}/workspace/artworks")

        tabs.get_by_role("tab", name="工作流", exact=True).click()
        category = page.get_by_role("combobox", name="工作流分类")
        category.press("Enter")
        expect(page.get_by_role("option", name="全部分类")).to_be_focused()
        page.keyboard.press("ArrowDown")
        page.keyboard.press("ArrowDown")
        page.keyboard.press("Enter")
        expect(category).to_have_text("图像工具")
        expect(category).to_be_focused()
        category.press("Enter")
        expect(page.get_by_role("option", name="图像工具")).to_be_focused()
        page.keyboard.press("l")
        page.keyboard.press("Enter")
        expect(category).to_have_text("LLM")

        account = page.get_by_role("button", name="账户 bilingual")
        account.press("Enter")
        menu = page.get_by_role("menu")
        items = menu.get_by_role("menuitem")
        items.first.focus()
        page.keyboard.press("ArrowDown")
        page.keyboard.press("ArrowDown")
        expect(items.nth(2)).to_be_focused()
        menu.get_by_role("menuitem", name="账号设置").press("Enter")
        settings = page.get_by_role("dialog", name="bilingual")
        expect(settings).to_be_visible()
        settings.evaluate(
            "dialog => Promise.all(dialog.getAnimations().map(item => item.finished))"
        )
        heading = settings.get_by_role("heading", name="bilingual")
        heading_box = heading.bounding_box()
        assert heading_box
        for label in ("修改密码", "注销账号"):
            tab = settings.get_by_role("tab", name=label, exact=True)
            tab.press("Enter")
            expect(tab).to_have_attribute("aria-selected", "true")
            assert heading.bounding_box() == pytest.approx(heading_box, abs=1)
        page.keyboard.press("Escape")
        expect(settings).to_be_hidden()
        expect(account).to_be_focused()
        expect(account).to_have_css("outline-style", "none")
        keyboard_mark = "element => getComputedStyle(element, '::before').content"
        assert account.evaluate(keyboard_mark) == '""'

        account.click()
        menu.get_by_role("menuitem", name="账号设置").click()
        expect(settings).to_be_visible()
        page.keyboard.press("Escape")
        expect(settings).to_be_hidden()
        expect(account).to_be_focused()
        expect(account).to_have_css("outline-style", "none")
        assert account.evaluate(keyboard_mark) == "none"

        language = "显示与语言" if width < 700 else "语言"
        page.get_by_role("button", name=language, exact=True).press("Enter")
        page.get_by_role("menuitem", name="简体中文").focus()
        page.keyboard.press("e")
        page.keyboard.press("Enter")
        expect(page.locator("html")).to_have_attribute("lang", "en")


def test_narrow_english_tabs_keep_labels_inside_dialogs(bilingual_app):
    address, credentials, _, _, _ = bilingual_app
    with sync_playwright() as playwright, playwright.chromium.launch() as browser:
        page = browser.new_page(
            base_url=address,
            viewport={"width": 320, "height": 640},
            locale="en-US",
            has_touch=True,
            is_mobile=True,
            reduced_motion="reduce",
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/")
        for label in ("Search", "Display and language"):
            icon = page.get_by_role("button", name=label, exact=True)
            expect(icon).to_have_css("height", "44px")
            expect(icon).to_have_css("width", "44px")
        page.get_by_role("button", name="Display and language", exact=True).click()
        page.get_by_role("menuitem", name="Switch to light mode", exact=True).click()
        expect(page.locator("html")).to_have_attribute("data-theme", "light")
        page.reload()
        expect(page.locator("html")).to_have_attribute("data-theme", "light")
        for label in ("Workflow category", "Sort"):
            expect(page.get_by_role("combobox", name=label, exact=True)).to_have_css(
                "height", "44px"
            )
        page.get_by_role("button", name="Account: bilingual", exact=True).click()
        page.get_by_role("menuitem", name="Account settings", exact=True).click()

        def assert_tabs_fit(dialog):
            expect(dialog.get_by_role("button", name="Close", exact=True)).to_have_css(
                "width", "44px"
            )
            tabs = dialog.get_by_role("tab")
            expect(tabs).to_have_count(3)
            assert tabs.evaluate_all("""tabs => tabs.every(tab => {
              const rect = tab.getBoundingClientRect();
              const list = tab.closest('[role=tablist]').getBoundingClientRect();
              return tab.scrollWidth <= tab.clientWidth && rect.left >= list.left && rect.right <= list.right;
            })""")

        assert_tabs_fit(page.get_by_role("dialog"))
        page.keyboard.press("Escape")
        page.goto("/workspace/tasks")
        page.get_by_role("button", name="Task details", exact=True).click()
        assert_tabs_fit(page.get_by_role("dialog"))
