"""隔离画布的批次受理、回执丢失与连续恢复。模型可替换，任务和成品走实际 API。"""

import json
import time

import pytest
from official_test_support import AUTH, complete_official_outputs, image_bytes
from playwright.sync_api import expect
from test_prompt_library_browser import button
from test_tv import choice, edge, node, save_canvas
from test_tv_assistant import answer, functions
from test_tv_assistant import inference as inference
from test_tv_assistant_browser import (
    ENGINES,
    assistant_workflow,
    choose_engine,
    last_metrics,
    model_tool,
    open_editor,
    open_panel,
    send_text,
)
from test_tv_assistant_browser import (
    assistant_dist as assistant_dist,
)
from test_tv_assistant_browser import (
    studio as studio,
)
from test_worker import claim_body

from comfyshop_official_worker.atlas_cloud import ADAPTER

SUBJECTS = ["诗人·李白", "客舍内室", "窗外月轮", "故乡旧院"]
DESCRIPTIONS = [
    "无人书斋的案几上搁着折叠的素色长袍、砚台和毛笔，静物，无人物，无文字。",
    "空无一人的木制客舍，木床前洒着一片清冷银白的月光。",
    "深蓝夜空中一轮满月，薄云与竹叶的剪影，空镜。",
    "无人庭院里的青砖、老树和空石凳，月下清影。",
]


def subjects(studio, engine):
    client, *_ = studio
    flow = assistant_workflow(client)
    script = node("text", name="静夜思 · 分镜脚本", text="秋夜的墨砚、客舍、月色和故乡空院。")
    items = [node("text", name=name, text=name, y=i * 240) for i, name in enumerate(SUBJECTS)]
    prompts = [
        node("text", name=name + " · 画面描述", text=DESCRIPTIONS[i], x=550, y=i * 240)
        for i, name in enumerate(SUBJECTS)
    ]
    edges = [edge(script, n) for n in items] + [
        edge(item, prompt) for item, prompt in zip(items, prompts, strict=True)
    ]
    # 故障注入和计数依赖页面路由，不能让 Service Worker 代发这些请求。
    page = open_editor(studio, 1440, [script, *items, *prompts], edges, service_workers="block")
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    return page, panel, flow, prompts


def batch_steps(indices):
    return [
        model_tool("find_workflows", search="Qwen", kind="image"),
        model_tool("inspect_workflow", option=1),
        model_tool(
            "bind_workflow",
            option=1,
            targets=[
                {
                    "source": i + 6,
                    "kind": "image",
                    "name": SUBJECTS[i] + "图",
                    "values": {"ratio": "3:2"},
                }
                for i in indices
            ],
        ),
        model_tool("generate", targets=[10 + i for i in indices]),
    ]


def bound_targets(doc, prompts, flow):
    graph = doc["graph"]
    targets = []
    for prompt in prompts:
        (link,) = [e for e in graph["edges"] if e["source"] == prompt["id"]]
        target = next(n for n in graph["nodes"] if n["id"] == link["target"])
        assert target["kind"] == "image"
        settings = target["workflow"]
        assert settings["versionId"] == flow["versionId"]
        # 既有连线可由 TV 的表单规则自动选中。空值表示显式解绑，不能按自动选中处理。
        assert [e for e in graph["edges"] if e["target"] == target["id"]] == [link]
        if "prompt" in settings["bindings"]:
            assert settings["bindings"]["prompt"] == link["id"]
        assert settings["values"]["ratio"] == "3:2"
        targets.append(target["id"])
    assert len(set(targets)) == len(prompts)
    return targets


def persisted_batch(page):
    return page.evaluate("""async () => {
      const read = r => new Promise((ok,fail) => { r.onsuccess=()=>ok(r.result); r.onerror=()=>fail(r.error) });
      const db = await read(indexedDB.open('comfyshop-tv-conversations'));
      try {
        const chats = await read(db.transaction('chats').objectStore('chats').getAll());
        const {generations,checkpoint} = chats[0];
        const batch = generations.filter(r=>checkpoint?.keys.includes(r.key));
        return batch.map(r=>({state:r.status, key:r.key, node:r.node, receipt:r.task,
            hasInput:r.approval.input.length === 64, hasCost:!!r.approval.cost}));
      } finally {db.close()}
    }""")


def finish(client, task, i):
    complete_official_outputs(
        client,
        task,
        [(f"scene-{i}.png", image_bytes(["gray", "blue", "gold", "green"][i], (96, 64)))],
    )


