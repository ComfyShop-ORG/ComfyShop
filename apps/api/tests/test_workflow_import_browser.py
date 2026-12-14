import json
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from helpers import publish_image_workflow, report_inventory, serve_test_app
from official_test_support import OWNER, register, workflow_body
from playwright.sync_api import expect, sync_playwright
from test_team_spaces import open_space_picker


@pytest.mark.parametrize(
    ("width", "height", "team", "version"),
    [(1440, 900, False, 0.4), (390, 844, True, 1), (320, 720, False, 0.4)],
    ids=["personal-desktop", "team-mobile", "personal-narrow"],
)
def test_native_workflow_files_round_trip_without_work_machine(
    settings, web_engine, width, height, team, version
):
    settings.static_dir = Path(__file__).resolve().parents[2] / "web" / "dist"
    seed = 2**64 - 1
    scene_prompt = (
        "Keep the supplied reference as the sole character.\n\nKeep the original framing."
    )
    prompt = {
        "5:1": {
            "class_type": "NewCustomNode",
            "inputs": {
                "weights": "custom/未安装.safetensors",
                "seed": seed,
                "options": {"a": [8, 9]},
                "prompt": scene_prompt,
            },
            "_meta": {"title": "自定义节点", "cnr_id": "custom-package"},
        },
        "9": {"class_type": "SaveImage", "inputs": {"images": ["5:1", 0]}},
    }
    legacy_link = [1, "5:1", 0, 9, 0, "IMAGE"]
    current_link = dict(
        zip(
            ("id", "origin_id", "origin_slot", "target_id", "target_slot", "type"),
            legacy_link,
            strict=True,
        )
    )
    editor_graph = {
        "version": version,
        "nodes": [
            {
                "id": "5:1",
                "type": "NewCustomNode",
                "pos": [10, 20],
                "size": [200, 100],
                "order": 0,
                "mode": 0,
                "flags": {},
                "properties": {"cnr_id": "custom-package"},
                "outputs": [{"name": "IMAGE", "type": "IMAGE", "links": [1]}],
                "widgets_values": ["custom/未安装.safetensors", seed],
            },
            {
                "id": 9,
                "type": "SaveImage",
                "pos": [300, 20],
                "size": [200, 100],
                "order": 1,
                "mode": 0,
                "flags": {},
                "properties": {},
                "inputs": [{"name": "images", "type": "IMAGE", "link": 1}],
            },
        ],
        "links": [legacy_link if version == 0.4 else current_link],
        "extra": {"ds": {"scale": 1, "offset": [0, 0]}, "custom": {"original": True}},
        **(
            {"last_node_id": 9, "last_link_id": 1}
            if version == 0.4
            else {"state": {"lastGroupId": 0, "lastNodeId": 9, "lastLinkId": 1, "lastRerouteId": 0}}
        ),
    }
    first_graph, second_graph = (prompt, editor_graph) if team else (editor_graph, prompt)
    first_format, second_format = ("api", "ui") if team else ("ui", "api")

    def file(name, graph):
        return {"name": name, "mimeType": "application/json", "buffer": json.dumps(graph).encode()}

    with (
        serve_test_app(settings) as (address, http),
        web_engine.launch() as browser,
    ):
        credentials = register(http, "native-workflow-author")
        team_info = (
            http.post("/api/v1/teams", json={"name": "工作流团队"}).raise_for_status().json()
            if team
            else None
        )
        page = browser.new_page(
            base_url=address,
            viewport={"width": width, "height": height},
            has_touch=width <= 700,
            locale="zh-CN",
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok
        page.goto("/workspace/workflows")
        if team_info:
            open_space_picker(page).get_by_role(
                "button", name=team_info["name"], exact=True
            ).click()
        page.get_by_role("button", name="导入工作流", exact=True).click()
        importing = page.get_by_role("dialog", name="导入工作流", exact=True)
        assert importing.evaluate("(dialog) => dialog.scrollWidth <= dialog.clientWidth")
        importing.locator('input[type="file"]').set_input_files(
            file("原生工作流.json", first_graph)
        )
        with page.expect_response(
            lambda response: (
                response.request.method == "POST" and response.url.endswith("/workflows")
            )
        ) as created:
            importing.get_by_role("button", name="导入工作流", exact=True).click()
        assert created.value.status == 201, created.value.text()
        workflow = created.value.json()
        assert workflow["format"] == first_format and "NewCustomNode" in workflow["requirements"]
        assert workflow["category"] == "image"
        detail = page.get_by_role("dialog", name="原生工作流", exact=True)

        def download(selected, expected):
            with page.expect_download() as downloaded:
                selected.get_by_role("button", name="下载 JSON", exact=True).click()
            assert downloaded.value.suggested_filename == "原生工作流.json"
            assert json.loads(downloaded.value.path().read_bytes()) == expected

        def inspect_graph(version_id, graph_format, version_number):
            actions = detail.locator(".workflow-version-actions")
            assert actions.evaluate("""group => [...group.querySelectorAll('button, a')].every(control => {
                const box = control.getBoundingClientRect();
                return getComputedStyle(control).visibility === 'hidden' || (box.left >= 0 && box.right <= innerWidth);
            })""")
            with page.expect_popup() as opened:
                detail.get_by_role("link", name="在新标签页查看节点图", exact=True).click()
            view = opened.value
            expect(view.get_by_role("heading", name="原生工作流", exact=True)).to_be_visible()
            expect(view.get_by_text(f"v{version_number}", exact=True)).to_be_visible()
            if width > 900:
                expect(view.get_by_text("2 个节点 · 1 条连线", exact=True)).to_be_visible()
            url = urlparse(view.url)
            assert url.path == f"/workflows/{workflow['id']}/graph"
            scope = {"workspace_team": [team_info["id"]]} if team_info else {}
            assert parse_qs(url.query) == {"version": [version_id], **scope}
            radius, glass = ("16px", "100") if version_number == 2 else ("0px", "0")
            view.evaluate(
                """([radius, glass]) => {
                localStorage.setItem('comfyshop.radius', radius);
                localStorage.setItem('comfyshop.glass', glass);
            }""",
                [radius, glass],
            )
            view.reload()
            expect(view.locator(".app-header")).to_be_hidden()
            expect(view.locator(".workflow-graph-node").first).to_have_css("border-radius", radius)
            expect(view.locator(".react-flow__edge-path")).to_have_count(1)
            scene = view.get_by_role("region", name="节点图", exact=True)
            expect(scene.get_by_role("link", name="React Flow attribution")).to_have_count(0)
            assert scene.evaluate("""element => {
                const box = element.getBoundingClientRect();
                return box.x === 0 && box.y === 0 && Math.abs(box.height - innerHeight) < 2;
            }""")

            view.get_by_role("button", name="小地图", exact=True).click()
            expect(view.get_by_role("img", name="小地图")).to_be_visible()
            expect(view.locator(".canvas-minimap-surface")).to_have_css("border-radius", radius)
            view.get_by_role("button", name="小地图", exact=True).click()
            view.get_by_role("button", name="适合画布", exact=True).click()
            view.wait_for_function("""() => Array.from(document.querySelectorAll('.workflow-graph-node')).every(node => {
                const box = node.getBoundingClientRect();
                return box.left >= -1 && box.right <= innerWidth + 1 && box.top >= -1 && box.bottom <= innerHeight + 1;
            })""")

            locate = view.get_by_role("button", name="定位参数", exact=True)
            locate.click()
            locator = view.locator(".workflow-graph-locator")
            expect(locator).to_have_css("border-radius", radius)
            blur = locator.evaluate("element => getComputedStyle(element).backdropFilter")
            assert (blur == "none") == (glass == "0")
            label = "seed" if graph_format == "api" else "参数 2"
            search = view.get_by_role("searchbox", name="搜索参数、节点或编号")
            search.fill(label)
            match = locator.get_by_role("button", name=label)
            expect(match.get_by_text("#5:1", exact=True)).to_be_visible()
            assert match.evaluate("""button => {
                const {top, bottom} = button.getBoundingClientRect();
                return [...button.querySelector('.workflow-graph-match-labels').children].every(line => {
                    const bounds = line.getBoundingClientRect();
                    return bounds.top >= top && bounds.bottom <= bottom && bounds.height >= parseFloat(getComputedStyle(line).lineHeight);
                });
            }""")
            match.click()
            panel = view.get_by_role("complementary", name="节点参数")
            expect(panel.get_by_text(str(seed), exact=True)).to_be_visible()
            expect(panel).to_have_css("border-radius", radius)
            selector = ".tv-docked-node-panel" if width <= 700 else ".tv-floating-node-panel"
            expect(
                view.locator(selector).get_by_role("complementary", name="节点参数")
            ).to_be_visible()
            expect(locator).to_have_count(0)
            expect(panel).to_be_focused()
            view.keyboard.press("Tab")
            expect(panel.get_by_role("button", name="关闭")).to_be_focused()
            view.keyboard.press("Escape")
            expect(panel).to_have_count(0)
            expect(locate).to_be_focused()
            locate.click()
            search.fill("#9")
            locator.get_by_role("button", name="SaveImage #9", exact=True).click()
            expect(panel.get_by_text("该节点没有可显示的参数")).to_be_visible()
            expect(panel).to_be_focused()
            view.keyboard.press("Escape")
            expect(locate).to_be_focused()
            node = view.get_by_role("button", name="SaveImage · #9", exact=True)
            node.focus()
            view.keyboard.press("Enter")
            expect(panel).to_be_focused()
            view.keyboard.press("Escape")
            expect(node).to_be_focused()
            if graph_format == "api":
                locate.click()
                search.fill("prompt")
                locator.get_by_role("button", name="prompt").click()
                row = panel.locator("[data-expanded='true'][data-focused='true']")
                expect(row.locator("dd")).to_have_text(scene_prompt)
                assert row.evaluate("""element => {
                    const label = element.querySelector('dt').getBoundingClientRect();
                    const value = element.querySelector('dd').getBoundingClientRect();
                    return value.top > label.bottom && value.width >= element.clientWidth - 1;
                }""")
            view.close()
            expect(detail).to_be_visible()

        download(detail, first_graph)
        inspect_graph(workflow["versionId"], first_format, 1)
        detail.get_by_role("button", name="更多操作", exact=True).click()
        page.get_by_role("menuitem", name="编辑工作流", exact=True).click()
        editor = page.get_by_role("dialog", name="编辑工作流", exact=True)
        editor.locator('input[type="file"][accept=".json,application/json"]').set_input_files(
            file("原生新版本.json", second_graph)
        )
        with page.expect_response(
            lambda response: (
                response.request.method == "PATCH"
                and response.url.endswith(f"/workflows/{workflow['id']}")
            )
        ) as updated:
            editor.get_by_role("button", name="保存", exact=True).click()
        assert updated.value.ok, updated.value.text()
        next_version = updated.value.json()
        assert next_version["format"] == second_format and next_version["version"] == 2
        expect(editor).to_have_count(0)
        expect(detail.get_by_role("combobox", name="工作流版本")).to_have_text("v2 草稿")
        download(detail, second_graph)
        inspect_graph(next_version["versionId"], second_format, 2)

        api = f"/api/v1/workflows/{workflow['id']}/graph/file"
        scope = {"workspace_team": team_info["id"]} if team_info else {}
        assert (
            http.get(api, params={**scope, "version_id": workflow["versionId"]}).json()
            == first_graph
        )

        machine = (
            http.post("/api/v1/machines", params=scope, json={"name": "预检工作机"})
            .raise_for_status()
            .json()
        )
        with httpx.Client(
            base_url=address, headers={"Authorization": "Bearer " + machine["apiKey"]}
        ) as worker:
            report_inventory(
                worker,
                {
                    "nodes": {
                        "NewCustomNode": {
                            "inputs": {
                                "weights": {"kind": "choice", "choices": ["available.safetensors"]},
                            }
                        },
                    }
                },
            )
        page.reload()
        if second_format == "ui":
            detail.get_by_role("combobox", name="工作流版本").click()
            page.get_by_role("option", name="v1 草稿", exact=True).click()
        with page.expect_response(
            lambda response: response.request.method == "POST" and "/api/v1/tasks" in response.url
        ) as queued:
            detail.get_by_role("button", name="生成", exact=True).click()
        assert queued.value.status == 201, queued.value.text()
        assert queued.value.json()["status"] == "queued"
        assert "custom/未安装.safetensors" in queued.value.json()["inputValues"].values()


def test_workflow_graph_reads_branches_and_fits_long_chains(settings, web_engine, authenticated):
    settings.static_dir = Path(__file__).resolve().parents[2] / "web" / "dist"
    with serve_test_app(settings) as (address, http), web_engine.launch() as browser:
        credentials = register(http, "graph-reader")
        publish_image_workflow(authenticated)
        chain = {"1": {"class_type": "LoadImage", "inputs": {"image": "source.png"}}}
        for index in range(2, 81):
            chain[str(index)] = {
                "class_type": "ImageScaleBy",
                "inputs": {"image": [str(index - 1), 0], "scale_by": 1.0},
            }
        http.post("/api/v1/workflows", json={"name": "长图", "graph": chain}).raise_for_status()
        page = browser.new_page(
            base_url=address, viewport={"width": 390, "height": 844}, has_touch=True, locale="zh-CN"
        )
        assert page.request.post(
            "/api/v1/auth/login", data=credentials, headers={"Origin": address}
        ).ok

        for path, title, count in [("/", "场景扩展", 15), ("/workspace/workflows", "长图", 80)]:
            page.goto(path)
            page.get_by_role("button", name=title, exact=True).click()
            with page.expect_popup() as opened:
                page.get_by_role("link", name="在新标签页查看节点图").click()
            view = opened.value
            cards = view.locator(".workflow-graph-node")
            expect(cards).to_have_count(count)
            view.wait_for_function("""() => {
                const card = document.querySelector('.workflow-graph-node');
                const box = card.getBoundingClientRect();
                return box.left >= 0 && box.right <= innerWidth && box.width >= 0.85 * card.offsetWidth;
            }""")
            view.get_by_role("button", name="适合画布").click()
            view.wait_for_function("""() => [...document.querySelectorAll('.workflow-graph-node')].every(card => {
                const box = card.getBoundingClientRect();
                return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
            })""")
            if title == "场景扩展":
                wires = view.locator(".react-flow__edge-path")
                expect(wires).to_have_count(19)
                assert wires.evaluate_all("""paths => {
                    const boxes = [...document.querySelectorAll('.workflow-graph-node')].map(node => node.getBoundingClientRect());
                    return paths.every(path => {
                        const transform = path.getScreenCTM();
                        for (let step = 0; step <= path.getTotalLength(); step += 4) {
                            const point = path.getPointAtLength(step).matrixTransform(transform);
                            if (boxes.some(box => point.x > box.left + 0.5 && point.x < box.right - 0.5 &&
                                point.y > box.top + 0.5 && point.y < box.bottom - 0.5)) return false;
                        }
                        return true;
                    });
                }""")
                view.get_by_role("button", name="定位参数").click()
                view.get_by_role("searchbox").fill("seed")
                view.get_by_role("button", name="seed 采样 #sample").click()
                view.get_by_role("button", name="小地图").click()
                for viewport in [{"width": 667, "height": 320}, {"width": 320, "height": 375}]:
                    view.set_viewport_size(viewport)
                    expect(view.get_by_role("img", name="小地图")).to_be_visible()
                    expect(view.get_by_role("complementary", name="节点参数")).to_be_visible()
                    view.get_by_role("button", name="适合画布").click()
                    view.wait_for_function("""() => {
                        const top = document.querySelector('.tv-editor-top').getBoundingClientRect().bottom;
                        const bottom = document.querySelector('.tv-editor-bottom').getBoundingClientRect().top;
                        return bottom > top && [...document.querySelectorAll('.workflow-graph-node')].every(card => {
                            const box = card.getBoundingClientRect();
                            return box.top >= top && box.bottom <= bottom;
                        });
                    }""")
            view.close()


@pytest.mark.parametrize(("width", "height"), [(1440, 900), (390, 844)], ids=["desktop", "mobile"])
def test_personal_category_filter_and_authorized_import_methods(settings, graph, width, height):
    settings.official_owner = OWNER
    settings.static_dir = Path(__file__).resolve().parents[2] / "web" / "dist"
    with (
        serve_test_app(settings) as (address, http),
        sync_playwright() as playwright,
        playwright.chromium.launch() as browser,
    ):
        manager = register(http, OWNER)
        author = register(http, "workflow-author")
        for category, name in [("image", "图像样例"), ("audio", "音频样例"), ("3d", "模型样例")]:
            http.post(
                "/api/v1/workflows", json={"name": name, "category": category, "graph": graph}
            ).raise_for_status()

        def sign_in(credentials):
            page = browser.new_page(
                base_url=address, viewport={"width": width, "height": height}, locale="zh-CN"
            )
            assert page.request.post(
                "/api/v1/auth/login", data=credentials, headers={"Origin": address}
            ).ok
            page.goto("/workspace/workflows")
            return page

        def open_panel(page):
            page.get_by_role("button", name="导入工作流", exact=True).click()
            return page.get_by_role("dialog", name="导入工作流")

        page = sign_in(author)
        category = page.get_by_role("combobox", name="工作流分类")
        expect(category).to_have_text("全部分类")
        category.click()
        page.get_by_role("option", name="图像", exact=True).click()
        expect(page.get_by_role("button", name="图像样例", exact=True)).to_be_visible()
        expect(page.get_by_role("button", name="音频样例", exact=True)).to_have_count(0)
        expect(page.get_by_role("button", name="模型样例", exact=True)).to_have_count(0)
        page.reload()
        expect(category).to_have_text("图像")
        panel = open_panel(page)
        expect(panel.get_by_role("radiogroup")).to_have_count(0)
        import_category = panel.get_by_role("combobox", name="导入分类")
        expect(import_category).to_have_text("图像")
        import_category.click()
        page.get_by_role("option", name="音频", exact=True).click()
        panel.locator('input[type="file"]').set_input_files(
            {
                "name": "保存音频.json",
                "mimeType": "application/json",
                "buffer": json.dumps({"1": {"class_type": "SaveAudio", "inputs": {}}}).encode(),
            }
        )
        with page.expect_response(
            lambda r: r.request.method == "POST" and r.url == address + "/api/v1/workflows"
        ) as created:
            panel.get_by_role("button", name="导入工作流", exact=True).click()
        assert created.value.ok and created.value.json()["category"] == "audio"
        page.wait_for_url("**/workflows/*")
        page.go_back()
        expect(category).to_have_text("图像")
        expect(page.get_by_role("button", name="保存音频", exact=True)).to_have_count(0)

        admin = sign_in(manager)
        manager_panel = open_panel(admin)
        manager_panel.get_by_role("radio", name="官方服务清单 JSON").click()
        manager_panel.get_by_role("button", name="管理导入权限").click()
        box = manager_panel.bounding_box()
        overlay = admin.locator(".ui-overlay").bounding_box()
        assert box and overlay and box["width"] == min(680, overlay["width"] - 32)
        assert manager_panel.evaluate("(dialog) => dialog.scrollWidth <= dialog.clientWidth")
        manager_panel.get_by_label("账号", exact=True).fill(author["username"])
        manager_panel.get_by_role("button", name="授权", exact=True).click()
        granted = manager_panel.get_by_role("listitem").filter(has_text=author["username"])
        expect(granted).to_be_visible()
        panel = open_panel(page)
        panel.get_by_role("radio", name="官方服务清单 JSON").click()
        expect(panel.get_by_role("button", name="管理导入权限")).to_have_count(0)
        expect(panel.get_by_role("radio", name="链接或 ID")).to_have_count(0)
        manifest = workflow_body(
            "browser-model", [{"name": "prompt", "kind": "string", "default": ""}]
        )["graph"]
        panel.locator('input[type="file"]').set_input_files(
            {
                "name": "model.json",
                "mimeType": "application/json",
                "buffer": json.dumps(manifest).encode(),
            }
        )
        with page.expect_response(
            lambda r: r.request.method == "POST" and r.url == address + "/api/v1/workflows"
        ) as imported:
            panel.get_by_role("button", name="导入工作流", exact=True).click()
        assert (
            imported.value.ok
            and imported.value.json()["authorProfile"]["username"] == author["username"]
        )
        granted.get_by_role("button", name="撤销授权").click()
        expect(granted).to_have_count(0)
        page.wait_for_url("**/workflows/*")
        page.go_back()
        panel = open_panel(page)
        expect(panel.get_by_role("radio", name="官方服务清单 JSON")).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
