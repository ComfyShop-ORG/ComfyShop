"""从实际创作入口核对预设、变量、组合与原有画布操作。"""

import pytest
from official_test_support import submit
from playwright.sync_api import expect
from test_tv import published
from test_tv_browser import tv_page
from test_tv_browser import tv_site as tv_site


def button(container, name):
    return container.get_by_role("button", name=name, exact=True)


@pytest.mark.parametrize("width", [1360, 375])
def test_prompt_library_canvas_and_previews(tv_site, web_engine, width, tmp_path):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 844, mobile=width < 700)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        button(page.locator(".tv-document-header"), "提示词库").click()
        library = page.get_by_role("dialog", name="提示词库", exact=True)
        first = library.get_by_role("article", name="漫剧通用负面提示词", exact=True)
        expect(first).to_be_visible()
        assert first.locator(".prompt-card-preview > span").evaluate(
            "e => e.scrollHeight <= e.clientHeight + 1"
        )
        assert library.get_by_role("tablist").evaluate("e => e.scrollWidth <= e.clientWidth")
        if width > 700:
            first.hover()
        else:
            expect(button(library, "切换到侧栏")).to_have_count(0)
        page.screenshot(path=tmp_path / f"prompts-{width}.png", animations="disabled")
        assert library.evaluate(
            "e=> e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().width <= innerWidth"
        )
        assert library.get_by_role("tabpanel").evaluate("e=>e.scrollWidth <= e.clientWidth")
        button(first, "更多操作").click()
        page.get_by_role("menuitem", name="收藏", exact=True).click()
        expect(first.locator("strong svg")).to_have_count(1)
        library.get_by_role("tab", name="我的收藏").click()
        expect(library.get_by_role("article")).to_have_count(1)
        library.get_by_role("tab", name="官方提示词").click()
        button(first, "预览 漫剧通用负面提示词").click()
        preview = page.locator(".prompt-preview-dialog")
        expect(preview).to_be_visible()
        page.keyboard.press("ArrowRight")
        expect(preview.get_by_role("heading")).to_have_text("白模机位与构图参考")
        button(preview, "关闭").click()
        expect(preview).to_be_hidden()
        button(first, "更多操作").click()
        page.get_by_role("menuitem", name="加入组合", exact=True).click()
        search = library.get_by_role("searchbox")
        search.fill("文字准确")
        letter = library.get_by_role("article", name="画面文字准确呈现")
        button(letter, "更多操作").click()
        page.get_by_role("menuitem", name="加入组合", exact=True).click()
        button(library, "组合使用 (2)").click()
        expect(button(preview, "添加到画布")).to_be_disabled()
        preview.get_by_role("textbox", name="指定文字").fill("山间来信")
        page.screenshot(path=tmp_path / f"prompts-preview-{width}.png", animations="disabled")
        with page.expect_response(lambda r: r.url.endswith("/api/v1/prompts/use")) as used:
            button(preview, "添加到画布").click()
        assert used.value.status == 204
        expect(library).to_be_hidden()
        added = page.locator(".react-flow__node")
        expect(added).to_have_count(1)
        expect(added).to_contain_text("山间来信")
        expect(added).to_contain_text("角色五官漂移")
        button(page.locator(".tv-document-header"), "撤销").click()
        expect(added).to_have_count(0)
        button(page.locator(".tv-document-header"), "提示词库").click()
        library.get_by_role("tab", name="最近使用").click()
        expect(library.get_by_role("article")).to_have_count(2)
        assert not errors
        assert not client.get("/api/v1/tasks").raise_for_status().json()["items"]


