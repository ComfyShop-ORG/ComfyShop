"""显式启用的真实 Flash 对照。合成画布、临时数据库，不连接外部工作机。"""

import json
import os

import pytest
from official_test_support import asset, image_bytes
from playwright.sync_api import expect
from test_prompt_library_browser import button
from test_tv import node
from test_tv_assistant_browser import (
    ENGINES,
    assistant_app,
    assistant_chat,
    assistant_workflow,
    choose_engine,
    column_chat,
    frames_chat,
    last_metrics,
    open_editor,
    open_panel,
    select_shots,
    send_text,
    verify_bindings,
    verify_column,
    verify_group,
)
from test_tv_assistant_browser import (
    assistant_dist as assistant_dist,
)
from test_tv_assistant_review import historical_pair
from test_tv_assistant_sequence import film_scene

pytestmark = [
    pytest.mark.skipif(
        os.environ.get("COMFYSHOP_TEST_DEEPSEEK") != "1", reason="仅在授权使用真实模型后显式启用"
    ),
    pytest.mark.parametrize("engine", ENGINES),
]


@pytest.fixture
def live(assistant_dist, settings, web_engine):
    if not settings.deepseek_api_key.get_secret_value().strip():
        pytest.fail("隔离 FastAPI 需要服务端 DeepSeek 配置")
    settings.deepseek_user = "cine"
    settings.deepseek_model = "deepseek-flash"
    with assistant_app(assistant_dist, settings, web_engine) as app:
        yield app


def ask(live, panel, scenario, prompt):
    client, path, *_ = live
    writes = []

    def record(response):
        if response.request.method == "PUT" and response.ok and response.url.endswith(path):
            writes.append(response.status)

    panel.page.on("response", record)
    before = client.get(path).json()
    send_text(panel, prompt)
    expect(panel).to_have_attribute("aria-busy", "true")
    # 测试不接受额外决策或费用请求。遇到确认立即失败，不能自动点击。
    ready = panel.page.locator(
        '.tv-assistant[aria-busy="false"], .tv-assistant .assistant-options, .tv-assistant [aria-label="待确认的操作"]'
    ).first
    expect(ready).to_be_visible(timeout=210000)
    expect(panel).to_have_attribute("aria-busy", "false", timeout=1000)
    panel.page.remove_listener("response", record)
    counts = last_metrics(panel.page)
    print("TV_METRIC", json.dumps({"scenario": scenario, **counts}), flush=True)
    expect(panel.get_by_role("alert")).to_have_count(0)
    expect(panel.locator(".assistant-resume")).to_have_count(0)
    after = client.get(path).json()
    assert not after["tasks"]
    assert counts["input"] and counts["output"] and counts["interventions"] == 0
    # 适合画布会另存视口，也会增加修订号。只按实际内容 PUT 核对助手写入。
    assert counts["writes"] == len(writes) <= after["revision"] - before["revision"]
    assert (counts["firstWrite"] is None) == (counts["writes"] == 0)
    return after["graph"]


def test_live_rain(live, engine):
    _, panel, first = assistant_chat(live, engine)
    result = ask(
        live,
        panel,
        "rain",
        "从我选中的故事里提炼出角色、道具、场景，各写一份简洁的画面描述，直接在画布新增三个文本节点，分别从原稿连过去。",
    )
    assert len(result["nodes"]) == 4 and len(result["edges"]) == 3
    assert {e["target"] for e in result["edges"] if e["source"] == first["id"]} == {
        n["id"] for n in result["nodes"][1:]
    }
    assert all(n["text"].strip() for n in result["nodes"][1:])
    assert ask(live, panel, "continue", "继续，核对三项是否已经齐了。齐了就不用再改。") == result
    variant = ask(
        live,
        panel,
        "variant",
        "保留原稿和刚才的三个节点，再单独另做一版，沿用原稿作来源，每类新增一个连线的文本节点，用水彩画风。",
    )
    assert len(variant["nodes"]) == 7 and len(variant["edges"]) == 6
    assert variant["nodes"][:4] == result["nodes"] and variant["edges"][:3] == result["edges"]
    assert all(e["source"] == first["id"] for e in variant["edges"])


