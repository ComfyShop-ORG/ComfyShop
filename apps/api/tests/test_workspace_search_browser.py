"""从顶栏验收近期卡片、跨空间检索和带来源的资源详情入口。"""

from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import pytest
from helpers import report_inventory, serve_test_app
from httpx import Client
from playwright.sync_api import expect
from test_inputs import picture
from test_team_spaces import add_member, open_space_picker
from test_tv import node, save_canvas
from test_workspace_sharing import (
    PASSWORD,
    WEB_DIST,
    create_workflow,
    register_account,
    workspace_records,
)

API = "/api/v1"


@pytest.mark.parametrize(
    ("width", "height", "columns"), [(974, 845, 5), (320, 640, 2)], ids=["desktop", "narrow"]
)
def test_workspace_search_fills_recent_rows_and_packs_the_last_row(
    settings, graph, web_engine, width, height, columns
):
    count = 37
    with (
        serve_test_app(settings.model_copy(update={"static_dir": WEB_DIST})) as (address, owner),
        web_engine.launch() as browser,
    ):
        register_account(owner, "search-layout")
        for index in range(count):
            create_workflow(owner, graph, f"Qwen 布局 {index:02}")
        for index in range(4):
            owner.post(f"{API}/projects", json={"name": f"近期项目 {index}"}).raise_for_status()

        page = browser.new_page(
            base_url=address,
            viewport={"width": width, "height": height},
            locale="zh-CN",
            has_touch=width < 700,
            is_mobile=width < 700,
        )
        assert page.request.post(
            f"{API}/auth/login",
            data={"username": "search-layout", "password": PASSWORD},
            headers={"Origin": address},
        ).ok
        page.goto("/")
        page.get_by_role("button", name="搜索", exact=True).click()
        dialog = page.get_by_role("dialog", name="搜索", exact=True)
        search = dialog.get_by_role("searchbox", name="搜索", exact=True)
        search_field = dialog.locator(".ui-search-field")
        scroll = dialog.locator(".collection-scroll")
        recent = dialog.locator(".workspace-search-recent")
        for label, visible in (("工作流", columns), ("项目", min(4, columns))):
            section = recent.locator("section").filter(
                has=page.get_by_role("heading", name=label, exact=True)
            )
            cards = section.locator(".media-card-open")
            expect(cards).to_have_count(visible)
            expect(cards.last).to_be_visible()
            right, card_right = section.evaluate(
                """group => [
                    group.parentElement.getBoundingClientRect().right,
                    [...group.querySelectorAll('.media-card-open')].at(-1).getBoundingClientRect().right
                ]"""
            )
            assert card_right == pytest.approx(right, abs=4)

        def card(index):
            return dialog.get_by_role("button", name=f"Qwen 布局 {index:02}", exact=True)

        def next_workflow_page(response):
            url = urlparse(response.url)
            params = parse_qs(url.query)
            return (
                url.path == f"{API}/search"
                and params.get("search") == ["Qwen 布局"]
                and bool(params.get("cursor"))
            )

        tail_count = (count - 1) % columns + 1
        initial_search_box = search_field.bounding_box()
        assert initial_search_box
        with page.expect_response(next_workflow_page) as next_page:
            search.fill("Qwen 布局")
            expect(dialog.get_by_text(f"{count} 项结果", exact=True)).to_be_visible()
            assert search_field.bounding_box() == pytest.approx(initial_search_box, abs=1)
            first_row = [card(count - 1 - offset).bounding_box() for offset in range(tail_count)]
            assert all(first_row)
            scroll.evaluate("root => { root.scrollTop = root.scrollHeight; }")
        assert next_page.value.ok
        # 下一页追加后继续滚动到末行，再按第一行的列位置检查卡片。
        scroll.evaluate("root => { root.scrollTop = root.scrollHeight; }")
        card(0).scroll_into_view_if_needed()
        last_row = [card(index).bounding_box() for index in reversed(range(tail_count))]
        anchor = last_row[0]
        assert anchor
        for first, last in zip(first_row, last_row, strict=True):
            assert first and last and abs(first["x"] - last["x"]) < 1
            assert abs(anchor["y"] - last["y"]) < 1


