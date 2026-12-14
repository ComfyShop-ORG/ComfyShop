"""从成品计数器与版本菜单验证结果展开。"""

import pytest
from helpers import report_inventory, task_body
from httpx import Client
from official_test_support import asset, image_bytes
from playwright.sync_api import expect
from test_tv import TVS, choice, edge, node, save_canvas, start
from test_tv_browser import tv_page
from test_tv_browser import tv_site as tv_site
from test_tv_results import (
    grid_assertions,
    grid_files,
    imported_results,
    native_results,
    result_catalog,
    result_nodes,
)

from comfyshop_api.design_tokens import SPACE_PX
from comfyshop_api.services.inputs import field_id


def rendered_grid(page, canvas, artifacts, columns, *, source=None, obstacle=None):
    tiles = result_nodes(canvas)
    tile_ids = [tiles[artifact["id"]]["id"] for artifact in artifacts]
    extra = [item["id"] for item in (source, obstacle) if item]
    boxes, zoom = page.locator(".tv-flow").evaluate(
        """(flow, ids) => {
            const viewport = flow.querySelector('.react-flow__viewport');
            const box = (element) => element.getBoundingClientRect().toJSON();
            const nodes = ids.map(id => flow.querySelector(`.react-flow__node[data-id="${id}"]`));
            return [nodes.map(node => {
                const body = box(node.querySelector('.tv-material'));
                const title = box(node.querySelector('.tv-node-caption'));
                return { ...body, titleTop: title.top };
            }), new DOMMatrix(getComputedStyle(viewport).transform).a];
        }""",
        tile_ids + extra,
    )
    cards = boxes[: len(tile_ids)]
    gap = SPACE_PX["6"] * zoom
    for offset in range(0, len(cards), columns):
        row = cards[offset : offset + columns]
        assert all(item["top"] == pytest.approx(row[0]["top"], abs=1) for item in row)
        for left, right in zip(row, row[1:], strict=False):
            assert right["left"] - left["right"] == pytest.approx(gap, abs=1)
    for first in range(0, len(cards) - columns, columns):
        bottom = max(item["bottom"] for item in cards[first : first + columns])
        title = min(item["titleTop"] for item in cards[first + columns : first + 2 * columns])
        assert title - bottom == pytest.approx(gap, abs=1)
    assert all(card["height"] / zoom == pytest.approx(131, abs=1) for card in cards)
    if source:
        assert min(card["left"] for card in cards) >= boxes[len(cards)]["right"] + gap - 1
    if obstacle:
        fixed = boxes[-1]
        assert min(card["left"] for card in cards) == pytest.approx(fixed["right"] + gap, abs=1)
        assert any(
            card["top"] < fixed["bottom"] and fixed["top"] < card["bottom"] for card in cards
        )


def controls_clear_of_tiles(page, canvas):
    page.wait_for_function(
        """(ids) => {
            const cards = ids.map(id => document.querySelector(
                `.react-flow__node[data-id="${id}"] .tv-material`
            ).getBoundingClientRect());
            const panels = [...document.querySelectorAll('.tv-node-actions, .tv-node-generation')];
            return panels.length > 0 && panels.every(panel => {
                const p = panel.getBoundingClientRect();
                return cards.every(c => p.right <= c.left || p.left >= c.right ||
                    p.bottom <= c.top || p.top >= c.bottom);
            });
        }""",
        arg=[tile["id"] for tile in result_nodes(canvas).values()],
        timeout=3500,
    )


