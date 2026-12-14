"""从 TV 编辑器入口验证资源、分镜及协作操作。"""

import pytest
from official_test_support import complete_official_outputs, image_bytes
from playwright.sync_api import expect
from test_tv import choice, node, publish_result, published, save_canvas, start
from test_tv_browser import tv_page
from test_tv_browser import tv_site as tv_site


@pytest.mark.parametrize("width", [1280, 320])
def test_tv_resource_panel(tv_site, web_engine, width, tmp_path):
    origin, auth, _, client = tv_site
    workflow = published(
        client,
        "resource-picker",
        [{"name": "prompt", "kind": "string", "default": "海报"}],
        operation="image",
    )
    target = node("image", workflow=choice(workflow))
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 844, mobile=width < 700)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        doc = save_canvas(client, client.get(path).json(), [target]).raise_for_status().json()
        task = start(client, doc, target, workflow).raise_for_status().json()
        execution, (artifact,) = complete_official_outputs(
            client, task, [("海报.png", image_bytes("blue", size=(64, 36)))]
        )
        publish_result(client, execution, artifact, "完成的海报")
        page.reload()
        trigger = page.get_by_role("button", name="资源侧栏")
        trigger.click()
        panel = page.get_by_role("region", name="资源侧栏")
        card = panel.locator(".media-card-open").first
        expect(card).to_be_visible()
        nav = page.get_by_role("navigation", name="画布导航")
        toggle_map = nav.get_by_role("button", name="小地图")
        minimap = nav.get_by_role("img", name="小地图")
        bounds = panel.bounding_box()
        toggle_map.click()
        expect(minimap).to_be_in_viewport(ratio=1)
        if width > 700:
            assert panel.bounding_box() == bounds
            toolbar = nav.locator(".tv-navigation-controls").bounding_box()
            assert bounds["y"] + bounds["height"] == toolbar["y"] + toolbar["height"]
            page.screenshot(path=tmp_path / "tv-resources.png", animations="disabled")
            toggle_map.click()
            expect(minimap).to_be_hidden()
            assert panel.bounding_box() == bounds
            card.drag_to(page.locator(".tv-scene"), target_position={"x": 750, "y": 320})
        else:
            expect(panel).to_be_hidden()
            trigger.click()
            expect(minimap).to_be_hidden()
            expect(toggle_map).to_have_attribute("aria-expanded", "false")
            expect(card).to_be_visible()
            assert panel.bounding_box() == bounds
            assert bounds["y"] + bounds["height"] < nav.bounding_box()["y"]
            page.screenshot(path=tmp_path / "tv-resources.png", animations="disabled")
            card.click()
            page.get_by_role("button", name="添加到画布").click()
            expect(panel).to_be_hidden()
        expect(page.locator(".react-flow__node")).to_have_count(2)
        if width < 700:
            trigger.click()
        panel.get_by_text("作品", exact=True).click()
        panel.get_by_text("完成的海报", exact=True).click()
        expect(panel.get_by_text("海报.png", exact=True)).to_be_visible()
        panel.get_by_text("结果", exact=True).click()
        expect(panel.get_by_role("searchbox")).to_be_visible()
        card.click()
        panel.get_by_text("海报.png", exact=True).click()
        page.get_by_role("button", name="添加到画布").click()
        expect(page.locator(".react-flow__node")).to_have_count(3)
        expect(page.locator(".tv-save-status")).to_have_text("已保存")
        saved = client.get(path).raise_for_status().json()
        assert len({n["assetId"] for n in saved["graph"]["nodes"] if n["assetId"]}) == 2