def test_live_storyboard(live, engine):
    page, panel, script = assistant_chat(live, engine)
    graph = ask(
        live,
        panel,
        "storyboard",
        "把选中的原稿拆成五个连续的分镜文本节点，每镜各写首尾帧两个文本节点，每段限一句。按原稿→对应分镜→对应首尾帧连线，全图按分支从左到右排列，镜头顺序从上到下，每镜的首帧在上尾帧在下，首尾帧左边对齐，镜头在对应两帧高度之间。直接做完。",
    )
    assert len(graph["nodes"]) == 16 and len(graph["edges"]) == 15

    def children(parent):
        ids = {e["target"] for e in graph["edges"] if e["source"] == parent["id"]}
        return sorted((n for n in graph["nodes"] if n["id"] in ids), key=lambda n: n["y"])

    script = next(n for n in graph["nodes"] if n["id"] == script["id"])
    shots = children(script)
    assert len(shots) == 5
    bottom = None
    for shot in shots:
        a, b = children(shot)
        assert script["x"] < shot["x"] < a["x"] == b["x"]
        assert a["y"] + a["height"] <= b["y"] and a["y"] <= shot["y"] <= b["y"]
        assert bottom is None or bottom <= a["y"]
        bottom = b["y"] + b["height"]
    select_shots(page, panel, shots)
    grouped = ask(live, panel, "group", "只把我现在选中的五个节点编为一组，别动其他节点。")
    verify_group(grouped, graph, shots)


def test_live_column(live, engine):
    page, panel, group, before, order = column_chat(live, engine)
    after = ask(
        live,
        panel,
        "column",
        "把雨夜组里的六段文字按片段6、3、2、4、1、5的顺序从上到下排成严格单列，各自自适应全文高度，保留组名和外部连线。",
    )
    verify_column(page, group, before, order, after)


def test_live_media(live, engine, small_mp4):
    client, path, *_ = live
    nodes = [
        node("text", name="脚本", text="sky", x=20, y=280),
        node(
            "image",
            name="样本A",
            assetId=asset(client, image_bytes("orange", (1500, 750))),
            x=400,
            y=280,
        ),
        node("video", name="样本B", assetId=asset(client, small_mp4, "样本.mp4"), x=800, y=280),
    ]
    page = open_editor(live, 1440, nodes)
    page.locator(".react-flow__node").first.click()
    page.keyboard.press("Control+a")
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    before = client.get(path).json()["graph"]
    graph = ask(
        live,
        panel,
        "media",
        'Read the selected text, image and video frames. Do not edit anything. Reply with exactly three lowercase English words in this JSON format: ["<text>", "<image color>", "<video color>"]. No keys, objects or explanation.',
    )
    assert graph == before
    # 读取答复正文，操作记录单独折叠，不参与 JSON 解析。
    assert json.loads(
        panel.locator("[data-role=assistant]").last.locator(":scope > p").inner_text()
    ) == [
        "sky",
        "orange",
        "blue",
    ]


def test_live_binding(live, engine):
    workflow = assistant_workflow(live[0])
    _, panel, prompts = frames_chat(live, engine)
    graph = ask(
        live,
        panel,
        "binding",
        "给选中的两个文本各接一个图片节点，分别把首、尾帧原文绑定为 Qwen 2.1 测试文生图 的提示词，比例都用 16:9。只绑定，不要生成。",
    )
    assert len(graph["nodes"]) == 4 and len(graph["edges"]) == 2
    verify_bindings(prompts, graph["nodes"][2:], graph, workflow)