@pytest.mark.parametrize("width", [1280, 320])
def test_existing_result_counter_expands_selected_output(tv_site, web_engine, width):
    origin, auth, _, client = tv_site
    flow = imported_results(client, {})
    machine = client.post("/api/v1/machines", json={"name": "选图"}).raise_for_status().json()
    mid = machine["machine"]["id"]
    with (
        Client(base_url=origin, headers={"Authorization": "Bearer " + machine["apiKey"]}) as worker,
        web_engine.launch() as browser,
    ):
        report_inventory(worker, result_catalog())
        page = tv_page(browser, origin, auth, width, 850, mobile=width < 500)
        page.emulate_media(reduced_motion="reduce")
        path = TVS + "/" + page.url.rsplit("/", 1)[-1]
        cv = client.get(path).raise_for_status().json()
        source = node(
            "image",
            name="原图",
            x=36,
            y=340,
            assetId=asset(client, image_bytes("red")),
        )
        target = node(
            "image",
            name="候选",
            x=660,
            y=340,
            workflow=choice(
                flow,
                machineId=mid,
                values={field_id("arrange", "row"): 2, field_id("arrange", "column"): 2},
            ),
        )
        other = node("image", name="后续", x=1650, y=340)
        links = [edge(source, target), edge(target, other)]
        cv = save_canvas(client, cv, [source, target, other], links).raise_for_status().json()
        task = (
            start(
                client,
                cv,
                target,
                flow,
                schema_hash=task_body(client, flow, mid)["inputSchemaHash"],
            )
            .raise_for_status()
            .json()
        )
        artifacts = native_results(worker, task, grid_files(4, size=(160, 90)))
        page.reload()
        page.get_by_role("button", name="适合画布", exact=True).click()
        page.locator(f'.react-flow__node[data-id="{target["id"]}"]').click(
            position={"x": 14, "y": 14}
        )
        toolbar = page.get_by_role("region", name="节点操作")
        browse = toolbar.get_by_role("button", name="展开候选结果")
        browse.click()
        results = page.get_by_role("dialog", name="展开候选结果")
        expect(results.locator(".media-card-open")).to_have_count(4)
        results.get_by_role("button", name="关闭", exact=True).click()
        expect(page.locator(".react-flow__node")).to_have_count(3)
        toolbar.get_by_role("button", name="下一份成品", exact=True).click()
        expect(toolbar.get_by_text("2 / 4", exact=True)).to_be_visible()
        toolbar.get_by_role("button", name="上一份成品", exact=True).click()
        browse.click()
        results.locator(f'[data-media-id="{artifacts[1]["id"]}"]').click()
        preview = page.locator(".tv-preview")
        with page.expect_download() as saved:
            preview.get_by_role("link", name="下载原文件").click()
        assert saved.value.path().read_bytes() == grid_files(4, size=(160, 90))[1][-1]
        preview.get_by_role("button", name="设为主图").click()
        expect(results).not_to_be_visible()
        expect(page.locator(".react-flow__node")).to_have_count(3)
        expect(toolbar.get_by_text("2 / 4", exact=True)).to_be_visible()
        toolbar.get_by_role("button", name="展开本次结果", exact=True).click()
        expect(page.locator(".react-flow__node")).to_have_count(6)
        cv = client.get(path).raise_for_status().json()
        selected = result_nodes(cv)[artifacts[1]["id"]]
        assert (selected["id"], selected["x"], selected["y"]) == (
            target["id"],
            target["x"],
            target["y"],
        )
        assert links[1] in cv["graph"]["edges"]
        grid_assertions(cv, source, artifacts, 4)
        rendered_grid(page, cv, artifacts, 4, source=source)
        controls_clear_of_tiles(page, cv)
        page.reload()
        expect(page.locator(".react-flow__node")).to_have_count(6)
        expect(page.locator(".react-flow__edge")).to_have_count(5)
        restored = client.get(path).raise_for_status().json()
        assert result_nodes(restored) == result_nodes(cv)
        rendered_grid(page, restored, artifacts, 4, source=source)


def test_team_author_changes_display_for_imported_version(tv_site, web_engine):
    origin, auth, _, client = tv_site
    team = client.post("/api/v1/teams", json={"name": "工作流设置组"}).raise_for_status().json()
    scope = {"workspace_team": team["id"]}
    flow = imported_results(client, scope)
    with web_engine.launch() as browser:
        page = browser.new_page(
            viewport={"width": 320, "height": 850}, has_touch=True, locale="zh-CN"
        )
        assert page.request.post(
            origin + "/api/v1/auth/login", data=auth, headers={"Origin": origin}
        ).ok
        page.goto(origin + flow["sharePath"])
        page.get_by_role("button", name="更多操作", exact=True).click()
        page.get_by_role("menuitem", name="TV 结果展示", exact=True).click()
        dialog = page.get_by_role("dialog", name="TV 结果展示")
        dialog.get_by_role("combobox", name="展示方式").click()
        page.get_by_role("option", name="按输出顺序展开").click()
        dialog.get_by_role("combobox", name="输出节点").click()
        page.get_by_role("option", name="分镜图 · chosen").click()
        dialog.get_by_label("输出槽", exact=True).fill("images")
        with page.expect_response(
            lambda r: r.request.method == "PUT" and "/tv-result-layout" in r.url
        ) as result:
            dialog.get_by_role("button", name="保存", exact=True).click()
        assert result.value.status == 204, result.value.text()
        url = f"/api/v1/workflows/{flow['id']}/versions/{flow['versionId']}/tv-result-layout"
        saved = client.get(url, params=scope).raise_for_status().json()
        assert (
            saved["layout"]["outputNodeId"] == "chosen"
            and saved["layout"]["outputSlot"] == "images"
        )
        assert client.get(url).status_code == 404
