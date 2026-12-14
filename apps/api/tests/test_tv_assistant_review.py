"""同一组授权目标的多个版本、真实输入及视觉证据。只替换推理和工作机边界。"""

import json
import os

import pytest
from official_test_support import complete_official_outputs, image_bytes
from playwright.sync_api import expect
from test_prompt_library_browser import button
from test_tv import choice, edge, node, save_canvas, start
from test_tv_assistant import answer, functions
from test_tv_assistant import inference as inference
from test_tv_assistant_browser import (
    ENGINES,
    add_text,
    assistant_workflow,
    choose_engine,
    edit_call,
    last_metrics,
    model_tool,
    open_editor,
    open_panel,
    select_shots,
    send_text,
    tool_report,
)
from test_tv_assistant_browser import assistant_dist as assistant_dist
from test_tv_assistant_browser import studio as studio


def versions_scene(studio, engine):
    client, path, *_ = studio
    workflow = assistant_workflow(client)
    nodes, edges, targets = [], [], []
    for i, feature in enumerate(
        ["短发，白衬衣，明窗", "长发，青色立领，木窗", "马尾，橙色发带，跑道"]
    ):
        label = "甲乙丙"[i]
        x = i * 620 + 40
        card = node("text", x=x, y=40, name=label, text="定稿设定" + feature)
        other = node("text", x=x, y=270, name=label + "草稿", text="未绑定正文禁止带出" + label)
        text = node("text", x=x + 292, y=270, name=label + "叙述版", text=feature)
        target = node("image", x=x, y=510, name=label + "图")
        link = edge(text, target)
        target["workflow"] = choice(
            workflow, bindings={"prompt": link["id"]}, values={"ratio": "9:16"}
        )
        nodes.extend([card, other, text, target])
        edges.extend([edge(card, other), edge(card, text), edge(other, target), link])
        targets.append(target)
    prompts = []
    for v, color in enumerate(["gray", "white", "blue", "orange"], 1):
        for i, n in enumerate(nodes[2::4]):
            n["text"] = f"第{v}版 " + (nodes[4 * i]["text"] if v < 4 else "简化造型")
        prompts.append([n["text"] for n in nodes[2::4]])
        current = (
            save_canvas(client, client.get(path).json(), nodes, edges).raise_for_status().json()
        )
        for target in targets:
            task = start(client, current, target, workflow).raise_for_status().json()
            complete_official_outputs(client, task, [("review.png", image_bytes(color, (90, 160)))])
            current = client.get(path).json()
    page = open_editor(studio, 1440, service_workers="block")
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    select_shots(page, panel, [targets[0], targets[2], targets[1]])
    return page, panel, targets, prompts


def latest_images(call):
    return [
        x
        for m in call["messages"]
        if m["role"] == "user" and isinstance(m["content"], list)
        for x in m["content"]
        if x["type"] == "image_url"
    ]


@pytest.mark.parametrize("engine", ENGINES)
def test_review_history_and_continuation(studio, engine, inference):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, targets, prompts = versions_scene(studio, engine)
    before = client.get(path).json()
    writes = []
    page.on(
        "request",
        lambda r: (
            writes.append(r.method)
            if (r.method == "PUT" and r.url.endswith(path)) or r.url.endswith("/generate")
            else None
        ),
    )
    refs = [4, 8, 12]
    replies.extend(
        [
            model_tool("check_tasks", targets=refs),
            model_tool("inspect_sources", targets=refs, versions=[3, 4], visuals=True),
            answer("**观察** 第三版蓝色，第四版橙色。纯色成品无法判断视线，建议保留不同造型。"),
        ]
    )
    send_text(panel, "只比较第三、四版和原设定，不改图。")
    expect(panel.locator("strong", has_text="观察")).to_be_visible(timeout=16000)
    expect(panel.locator("[data-role=assistant] > p").last).to_contain_text("丙图 · 已完成")
    assert len(latest_images(calls[0])) == 3
    assert len(latest_images(calls[2])) == 6
    report = tool_report(calls[2])["targets"]
    for i, row in enumerate(report):
        assert row["versions"] == row["selectedVersion"] == row["latestTaskVersion"] == 4
        assert [h["latestTask"] for h in row["history"]] == [False, True]
        assert row["binding"]["bindings"] == [{"field": "prompt", "source": 4 * i + 3}]
        assert {s["ref"] for s in row["sources"]} == {4 * i + 1, 4 * i + 3}
        for j, v in enumerate(row["history"], 3):
            assert v["version"] == j and v["visual"]
            assert v["sourceRefs"] == [4 * i + 3]
            assert {p["field"]: p["value"] for p in v["parameters"]} == {
                "ratio": "9:16",
                "prompt": prompts[j - 1][i],
            }
    assert not writes and last_metrics(page)["writes"] == 0
    page.reload()
    panel = open_panel(page)
    expect(panel).to_contain_text("纯色成品无法判断视线")
    replies.extend(
        [
            model_tool("inspect_sources", targets=[8], versions=[3], visuals=True),
            answer("已复查第二幅的蓝色版本。"),
        ]
    )
    send_text(panel, "单独复查第二幅的第三版。")
    expect(panel).to_contain_text("已复查第二幅的蓝色版本", timeout=10000)
    assert "纯色成品无法判断视线" in str(calls[-1]["messages"])
    assert "未绑定正文禁止带出" not in json.dumps(calls, ensure_ascii=False)
    assert len(latest_images(calls[-1])) == 1
    assert not writes and client.get(path).json()["graph"]["nodes"] == before["graph"]["nodes"]
    replies.extend(
        [
            model_tool("inspect_sources", targets=[2, 3]),
            functions(("ask-access", "inspect_sources", {"targets": [2], "requestAccess": True})),
        ]
    )
    send_text(panel, "检查其他草稿")
    expect(panel.get_by_role("region", name="待确认的操作")).to_contain_text("甲草稿")
    denied = tool_report(calls[-1])
    assert denied["error"] == "outside_reference_scope" and denied["outside"] == [2, 3]
    assert set(denied["available"]) == {4, 8, 12}
    button(panel, "取消").click()
    expect(panel).to_have_attribute("aria-busy", "false")
    assert not writes and "未绑定正文禁止带出" not in json.dumps(calls, ensure_ascii=False)