@pytest.mark.parametrize(("width", "height"), [(1600, 900), (320, 640)], ids=["desktop", "narrow"])
def test_workspace_search(settings, graph, web_engine, tmp_path, width, height):
    with (
        serve_test_app(settings.model_copy(update={"static_dir": WEB_DIST})) as (address, owner),
        Client(base_url=address, headers={"Origin": address}, trust_env=False) as member,
        web_engine.launch() as browser,
    ):
        owner_id = register_account(owner, "search-owner")
        member_id = register_account(member, "search-member")
        draft = create_workflow(member, graph, "空间个人工作流")
        member.put(f"{API}/workflows/{draft['id']}/favorite").raise_for_status()
        shared_draft = create_workflow(owner, graph, "共享海报草稿")
        team = owner.post(f"{API}/teams", json={"name": "海报团队"}).raise_for_status().json()
        team_path = f"{API}/teams/{team['id']}"
        add_member(owner, team_path, "search-member", "reader").raise_for_status()
        video_team = owner.post(f"{API}/teams", json={"name": "视频团队"}).raise_for_status().json()
        video_team_path = f"{API}/teams/{video_team['id']}"
        add_member(owner, video_team_path, "search-member", "reader").raise_for_status()
        video_project = (
            owner.post(
                f"{API}/projects",
                params={"workspace_team": video_team["id"]},
                json={"name": "空间分镜项目"},
            )
            .raise_for_status()
            .json()
        )
        scope = {"workspace_team": team["id"]}
        project = owner.post(f"{API}/projects", params=scope, json={"name": "空间海报项目"})
        project_id = project.raise_for_status().json()["id"]
        tv = (
            owner.post(
                f"{API}/tvs",
                params=scope,
                json={"name": "空间海报画布", "description": "画布详细说明"},
            )
            .raise_for_status()
            .json()
        )
        tv_id = tv["id"]
        cover = (
            owner.put(
                f"{team_path}/assets/{uuid4()}",
                params={"filename": "画布封面.png", "save_to_library": True},
                content=picture("teal", size=(180, 48)),
            )
            .raise_for_status()
            .json()
        )
        save_canvas(owner, tv, [node("image", assetId=cover["id"])], scope=scope).raise_for_status()
        asset = (
            owner.put(
                f"{team_path}/assets/{uuid4()}",
                params={"filename": "空间参考.png", "save_to_library": True},
                content=picture("blue", size=(48, 180)),
            )
            .raise_for_status()
            .json()
        )
        machine = (
            owner.post(f"{API}/machines", json={"name": "测试工作机"}).raise_for_status().json()
        )
        with Client(
            base_url=address,
            headers={"Authorization": "Bearer " + machine["apiKey"]},
            trust_env=False,
        ) as worker:
            report_inventory(worker)
            workflow, _, _, _, work, _ = workspace_records(
                owner, worker, machine["machine"]["id"], graph, keep_work_public=True
            )
        owner.put(f"{team_path}/workflows/{workflow['id']}/favorite").raise_for_status()

        page = browser.new_page(
            base_url=address,
            viewport={"width": width, "height": height},
            locale="zh-CN",
            has_touch=width < 700,
            is_mobile=width < 700,
            reduced_motion="reduce",
        )
        launcher = page.get_by_role("button", name="搜索", exact=True)
        dialog = page.get_by_role("dialog", name="搜索", exact=True)
        search = dialog.get_by_role("searchbox", name="搜索", exact=True)
        work_card = dialog.get_by_role("button", name=f"查看作品 {work['title']}", exact=True)
        public_card = dialog.get_by_role("button", name=workflow["name"], exact=True)
        page.goto("/?sort=popular")
        expect(launcher).to_be_in_viewport()
        expect(page.get_by_role("searchbox", name="搜索工作流", exact=True)).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.screenshot(path=tmp_path / "catalog-guest.png", animations="disabled")
        launcher.click()
        expect(search).to_be_focused()
        expect(dialog).to_have_css("animation-name", "none")
        expect(search).to_have_attribute("placeholder", "输入名称或文件名")
        search.fill("空间")
        expect(work_card).to_be_visible()
        expect(public_card).to_be_visible()
        expect(work_card).to_have_accessible_description("作品 · 公开目录")
        expect(public_card).to_have_accessible_description("工作流 · 公开目录")
        expect(dialog.get_by_role("button", name=draft["name"], exact=True)).to_have_count(0)
        expect(dialog.get_by_role("link", name="空间海报项目", exact=True)).to_have_count(0)
        work_card.click()
        expect(page.get_by_role("dialog", name=work["title"], exact=True)).to_be_visible()
        assert parse_qs(urlparse(page.url).query)["work"] == [work["id"]]
        page.keyboard.press("Escape")
        page.keyboard.press("Escape")
        expect(launcher).to_be_focused()

        launcher.click()
        search.fill("空间里的")
        dialog.get_by_role("link", name="在目录查看公开工作流", exact=True).click()
        expect(page.get_by_role("button", name=workflow["name"], exact=True)).to_be_visible()
        assert parse_qs(urlparse(page.url).query) == {"sort": ["popular"], "q": ["空间里的"]}
        clear = page.get_by_role("button", name="清除搜索 · 空间里的", exact=True)
        page.reload()
        expect(clear).to_be_visible()
        if width < 700:
            category = page.get_by_role("combobox", name="工作流分类", exact=True)
            expect(category).to_have_text("全部分类")
            assert category.locator("span").first.evaluate(
                "label => label.scrollWidth <= label.clientWidth"
            )
        page.screenshot(path=tmp_path / "catalog-filtered.png", animations="disabled")
        launcher.click()
        expect(search).to_have_value("空间里的")
        page.keyboard.press("Escape")
        clear.click()
        assert parse_qs(urlparse(page.url).query) == {"sort": ["popular"]}

        login = page.request.post(
            f"{API}/auth/login",
            data={"username": "search-member", "password": PASSWORD},
            headers={"Origin": address},
        )
        assert login.ok, login.text()
        page.goto("/machines")
        expect(launcher).to_be_visible()
        if width >= 700:
            page.keyboard.press("Control+k")
        else:
            launcher.click()

        expect(search).to_be_focused()
        expect(search).to_have_attribute("placeholder", "输入名称或文件名")
        expect(dialog.get_by_role("button", name=draft["name"], exact=True)).to_have_count(1)
        expect(dialog.get_by_role("link", name="空间海报项目", exact=True)).to_have_count(0)
        expect(public_card).to_have_count(0)
        search.fill("空间")
        expect(public_card).to_be_visible()
        expect(work_card).to_be_visible()
        personal_card = dialog.get_by_role("button", name=draft["name"], exact=True)
        expect(personal_card).to_have_accessible_description("工作流 · 个人空间")
        video_card = dialog.get_by_role("link", name=video_project["name"], exact=True)
        expect(video_card).to_have_accessible_description("项目 · 视频团队")
        page.screenshot(path=tmp_path / "workspace-search-default.png", animations="disabled")
        page.keyboard.press("Escape")
        expect(launcher).to_be_focused()

        account = page.locator("header .account-button")
        radius = page.get_by_role("group", name="圆角（实验性）")
        account.click()
        increase_radius = radius.get_by_role("menuitem", name="增大圆角", exact=True)
        for _ in range(24):
            increase_radius.press("Enter")
        expect(radius.locator("output")).to_have_text("24 px")
        page.keyboard.press("Escape")

        picker = open_space_picker(page)
        space_list = picker.locator(".workspace-entry-list").first
        personal_row = picker.get_by_role("button", name="我的", exact=True)
        team_row = picker.get_by_role("button", name=team["name"], exact=True)
        expect(space_list).to_have_css("border-top-left-radius", "24px")
        expect(personal_row).to_have_attribute("aria-current", "true")
        expect(personal_row).to_have_css("border-top-left-radius", "23px")
        expect(personal_row).to_have_css("border-bottom-left-radius", "0px")
        expect(team_row).to_have_css("border-top-left-radius", "0px")
        expect(space_list.get_by_role("button").last).to_have_css(
            "border-bottom-left-radius", "23px"
        )
        expect(team_row.locator(".workspace-entry-icon")).to_have_css(
            "border-top-left-radius", "24px"
        )
        expect(team_row.locator(".workspace-access-label")).to_have_css(
            "border-top-left-radius", "24px"
        )
        picker.screenshot(path=tmp_path / "space-picker-rounded.png", animations="disabled")
        team_row.click()

        def search_space(term):
            launcher.click()
            expect(search).to_be_focused()
            expect(search).to_have_attribute("placeholder", "输入名称或文件名")
            if term:
                search.fill(term)

        search_space("")
        sections = dialog.locator(".workspace-search-section")
        expect(sections.get_by_role("heading")).to_have_text(["工作流", "项目", "画布", "资产库"])
        expect(sections.locator(".media-card")).to_have_count(5)
        for card in sections.locator(".media-card-open").all():
            expect(card).to_be_visible()
        recent_asset = sections.get_by_role("button", name="预览 空间参考.png", exact=True)
        expect(recent_asset.locator("img")).to_have_attribute("data-loaded", "true")
        for element in (
            dialog,
            search.locator(".."),
            recent_asset,
            recent_asset.locator(".media-card-surface"),
        ):
            expect(element).to_have_css("border-top-left-radius", "24px")
        if width >= 700:
            panel = dialog.bounding_box()
            assert panel and panel["height"] < height / 2
        close = dialog.get_by_role("button", name="关闭", exact=True)
        close_box, input_box = (control.bounding_box() for control in (close, search))
        assert close_box and input_box and close_box["x"] < input_box["x"]
        assert close_box["y"] == pytest.approx(input_box["y"], abs=1)
        scroll = dialog.locator(".collection-scroll")
        page.set_viewport_size({"width": width, "height": 260})
        page.wait_for_function(
            """() => {
              const scroll = document.querySelector('.workspace-search-dialog .collection-scroll');
              return scroll.scrollHeight > scroll.clientHeight;
            }"""
        )
        scroll.evaluate("element => { element.scrollTop = element.scrollHeight; }")
        assert scroll.evaluate("element => element.scrollTop") > 0
        scroll_box, input_box = (control.bounding_box() for control in (scroll, search))
        assert scroll_box and input_box
        assert scroll_box["y"] - (input_box["y"] + input_box["height"]) >= 8
        page.set_viewport_size({"width": width, "height": height})
        scroll.evaluate("element => { element.scrollTop = 0; }")
        page.screenshot(path=tmp_path / "workspace-search-recent.png", animations="disabled")

        search.fill("空间个人")
        expect(personal_card).to_have_accessible_description("工作流 · 个人空间")
        personal_card.click()
        expect(page.locator(".workflow-dialog")).to_be_visible()
        assert parse_qs(urlparse(page.url).query)["workspace_owner"] == [member_id]
        page.keyboard.press("Escape")
        expect(launcher).to_be_focused()
        search_space("空间")
        toolbar = dialog.locator(".workspace-search-toolbar")
        expect(toolbar.get_by_role("combobox")).to_have_count(0)
        result_count = toolbar.get_by_role("status")
        expect(result_count).to_have_text("7 项结果")
        input_center, count_center = toolbar.evaluate(
            """bar => [...bar.querySelectorAll('input, .workspace-search-count')].map(element => {
                const box = element.getBoundingClientRect();
                return box.y + box.height / 2;
            })"""
        )
        assert count_center == pytest.approx(input_center, abs=1)
        project_card = dialog.get_by_role("link", name="空间海报项目", exact=True)
        tv_card = dialog.get_by_role("link", name="空间海报画布", exact=True)
        expect(project_card).to_have_accessible_description("项目 · 海报团队")
        expect(project_card.locator(".media-card-thumbnail-meta")).to_have_text("项目 · 海报团队")
        expect(tv_card).to_have_accessible_description("画布 · 海报团队")
        expect(public_card).to_be_visible()
        expect(public_card).to_have_count(1)
        expect(work_card).to_be_visible()
        asset_card = dialog.get_by_role("button", name="预览 空间参考.png", exact=True)
        expect(asset_card).to_have_accessible_description("素材 · 海报团队")
        expect(project_card.locator(".media-card-thumbnail-title")).to_have_css(
            "-webkit-line-clamp", "2"
        )
        expect(dialog.locator(".media-feed .media-card")).to_have_count(7)
        project_box = project_card.bounding_box()
        assert project_box
        assert project_box["width"] <= 160
        for card, dimensions in ((tv_card, (180, 48)), (asset_card, (48, 180))):
            surface = card.locator(".media-card-surface")
            expect(surface.locator("img")).to_have_attribute("data-loaded", "true")
            expect(surface.locator("img")).to_have_attribute("width", str(dimensions[0]))
            expect(surface.locator("img")).to_have_attribute("height", str(dimensions[1]))
            surface_box = surface.bounding_box()
            assert surface_box
            assert surface_box["height"] == pytest.approx(surface_box["width"] * 3 / 4, abs=1)
        expect(dialog.get_by_text("画布详细说明", exact=True)).to_have_count(0)
        bounds = dialog.bounding_box()
        assert bounds and bounds["width"] <= min(width, 680)
        expect(dialog).to_be_in_viewport(ratio=0.99)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.screenshot(path=tmp_path / "workspace-search-matches.png")
        expect(page).to_have_url(f"{address}/machines")
        search.fill("空间海报项目")
        expect(result_count).to_have_text("1 项结果")
        expect(project_card).to_be_visible()
        page.keyboard.press("ArrowDown")
        expect(project_card).to_be_focused()
        page.keyboard.press("Enter")
        expect(page.get_by_role("heading", name="空间海报项目", exact=True)).to_be_visible()
        expect(page).to_have_url(f"{address}/projects/{project_id}?space={team['id']}")
        expect(launcher).to_be_focused()

        search_space("空间里的")
        dialog.get_by_role("button", name=workflow["name"], exact=True).click()
        expect(page.locator(".workflow-dialog")).to_be_visible()
        assert urlparse(page.url).path == f"/workflows/{workflow['id']}"
        assert parse_qs(urlparse(page.url).query)["version"] == [workflow["versionId"]]
        page.keyboard.press("Escape")
        expect(launcher).to_be_focused()

        search_space("空间分镜项目")
        video_card.click()
        expect(page.get_by_role("heading", name=video_project["name"], exact=True)).to_be_visible()
        expect(page).to_have_url(
            f"{address}/projects/{video_project['id']}?space={video_team['id']}"
        )

        search_space("空间参考")
        dialog.get_by_role("button", name="预览 空间参考.png", exact=True).click()
        preview = page.get_by_role("dialog", name="空间参考.png", exact=True)
        expect(preview).to_be_visible()
        expect(preview.get_by_role("button", name="移出资产库", exact=True)).to_have_count(0)
        expect(page).to_have_url(
            f"{address}/workspace/assets?asset={asset['id']}&space={team['id']}"
        )
        page.keyboard.press("Escape")
        expect(page).to_have_url(f"{address}/workspace/assets")

        account.click()
        radius.get_by_role("menuitem", name="恢复默认圆角", exact=True).press("Enter")
        expect(radius.locator("output")).to_have_text("0 px")
        page.keyboard.press("Escape")
        expect(open_space_picker(page).locator(".workspace-entry-list").first).to_have_css(
            "border-top-left-radius", "0px"
        )
        page.keyboard.press("Escape")
        search_space("空间海报画布")
        expect(dialog).to_have_css("border-top-left-radius", "0px")
        expect(dialog.locator(".media-card-surface")).to_have_css("border-top-left-radius", "0px")
        dialog.get_by_role("link", name="空间海报画布", exact=True).click()
        expect(page.get_by_role("heading", name="空间海报画布", exact=True)).to_be_visible()
        expect(page).to_have_url(f"{address}/tv/{tv_id}?space={team['id']}")

        owner.put(f"{API}/workspace/shares/by-name/search-member").raise_for_status()
        page.goto("/machines")
        search_space(shared_draft["name"])
        shared_card = dialog.get_by_role("button", name=shared_draft["name"], exact=True)
        expect(shared_card).to_have_accessible_description("工作流 · search-owner 的空间")
        shared_card.click()
        expect(page.locator(".workflow-dialog")).to_be_visible()
        assert parse_qs(urlparse(page.url).query)["workspace_owner"] == [owner_id]
        expect(page.get_by_role("button", name="编辑参数", exact=True)).to_have_count(0)