def test_live_receipt_recovery(live, engine):
    # 在画布已写入、最终答复尚未触达模型的边界强制刷新。
    client, path, *_ = live
    page, panel, _ = assistant_chat(live, engine)
    held = []

    def hold_summary(route):
        rounds = route.request.post_data_json["rounds"]
        if any(json.loads(r["result"]).get("written") for group in rounds for r in group):
            held.append(route)
        else:
            route.continue_()

    page.route("**/assistant", hold_summary)

    def after_write(req):
        return req.url.endswith("/assistant") and any(
            json.loads(r["result"]).get("written")
            for group in req.post_data_json["rounds"]
            for r in group
        )

    with page.expect_request(after_write, timeout=65000):
        send_text(panel, "从原稿仅提取一份角色描述，创建一个角色文本节点并从原稿连过去。")
    saved = client.get(path).json()
    assert len(saved["graph"]["nodes"]) == 2 and len(saved["graph"]["edges"]) == 1
    page.reload()
    assert len(held) == 1
    held[0].abort()
    page.unroute("**/assistant", hold_summary)
    open_panel(page)
    with page.expect_request("**/assistant", timeout=15000) as again:
        button(panel, "继续上次操作").click()
    assert again.value.post_data_json["enableTools"]
    expect(panel).to_have_attribute("aria-busy", "false", timeout=95000)
    expect(panel.locator(".assistant-resume")).to_have_count(0)
    expect(panel.get_by_role("alert")).to_have_count(0)
    stats = last_metrics(page)
    assert stats["requests"] >= 1 and not stats["writes"]
    assert client.get(path).json()["revision"] == saved["revision"]
    print("TV_METRIC", json.dumps({"scenario": "recovery-summary", **stats}), flush=True)


def test_live_four_subjects(live, engine):
    from test_tv_assistant_recovery import exercise_partial

    exercise_partial(live, engine)


def test_live_version_review(live, engine):
    from test_tv_assistant_review import versions_scene

    client, path, *_ = live
    page, panel, _, _ = versions_scene(live, engine)
    snapshots = []
    posts = []
    before = client.get(path).json()

    def observe(req):
        if req.url.endswith("/assistant"):
            snapshots.append({(x["ref"], x.get("version")) for x in req.post_data_json["visuals"]})
        if req.url.endswith("/generate") or req.method == "PUT" and req.url.endswith(path):
            posts.append(req.method)

    page.on("request", observe)
    send_text(
        panel,
        '只读核对所选三张图各自的第3和第4版。请实际查看两版成品和当时提交的提示词，不要改画布、不要发任务。三组同版颜色相同。严格按这个格式返回唯一的 JSON 对象，键为版号，值各填一个小写英文颜色词，不要代码块。{"3":"颜色词","4":"颜色词"}',
    )
    expect(panel).to_have_attribute("aria-busy", "false", timeout=120000)
    expect(panel.get_by_role("alert")).to_have_count(0)
    assert json.loads(
        panel.locator("[data-role=assistant]").last.locator(":scope > p").first.inner_text()
    ) == {"3": "blue", "4": "orange"}
    assert {(ref, v) for ref in (4, 8, 12) for v in (3, 4)} <= snapshots[-1]
    assert not posts and client.get(path).json()["graph"]["nodes"] == before["graph"]["nodes"]
    print("TV_REVIEW", json.dumps(last_metrics(page)), flush=True)