def test_prompt_library_sidebar_keeps_canvas_and_selection(tv_site, web_engine, tmp_path):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1360, 844)
        tools = page.locator(".tv-document-header")
        dialog = page.get_by_role("dialog", name="提示词库", exact=True)
        sidebar = page.get_by_role("region", name="提示词库", exact=True)
        button(tools, "提示词库").click()
        dialog.get_by_role("searchbox").fill("白模")
        name = "白模机位与构图参考"
        button(dialog.get_by_role("article", name=name), "更多操作").click()
        page.get_by_role("menuitem", name="加入组合").click()
        button(dialog, "切换到侧栏").click()
        expect(dialog).to_be_hidden()
        expect(sidebar.get_by_role("searchbox")).to_have_value("白模")
        expect(button(sidebar, "组合使用 (1)")).to_be_visible()
        card = sidebar.get_by_role("article", name=name)
        with page.expect_response(lambda r: r.url.endswith("/api/v1/prompts/use")):
            button(card, "添加到画布").click()
        expect(page.locator(".react-flow__node")).to_have_count(1)
        expect(sidebar).to_be_visible()
        button(tools, "撤销").click()
        expect(page.locator(".react-flow__node")).to_have_count(0)
        button(sidebar, "切换到弹框").click()
        expect(dialog.get_by_role("searchbox")).to_have_value("白模")
        expect(button(dialog, "组合使用 (1)")).to_be_visible()
        button(dialog, "切换到侧栏").click()
        button(tools, "资源侧栏").click()
        expect(sidebar).to_be_hidden()
        expect(page.get_by_role("region", name="资源侧栏")).to_be_visible()
        button(tools, "提示词库").click()
        expect(sidebar.get_by_role("article").first).to_be_visible()
        expect(page.get_by_role("region", name="资源侧栏")).to_be_hidden()
        page.screenshot(path=tmp_path / "prompts-sidebar.png", animations="disabled")
        # 单列变为多列时，按可见卡片恢复位置。
        sidebar.get_by_role("tabpanel").evaluate("e => e.scrollTop = 2200")
        page.wait_for_function("""() => {
          const panel = document.querySelector('.prompt-library-sidebar [role=tabpanel]');
          return panel.scrollTop > 1000 && [...panel.querySelectorAll('article')].some(
            card => card.getBoundingClientRect().bottom > panel.getBoundingClientRect().top
          );
        }""")
        visible = sidebar.get_by_role("tabpanel").evaluate("""panel => [...panel.querySelectorAll('article')]
            .find(card => card.getBoundingClientRect().bottom > panel.getBoundingClientRect().top)
            .getAttribute('aria-label')""")
        button(sidebar, "切换到弹框").click()
        expect(dialog.get_by_role("article", name=visible, exact=True)).to_be_in_viewport()
        button(dialog, "切换到侧栏").click()
        expect(sidebar).to_be_visible()
        page.set_viewport_size({"width": 375, "height": 844})
        expect(dialog).to_be_visible()
        expect(button(dialog, "切换到侧栏")).to_have_count(0)
        page.keyboard.press("Escape")
        expect(dialog).to_be_hidden()
        assert not client.get("/api/v1/tasks").raise_for_status().json()["items"]


def test_prompt_library_density_survives_reload(tv_site, web_engine, tmp_path):
    origin, auth, _, _ = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1360, 844)
        page.add_init_script("localStorage.setItem('comfyshop.theme', 'light')")
        trigger = button(page.locator(".tv-document-header"), "提示词库")
        trigger.click()
        button(page, "切换到侧栏").click()
        button(page, "分类和视图").click()
        density = page.get_by_role("combobox", name="视图密度")
        density.click()
        page.get_by_role("option", name="宽松", exact=True).click()
        expect(density).to_have_text("宽松")
        page.reload()
        trigger.click()
        sidebar = page.get_by_role("region", name="提示词库", exact=True)
        expect(sidebar.get_by_role("article").first).to_be_visible()
        button(sidebar, "分类和视图").click()
        expect(density).to_have_text("宽松")
        density.click()
        expect(page.get_by_role("option", name="宽松", exact=True)).to_have_attribute(
            "aria-selected", "true"
        )
        page.screenshot(path=tmp_path / "prompts-reloaded.png", animations="disabled")
        page.keyboard.press("Escape")
        page.keyboard.press("Escape")
        button(sidebar, "切换到弹框").click()
        button(page, "分类和视图").click()
        expect(density).to_have_text("宽松")
        assert page.evaluate("localStorage.getItem('comfyshop.masonryDensity')") is None