@pytest.mark.parametrize("engine", ENGINES)
def test_recall_prior_user_direction_after_refresh(studio, engine, inference):
    calls, replies = inference
    page = open_editor(studio, 1440)
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    for index in range(13):
        replies.append(answer(f"记录第{index}条"))
        send_text(
            panel, "保持琥珀色外套和木窗。" if not index else f"空镜练习第{index}轮，先不操作。"
        )
        expect(panel).to_contain_text(f"记录第{index}条", timeout=10000)
    page.reload()
    panel = open_panel(page)
    replies.extend(
        [model_tool("recall_dialogue", start=1, count=1), answer("按原定木窗场景，外套改成绿色。")]
    )
    send_text(panel, "重看第一条约定，只把外套改成绿色，口头说明即可。")
    expect(panel).to_contain_text("按原定木窗场景", timeout=10000)
    assert "琥珀色" not in str(calls[-2]["messages"])
    assert tool_report(calls[-1])["messages"][0]["text"] == "保持琥珀色外套和木窗。"
    assert last_metrics(page)["writes"] == 0


@pytest.mark.parametrize("engine", ENGINES)
def test_video_inspection_after_explicit_consent(studio, engine, inference, small_mp4):
    from official_test_support import asset

    calls, replies = inference
    video = node("video", name="开场片段", assetId=asset(studio[0], small_mp4, "intro.mp4"))
    page = open_editor(studio, 1440, [video])
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    replies.extend(
        [
            functions(("metadata", "inspect_sources", {"targets": [1], "requestAccess": True})),
            model_tool("inspect_sources", targets=[1], visuals=True),
            answer("抽帧已核对。"),
        ]
    )
    send_text(panel, "请看开场片段的关键帧")
    confirm = panel.get_by_role("region", name="待确认的操作")
    expect(confirm).to_contain_text("开场片段")
    assert not latest_images(calls[0])
    button(confirm, "确认执行").click()
    expect(panel).to_contain_text("抽帧已核对", timeout=12000)
    report = tool_report(calls[1])["targets"][0]
    assert not latest_images(calls[1]) and not report["history"]
    assert report["media"][0]["durationMs"] > 0 and not report["media"][0]["visual"]
    assert tool_report(calls[-1])["targets"][0]["media"][0]["visual"]
    assert len(latest_images(calls[-1])) == 2
    assert " ms" in str(calls[-1]["messages"]) and "intro.mp4" not in str(calls[-1]["messages"])