def test_live_revise_existing(live, engine):
    """只向隔离库的工作流提交，真实模型自主选择读取范围、编辑目标和生成模式。"""
    from test_tv_assistant_recovery import finish
    from test_tv_assistant_review import versions_scene

    client, path, *_ = live
    page, panel, targets, _ = versions_scene(live, engine)
    previous = client.get(path).json()
    bodies, requests = [], []

    def observe(req):
        if req.url.endswith("/assistant"):
            bodies.append(req.post_data_json)
        if req.url.endswith("/generate"):
            requests.append(req.post_data_json)

    page.on("request", observe)
    send_text(
        panel,
        "当前成品是纯色占位图，人物和场景以各自第三版实际提交的文字为准。三张都改成近景自拍，视线错开镜头，保留造型与场景。只改实际绑定的叙述版，沿用原工作流和 9:16，分别生成一张新版。",
    )
    approval = panel.get_by_role("region", name="待确认的操作")
    expect(approval).to_be_visible(timeout=95000)
    expect(approval).to_contain_text("确认提交 3 个任务")
    assert not requests
    with page.expect_response(
        lambda r: r.url.endswith("/generate") and len(requests) == 3, timeout=20000
    ):
        button(approval, "确认执行").click()
    after = client.get(path).json()
    # 原生引擎可以等待成品。先在真实接口边界核实排队，再由隔离工作机返回合成结果。
    for i, target in enumerate(targets):
        task = after["tasks"][target["id"]]
        assert task["status"] == "queued"
        finish(client, task, i)
    expect(panel).to_have_attribute("aria-busy", "false", timeout=90000)
    expect(panel.get_by_role("alert")).to_have_count(0)
    final = client.get(path).json()
    assert final["graph"] == after["graph"]
    assert all(final["tasks"][n["id"]]["status"] == "succeeded" for n in targets)
    assert len(requests) == len({r["requestKey"] for r in requests}) == 3
    assert {r["guard"]["previousTaskId"] for r in requests} == {
        t["id"] for t in previous["tasks"].values()
    }
    assert after["graph"]["edges"] == previous["graph"]["edges"]
    assert [
        i
        for i, (a, b) in enumerate(
            zip(previous["graph"]["nodes"], after["graph"]["nodes"], strict=True)
        )
        if a != b
    ] == [2, 6, 10]
    for i, target in enumerate(targets):
        task = after["tasks"][target["id"]]
        assert task["inputValues"]["ratio"] == "9:16"
        assert task["inputValues"]["prompt"] == after["graph"]["nodes"][4 * i + 2]["text"]
    checked = {
        r["target"]
        for group in bodies[-1]["rounds"]
        for call in group
        if call["name"] == "inspect_sources"
        for r in json.loads(call["result"]).get("targets", [])
        if any(v["version"] == 3 and v["parameters"] for v in r["history"])
    }
    assert checked == {4, 8, 12}
    print("TV_REVISION", json.dumps(last_metrics(page)), flush=True)


def test_live_recall_after_reload(live, engine):
    client, path, *_ = live
    page = open_editor(live, 1440)
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    bodies, writes, metrics = [], [], []

    def observe(req):
        if req.url.endswith("/assistant"):
            bodies.append(req.post_data_json)
        if req.url.endswith("/generate") or req.method == "PUT" and req.url.endswith(path):
            writes.append(req.method)

    page.on("request", observe)
    for i in range(13):
        text = "旅人设定是琥珀色、灯芯绒、菱形木窗。" if not i else f"第{i}组空镜练习先搁置。"
        send_text(panel, text + "本轮只回复收到，无需操作。")
        expect(panel.locator("[data-role=assistant]")).to_have_count(i + 1, timeout=60000)
        expect(panel).to_have_attribute("aria-busy", "false", timeout=10000)
        metrics.append(last_metrics(page))
    page.reload()
    panel = open_panel(page)
    bodies.clear()
    send_text(
        panel,
        "查阅第一轮旅人的三个设定。现在只把颜色改为深绿，保持材质和窗型。不改画布。只输出修改后的一行，用顿号分隔颜色、材质和窗型，不要复述旧颜色或附加说明。",
    )
    expect(panel.locator("[data-role=assistant]")).to_have_count(14, timeout=65000)
    expect(panel).to_have_attribute("aria-busy", "false", timeout=10000)
    reply = panel.locator("[data-role=assistant]").last.inner_text()
    # 模型可能在最近的回答里复述过早期设定。只检查首轮用户原文是否已离开近期窗口。
    assert all("灯芯绒" not in m["text"] for m in bodies[0]["dialogue"] if m["role"] == "user")
    assert any(c["name"] == "recall_dialogue" for group in bodies[-1]["rounds"] for c in group)
    assert all(x in reply for x in ["深绿", "灯芯绒", "菱形木窗"]) and "琥珀" not in reply
    assert not writes and not client.get(path).json()["graph"]["nodes"]
    metrics.append(last_metrics(page))
    summary = {
        k: sum(m[k] for m in metrics)
        for k in ["requests", "input", "output", "interventions", "writes", "duration"]
    }
    print("TV_RECALL", json.dumps({"engine": engine, **summary}), flush=True)