@pytest.mark.parametrize("width", [1360, 375])
def test_prompt_cards_reflow_when_density_changes(tv_site, web_engine, width):
    origin, auth, _, _ = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 844, mobile=width < 700)
        button(page.locator(".tv-document-header"), "提示词库").click()
        library = page.get_by_role("dialog", name="提示词库", exact=True)
        if width > 700:
            button(library, "切换到侧栏").click()
            library = page.get_by_role("region", name="提示词库", exact=True)
        button(library, "分类和视图").click()
        page.get_by_role("combobox", name="分类", exact=True).click()
        page.get_by_role("option", name="人物", exact=True).click()
        expect(library.get_by_role("article", name="真实皮肤质感")).to_be_visible()
        for label, columns, gap in [("紧凑", 2, 6), ("最宽松（默认）", 1, 12)]:
            # 捕捉新列数首次显示的卡片，等待重排结束会漏掉切换时的覆盖。
            library.evaluate(
                """(library, count) => {
                window.promptCardGaps = null;
                function measure() {
                    const cards = [...library.querySelectorAll('article')].filter(
                        card => getComputedStyle(card).visibility === 'visible');
                    const rects = cards.map(card => card.getBoundingClientRect());
                    const columns = new Set(rects.map(rect => rect.left));
                    if (columns.size !== count || rects.length <= count) {
                        requestAnimationFrame(measure);
                        return;
                    }
                    window.promptCardGaps = [...columns].flatMap(left => {
                        const column = rects.filter(rect => rect.left === left)
                            .sort((a, b) => a.top - b.top);
                        return column.slice(1).map((rect, i) => rect.top - column[i].bottom);
                    });
                }
                requestAnimationFrame(measure);
            }""",
                columns,
            )
            page.get_by_role("combobox", name="视图密度").click()
            page.get_by_role("option", name=label, exact=True).click()
            gaps = page.wait_for_function("() => window.promptCardGaps").json_value()
            assert gaps and all(abs(actual - gap) <= 1 for actual in gaps), gaps
            card = library.get_by_role("article", name="真实皮肤质感")
            assert card.evaluate("""card => {
                const preview = card.querySelector('.prompt-card-preview');
                const style = getComputedStyle(preview);
                const title = preview.firstElementChild.getBoundingClientRect();
                const text = preview.lastElementChild.getBoundingClientRect();
                const box = card.getBoundingClientRect();
                return Math.abs(title.top - box.top - parseFloat(style.paddingTop)) <= 1
                    && Math.abs(text.top - title.bottom - parseFloat(style.rowGap)) <= 1
                    && Math.abs(box.bottom - text.bottom - parseFloat(style.paddingBottom)) <= 1;
            }""")