@pytest.mark.parametrize("engine", ENGINES)
def test_revise_only_bound_text_and_reinspect_late_output(studio, engine, inference):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, targets, prompts = versions_scene(studio, engine)
    shots = [4, 8, 12]
    inputs = [s + "，近景，视线偏离镜头。" for s in prompts[2]]
    requests = []
    page.on(
        "request",
        lambda r: (
            requests.append((r.url.split("/")[-2], r.post_data_json))
            if r.url.endswith("/generate")
            else None
        ),
    )

    def revise(selected, version):
        replies.extend(
            [
                model_tool(
                    "inspect_sources",
                    targets=[shots[i] for i in selected],
                    versions=[version],
                    visuals=True,
                ),
                edit_call(
                    "change",
                    *[
                        {"op": "change", "ref": shots[i] - 1, "text": inputs[i]}
                        if version == 3
                        else {
                            "op": "change",
                            "ref": shots[i] - 1,
                            "oldText": "视线偏离镜头",
                            "text": "视线再向下",
                        }
                        for i in selected
                    ],
                    relation="correct",
                    expected=[] if version == 3 else [{"slot": "image", "source": 7, "index": 6}],
                ),
                functions(
                    (
                        "first-attempt",
                        "generate",
                        {"mode": "submit", "targets": [shots[i] for i in selected]},
                    )
                ),
                model_tool("generate", mode="variant", targets=[shots[i] for i in selected]),
                answer("全部已出图，视线已经达标。"),
            ]
        )
        send_text(
            panel,
            "按第3版修改三幅画的景别和视线，分别出一张新版。"
            if version == 3
            else "第二幅视线再低一点，仅这幅出一张新版。",
        )
        expect(panel.get_by_role("region", name="待确认的操作")).to_contain_text(
            f"确认提交 {len(selected)} 个任务", timeout=16000
        )
        # 普通提交遇到旧成品与新输入不符时只回报差异，不得偷换为已有任务或直接另起计费。
        for item in tool_report(calls[-1])["results"]:
            assert item["status"] == "not_submitted" and item["previousVersion"] == (
                4 if version == 3 else 5
            )
            assert (
                item["requiresMode"] == "variant" and not item["outputs"] and not item["submitted"]
            )
        assert len(requests) == (0 if version == 3 else 3)
        button(panel, "确认执行").click()
        expect(panel).to_have_attribute("aria-busy", "false", timeout=16000)
        expect(panel.locator("[data-role=assistant]").last).not_to_contain_text("已出图")
        current = client.get(path).json()
        for i in selected:
            task = current["tasks"][targets[i]["id"]]
            assert task["status"] == "queued" and task["inputValues"]["prompt"] == inputs[i]
            complete_official_outputs(client, task, [("late.png", image_bytes("green", (90, 160)))])

    revise([0, 1, 2], 3)
    before = client.get(path).json()
    page.reload()
    panel = open_panel(page)
    replies.extend(
        [
            model_tool("check_tasks", targets=shots),
            model_tool("inspect_sources", targets=shots, visuals=True),
            answer("三张都是纯绿色，无法确认视线。"),
        ]
    )
    send_text(panel, "现在几张成品的视线符合要求吗？只核对。")
    expect(panel).to_contain_text("无法确认视线", timeout=16000)
    assert len(latest_images(calls[-1])) == 3 and last_metrics(page)["writes"] == 0
    assert all(x["history"][0]["version"] == 5 for x in tool_report(calls[-1])["targets"])
    replies.extend(
        [
            model_tool("check_tasks", targets=[8]),
            model_tool("inspect_sources", targets=[8], versions=[3], visuals=True),
            model_tool(
                "record_review",
                target=8,
                version=3,
                note="纯蓝底，无法确认视线。建议补充清晰正面照。",
            ),
            functions(
                ("unseen", "record_review", {"target": 8, "version": 2, "note": "虚构的二版观察"})
            ),
            answer("新版已经达到修改要求。"),
        ]
    )
    send_text(panel, "核对第二个任务和它之前的第三版。")
    expect(panel).to_have_attribute("aria-busy", "false", timeout=16000)
    expect(panel.locator("[data-role=assistant]").last).not_to_contain_text("新版已经达到修改要求")
    expect(panel.locator("[data-role=assistant]").last).to_contain_text("乙图 · v3 · 纯蓝底")
    expect(panel.locator("[data-role=assistant]").last).not_to_contain_text("虚构的二版观察")
    assert tool_report(calls[-3])["targets"][0]["history"][0]["latestTask"] is False
    assert tool_report(calls[-1])["error"] == "observe_version_first"
    page.reload()
    panel = open_panel(page)
    expect(panel).to_contain_text("建议补充清晰正面照")
    replies.extend([model_tool("read_skill", section="visual"), answer("可以保持原有构图。")])
    send_text(panel, "只查审片方法，不修改。")
    expect(panel).to_contain_text("可以保持原有构图", timeout=15000)
    assert "首帧" in tool_report(calls[-1])["document"]
    assert any(
        "纯蓝底" in str(m["content"]) for m in calls[-1]["messages"] if m["role"] == "assistant"
    )
    inputs[1] = inputs[1].replace("视线偏离镜头", "视线再向下")
    revise([1], 5)
    expect(panel.locator(".assistant-resume")).to_have_count(0)
    expect(panel.locator("[data-role=assistant]").last).to_contain_text("乙图 · 排队中")
    after = client.get(path).json()
    assert [n for n, _ in requests] == [n["id"] for n in [*targets, targets[1]]]
    assert len({r["requestKey"] for _, r in requests}) == 4
    assert [
        idx
        for idx, (a, b) in enumerate(
            zip(before["graph"]["nodes"], after["graph"]["nodes"], strict=True)
        )
        if a != b
    ] == [6]
    assert before["graph"]["edges"] == after["graph"]["edges"]
    assert [len(after["outputs"][n["id"]]) for n in targets] == [5, 6, 5]


