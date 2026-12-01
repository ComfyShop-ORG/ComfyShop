import json
from pathlib import Path

import httpx
import pytest
from helpers import report_inventory, serve_test_app
from official_test_support import OWNER, register, workflow_body
from playwright.sync_api import expect, sync_playwright
from test_team_spaces import open_space_picker


@pytest.mark.parametrize(
    ("width", "height", "team", "version"),
    [(1440, 900, False, 0.4), (390, 844, True, 1)],
    ids=["personal-desktop", "team-mobile"],
)
def test_native_workflow_files_round_trip_without_work_machine(
    settings, web_engine, width, height, team, version
):
    settings.static_dir = Path(__file__).resolve().parents[2] / "web" / "dist"
    seed = 2**64 - 1
    prompt = {
        "5:1": {
            "class_type": "NewCustomNode",
            "inputs": {
                "weights": "custom/未安装.safetensors",
                "seed": seed,
                "options": {"a": [8, 9]},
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
            base_url=address, viewport={"width": width, "height": height}, has_touch=team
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

        download(detail, first_graph)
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
            page = browser.new_page(base_url=address, viewport={"width": width, "height": height})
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
        assert imported.value.ok and imported.value.json()["author"] == author["username"]
        granted.get_by_role("button", name="撤销授权").click()
        expect(granted).to_have_count(0)
        page.wait_for_url("**/workflows/*")
        page.go_back()
        panel = open_panel(page)
        expect(panel.get_by_role("radio", name="官方服务清单 JSON")).to_have_count(0)
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
