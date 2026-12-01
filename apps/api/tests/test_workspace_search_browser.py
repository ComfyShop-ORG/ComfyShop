"""从顶栏验收近期卡片、空间检索和资源详情入口。"""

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


@pytest.mark.parametrize(("width", "height"), [(1280, 900), (320, 640)], ids=["desktop", "narrow"])
def test_workspace_search(settings, graph, web_engine, tmp_path, width, height):
    with (
        serve_test_app(settings.model_copy(update={"static_dir": WEB_DIST})) as (address, owner),
        Client(base_url=address, headers={"Origin": address}, trust_env=False) as member,
        web_engine.launch() as browser,
    ):
        register_account(owner, "search-owner")
        register_account(member, "search-member")
        draft = create_workflow(member, graph, "空间个人工作流")
        member.put(f"{API}/workflows/{draft['id']}/favorite").raise_for_status()
        team = owner.post(f"{API}/teams", json={"name": "海报团队"}).raise_for_status().json()
        team_path = f"{API}/teams/{team['id']}"
        add_member(owner, team_path, "search-member", "reader").raise_for_status()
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
            workflow, *_ = workspace_records(owner, worker, machine["machine"]["id"], graph)
        owner.put(f"{team_path}/workflows/{workflow['id']}/favorite").raise_for_status()

        page = browser.new_page(
            base_url=address,
            viewport={"width": width, "height": height},
            locale="zh-CN",
            has_touch=width < 700,
            is_mobile=width < 700,
            reduced_motion="reduce",
        )
        launcher = page.get_by_role("button", name="搜索当前空间", exact=True)
        page.goto("/?sort=popular")
        expect(launcher).to_have_count(0)
        catalog = page.get_by_role("searchbox", name="搜索工作流", exact=True)
        catalog.fill("空间里的")
        expect(page.get_by_role("button", name=workflow["name"], exact=True)).to_be_visible()
        assert parse_qs(urlparse(page.url).query) == {"sort": ["popular"], "q": ["空间里的"]}
        page.reload()
        expect(catalog).to_have_value("空间里的")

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

        dialog = page.get_by_role("dialog", name="搜索当前空间", exact=True)
        search = dialog.get_by_role("searchbox", name="搜索当前空间", exact=True)
        expect(search).to_be_focused()
        expect(search).to_have_attribute("placeholder", "在个人空间中搜索")
        expect(dialog.get_by_role("button", name=draft["name"], exact=True)).to_have_count(1)
        expect(dialog.get_by_role("link", name="空间海报项目", exact=True)).to_have_count(0)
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
        expect(team_row).to_have_css("border-bottom-left-radius", "23px")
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
            expect(search).to_have_attribute("placeholder", f"在{team['name']}中搜索")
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
        expect(dialog.get_by_text("没有匹配的内容", exact=True)).to_be_visible()
        search.fill("空间")
        toolbar = dialog.locator(".workspace-search-toolbar")
        expect(toolbar.get_by_text(team["name"], exact=True)).to_have_count(0)
        project_card = dialog.get_by_role("link", name="空间海报项目", exact=True)
        tv_card = dialog.get_by_role("link", name="空间海报画布", exact=True)
        expect(project_card).to_be_visible()
        expect(tv_card).to_be_visible()
        expect(dialog.get_by_role("button", name=workflow["name"], exact=True)).to_be_visible()
        asset_card = dialog.get_by_role("button", name="预览 空间参考.png", exact=True)
        expect(asset_card).to_be_visible()
        expect(dialog.locator(".media-feed .media-card")).to_have_count(4)
        project_box, tv_box = project_card.bounding_box(), tv_card.bounding_box()
        assert project_box and tv_box and project_box["x"] < tv_box["x"]
        assert project_box["y"] == pytest.approx(tv_box["y"], abs=1)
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
        page.keyboard.press("ArrowDown")
        expect(project_card).to_be_focused()
        page.keyboard.press("Enter")
        expect(page.get_by_role("heading", name="空间海报项目", exact=True)).to_be_visible()
        expect(page).to_have_url(f"{address}/projects/{project_id}")
        expect(launcher).to_be_focused()

        search_space("空间里的")
        dialog.get_by_role("button", name=workflow["name"], exact=True).click()
        expect(page.locator(".workflow-dialog")).to_be_visible()
        assert urlparse(page.url).path == f"/workflows/{workflow['id']}"
        assert parse_qs(urlparse(page.url).query)["version"] == [workflow["versionId"]]
        page.keyboard.press("Escape")
        expect(launcher).to_be_focused()

        search_space("空间参考")
        dialog.get_by_role("button", name="预览 空间参考.png", exact=True).click()
        preview = page.get_by_role("dialog", name="空间参考.png", exact=True)
        expect(preview).to_be_visible()
        expect(preview.get_by_role("button", name="移出资产库", exact=True)).to_have_count(0)
        expect(page).to_have_url(f"{address}/workspace/assets?asset={asset['id']}")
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
        expect(page).to_have_url(f"{address}/tv/{tv_id}")