@pytest.mark.parametrize("width", [1440, 375])
@pytest.mark.parametrize("engine", ENGINES)
def test_independent_long_cards_fit_canvas(studio, engine, width, inference, tmp_path):
    client, path, *_ = studio
    _, replies = inference
    page = open_editor(studio, width)
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    items = [
        {
            **add_text(
                "character", -i, "光影、服装、动作和场景。" * (32 + i), source=None, index=i
            ),
            "name": f"旅人 {i}",
        }
        for i in range(1, 4)
    ]
    replies.extend([edit_call("cards", *items), answer("三张卡片已创建。")])
    send_text(panel, "创建三张互相独立的长角色卡。")
    expect(panel).to_contain_text("三张卡片已创建", timeout=14000)
    if width < 700:
        button(panel, "关闭").click()
    graph = client.get(path).json()["graph"]
    cards = graph["nodes"]
    assert len(cards) == 3 and not graph["edges"]
    assert all(c["width"] == c["height"] == 232 for c in cards)
    if width > 700:
        assert len({c["y"] for c in cards}) == 1
        assert all(a["x"] + a["width"] < b["x"] for a, b in zip(cards, cards[1:], strict=False))
    else:
        assert all(c["width"] <= width for c in cards)
        assert all(a["y"] + a["height"] < b["y"] for a, b in zip(cards, cards[1:], strict=False))
    button(page, "适合画布").click()
    for card, item in zip(cards, items, strict=True):
        preview = page.locator(f'.react-flow__node[data-id="{card["id"]}"] .tv-node-text')
        expect(preview).to_be_visible()
        expect(preview).to_have_text(item["text"])
        # 长文本保留在固定尺寸卡片内，桌面可单独滚动阅读。
        assert preview.evaluate(
            "e => e.scrollHeight > e.clientHeight && e.scrollWidth <= e.clientWidth + 1"
        )
        if width > 700:
            expect(preview).to_have_css("overflow-y", "auto")
    page.screenshot(path=tmp_path / f"cards-{width}.png")


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("small_mp4", [True], indirect=True)
def test_precise_visual_and_audio_evidence(studio, inference, engine, small_mp4):
    from official_test_support import asset

    calls, replies = inference
    video = node("video", name="声画", assetId=asset(studio[0], small_mp4, "samples.mp4"))
    page = open_editor(studio, 375, [video])
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    replies.extend(
        [
            functions(
                (
                    "times",
                    "inspect_sources",
                    {
                        "targets": [1],
                        "atMs": [120, 500, 1450],
                        "requestAccess": True,
                        "audio": True,
                    },
                )
            ),
            functions(
                (
                    "range",
                    "inspect_sources",
                    {"targets": [1], "interval": {"startMs": 1000, "endMs": 1500, "samples": 1}},
                )
            ),
            answer("已核对采样时间与声能"),
        ]
    )
    send_text(panel, "检查指定时间、后半段和声音")
    button(panel, "确认执行").click()
    expect(panel).to_contain_text("已核对采样时间与声能", timeout=18000)
    assert len(latest_images(calls[1])) == 3 and len(latest_images(calls[2])) == 1
    for call, times in [(calls[1], [120, 500, 1450]), (calls[2], [1250])]:
        labels = [
            p["text"]
            for m in call["messages"]
            if isinstance(m["content"], list)
            for p in m["content"]
            if p["type"] == "text"
        ]
        assert all(any(f"@ {at} ms" in label for label in labels) for at in times)
    sound = tool_report(calls[1])["targets"][0]["media"][0]["sound"]
    assert not sound["transcribed"] and len(sound["rmsDb"]) >= 39 and max(sound["rmsDb"]) > -35
    assert not last_metrics(page)["writes"]


