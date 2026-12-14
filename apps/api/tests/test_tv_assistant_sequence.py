"""从画布助手操作原生时间轴，使用本地隔离素材和浏览器编码器。"""

import json
import subprocess

import pytest
from official_test_support import asset, complete_official_outputs, image_bytes
from playwright.sync_api import expect
from test_prompt_library_browser import button
from test_tv import node, reference_workflow, save_canvas
from test_tv_assistant import answer, functions
from test_tv_assistant import inference as inference
from test_tv_assistant_browser import (
    ENGINES,
    add_text,
    assistant_workflow,
    bind_motion_steps,
    choose_engine,
    edit_call,
    frames_chat,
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


def film_scene(studio, engine, small_mp4, width):
    client, *_ = studio
    nodes = [
        node(
            "image",
            x=35,
            y=98,
            width=90,
            name="水面",
            assetId=asset(client, image_bytes("teal"), "开场.png"),
        ),
        node(
            "video",
            x=35,
            y=365,
            width=90,
            name="雨滴",
            assetId=asset(client, small_mp4, "雨滴.mp4"),
        ),
    ]
    page = open_editor(studio, width, nodes)
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    return page, panel, nodes


CUT = [
    {"source": 1, "durationMs": 4000},
    {"source": 2, "startMs": 300, "durationMs": 600},
    {"source": 1, "durationMs": 400},
]


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("small_mp4", [True], indirect=True)
@pytest.mark.parametrize("width", [1440, 375])
def test_cut_sequence(studio, engine, small_mp4, width, inference):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, _ = film_scene(studio, engine, small_mp4, width)
    cut = model_tool("edit_sequence", name="短片", clips=CUT)
    replies.extend([cut, answer("剪好了。")])
    send_text(panel, "把图片放四秒，接雨滴中间的六百毫秒，最后再回到图片四百毫秒。")
    expect(panel).to_contain_text("剪好了。", timeout=16000)
    assert "timeline" in tool_report(calls[-1]), tool_report(calls[-1])
    assert tool_report(calls[-1])["timeline"]["durationMs"] == 5000
    doc = client.get(path).json()
    graph = doc["graph"]
    assert len(graph["nodes"]) == 3 and len(graph["edges"]) == 2
    track = graph["nodes"][2]
    clips = track["sequenceClips"]
    assert [(v["inMs"], v["outMs"]) for v in clips] == [(0, 4000), (300, 900), (0, 400)]
    assert clips[0]["edgeId"] == clips[2]["edgeId"] and len({c["id"] for c in clips}) == 3
    assert not doc["tasks"]
    page.reload()
    panel = open_panel(page)
    replies.extend([cut, answer("核实完毕。")])
    send_text(panel, "继续核对，不要重复创建。")
    expect(panel).to_contain_text("核实完毕。", timeout=16000)
    assert last_metrics(page)["writes"] == 0
    assert client.get(path).json()["graph"] == graph
    replies.extend(
        [
            model_tool("edit_sequence", target=3, clips=[{"source": 2, "durationMs": 99999}]),
            answer("无法裁剪"),
        ]
    )
    send_text(panel, "超出原片长度的裁剪保持原样。")
    expect(panel).to_have_attribute("aria-busy", "false", timeout=16000)
    assert tool_report(calls[-1])["error"].startswith("clip_exceeds_source")
    assert client.get(path).json()["graph"] == graph


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("small_mp4", [True], indirect=True)
def test_refresh_after_export_module_unavailable(studio, engine, small_mp4, inference):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, nodes = film_scene(studio, engine, small_mp4, 1440)
    select_shots(page, panel, nodes)
    cut = model_tool("edit_sequence", name="夜雨", clips=CUT)
    export = model_tool("export_sequence", target=3, durationMs=5000, resolution=480)
    page.route("**/tv-sequence-export-*.js", lambda route: route.fulfill(status=404))
    replies.extend([cut, export])
    send_text(panel, "剪成五秒并导出到画布。")
    expect(panel).to_contain_text("无法加载视频导出组件", timeout=18000)
    saved = client.get(path).json()
    assert len(saved["graph"]["nodes"]) == 3 and not saved["tasks"]
    page.unroute("**/tv-sequence-export-*.js")
    page.reload()
    panel = open_panel(page)
    replies.extend(
        [
            model_tool("export_sequence", target=3, durationMs=5000, resolution=480),
            answer("已从原轨道导出。"),
        ]
    )
    button(panel, "继续上次操作").click()
    expect(panel.get_by_role("link", name="下载 MP4")).to_have_count(1, timeout=30000)
    expect(panel).to_contain_text("已从原轨道导出。")
    final = client.get(path).json()
    assert len(final["graph"]["nodes"]) == 4 and not final["tasks"]
    assert final["graph"]["nodes"][:3] == saved["graph"]["nodes"]
    assert len(calls) == 4 and last_metrics(page)["writes"] == 1


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("small_mp4", [True], indirect=True)
@pytest.mark.parametrize("width", [1440, 390])
def test_export_film(studio, engine, small_mp4, inference, settings, tmp_path, width):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, nodes = film_scene(studio, engine, small_mp4, width)
    if width >= 1000:
        select_shots(page, panel, nodes)
    writes = []
    page.on(
        "request",
        lambda r: (
            writes.append(r.url)
            if r.method == "PUT" and (r.url.endswith(path) or "/assets/" in r.url)
            else None
        ),
    )
    cut = model_tool("edit_sequence", name="短片", clips=CUT)
    settings_mp4 = dict(target=3, durationMs=5000, ratio="16:9", fps=24, resolution=480)
    review_later = width < 1000
    export = model_tool("export_sequence", **settings_mp4, review=not review_later)
    replies.extend(
        [
            cut,
            export,
            answer("成片已保存。") | {"usage": {"prompt_tokens": 121, "completion_tokens": 47}},
        ]
    )
    send_text(
        panel,
        "把这两个素材剪成五秒短片，保留原声并导出到画布。" + ("先不审片。" if review_later else ""),
    )
    if width < 1000:
        # 手机助手覆盖画布，从导出时的媒体授权入口确认未选中的源素材。
        button(panel, "确认执行").click(timeout=14000)
    expect(panel).to_contain_text("成片已保存。", timeout=32000)
    receipt = panel.locator("details").first
    receipt.locator("summary").click()
    expect(receipt).to_contain_text("模型请求 3 次")
    expect(receipt).to_contain_text("输入 121 / 输出 47")
    assert panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    report = tool_report(calls[-1])
    assert "film" in report and not {"complete", "missing"} & report.keys(), report
    film = report["film"]
    assert film["target"] == 4 and not film["reused"] and film["hasAudio"]
    assert film["timelineDurationMs"] == 5000 and film["sourceSizes"]
    if review_later:
        assert "frameTimesMs" not in film
        assert not any(isinstance(m["content"], list) for m in calls[-1]["messages"])
        replies.extend([model_tool("export_sequence", **settings_mp4), answer("已核对原片。")])
        send_text(panel, "现在复用相同参数的原片并核对镜头。")
        expect(panel).to_contain_text("已核对原片。", timeout=16000)
        film = tool_report(calls[-1])["film"]
        assert film["reused"] and last_metrics(page)["writes"] == 0
    first, middle_a, middle_b, last = film["frameTimesMs"]
    assert 0 < first <= 60 and 4940 <= last < 5000
    assert 4000 < middle_a < middle_b < 4600
    visual = next(m["content"] for m in calls[-1]["messages"] if isinstance(m["content"], list))
    assert [part["text"] for part in visual if part.get("text", "").startswith("引用 ")] == [
        f"引用 4 @ {ms} ms" for ms in film["frameTimesMs"]
    ]
    data = client.get(path).json()
    assert len(writes) == 3 and len(data["graph"]["nodes"]) == 4 and not data["tasks"]
    output = data["graph"]["nodes"][-1]
    item = client.get("/api/v1/assets/" + output["assetId"]).raise_for_status().json()
    assert item["savedAt"] and item["media"]["durationMs"] == pytest.approx(5000, abs=60)
    file = tmp_path / "result.mp4"
    link = panel.get_by_role("link", name="下载 MP4").first
    expect(link).to_have_attribute("href", item["media"]["video"])
    assert panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    with page.expect_download() as pending:
        link.click()
    pending.value.save_as(file)
    assert file.read_bytes() == client.get(item["media"]["video"]).raise_for_status().content
    info = json.loads(
        subprocess.check_output(
            [settings.ffprobe, "-v", "error", "-show_streams", "-of", "json", str(file)]
        )
    )
    streams = {s["codec_type"]: s for s in info["streams"]}
    assert "audio" in streams
    v = streams["video"]
    assert (v["width"], v["height"], v["nb_frames"]) == (854, 480, "120")
    assert film["videoFrameCount"] == int(v["nb_frames"])
    assert film["videoEndMs"] == 5000
    assert film["audioEndMs"] == pytest.approx(float(streams["audio"]["duration"]) * 1000, abs=1)
    assert film["durationMs"] >= film["videoEndMs"]
    # 4:3 的蓝色视频放入宽屏，横截面应当两侧补黑，中央保留蓝色。
    row = subprocess.check_output(
        [
            settings.ffmpeg,
            "-v",
            "error",
            "-ss",
            "4.3",
            "-i",
            str(file),
            "-frames:v",
            "1",
            "-vf",
            "scale=32:1",
            "-pix_fmt",
            "rgb24",
            "-f",
            "rawvideo",
            "-",
        ]
    )
    assert len(row) == 96 and max(row[:6] + row[-6:]) < 10 and row[16 * 3 + 2] > 220
    page.reload()
    panel = open_panel(page)
    replies.extend(
        [
            model_tool("inspect_sources", targets=[4], visuals=True, replaceVisuals=True),
            model_tool("record_review", target=4, note="片尾有蓝色画面。"),
            model_tool("check_tasks", targets=[4]),
            answer("已复看片头片尾。"),
        ]
    )
    send_text(panel, "复查刚才导出的视频。")
    expect(panel).to_contain_text("已复看片头片尾。", timeout=16000)
    assert tool_report(calls[-2])["ok"]
    assert tool_report(calls[-1]) == {"ok": True, "results": [], "nonTaskTargets": [4]}
    expect(panel.locator("[data-role=assistant]").last).not_to_contain_text("未提交")
    review = next(m["content"] for m in calls[-3]["messages"] if isinstance(m["content"], list))
    assert [part["text"] for part in review if part.get("text", "").startswith("引用 ")] == [
        f"引用 4 @ {ms} ms" for ms in film["frameTimesMs"]
    ]
    assert last_metrics(page)["writes"] == 0
    reuse = model_tool("export_sequence", **settings_mp4, review=False)
    replies.extend([reuse, answer("复用原片。")])
    send_text(panel, "按原参数导出，已有成片就直接复用。")
    expect(panel).to_contain_text("复用原片。", timeout=16000)
    assert tool_report(calls[-1])["film"]["reused"]
    assert "frameTimesMs" not in tool_report(calls[-1])["film"]
    links = panel.get_by_role("link", name="下载 MP4")
    expect(links).to_have_count(3 if review_later else 2)
    expect(links.last).to_have_attribute("href", item["media"]["video"])
    assert len(writes) == 3 and client.get(path).json()["graph"] == data["graph"]


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("cancel", [False, True])
def test_wait_review_cut_and_deliver(studio, engine, inference, cancel):
    """一次用户消息，两次异步回填，不允许等待期间重复调用模型或工作机。"""
    client, path, *_ = studio
    assistant_workflow(client)
    calls, replies = inference
    page, panel, _ = frames_chat(studio, engine)
    replies.extend(
        [
            model_tool("find_workflows", search="Qwen", kind="image"),
            model_tool("inspect_workflow", option=1),
            model_tool(
                "bind_workflow",
                option=1,
                targets=[
                    {"source": i, "kind": "image", "name": name, "values": {"ratio": "16:9"}}
                    for i, name in enumerate(["晨", "昏"], 1)
                ],
            ),
            model_tool("generate", targets=[3, 4], waitForOutputs=True),
            model_tool("inspect_sources", targets=[3, 4], visuals=True),
            model_tool(
                "edit_sequence",
                name="光影",
                clips=[{"source": 3, "durationMs": 1000}, {"source": 4, "durationMs": 500}],
            ),
            model_tool(
                "export_sequence", target=5, durationMs=1500, resolution=480, fps=24, ratio="16:9"
            ),
            answer("两张图分别为红色和蓝色，成片已保存。"),
        ]
    )
    sent = []
    page.on(
        "request", lambda r: sent.append(r.post_data_json) if r.url.endswith("/generate") else None
    )
    send_text(panel, "用现有提示生成两幅画，检查色彩，再按一秒和半秒剪成短片并导出。")
    expect(panel).to_contain_text("确认提交 2 个任务", timeout=20000)
    button(panel, "确认执行").click()
    expect(panel.get_by_role("status")).to_contain_text("0 / 2 · 排队中 × 2", timeout=15000)
    doc = client.get(path).json()
    tasks = [doc["tasks"][node["id"]] for node in doc["graph"]["nodes"][2:]]
    expect(button(panel, "执行引擎")).to_have_text(engine)
    expect(button(panel, "执行引擎")).to_be_disabled()
    expect(button(panel, "切换对话")).to_be_disabled()
    assert len(calls) == 4 and len(tasks) == 2
    if cancel:
        # 外部取消任何一个正在等待的目标，撤销后续授权，不替用户取消同批其他任务。
        client.post(f"/api/v1/tasks/{tasks[0]['id']}/cancel").raise_for_status()
        expect(panel).to_have_attribute("aria-busy", "false", timeout=16000)
        last = panel.locator("[data-role=assistant]").last
        expect(last).to_contain_text("已取消")
        expect(last).to_contain_text("排队中")
        assert len(calls) == 4 and len(sent) == 2
        after = client.get(path).json()
        assert after["graph"] == doc["graph"]
        assert sorted(t["status"] for t in after["tasks"].values()) == ["cancelled", "queued"]
        page.reload()
        panel = open_panel(page)
        expect(panel.locator("[data-role=assistant]").last).to_contain_text("已取消")
        assert len(calls) == 4 and len(sent) == 2
        replies.clear()
        replies.extend([model_tool("generate", targets=[3, 4]), answer("新任务已申请。")])
        send_text(panel, "重新申请刚才已取消的那一项，另一项不用重复。")
        expect(panel).to_contain_text("确认提交 1 个任务", timeout=15000)
        assert len(sent) == 2
        button(panel, "确认执行").click()
        expect(panel).to_have_attribute("aria-busy", "false", timeout=16000)
        assert len(sent) == len({item["requestKey"] for item in sent}) == 3
        assert sent[-1]["guard"]["previousTaskId"] == tasks[0]["id"]
        assert (
            client.get(path).json()["tasks"][doc["graph"]["nodes"][3]["id"]]["id"] == tasks[1]["id"]
        )
        return
    failures = []

    def restart(route):
        if route.request.method == "GET" and not failures:
            failures.append(route.request.url)
            route.fulfill(status=503, json={"detail": "updating"})
        else:
            route.continue_()

    page.route("**" + path, restart)
    complete_official_outputs(client, tasks[0], [("a.png", image_bytes("red"))])
    expect(panel.get_by_role("status")).to_contain_text("1 / 2 · 排队中", timeout=14000)
    assert len(failures) == 1 and len(calls) == 4 and len(sent) == 2
    complete_official_outputs(client, tasks[1], [("b.png", image_bytes("blue"))])
    expect(panel).to_contain_text("两张图分别为红色和蓝色", timeout=26000)
    assert len(calls) == 8 and len(sent) == 2 and len({r["requestKey"] for r in sent}) == 2
    assert all(
        r["status"] == "succeeded" and r["outputs"] == 1 for r in tool_report(calls[4])["results"]
    )
    doc = client.get(path).json()
    assert len(doc["graph"]["nodes"]) == 6
    movie = doc["assets"][doc["graph"]["nodes"][-1]["assetId"]]["media"]
    assert movie["durationMs"] == pytest.approx(1500, abs=45)
    assert not movie["hasAudio"] and last_metrics(page)["interventions"] == 1

    # 结清后改上游，只查原任务。成功回执与当前输入是否匹配是两个事实。
    replies.extend(
        [
            edit_call(
                "revise", {"op": "change", "ref": 1, "text": "雨中的纸船"}, relation="correct"
            ),
            model_tool("check_tasks", targets=[3, 4, 6]),
            answer("已检查旧版。"),
        ]
    )
    send_text(panel, "第一条改成雨中的纸船。核对旧任务和本地成片，不要重新生成。")
    expect(panel).to_have_attribute("aria-busy", "false", timeout=16000)
    report = tool_report(calls[-1])
    assert report["nonTaskTargets"] == [6]
    first, second = report["results"]
    assert first["status"] == second["status"] == "succeeded"
    assert first["outputs"] == 1 and first["version"] == 1
    assert not first["inputsVerified"] and first["requiresMode"] == "variant"
    assert second["inputsVerified"] and len(sent) == 2
    expect(panel.locator(".assistant-resume")).to_have_count(0)


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("small_mp4", [True], indirect=True)
@pytest.mark.parametrize("review_sources", [True, False])
def test_blank_canvas_to_six_shots(studio, inference, engine, small_mp4, review_sources):
    """单一创意从空画布到成片。模型和工作机用夹具，真实调用表单、任务、素材与编码。"""
    client, path, *_ = studio
    assistant_workflow(client)
    reference_workflow(client)
    page = open_editor(studio, 390)
    panel = open_panel(page)
    choose_engine(page, panel, engine)
    calls, replies = inference
    shots = ["轻推", "低机位环绕", "横移", "定焦", "俯拍", "拉远"]
    videos = list(range(9, 15))
    replies.extend(
        [
            edit_call(
                "write",
                add_text("prop", -1, "青瓷花瓶", None),
                *(add_text("shot", -i - 1, motion, None, i) for i, motion in enumerate(shots, 1)),
            ),
            *bind_motion_steps(8, range(2, 8)),
            model_tool("generate", targets=[8], waitForOutputs=True),
            *([model_tool("inspect_sources", targets=[8], visuals=True)] if review_sources else []),
            functions(("video-run", "generate", {"targets": videos, "waitForOutputs": True})),
            *(
                [functions(("review", "inspect_sources", {"targets": videos, "visuals": True}))]
                if review_sources
                else []
            ),
            model_tool(
                "edit_sequence",
                name="瓷",
                clips=[{"source": i, "durationMs": 1000} for i in videos],
            ),
            model_tool(
                "export_sequence", target=15, durationMs=6000, resolution=480, fps=24, ratio="16:9"
            ),
            answer("六镜已剪好。"),
        ]
    )
    sent = []
    page.on(
        "request", lambda r: sent.append(r.post_data_json) if r.url.endswith("/generate") else None
    )
    send_text(panel, "拍个青瓷花瓶的六秒短片，同一个花瓶，六个一秒镜头，检查后保留原声导出。")
    expect(panel).to_contain_text("确认提交 1 个任务", timeout=24000)
    assert tool_report(calls[7])["waitingFor"] == [{"source": 8, "status": "not_submitted"}]
    button(panel, "确认执行").click()
    expect(panel.get_by_role("status")).to_contain_text("0 / 1 · 排队中", timeout=15000)
    doc = client.get(path).json()
    first = doc["tasks"][doc["graph"]["nodes"][7]["id"]]
    still = image_bytes("teal")
    complete_official_outputs(client, first, [("ref.png", still)])
    expect(panel).to_contain_text("确认提交 6 个任务", timeout=20000)
    button(panel, "确认执行").click()
    expect(panel.get_by_role("status")).to_contain_text("0 / 6 · 排队中 × 6", timeout=18000)
    assert panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
    doc = client.get(path).json()
    assert len(doc["tasks"]) == 7 and len(calls) == (10 if review_sources else 9)
    for motion, target in zip(shots, doc["graph"]["nodes"][8:], strict=True):
        task = doc["tasks"][target["id"]]
        assert task["inputValues"]["prompt"] == motion
        source = task["inputValues"]["image_1"]["assetId"]
        complete_official_outputs(
            client, task, [("shot.mp4", small_mp4)], references={source: still}
        )
    expect(panel).to_contain_text("六镜已剪好。", timeout=30000)
    assert (
        len(calls) == (14 if review_sources else 12)
        and len(sent) == len({x["requestKey"] for x in sent}) == 7
    )
    assert last_metrics(page)["interventions"] == 2
    assert all(
        v["status"] == "succeeded" and v["outputs"] == 1
        for v in tool_report(calls[10 if review_sources else 9])["results"]
    )
    if review_sources:
        review = next(m["content"] for m in calls[11]["messages"] if isinstance(m["content"], list))
        assert tool_report(calls[11])["replacedVisuals"]
        assert sum(p["type"] == "image_url" for p in review) == 12
    film = tool_report(calls[-1])["film"]
    assert film["hasAudio"] and film["timelineDurationMs"] == 6000
    assert [t // 1000 for t in film["frameTimesMs"]] == list(range(6))
    doc = client.get(path).json()
    seq, output = doc["graph"]["nodes"][14:]
    assert len(seq["sequenceClips"]) == 6 and output["assetId"] in doc["assets"]
    expect(panel.get_by_role("link", name="下载 MP4")).to_have_count(1)
    replies.extend(
        [
            model_tool("deliver_video", target=9),
            model_tool("record_review", target=9, version=1, note="开场为蓝色。"),
            model_tool("update_plan", done=["原片交付", "开场复核"], remaining=[]),
            answer("已核验原片。"),
        ]
    )
    send_text(panel, "把首镜原片也直接给我，检查开场颜色。")
    expect(panel).to_contain_text("已核验原片。", timeout=18000)
    assert tool_report(calls[-3])["film"]["version"] == 1
    assert tool_report(calls[-2])["ok"] and tool_report(calls[-1])["ok"]
    assert last_metrics(page)["writes"] == 0 and len(sent) == 7
    expect(panel.get_by_role("link", name="下载 MP4")).to_have_count(2)


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("small_mp4", [True], indirect=True)
def test_deliver_original_and_compose(studio, engine, small_mp4, inference, settings, tmp_path):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, nodes = film_scene(studio, engine, small_mp4, 1440)
    select_shots(page, panel, nodes)
    writes = []
    page.on(
        "request",
        lambda r: (
            writes.append(r.url)
            if (
                (r.method == "PUT" and r.url.endswith(path))
                or (r.method in {"POST", "PUT"} and "/assets" in r.url)
            )
            else None
        ),
    )
    replies.extend([model_tool("deliver_video", target=2), answer("原片可下载。")])
    send_text(panel, "保留雨滴原片，给我下载。")
    expect(panel).to_contain_text("原片可下载。", timeout=16000)
    receipt = tool_report(calls[-1])
    assert receipt.get("film", {}).get("original"), receipt
    assert not {"complete", "missing"} & receipt.keys()
    assert receipt["film"]["videoFrameCount"] == 50
    assert receipt["film"]["videoEndMs"] > 0 and receipt["film"]["audioEndMs"] > 0
    assert last_metrics(page)["writes"] == 0 and not writes
    with page.expect_download() as original:
        panel.get_by_role("link", name="下载 MP4").click()
    assert original.value.path().read_bytes() == small_mp4

    # 两倍速下主轨一秒半。左上角放一段静音的蓝色视频，画面和两条独立音轨按成片时间定位。
    settings_mp4 = dict(
        target=3,
        ratio="4:3",
        resolution=480,
        speed=2,
        durationMs=1500,
        withAudio=False,
        fadeMs=150,
        tracks=[
            {"source": 2, "atMs": 200, "durationMs": 900, "gain": 0.3},
            {"source": 2, "atMs": 600, "durationMs": 500, "gain": 0.4},
        ],
        overlays=[{"source": 2, "atMs": 200, "durationMs": 500, "width": 0.25}],
        captions=[{"text": "TV", "position": "center", "atMs": 300, "durationMs": 500}],
    )
    export = model_tool("export_sequence", **settings_mp4)
    replies.extend(
        [
            model_tool("edit_sequence", clips=[{"source": 1, "durationMs": 3000}]),
            export,
            answer("合成已保存。"),
        ]
    )
    send_text(panel, "把静帧加速到一秒半，叠加雨滴与居中标题，两条声音部分重叠，首尾淡变。")
    expect(panel).to_contain_text("合成已保存。", timeout=28000)
    receipt = tool_report(calls[-1])
    assert "film" in receipt, receipt
    film = receipt["film"]
    assert (film["tracks"], film["overlays"], film["captions"]) == (2, 1, 1)
    assert film["hasAudio"] and film["durationMs"] == pytest.approx(1500, abs=60)
    assert (film["width"], film["height"]) == (640, 480)
    item = client.get(path).json()["graph"]["nodes"][-1]
    url = client.get("/api/v1/assets/" + item["assetId"]).json()["media"]["video"]
    file = tmp_path / "layers.mp4"
    file.write_bytes(client.get(url).raise_for_status().content)

    def decode(*args):
        return subprocess.check_output(
            [settings.ffmpeg, "-v", "error", "-i", str(file), *args, "-"]
        )

    pixels = decode("-vf", "fps=10", "-pix_fmt", "rgb24", "-f", "rawvideo")
    stride = 640 * 480 * 3
    assert len(pixels) == 15 * stride
    title = pixels[4 * stride : 5 * stride]
    assert max(pixels[:stride]) < 80
    assert title[(50 * 640 + 50) * 3 + 2] > 220
    assert max(title[205 * 640 * 3 : 275 * 640 * 3 : 3]) > 220
    assert max(pixels[9 * stride : 10 * stride]) < 160
    pcm = memoryview(decode("-ac", "1", "-ar", "8000", "-f", "s16le")).cast("h")

    def peak(start):
        return max(map(abs, pcm[start * 8 : (start + 100) * 8]))

    assert peak(1300) < 100 < peak(350) < 0.65 * peak(800)
    page.reload()
    panel = open_panel(page)
    expect(panel.get_by_role("link", name="下载 MP4")).to_have_count(2)
    replies.extend([model_tool("inspect_canvas"), export, answer("沿用刚才的成片。")])
    send_text(panel, "同样的剪辑和混音参数，复用上次成片。")
    expect(panel).to_contain_text("沿用刚才的成片。", timeout=16000)
    prior = next(p["exported"] for p in tool_report(calls[-2])["products"] if "exported" in p)
    assert prior["timeline"] == 3 and prior["gain"] == 0 and prior["speed"] == 2
    assert prior["videoFrameCount"] == film["videoFrameCount"] == 45
    assert prior["videoEndMs"] == 1500 and prior["audioEndMs"] == film["audioEndMs"]
    assert (prior["overlays"], prior["captions"], prior["fadeMs"]) == (1, 1, 150)
    assert prior["tracks"] == [dict(startMs=0, **t) for t in settings_mp4["tracks"]]
    assert tool_report(calls[-1])["film"]["reused"] and last_metrics(page)["writes"] == 0
    assert not client.get(path).json()["tasks"]

    # 更换音源时仍能说明原增益，但不把新文件当作当时的声音。整片替换后不再引用原合成设置。
    for index in (1, 3):
        tv = client.get(path).json()
        graph = tv["graph"]
        graph["nodes"][index]["assetId"] = None
        save_canvas(client, tv, graph["nodes"], graph["edges"]).raise_for_status()
        page.reload()
        panel = open_panel(page)
        replies.extend([model_tool("inspect_canvas"), answer("只核对合成依据")])
        send_text(panel, "再查一下现有导出和音轨。")
        expect(panel).to_have_attribute("aria-busy", "false", timeout=16000)
        row = next(p for p in tool_report(calls[-1])["products"] if p["slot"] == "export")
        if index == 1:
            assert [t["source"] for t in row["exported"]["tracks"]] == [None, None]
        else:
            assert "exported" not in row
        assert last_metrics(page)["writes"] == 0


@pytest.mark.parametrize("engine", ENGINES)
@pytest.mark.parametrize("small_mp4", [True], indirect=True)
def test_custom_delivery_dissolves_picture_and_original_audio(
    studio, engine, small_mp4, inference, settings, tmp_path
):
    client, path, *_ = studio
    calls, replies = inference
    page, panel, nodes = film_scene(studio, engine, small_mp4, 1440)
    select_shots(page, panel, nodes)
    settings_mp4 = dict(target=3, ratio="5:4", fps=20, resolution=360, dissolveMs=400)
    replies.extend(
        [
            model_tool(
                "edit_sequence",
                clips=[
                    {"source": 1, "durationMs": 800},
                    {"source": 2, "startMs": 100, "durationMs": 1200},
                    {"source": 1, "durationMs": 800},
                ],
            ),
            functions(("wrong", "export_sequence", {**settings_mp4, "durationMs": 2800})),
            model_tool("export_sequence", **settings_mp4),
            answer("已核对交叠后的时长"),
        ]
    )
    send_text(panel, "静帧、带声视频再回到静帧，做声画交叠，导出五比四的低分辨率预览。")
    expect(panel).to_contain_text("已核对交叠后的时长", timeout=26000)
    assert tool_report(calls[1])["timeline"]["durationMs"] == 2800
    assert tool_report(calls[2])["error"] == "timeline_duration_mismatch 2000"
    film = tool_report(calls[3])["film"]
    assert (film["width"], film["height"], film["fps"], film["dissolveMs"]) == (450, 360, 20, 400)
    assert film["timelineDurationMs"] == 2000 and film["durationMs"] == pytest.approx(2000, abs=60)
    assert film["hasAudio"] and not client.get(path).json()["tasks"]
    with page.expect_download() as download:
        panel.get_by_role("link", name="下载 MP4").click()
    file = tmp_path / "cross.mp4"
    download.value.save_as(file)

    def decode(*args):
        return subprocess.check_output(
            [settings.ffmpeg, "-v", "error", "-i", str(file), *args, "-"]
        )

    pixels = decode("-vf", "crop=2:2", "-pix_fmt", "rgb24", "-f", "rawvideo")
    assert len(pixels) == 40 * 12
    for actual, expected in [(4, 128), (12, 64), (20, 0), (28, 64), (36, 128)]:
        assert pixels[actual * 12 + 1] == pytest.approx(expected, abs=14)
    pcm = memoryview(decode("-ac", "1", "-ar", "8000", "-f", "s16le")).cast("h")

    def peak(at):
        return max(map(abs, pcm[at * 8 : (at + 50) * 8]))

    assert peak(200) < 100 < peak(500) < 0.65 * peak(1000)
    assert peak(1700) < 100 < peak(1450) < 0.65 * peak(1000)
    assert last_metrics(page)["writes"] == 2