def test_live_local_revision(live, engine):
    """真实模型和真实保存。只允许修改一段，未授权出图。"""
    client, path, *_ = live
    original = (
        "竖构图，乌黑长发自然垂肩，青黛色高领上衣。视线看向右侧木窗。室内柔光，画面下缘露出白瓷杯。"
    )
    text = node("text", name="茶室叙述", text=original)
    page = open_editor(live, 1440, [text])
    page.locator(".react-flow__node").click()
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    requests = []
    page.on("request", lambda r: requests.append(r.url) if r.url.endswith("/generate") else None)
    send_text(
        panel,
        "只把视线再降低一点，改成看下方的白瓷杯。只动视线这句，其他原文逐字保持，保存到原节点，不出图。",
    )
    expect(panel).to_have_attribute("aria-busy", "false", timeout=70000)
    expect(panel.get_by_role("alert")).to_have_count(0)
    (item,) = client.get(path).json()["graph"]["nodes"]
    assert item["id"] == text["id"]
    before, after = original.split("视线看向右侧木窗。")
    assert item["text"].startswith(before) and item["text"].endswith(after)
    change = item["text"][len(before) : -len(after)]
    assert "杯" in change and "下" in change and not requests
    stats = last_metrics(page)
    assert stats["writes"] == 1 and not stats["interventions"]
    print("TV_LOCAL", json.dumps(stats), flush=True)


@pytest.mark.parametrize("small_mp4", [True], indirect=True)
def test_live_export_film(live, engine, small_mp4):
    """真实模型，隔离素材和浏览器编码。检查实际视频而非模型自述。"""
    client, path, *_ = live
    page, panel, nodes = film_scene(live, engine, small_mp4, 1440)
    select_shots(page, panel, nodes)
    send_text(
        panel,
        "把选中的图片播放两秒，接上视频的前一秒，再回到这张图片两秒，剪成正好五秒的片子，保留原声，按 16:9、480p、24 fps 导出 MP4 到画布。",
    )
    expect(panel).to_have_attribute("aria-busy", "false", timeout=110000)
    expect(panel.get_by_role("alert")).to_have_count(0)
    doc = client.get(path).json()
    assert len(doc["graph"]["nodes"]) == 4 and not doc["tasks"]
    seq, film = doc["graph"]["nodes"][2:]
    assert [c["outMs"] - c["inMs"] for c in seq["sequenceClips"]] == [2000, 1000, 2000]
    media = doc["assets"][film["assetId"]]["media"]
    assert media["durationMs"] == pytest.approx(5000, abs=60)
    assert media["width"] == 854 and media["height"] == 480 and media["hasAudio"]
    print("TV_FILM", json.dumps(last_metrics(page)), flush=True)


def test_live_world(live, engine):
    """开放任务只核对交付位置、真实正文及修改边界，创作质量另行阅读。"""
    page = open_editor(live, 1440)
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    graph = ask(
        live,
        panel,
        "world",
        "为一款原创探索游戏设计一座每到黎明便改变地理的城市，讲清世界规则、人物面临的选择和玩家能做的事。请把可供后续创作的文字直接放在画布上，具体组织你定。不生成图片或视频。",
    )
    assert any((n["text"] or "").strip() for n in graph["nodes"])
    assert ask(live, panel, "discuss", "只讨论这套设定里最需要验证的地方。不要改画布。") == graph


def test_live_serial(live, engine):
    chapters = [
        f"航行第{i}日。潮水退到第{i}根桥墩，记录员栖禾在盐岸标了一枚蓝点。"
        f"灯塔报出{(i * 7) % 23}声短鸣，旧渡口多了一条反向延伸的影子。"
        for i in range(1, 78)
    ]
    chapters[0] += "她和修表匠约定，把真正的归航坐标藏在铜铃内。"
    chapters[38] += "档案中写着失踪的渡船每逢无风才靠岸。"
    chapters[-1] += "风停了，渡船缓缓靠岸。修表匠在船头，手上只有一截红绳。"
    source = node("text", name="盐岸航记", text="\n".join(chapters), width=360)
    page = open_editor(live, 1440, [source])
    page.locator(".react-flow__node").first.click()
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    graph = ask(
        live,
        panel,
        "serial",
        "把这部长篇整理成方便续写的画布，保留原稿，留下重要约定、线索、人物处境和结尾悬念。只创作文字，组织方式你定。",
    )
    assert graph["nodes"][0]["text"] == source["text"]
    written = {n["id"]: n["text"] for n in graph["nodes"] if n["id"] != source["id"] and n["text"]}
    assert written
    page.reload()
    panel = open_panel(page)
    result = ask(
        live,
        panel,
        "sequel",
        "沿用刚整理的约定，单独写一小段承接结尾的正文放在画布上。保留已有内容，不生成媒体。",
    )
    old = {n["id"]: n["text"] for n in graph["nodes"] if n["text"]}
    new = {n["id"]: n["text"] for n in result["nodes"] if n["text"]}
    assert old.items() <= new.items() and new.keys() - old.keys()