@pytest.mark.parametrize("engine", ENGINES)
def test_old_form_multiple_outputs_and_ancestors(studio, inference, engine):
    client, path, *_ = studio
    data, task, target = historical_pair(client, path)
    page = open_editor(studio, 1440)
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    select_shots(page, panel, [target])
    calls, replies = inference
    replies.extend(
        [
            model_tool(
                "inspect_sources", targets=[4], versions=[1], depth=2, output=2, visuals=True
            ),
            edit_call(
                "pick",
                {"op": "select_output", "ref": 4, "version": 1, "output": 2},
                relation="correct",
            ),
            answer("已切换第二项"),
        ]
    )
    send_text(panel, "沿原有约定追溯旧版真实参数，切到第一版的第二个成品，不重跑")
    expect(panel).to_contain_text("已切换第二项", timeout=18000)
    row = tool_report(calls[1])["targets"][0]
    assert {s["text"] for s in row["sources"]} == {"全新正文", "故事", "创作约定"}
    result = row["history"][0]
    assert row["binding"]["bindings"] == [{"field": "prompt", "source": 2}]
    assert result["sourceRefs"] == [3]
    assert result["outputCount"] == result["output"] == 2 and result["visual"]
    assert {p["field"]: p["value"] for p in result["parameters"]} == {
        "prompt": "画面原文",
        "ratio": "9:16",
    }
    now = client.get(path).json()
    assert now["graph"]["nodes"][-1]["activeOutput"] == data["outputs"][target["id"]][1]["id"]
    assert now["tasks"][target["id"]]["id"] == task["id"]


def historical_pair(client, path):
    old = assistant_workflow(client)
    new = assistant_workflow(client, "new-creative-workflow")
    notes = [
        node("text", name=f"稿{i}", text=label, x=i * 280)
        for i, label in enumerate(["创作约定", "故事", "画面原文"])
    ]
    target = node("image", x=900, name="双成品")
    links = [edge(a, b) for a, b in zip(notes, [*notes[1:], target], strict=True)]

    def bind(flow, ratio):
        target["workflow"] = choice(
            flow, bindings={"prompt": links[-1]["id"]}, values={"ratio": ratio}
        )
        return (
            save_canvas(client, client.get(path).json(), [*notes, target], links)
            .raise_for_status()
            .json()
        )

    data = bind(old, "9:16")
    task = start(client, data, target, old).raise_for_status().json()
    complete_official_outputs(
        client, task, [("one.png", image_bytes("blue")), ("two.png", image_bytes("orange"))]
    )
    notes[2]["text"] = "全新正文"
    # 换工作流后也改用另一份稿件，历史来源不能沿用新绑定。
    links = [edge(notes[0], notes[2]), edge(notes[2], notes[1]), edge(notes[1], target)]
    data = bind(new, "16:9")
    return data, task, target


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.skipif(not os.environ.get("COMFYSHOP_TEST_SPEECH_CLIP"), reason="需要合成单人讲话样片")
def test_local_speech_and_motion(studio, inference, engine):
    """显式指定已获准的合成单人讲话样片，核验浏览器本地模型与语音回执。"""
    from pathlib import Path
    from urllib.parse import urlsplit

    from official_test_support import asset

    path = os.environ["COMFYSHOP_TEST_SPEECH_CLIP"]
    calls, replies = inference
    video = node(
        "video", name="合成口播", assetId=asset(studio[0], Path(path).read_bytes(), "speaker.mp4")
    )
    page = open_editor(studio, 1440, [video])
    remote = []
    page.context.on(
        "request",
        lambda r: (
            remote.append(r.url)
            if urlsplit(r.url).netloc not in ("", urlsplit(page.url).netloc)
            else None
        ),
    )
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    replies.extend(
        [
            model_tool(
                "inspect_sources",
                targets=[1],
                requestAccess=True,
                transcribe=True,
                language="zh",
                lipMotion=True,
                interval={"startMs": 0, "endMs": 6000},
            ),
            answer("完成取样"),
        ]
    )
    send_text(panel, "核查前六秒台词和口型开合")
    button(panel, "确认执行").click()
    expect(panel).to_contain_text("完成取样", timeout=160000)
    assert not remote and not latest_images(calls[1])
    sound = tool_report(calls[1])["targets"][0]["media"][0]["sound"]
    motion = sound["lipMotion"]
    assert sound["transcribed"] and sound["transcript"]["text"].strip()
    assert len(motion["gaps"]) == len(motion["times"]) == 60
    assert "scores" in motion
    assert not last_metrics(page)["writes"]