def test_drag_prompt_to_canvas_keeps_drop_position(tv_site, web_engine, tmp_path):
    origin, auth, _, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1360, 844)
        uses = []
        page.on(
            "request", lambda r: uses.append(r) if r.url.endswith("/api/v1/prompts/use") else None
        )
        tools = page.locator(".tv-document-header")
        scene = page.locator(".tv-scene")
        sidebar = page.get_by_role("region", name="提示词库", exact=True)
        button(tools, "提示词库").click()
        button(page, "切换到侧栏").click()
        first = sidebar.get_by_role("article", name="漫剧通用负面提示词")
        first.drag_to(scene, target_position={"x": 945, "y": 465})
        nodes = page.locator(".react-flow__node")
        expect(nodes).to_have_count(1)
        expect(nodes).to_contain_text("角色五官漂移")
        expect(sidebar).to_be_visible()
        expect(page.locator(".prompt-preview-dialog")).to_be_hidden()
        box = nodes.bounding_box()
        assert abs(box["x"] + box["width"] / 2 - 945) <= 2
        assert abs(box["y"] + box["height"] / 2 - 465) <= 2
        page.screenshot(path=tmp_path / "prompts-dropped.png", animations="disabled")
        sidebar.get_by_role("searchbox").fill("文字准确")
        variable = sidebar.get_by_role("article", name="画面文字准确呈现")
        variable.drag_to(scene, target_position={"x": 630, "y": 280})
        preview = page.locator(".prompt-preview-dialog")
        expect(button(preview, "添加到画布")).to_be_disabled()
        button(preview, "关闭").click()
        expect(nodes).to_have_count(1)
        assert len(uses) == 1
        variable.drag_to(scene, target_position={"x": 615, "y": 310})
        preview.get_by_role("textbox", name="指定文字").fill("山间来信")
        button(preview, "添加到画布").click()
        expect(nodes).to_have_count(2)
        placed = nodes.filter(has_text="山间来信")
        expect(placed).to_be_visible()
        box = placed.bounding_box()
        assert abs(box["x"] + box["width"] / 2 - 615) <= 2
        assert abs(box["y"] + box["height"] / 2 - 310) <= 2
        assert len(uses) == 2
        button(tools, "撤销").click()
        expect(nodes).to_have_count(1)
        expect(placed).to_have_count(0)
        assert not client.get("/api/v1/tasks").raise_for_status().json()["items"]


def test_prompt_sidebar_edits_the_active_field(tv_site, web_engine, tmp_path):
    origin, auth, workflow, _ = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1360, 844)
        page.goto(f"{origin}/workflows/{workflow['id']}")
        form = page.locator("form.run-fields")
        field = form.get_by_role("textbox", name="提示词", exact=True)
        editor = form.locator(".prompt-editor").filter(
            has=page.get_by_role("textbox", name="提示词", exact=True)
        )
        button(editor, "提示词库").click()
        button(page, "切换到侧栏").click()
        sidebar = page.get_by_role("region", name="提示词库", exact=True)
        first = sidebar.get_by_role("article", name="漫剧通用负面提示词")
        text = first.locator(".prompt-card-preview > span").inner_text()
        field.fill("甲乙")
        field.evaluate("e => e.setSelectionRange(1,1)")
        button(first, "插入").click()
        expect(field).to_have_value("甲" + text + "乙")
        expect(field).to_be_focused()
        expect(sidebar).to_be_visible()
        page.screenshot(path=tmp_path / "prompts-workflow-sidebar.png", animations="disabled")
        button(first, "预览 漫剧通用负面提示词").click()
        button(page.locator(".prompt-preview-dialog"), "替换全文").click()
        expect(field).to_have_value(text)
        expect(page.locator(".prompt-preview-dialog")).to_be_hidden()
        expect(field).to_be_focused()
        expect(sidebar).to_be_visible()
        page.keyboard.press("Escape")
        expect(sidebar).to_be_hidden()
        expect(field).to_be_visible()
        button(editor, "展开编辑").click()
        expanded = page.locator(".prompt-dialog")
        button(expanded, "提示词库").click()
        expect(sidebar.get_by_role("article").first).to_be_visible()
        expect(expanded.get_by_role("textbox", name="提示词", exact=True)).to_be_editable()
        page.screenshot(path=tmp_path / "prompts-editor-sidebar.png", animations="disabled")
        button(sidebar, "切换到弹框").click()
        expect(page.get_by_role("dialog", name="提示词库", exact=True)).to_be_visible()