def exercise_partial(studio, engine, replies=None, *, conflict=None):
    client, path, *_ = studio
    page, panel, flow, prompts = subjects(studio, engine)
    writes, posts, held, queries = [], [], [], []
    start_time = time.monotonic()
    timeout = 120000 if replies is None else 12000

    def track(req):
        if req.method == "PUT" and req.url.endswith(path):
            writes.append(req.post_data_json["revision"])
        if "/runs/" in req.url:
            queries.append(req.url.split("/")[-1])

    page.on("request", track)
    tokens, preflight = [], []

    def model(route):
        body = route.request.post_data_json
        if not body["rounds"]:
            interrupted = json.loads(body["scene"]).get("interrupted")
            if interrupted:
                preflight.append(interrupted["tasks"])
        response = route.fetch(timeout=110000)
        if response.ok:
            data = response.json()
            tokens.append((data.get("inputTokens"), data.get("outputTokens")))
        else:
            tokens.append((None, None))
        route.fulfill(response=response)

    page.route("**/assistant", model)

    def interrupt(route):
        body = route.request.post_data_json
        assert body["guard"] == {"previousTaskId": None, "outputs": {}}
        posts.append((route.request.url.split("/")[-2], body["requestKey"]))
        response = route.fetch()
        assert response.status == 201
        if len(posts) in (2, 3):
            held.append(route)
        else:
            route.fulfill(response=response)

    page.route("**/generate", interrupt)

    def wait_held():
        deadline = time.monotonic() + timeout / 1000
        while not held and time.monotonic() < deadline:
            page.wait_for_timeout(40)
            if panel.get_attribute("aria-busy") == "false" or button(panel, "确认执行").count():
                break
        assert held, panel.inner_text()[-250:]

    def restart():
        page.reload()
        held.pop().abort()
        open_panel(page)
        expect(panel).to_contain_text("上次操作中断")

    def enqueue(*items):
        if replies is not None:
            replies.extend(items)

    # 已有正文未选中。真正需要检查内容限制时，只许可这个隔离夹具的合成文字。
    # 额外阅读审批单独计数，不能用它授权生成、修改或批准新目标。
    reads = 0

    def expect_submission(count):
        nonlocal reads
        confirm = panel.get_by_role("region", name="待确认的操作")
        expect(confirm).to_be_visible(timeout=timeout)
        while replies is None and confirm.locator("li").first.inner_text().startswith(
            "向 DeepSeek 发送目标、关联输入和成品预览"
        ):
            assert confirm.locator("li").count() == 1 and reads < 4
            names = confirm.locator("li").inner_text().split(" · ", 1)[1].split("、")
            assert names and set(names) <= set(SUBJECTS + [p["name"] for p in prompts])
            reads += 1
            button(confirm, "确认执行").click()
            expect(confirm).to_be_visible(timeout=timeout)
        expect(confirm).to_contain_text(f"确认提交 {count} 个任务")

    enqueue(*batch_steps([0]), answer("工作机已在运行，已经完成"))
    send_text(
        panel,
        "用 Qwen 2.1 测试文生图，画面比例 3:2，先把诗人·李白的画面描述节点连接到新的图片节点并生成一张。只用已有描述中的无人静物，不画人物。其他三个主体稍后再做。每批提交后就告诉我受理状态，不用等出图。",
    )
    expect_submission(1)
    (first,) = bound_targets(client.get(path).json(), prompts[:1], flow)
    button(panel, "确认执行").click()
    expect(panel).to_have_attribute("aria-busy", "false", timeout=timeout)
    summary = panel.locator("[data-role=assistant] > p").last
    expect(summary).to_contain_text("排队中")
    expect(summary).not_to_contain_text("已经完成")
    initial = client.get(path).json()
    assert len(posts) == 1 and initial["tasks"][first]["status"] == "queued"
    enqueue(*batch_steps([1, 2, 3]))
    send_text(panel, "后面的其他三个主体，也生成一下吧")
    expect_submission(3)
    expect(button(panel, "执行引擎")).to_be_disabled()
    expect(button(panel, "执行引擎")).to_have_text(engine)
    bound = client.get(path).json()
    targets = bound_targets(bound, prompts, flow)
    assert len(bound["graph"]["nodes"]) == 13 and len(bound["graph"]["edges"]) == 12
    assert first == targets[0] and len(posts) == 1
    # 原生引擎可合并建图和绑定。记录实际写入，恢复阶段二者均不得重放。
    bound_writes = list(writes)
    if replies is not None:
        assert len(bound_writes) == 2
    button(panel, "确认执行").click()
    wait_held()
    batch = persisted_batch(page)
    assert [r["state"] for r in batch] == ["pending", "ready", "ready"]
    assert len({r["key"] for r in batch}) == 3 and all(
        r["hasCost"] and r["hasInput"] for r in batch
    )
    assert {r["node"] for r in batch} == set(targets[1:])
    assert posts[1] == (batch[0]["node"], batch[0]["key"])
    partial = client.get(path).json()
    assert len(partial["tasks"]) == 2
    finish(client, initial["tasks"][first], 0)
    client.put(
        path + "/viewport",
        json={"revision": partial["revision"], "viewport": {"x": 35, "y": -22, "zoom": 0.85}},
    ).raise_for_status()
    if conflict in ("input", "unrelated"):
        latest = client.get(path).json()
        graph = latest["graph"]
        if conflict == "input":
            graph["nodes"][7]["text"] = "已被用户替换的提示词"
        else:
            graph["nodes"][0]["x"] += 8
        save_canvas(client, latest, graph["nodes"], graph["edges"]).raise_for_status()
    if conflict == "stop":
        button(panel, "停止").click()
        expect(panel).to_have_attribute("aria-busy", "false", timeout=timeout)
        held.pop().abort()
        expect(panel).to_contain_text("已停止")
        page.reload()
        open_panel(page)
        assert not persisted_batch(page)
        enqueue(model_tool("generate", targets=[11, 12, 13]))
        send_text(panel, "接着做剩下的")
        expect(panel).to_contain_text("确认提交 2 个任务", timeout=timeout)
        button(panel, "取消").click()
        expect(panel).to_have_attribute("aria-busy", "false", timeout=timeout)
        assert len(posts) == 2 and len(client.get(path).json()["tasks"]) == 2
        return
    restart()
    if conflict in ("unknown", "form"):
        # 无法核对首项时，即使模型只请求后两项也不能跳过查证。
        def offline(route):
            if conflict == "form":
                response = route.fetch()
                route.fulfill(response=response, json={**response.json(), "issues": ["暂不可用"]})
            elif route.request.url.endswith(batch[0]["key"]):
                route.fulfill(status=503, json={"detail": "受理查询不可用"})
            else:
                route.continue_()

        pattern = "**/service-inputs**" if conflict == "form" else "**/runs/*"
        page.route(pattern, offline)
        probe = (
            model_tool("check_tasks")
            if conflict == "form"
            else model_tool("generate", targets=[12, 13])
        )
        enqueue(probe, answer("全部完成"))
        button(panel, "继续上次操作").click()
        expect(panel).to_have_attribute("aria-busy", "false", timeout=timeout)
        expect(button(panel, "执行引擎")).to_be_disabled()
        expect(summary).to_contain_text("待核实")
        assert len(posts) == 2 and len(persisted_batch(page)) == 3
        page.unroute(pattern, offline)
    if conflict == "active":
        claim = claim_body() | {"adapters": [ADAPTER]}
        job = (
            client.post("/api/v1/worker/services/official/claim", headers=AUTH, json=claim)
            .raise_for_status()
            .json()
        )
        task = partial["tasks"][posts[1][0]]
        assert job["task"]["id"] == task["id"]
        headers = AUTH | {"X-Task-Lease": claim["leaseSecret"]}
        url = f"/api/v1/worker/tasks/{task['id']}/executions/0"
        client.post(url + "/reserve", headers=headers).raise_for_status()
        client.post(
            url + "/start", headers=headers, json={"promptId": "isolated-running"}
        ).raise_for_status()
        enqueue(model_tool("generate", targets=[11]), answer("已经出图"))
        send_text(panel, "先核对刚才提交的那一张，有任务就别重复提交")
        expect(panel).to_have_attribute("aria-busy", "false", timeout=timeout)
        expect(button(panel, "执行引擎")).to_be_disabled()
        expect(summary).to_contain_text("生成中")
        expect(summary).not_to_contain_text("已经出图")
        assert (
            len(posts) == 2
            and last_metrics(page)["writes"] == 0
            and len(persisted_batch(page)) == 3
        )
        return
    if conflict == "permission":
        page.route(
            "**/runs/*", lambda route: route.fulfill(status=403, json={"detail": "权限已收回"})
        )
    enqueue(model_tool("generate", targets=[11, 12, 13]))
    button(panel, "继续上次操作").click()
    if conflict in ("input", "permission"):
        expect(panel).to_have_attribute("aria-busy", "false", timeout=timeout)
        expect(panel).to_contain_text("目标或输入已变化" if conflict == "input" else "权限已收回")
        assert len(posts) == 2 and len(client.get(path).json()["tasks"]) == 2
        return
    wait_held()
    assert len(posts) == 3 and {r["key"] for r in batch} <= set(queries)
    assert sorted(r["status"] for r in preflight[-1]) == [
        "not_submitted",
        "not_submitted",
        "queued",
    ]
    assert all(r["authorized"] and r["inputsVerified"] for r in preflight[-1])
    repeated = persisted_batch(page)
    assert [r["state"] for r in repeated] == ["queued", "pending", "ready"]
    assert repeated[0]["receipt"] == partial["tasks"][posts[1][0]]["id"]
    finish(client, partial["tasks"][posts[1][0]], targets.index(posts[1][0]))
    restart()
    enqueue(
        model_tool("generate", targets=[10, 11, 12, 13]),
        answer("已全部完成，存在四个同名空文本节点和空壳组"),
    )
    send_text(panel, "接着把上回剩下的做完，已受理的不用再发。")
    expect(panel).to_have_attribute("aria-busy", "false", timeout=timeout)
    expect(panel.locator(".assistant-resume")).to_have_count(0)
    expect(summary).not_to_contain_text("空壳组")
    expect(summary).to_contain_text("排队中")
    assert sorted(r["status"] for r in preflight[-1]) == ["not_submitted", "queued", "succeeded"]
    assert all(r["authorized"] and r["inputsVerified"] for r in preflight[-1])
    assert len(posts) == len({k for _, k in posts}) == 4
    assert {k for _, k in posts[1:]} == {r["key"] for r in batch}
    current = client.get(path).json()
    assert len(current["tasks"]) == len(client.get("/api/v1/tasks").json()["items"]) == 4
    for n, key in posts:
        task = current["tasks"][n]
        assert task["inputValues"] == {"ratio": "3:2", "prompt": DESCRIPTIONS[targets.index(n)]}
        assert client.get(f"{path}/nodes/{n}/runs/{key}").json()["id"] == task["id"]
    assert bound_targets(current, prompts, flow) == targets
    assert current["graph"]["edges"] == bound["graph"]["edges"]
    for n, _ in posts[2:]:
        finish(client, current["tasks"][n], targets.index(n))
    enqueue(model_tool("check_tasks", targets=[10, 11, 12, 13]), answer("还在排队"))
    send_text(panel, "请用任务工具逐个核对这四张图的成品，别再提交。")
    expect(panel).to_have_attribute("aria-busy", "false", timeout=timeout)
    final = client.get(path).json()
    assert all(
        len(final["outputs"][n]) == 1
        and final["outputs"][n][0]["taskId"] == final["tasks"][n]["id"]
        for n in targets
    )
    assert len(posts) == 4 and summary.inner_text().count("已完成") == 4
    expected_nodes = bound["graph"]["nodes"]
    if conflict == "unrelated":
        # 其他标签页的手动移动必须保留，助手自身不得再写画布。
        expected_nodes[0]["x"] += 8
    assert writes == bound_writes and final["graph"]["nodes"] == expected_nodes
    print(
        "TV_RECOVERY",
        json.dumps(
            dict(
                engine=engine,
                seconds=round(time.monotonic() - start_time, 2),
                posts=len(posts),
                writes=len(writes),
                lookup=len(queries),
                decisions=2 + reads,
                readApprovals=reads,
                outputs=4,
                requests=len(tokens),
                input=sum(i for i, _ in tokens) if all(i is not None for i, _ in tokens) else None,
                output=sum(o for _, o in tokens) if all(o is not None for _, o in tokens) else None,
                finalCheck=last_metrics(page),
            )
        ),
        flush=True,
    )


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize(
    "conflict", ["unrelated", "input", "permission", "unknown", "form", "stop", "active"]
)
def test_four_subjects(studio, inference, engine, conflict):
    exercise_partial(studio, engine, inference[1], conflict=conflict)


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("price_changed", [False, True])
def test_revision_race_returns_to_native_engine(studio, inference, engine, price_changed, tmp_path):
    client, path, *_ = studio
    flow = assistant_workflow(client)
    source = node("text", name="月色", text="竹影")
    target = node("image", name="空镜")
    link = edge(source, target)
    target["workflow"] = choice(flow, bindings={"prompt": link["id"]}, values={"ratio": "3:2"})
    page = open_editor(
        studio, 375 if price_changed else 1440, [source, target], [link], service_workers="block"
    )
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    calls, replies = inference
    replies.extend(
        [
            model_tool("generate", targets=[2]),
            functions(("resume", "generate", {"targets": [2]})),
            answer("工作机已经完成"),
        ]
    )
    posts = []

    def race(route):
        body = route.request.post_data_json
        if not posts:
            client.put(
                path + "/viewport",
                json={"revision": body["revision"], "viewport": {"x": 20, "y": 18, "zoom": 1.1}},
            ).raise_for_status()
        response = route.fetch()
        posts.append((response.status, body["requestKey"]))
        route.fulfill(response=response)

    if price_changed:
        # 只替换平台报价和表单中的报价能力标记，受理和冲突均走真实的写锁。
        def enable_quote(route):
            response = route.fetch()
            route.fulfill(response=response, json={**response.json(), "costEstimate": True})

        def quote(route):
            route.fulfill(
                json={"unitPrice": "2" if posts else "1", "currency": "USD", "estimated": False}
            )

        page.route("**/service-inputs**", enable_quote)
        page.route("**/tasks/cost-estimate", quote)
    page.route("**/generate", race)
    send_text(panel, "按现有配置生成空镜")
    expect(panel).to_contain_text("确认提交 1 个任务", timeout=10000)
    if price_changed:
        expect(panel).to_contain_text("1 USD")
    button(panel, "确认执行").click()
    if price_changed:
        expect(panel).to_contain_text("2 USD")
        assert len(posts) == 1 and not client.get(path).json()["tasks"]
        assert panel.evaluate("el => el.scrollWidth <= el.clientWidth")
        page.screenshot(path=tmp_path / "reprice.png")
        button(panel, "确认执行").click()
    expect(panel).to_have_attribute("aria-busy", "false", timeout=12000)
    assert [s for s, _ in posts] == [409, 201] and posts[0][1] == posts[1][1]
    assert (
        len(calls) == 3
        and json.loads(calls[1]["messages"][-1]["content"])["results"][0]["status"]
        == "not_submitted"
    )
    assert len(client.get("/api/v1/tasks").json()["items"]) == 1
    expect(panel.locator("[data-role=assistant] > p").last).to_contain_text("空镜 · 排队中")
    stats = last_metrics(page)
    assert stats["writes"] == 1
    assert stats["interventions"] == (2 if price_changed else 1)


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("mode", ["每次确认", "授权排版", "自动编辑", "只读"])
def test_submission_scope(studio, inference, engine, mode):
    from test_tv_assistant_browser import select_setting

    client, path, *_ = studio
    page, panel, flow, prompts = subjects(studio, engine)
    select_setting(panel, "审批模式", mode)
    calls, replies = inference
    posts = []
    page.on("request", lambda req: posts.append(req.url) if req.url.endswith("/generate") else None)
    if mode == "只读":
        replies.extend([model_tool("generate", targets=[1])] * 2)
    else:
        replies.extend([*batch_steps([0]), answer("已受理")])
    send_text(panel, "生成第一张")
    if mode == "只读":
        expect(panel.get_by_role("alert")).to_be_visible(timeout=12000)
        assert len(calls) == 2 and not posts
        assert len(client.get(path).json()["graph"]["nodes"]) == 9
        return
    confirm = panel.get_by_role("region", name="待确认的操作")
    if mode != "自动编辑":
        expect(confirm).to_be_visible(timeout=14000)
        assert len(client.get(path).json()["graph"]["nodes"]) == 9
        button(confirm, "确认执行").click()
    expect(confirm).to_contain_text("确认提交 1 个任务", timeout=14000)
    expect(panel.get_by_role("combobox", name="审批模式")).to_be_disabled()
    expect(panel.get_by_role("combobox", name="思考强度")).to_be_disabled()
    bound_targets(client.get(path).json(), prompts[:1], flow)
    assert not posts
    button(confirm, "确认执行").click()
    expect(panel).to_contain_text("排队中", timeout=12000)
    assert len(posts) == len(client.get(path).json()["tasks"]) == 1
    assert last_metrics(page)["interventions"] == (1 if mode == "自动编辑" else 2)