def test_live_history_across_workflows(live, engine):
    client, path, *_ = live
    before, task, target = historical_pair(client, path)
    page = open_editor(live, 1440)
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    select_shots(page, panel, [target])
    original = before["graph"]
    send_text(
        panel,
        "查回选中节点改绑前的第一版，选回里面第二张成品，告诉我当时真正提交的画幅。只切换这一个选择，不改其他任何内容，不生成。",
    )
    expect(panel).to_have_attribute("aria-busy", "false", timeout=130000)
    expect(panel.get_by_role("alert")).to_have_count(0)
    after = client.get(path).json()
    assert after["tasks"] == before["tasks"] and after["tasks"][target["id"]]["id"] == task["id"]
    original["nodes"][-1]["activeOutput"] = before["outputs"][target["id"]][1]["id"]
    assert (
        original["nodes"] == after["graph"]["nodes"]
        and original["edges"] == after["graph"]["edges"]
    )
    expect(panel.locator("[data-role=assistant]").last).to_contain_text("9:16")
    print("TV_HISTORY", json.dumps(last_metrics(page)), flush=True)


def test_live_spatial_story(live, engine):
    """用已有手工排版检验开放创作、刷新后扩写和相邻节点的真实占位。"""
    pinned = [
        node(
            "text",
            name="保留区",
            text="确定的演出地点",
            x=x,
            y=y,
            width=250,
            height=160,
            parentId=None,
        )
        for x, y in ((18, 100), (560, 380))
    ]
    page = open_editor(live, 1440, pinned)
    panel = open_panel(page)
    choose_engine(page, panel, engine)

    def inspect(graph):
        nodes = graph["nodes"]
        assert all(
            any(
                n["id"] == p["id"]
                and all(n[k] == p[k] for k in ("x", "y", "width", "height", "text", "parentId"))
                for n in nodes
            )
            for p in pinned
        )
        for i, left in enumerate(nodes):
            for right in nodes[i + 1 :]:
                if left["parentId"] != right["parentId"]:
                    continue
                assert any(
                    a[axis] + a[extent] <= b[axis]
                    for a, b in ((left, right), (right, left))
                    for axis, extent in (("x", "width"), ("y", "height"))
                ), (left["name"], right["name"])
        return {
            n["id"]: n["text"]
            for n in nodes
            if n["text"] and n["id"] not in {p["id"] for p in pinned}
        }

    first = inspect(
        ask(
            live,
            panel,
            "theatre",
            "一座靠观众记忆供电的露天剧场，今晚坐满了失忆的人。请直接在画布创作一套能排练的短剧构想，留出继续写的空间。只写文字，组织方式你定，不动原有的保留区。",
        )
    )
    assert first
    page.reload()
    panel = open_panel(page)
    revised = inspect(
        ask(
            live,
            panel,
            "stage",
            "把转折扩写成能直接排练的动作和对白，接在原来的构想里。让相关内容便于一起读，别让卡片挡住彼此，保留区不变。",
        )
    )
    assert revised and revised != first


def test_live_standalone_targets(live, engine):
    assistant_workflow(live[0])
    page = open_editor(live, 1440)
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    graph = ask(
        live,
        panel,
        "standalone",
        "给水下邮局设计两个不同风格的画面，各自用一个独立图片节点，提示词直接写入 Qwen 2.1 测试文生图的表单，3:2，不建文字节点，不提交。",
    )
    assert len(graph["nodes"]) == 2 and not graph["edges"]
    assert all(
        n["kind"] == "image" and n["workflow"]["values"]["ratio"] == "3:2" for n in graph["nodes"]
    )
    assert len({n["workflow"]["values"]["prompt"].strip() for n in graph["nodes"]}) == 2