def test_prompt_library_workflow_draft_and_management(tv_site, web_engine):
    origin, auth, workflow, client = tv_site
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1280, 860)
        page.goto(f"{origin}/workflows/{workflow['id']}")
        form = page.locator("form.run-fields")
        prompt = form.get_by_role("textbox", name="提示词", exact=True)
        prompt.fill("{{地点}}的{{地点}}")
        editor = form.locator(".prompt-editor").filter(
            has=page.get_by_role("textbox", name="提示词", exact=True)
        )
        button(editor, "保存到提示词库").click()
        save = page.get_by_role("dialog", name="保存到提示词库", exact=True)
        save.get_by_role("textbox", name="提示词名称").fill("双重地名")
        save.get_by_role("textbox", name="分类").fill("地理")
        button(save, "保存").click()
        expect(save).to_be_hidden()
        prompt.fill("从这里出发")
        prompt.evaluate("e=>e.setSelectionRange(1,3)")
        button(editor, "提示词库").click()
        library = page.get_by_role("dialog", name="提示词库", exact=True)
        library.get_by_role("tab", name="我的提示词").click()
        card = library.get_by_role("article", name="双重地名")
        button(card, "插入").click()
        preview = page.locator(".prompt-preview-dialog")
        expect(preview.get_by_role("textbox")).to_have_count(1)
        preview.get_by_role("textbox", name="地点").fill("西湖")
        button(preview, "插入").click()
        expect(library).to_be_hidden()
        expect(prompt).to_have_value("从西湖的西湖出发")
        expect(prompt).to_be_focused()
        button(editor, "提示词库").click()
        library.get_by_role("tab", name="我的提示词").click()
        button(card, "更多操作").click()
        page.get_by_role("menuitem", name="编辑提示词", exact=True).click()
        edit = page.get_by_role("dialog", name="编辑提示词", exact=True)
        edit.get_by_role("textbox", name="提示词内容").fill("远山")
        button(edit, "保存").click()
        expect(edit).to_be_hidden()
        expect(card).to_contain_text("远山")
        button(card, "预览 双重地名").click()
        button(preview, "追加到末尾").click()
        expect(prompt).to_have_value("从西湖的西湖出发\n远山")
        button(editor, "提示词库").click()
        library.get_by_role("tab", name="最近使用").click()
        button(card, "预览 双重地名").click()
        button(preview, "替换全文").click()
        expect(prompt).to_have_value("远山")
        button(editor, "提示词库").click()
        library.get_by_role("tab", name="我的提示词").click()
        button(card, "更多操作").click()
        page.get_by_role("menuitem", name="删除提示词", exact=True).click()
        confirm = page.get_by_role("alertdialog")
        button(confirm, "确认删除").click()
        expect(card).to_have_count(0)
        expect(library.get_by_text("还没有保存提示词")).to_be_visible()
        assert not client.get("/api/v1/tasks").raise_for_status().json()["items"]


def test_prompt_library_from_submitted_parameters(tv_site, web_engine):
    origin, auth, _, client = tv_site
    workflow = published(
        client,
        "prompt-history",
        [{"name": "prompt", "kind": "string", "label": "提示词", "default": ""}],
        operation="image",
    )
    prompt = "清晨的山谷，云层低垂，光线从树叶间透过。"
    task = submit(client, workflow, {"prompt": prompt})
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 375, 812, mobile=True)
        page.goto(f"{origin}/workspace/tasks?task={task['id']}")
        task_dialog = page.get_by_role("dialog", name="任务详情", exact=True)
        task_dialog.get_by_role("tab", name="提交参数").click()
        row = task_dialog.locator(".recorded-input").filter(has_text=prompt)
        button(row, "保存到提示词库").click()
        dialog = page.get_by_role("dialog", name="保存到提示词库", exact=True)
        expect(dialog.get_by_role("textbox", name="提示词内容")).to_have_value(prompt)
        dialog.get_by_role("textbox", name="提示词名称").fill("清晨山谷")
        button(dialog, "保存").click()
        expect(dialog).to_be_hidden()
        expect(task_dialog).to_be_visible()
        saved = client.get("/api/v1/prompts").raise_for_status().json()["items"]
        assert [(entry["name"], entry["content"]) for entry in saved] == [("清晨山谷", prompt)]
        assert len(client.get("/api/v1/tasks").raise_for_status().json()["items"]) == 1
