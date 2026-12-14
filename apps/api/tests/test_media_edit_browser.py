"""从素材库和 TV 的实际入口验证本地编辑、导出字节与画布连线。"""

import struct
import subprocess
import wave
from io import BytesIO
from itertools import pairwise
from uuid import uuid4

import pytest
from PIL import Image
from playwright.sync_api import expect
from test_team_spaces import open_space_picker
from test_tv import node, save_canvas
from test_tv_browser import tv_page
from test_tv_browser import tv_site as tv_site


def upload_edit_source(client, name, content, prefix="/api/v1"):
    return (
        client.put(
            f"{prefix}/assets/{uuid4()}",
            params={"filename": name, "save_to_library": True},
            content=content,
        )
        .raise_for_status()
        .json()
    )


def read_frame(settings, path, seconds=0):
    return subprocess.check_output(
        [
            settings.ffmpeg,
            "-v",
            "error",
            "-ss",
            str(seconds),
            "-i",
            str(path),
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ]
    )


def open_editor(page, title):
    page.get_by_role("button", name=title, exact=True).click()
    dialog = page.get_by_role("dialog", name=title, exact=True)
    expect(dialog).to_be_visible()
    return dialog


def set_range(dialog, start, end):
    for label, value in [("起点（秒）", start), ("终点（秒）", end)]:
        field = dialog.get_by_role("spinbutton", name=label)
        field.fill(str(value))
        field.press("Enter")


def save_graph_edit(page, editor, action, path):
    editor.get_by_role("button", name="保存到画布", exact=True).click()
    with page.expect_response(
        lambda r: r.url.endswith(path) and r.request.method == "PUT"
    ) as saved:
        page.get_by_role("menuitem", name=action, exact=True).click()
    assert saved.value.ok
    expect(editor).not_to_be_visible()
    return saved.value.json()["graph"]


@pytest.mark.parametrize("small_mp4", [True], indirect=True)
@pytest.mark.parametrize("width", [1280, 360])
def test_video_crop_and_intro_tools(
    tv_site, web_engine, small_mp4, tmp_path, width, sample_audio, settings
):
    origin, auth, _, client = tv_site
    source = upload_edit_source(client, "片段.mp4", small_mp4)
    cover = BytesIO()
    Image.new("RGB", (64, 48), "orange").save(cover, format="PNG")
    upload_edit_source(client, "封面.png", cover.getvalue())
    badge = BytesIO()
    Image.new("RGB", (24, 24), "lime").save(badge, format="PNG")
    upload_edit_source(client, "角标.png", badge.getvalue())
    upload_edit_source(client, "片头.wav", sample_audio("wav", 1))
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 800, service_workers="block")
        page.set_default_timeout(8000)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        video = node("video", name="原片", x=40, y=230, assetId=source["id"])
        save_canvas(client, client.get(path).json(), [video]).raise_for_status()
        page.reload()
        for tool in ["画面裁切", "创意片头"]:
            page.get_by_role("article", name="原片", exact=True).click()
            page.get_by_role("button", name="全部功能", exact=True).click()
            panel = page.get_by_role("dialog" if width < 700 else "region", name="全部功能")
            expect(panel.locator(".tv-tool-card")).to_have_count(18)
            expect(panel.get_by_role("button", name="角色造型室", exact=True)).to_be_enabled()
            expect(panel.get_by_role("button", name="逐帧拉片", exact=True)).to_be_enabled()
            expect(panel.get_by_role("button", name="剧本设定器", exact=True)).to_be_enabled()
            expect(panel.get_by_role("button", name="视频提示词反推", exact=True)).to_be_disabled()
            expect(panel.locator("h3").filter(has_text="视频编辑")).to_be_visible()
            panel.get_by_role("button", name=tool, exact=True).click()
            editor = page.get_by_role("dialog", name="视频编辑")
            expect(editor.get_by_role("button", name=tool, exact=True)).to_have_attribute(
                "aria-pressed", "true"
            )
            if tool == "画面裁切":
                editor.get_by_text("1:1", exact=True).click()
                expect(editor.get_by_label("输出尺寸")).to_have_text("48 × 48 px")
                set_range(editor, 0.38, 1.38)
                editor.screenshot(path=tmp_path / "crop.png", animations="disabled")
                expected = (48, 48, 1000)
            else:
                editor.get_by_role("textbox", name="片头标题").fill("旅程")
                editor.get_by_role("button", name="选择封面", exact=True).click()
                page.get_by_role("button", name="使用 封面.png", exact=True).click()
                editor.get_by_role("button", name="叠加角标", exact=True).click()
                page.get_by_role("button", name="使用 角标.png", exact=True).click()
                editor.get_by_role("button", name="选择配乐", exact=True).click()
                page.get_by_role("button", name="使用 片头.wav", exact=True).click()
                editor.screenshot(path=tmp_path / "intro.png", animations="disabled")
                editor.get_by_role("button", name="预览片头").click()
                preview = editor.locator(".video-preview video")
                expect(preview).to_be_visible(timeout=12000)
                expect(preview).to_have_js_property("videoWidth", 64)
                assert preview.evaluate("v=>v.duration") == pytest.approx(3.5, abs=0.09)
                editor.screenshot(path=tmp_path / "intro-preview.png", animations="disabled")
                editor.get_by_role("button", name="退出预览").click()
                expected = (64, 48, 4000)
            assert editor.locator(".media-edit-body").evaluate("e=>e.scrollWidth <= e.clientWidth")
            graph = save_graph_edit(page, editor, "新建节点并连线", path)
            result = graph["nodes"][-1]
            assert graph["edges"][-1]["source"] == video["id"]
            assert graph["edges"][-1]["target"] == result["id"]
            media = (
                client.get(f"/api/v1/assets/{result['assetId']}").raise_for_status().json()["media"]
            )
            assert (media["width"], media["height"]) == expected[:2]
            assert media["durationMs"] == pytest.approx(expected[2], abs=90)
            assert media["hasAudio"] is True
            if tool == "创意片头":
                output = tmp_path / "intro.mp4"
                output.write_bytes(client.get(media["video"]).raise_for_status().content)
                opening = Image.frombytes("RGB", (64, 48), read_frame(settings, output))
                assert opening.getpixel((4, 4))[0] > 220
                assert opening.getpixel((56, 7))[1] > 220
                assert read_frame(settings, output, 3)[2] > 220
        assert client.get(source["media"]["video"]).content == small_mp4


def test_rotated_silent_video_tools(tv_site, web_engine, settings, tmp_path):
    origin, auth, _, client = tv_site
    original = tmp_path / "original.mp4"
    upright = tmp_path / "upright.mp4"
    subprocess.run(
        [
            settings.ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=red:s=96x64:r=25:d=1,drawbox=x=48:w=48:h=64:c=blue:t=fill",
            "-c:v",
            "libx264",
            str(original),
        ],
        check=True,
    )
    subprocess.run(
        [
            settings.ffmpeg,
            "-v",
            "error",
            "-display_rotation",
            "90",
            "-i",
            str(original),
            "-c",
            "copy",
            str(upright),
        ],
        check=True,
    )
    asset = upload_edit_source(client, "竖屏.mp4", upright.read_bytes())
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1280, 800, service_workers="block")
        page.set_default_timeout(8000)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        source = node("video", name="竖屏", assetId=asset["id"])
        save_canvas(client, client.get(path).json(), [source]).raise_for_status()
        page.reload()
        for mode in ("画面裁切", "创意片头"):
            page.get_by_role("article", name="竖屏", exact=True).click()
            editor = open_editor(page, "视频编辑")
            editor.get_by_role("button", name=mode, exact=True).click()
            if mode == "画面裁切":
                expect(editor.get_by_label("输出尺寸")).to_have_text("64 × 96 px")
                editor.locator('[data-handle="left"]').press("Shift+ArrowRight")
                expect(editor.get_by_label("输出尺寸")).to_have_text("44 × 96 px")
                expected = (44, 96, 1000)
            else:
                editor.get_by_role("combobox", name="片头时长").click()
                page.get_by_role("option", name="1 秒", exact=True).click()
                expected = (64, 96, 2000)
            editor.screenshot(path=tmp_path / f"vertical-{mode}.png", animations="disabled")
            graph = save_graph_edit(page, editor, "新建节点并连线", path)
            result = graph["nodes"][-1]
            media = (
                client.get(f"/api/v1/assets/{result['assetId']}").raise_for_status().json()["media"]
            )
            assert (media["width"], media["height"]) == expected[:2]
            assert media["durationMs"] == pytest.approx(expected[2], abs=70)
            assert media["hasAudio"] is False
            # 旋转信息应只应用一次。上半部蓝色，下半部红色。
            rendered = tmp_path / "vertical.mp4"
            rendered.write_bytes(client.get(media["video"]).raise_for_status().content)
            pixels = read_frame(settings, rendered)
            assert pixels[2] > 220 and pixels[-3] > 220


def test_video_frame_and_clip_from_tv(tv_site, web_engine, settings, tmp_path):
    origin, auth, _, client = tv_site
    sample = tmp_path / "shots.mp4"
    subprocess.run(
        [
            settings.ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=red:s=96x64:r=25:d=2,drawbox=c=blue:t=fill:enable='gte(t,1)'",
            "-f",
            "lavfi",
            "-i",
            "sine=duration=2",
            "-c:v",
            "libx264",
            "-g",
            "25",
            "-c:a",
            "aac",
            str(sample),
        ],
        check=True,
    )
    source = upload_edit_source(client, "镜头.mp4", sample.read_bytes())
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1280, 800, service_workers="block")
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        tv = client.get(path).json()
        video_node = node("video", name="镜头", assetId=source["id"])
        save_canvas(client, tv, [video_node]).raise_for_status()
        page.reload()
        card = page.get_by_role("article", name="镜头", exact=True)
        for jump, target_color in [("当前帧", 2), ("尾帧", 2), ("首帧", 0)]:
            if jump == "当前帧":
                card.dblclick()
                preview = page.locator(".tv-preview video")
                expect(preview).to_have_js_property("videoWidth", 96)
                preview.evaluate("""v=>new Promise(resolve=>{
                    v.pause();
                    v.addEventListener('seeked',()=>resolve(),{once:true});
                    v.currentTime=1.25;
                })""")
                page.keyboard.press("Escape")
                expect(preview).to_have_count(0)
            else:
                card.click()
            page.get_by_role("button", name="视频工具", exact=True).click()
            panel = page.get_by_role("region", name="全部功能")
            panel.get_by_role("button", name="片段截图", exact=True).click()
            panel.get_by_role("button", name=jump, exact=True).click()
            editor = page.get_by_role("dialog", name="视频编辑")
            if jump == "当前帧":
                expect(editor.locator("video")).to_have_js_property("currentTime", 1.25)
            with page.expect_response(
                lambda r: r.url.endswith(path) and r.request.method == "PUT"
            ) as saved:
                editor.get_by_role("button", name="新建节点并连线", exact=True).click()
            graph = saved.value.json()["graph"]
            frame = graph["nodes"][-1]
            assert frame["kind"] == "image"
            assert (
                graph["edges"][-1]["source"] == video_node["id"]
                and graph["edges"][-1]["target"] == frame["id"]
            )
            png = client.get(f"/api/v1/assets/{frame['assetId']}/file").raise_for_status().content
            with Image.open(BytesIO(png)) as image:
                assert image.size == (96, 64) and image.getpixel((40, 30))[target_color] > 220
            expect(editor).not_to_be_visible()
        card.click()
        page.get_by_role("button", name="视频工具", exact=True).click()
        page.get_by_role("button", name="片段截取", exact=True).click()
        editor = page.get_by_role("dialog", name="视频编辑")
        expect(editor.get_by_role("button", name="裁片段", exact=True)).to_have_attribute(
            "aria-pressed", "true"
        )
        editor.get_by_role("button", name="取帧", exact=True).click()
        rail = editor.locator(".media-edit-filmstrip")
        expect(rail.locator(".media-filmstrip-frames img:last-child")).to_be_visible()
        # 两端的缩略图须来自原片对应时刻，不能重复使用封面。
        colors = rail.locator("img").evaluate_all("""async images => {
          const ctx = document.createElement('canvas').getContext('2d');
          return Promise.all([images[0], images.at(-1)].map(async img => {
            await img.decode();
            ctx.drawImage(img, 0, 0, 1, 1);
            return [...ctx.getImageData(0, 0, 1, 1).data];
          }));
        }""")
        assert colors[0][0] > 220 and colors[1][2] > 220
        box = rail.bounding_box()
        rail.click(position={"x": round(box["width"] * 0.2), "y": box["height"] / 2})
        editor.get_by_role("button", name="设为起点", exact=True).click()
        start = editor.get_by_role("spinbutton", name="起点（秒）")
        end = editor.get_by_role("spinbutton", name="终点（秒）")
        assert float(start.input_value()) == pytest.approx(0.4, abs=0.01)
        rail.click(position={"x": round(box["width"] * 0.7), "y": box["height"] / 2})
        page.keyboard.press("o")
        assert float(end.input_value()) == pytest.approx(1.4, abs=0.01)
        bounds = (start.input_value(), end.input_value())
        rail.click(position={"x": round(box["width"] * 0.5), "y": box["height"] / 2})
        for mode in ["取帧", "裁片段"]:
            editor.get_by_role("button", name=mode, exact=True).click()
            assert editor.locator("video").evaluate("v => v.currentTime") == pytest.approx(
                1.0, abs=0.01
            )
        assert (start.input_value(), end.input_value()) == bounds

        # 拖动手柄跟随对应边界，保留另一端。在时间输入框内打字不应触发标记。
        handle = editor.get_by_role("slider", name="起点（秒）").bounding_box()
        y = handle["y"] + handle["height"] / 2
        page.mouse.move(handle["x"] + handle["width"] / 2, y)
        page.mouse.down()
        page.mouse.move(box["x"] + box["width"] * 0.3, y, steps=4)
        page.mouse.up()
        assert float(start.input_value()) == pytest.approx(0.6, abs=0.01)
        assert editor.locator("video").evaluate("v => v.currentTime") == pytest.approx(
            float(start.input_value()), abs=0.001
        )
        rail.click(position={"x": round(box["width"] / 2), "y": box["height"] / 2})
        start.press("o")
        assert end.input_value() == bounds[1]
        set_range(editor, 0.4, 1.4)
        editor.screenshot(path=tmp_path / "video-trim.png", animations="disabled")
        graph = save_graph_edit(page, editor, "覆盖原节点", path)
        result = next(item for item in graph["nodes"] if item["id"] == video_node["id"])
        assert len(graph["edges"]) == 3 and result["assetId"] != source["id"]
        info = client.get(f"/api/v1/assets/{result['assetId']}").raise_for_status().json()
        assert info["media"]["durationMs"] == pytest.approx(1000, abs=65)
        assert info["media"]["hasAudio"] is True
        clipped = tmp_path / "cut.mp4"
        clipped.write_bytes(client.get(info["media"]["video"]).raise_for_status().content)
        for at, color in [("0.2", 0), ("0.8", 2)]:
            assert read_frame(settings, clipped, at)[color] > 220
        assert client.get(source["media"]["video"]).content == sample.read_bytes()


@pytest.mark.parametrize("small_mp4", [True], indirect=True)
def test_video_marks_while_playing_from_mobile_library(tv_site, web_engine, small_mp4, tmp_path):
    origin, auth, _, client = tv_site
    upload_edit_source(client, "边播边剪.mp4", small_mp4)
    with web_engine.launch() as browser:
        page = browser.new_page(
            base_url=origin,
            viewport={"width": 320, "height": 780},
            locale="zh-CN",
            has_touch=True,
            service_workers="block",
        )
        assert page.request.post("/api/v1/auth/login", data=auth, headers={"Origin": origin}).ok
        page.goto("/workspace/assets")
        page.get_by_role("button", name="预览 边播边剪.mp4", exact=True).tap()
        editor = open_editor(page, "视频编辑")
        rail = editor.locator(".media-edit-filmstrip")
        expect(rail.locator(".media-filmstrip-frames img:last-child")).to_be_visible()
        box = rail.bounding_box()
        uploads = []
        page.on(
            "request",
            lambda r: (
                uploads.append(r.url) if "/api/v1/assets/" in r.url and r.method == "PUT" else None
            ),
        )
        mark_in = editor.get_by_role("button", name="设为起点", exact=True)
        mark_out = editor.get_by_role("button", name="设为终点", exact=True)
        before = mark_out.bounding_box()
        assert abs(mark_in.bounding_box()["y"] - before["y"]) < 1
        rail.tap(position={"x": round(box["width"] / 4), "y": box["height"] / 2})
        editor.get_by_role("button", name="播放", exact=True).tap()
        mark_in.tap()
        expect(editor.get_by_role("button", name="暂停", exact=True)).to_be_visible()
        assert mark_out.bounding_box() == pytest.approx(before, abs=1)
        start = float(editor.get_by_role("spinbutton", name="起点（秒）").input_value())
        assert start >= 0.49
        page.wait_for_function(
            "n => document.querySelector('.media-edit-video video').currentTime > n",
            arg=start + 0.2,
        )
        mark_out.tap()
        end = float(editor.get_by_role("spinbutton", name="终点（秒）").input_value())
        assert end > start + 0.2
        expect(editor.get_by_role("button", name="播放", exact=True)).to_be_visible()
        # 在选区外浏览不影响导出。再次播放应只回放所选片段。
        rail.tap(position={"x": round(box["width"] * 0.05), "y": box["height"] / 2})
        editor.get_by_role("button", name="播放", exact=True).tap()
        page.wait_for_function(
            """end => {
              const video = document.querySelector('.media-edit-video video');
              return video.paused && Math.abs(video.currentTime - end) < .01;
            }""",
            arg=end,
        )
        expect(editor.get_by_role("button", name="播放", exact=True)).to_be_visible()
        assert editor.evaluate("el => el.scrollWidth === el.clientWidth")
        editor.screenshot(path=tmp_path / "video-mobile.png", animations="disabled")
        assert not uploads
        with page.expect_response(
            lambda r: "/api/v1/assets/" in r.url and r.request.method == "PUT"
        ) as saved:
            editor.get_by_role("button", name="另存为新素材", exact=True).tap()
        asset = saved.value.json()
        expect(editor).not_to_be_visible()
        assert len(uploads) == 1
        assert asset["media"]["durationMs"] == pytest.approx((end - start) * 1000, abs=65)


def test_text_nodes_from_tv(tv_site, web_engine):
    origin, auth, _, client = tv_site
    upload_edit_source(client, "补录台词.txt", "最后一句".encode())
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 390, 800, mobile=True, service_workers="block")
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        tv = client.get(path).json()
        source = node("text", name="台词", x=20, y=260, text="第一句\n第二句\n\n第三句")
        save_canvas(client, tv, [source]).raise_for_status()
        page.reload()
        card = page.get_by_role("article", name="台词", exact=True)
        card.click()
        editor = open_editor(page, "文本拆段")
        editor.get_by_role("button", name="全屏", exact=True).click()
        expect(editor).to_have_attribute("data-fullscreen", "true")
        page.keyboard.press("Escape")
        expect(editor).to_have_attribute("data-fullscreen", "false")
        editor.get_by_role("button", name="按行拆段", exact=True).click()
        graph = save_graph_edit(page, editor, "新建 3 个节点并连线", path)
        parts = graph["nodes"][1:]
        assert [n["text"] for n in parts] == ["第一句", "第二句", "第三句"]
        assert all(n["kind"] == "text" and not n["assetId"] for n in parts)
        assert [(e["source"], e["target"]) for e in graph["edges"]] == [
            (source["id"], n["id"]) for n in parts
        ]
        page.reload()
        card.click()
        editor = open_editor(page, "文本拆段")
        editor.get_by_role("radio", name="第三句", exact=True).check()
        graph = save_graph_edit(page, editor, "用选中段覆盖原节点", path)
        assert graph["nodes"][0]["id"] == source["id"] and graph["nodes"][0]["text"] == "第三句"
        assert len(graph["nodes"]) == 4 and len(graph["edges"]) == 3
        actions = page.get_by_role("region", name="节点操作", exact=True)
        actions.get_by_role("button", name="从资产库选择", exact=True).click()
        with page.expect_response(
            lambda r: r.url.endswith(path) and r.request.method == "PUT"
        ) as saved:
            page.get_by_role("button", name="使用 补录台词.txt", exact=True).click()
        graph = saved.value.json()["graph"]
        assert graph["nodes"][0]["text"] == "最后一句" and graph["nodes"][0]["assetId"] is None
        assert len(graph["edges"]) == 3


def test_waveform_and_text_from_team_library(tv_site, web_engine, sample_audio, tmp_path):
    origin, auth, _, client = tv_site
    team = client.post("/api/v1/teams", json={"name": "剪辑组"}).raise_for_status().json()
    prefix = f"/api/v1/teams/{team['id']}"
    original = sample_audio("wav", 2)
    upload_edit_source(client, "录音.wav", original, prefix)
    upload_edit_source(client, "脚本.txt", "第一段\r\n\r\n  保留缩进\r\n第二行".encode(), prefix)
    with web_engine.launch() as browser:
        page = browser.new_page(
            base_url=origin,
            viewport={"width": 320, "height": 780},
            locale="zh-CN",
            has_touch=True,
            service_workers="block",
        )
        assert page.request.post("/api/v1/auth/login", data=auth, headers={"Origin": origin}).ok
        page.add_init_script("""
          localStorage.setItem('comfyshop.glass', '100');
          localStorage.setItem('comfyshop.radius', '16px');
        """)
        page.goto("/workspace/assets")
        open_space_picker(page).get_by_role("button", name="剪辑组", exact=True).click()
        page.get_by_role("button", name="预览 录音.wav", exact=True).click()
        editor = open_editor(page, "音频剪辑")
        expect(editor.locator(".playback-waveform")).to_be_visible()
        wave_box = editor.locator(".playback-waveform").bounding_box()
        assert wave_box == pytest.approx(
            editor.locator(".media-edit-waveform").bounding_box(), abs=1
        )
        expect(editor.locator(".playback-waveform path:visible")).to_have_count(1)
        rail = editor.locator(".media-edit-waveform")
        expect(rail).to_have_css("border-top-left-radius", "16px")
        expect(rail).not_to_have_css("backdrop-filter", "none")
        assert editor.locator(".media-edit-body").evaluate(
            "el => el.scrollWidth === el.clientWidth"
        )
        set_range(editor, 0.25, 0.75)
        editor.screenshot(path=tmp_path / "audio-mobile.png", animations="disabled")
        editor.get_by_role("button", name="选区静音", exact=True).click()
        editor.get_by_role("button", name="试听结果", exact=True).click()
        expect(editor.get_by_role("button", name="暂停", exact=True)).to_be_visible()
        with page.expect_response(
            lambda r: prefix + "/assets/" in r.url and r.request.method == "PUT"
        ) as saved:
            editor.get_by_role("button", name="另存为新素材", exact=True).click()
        asset = saved.value.json()
        edited = client.get(asset["media"]["src"]).raise_for_status().content
        with wave.open(BytesIO(edited)) as wav, wave.open(BytesIO(original)) as before:
            assert wav.getnframes() == before.getnframes()
            rate = wav.getframerate()
            assert rate == before.getframerate()
            assert any(wav.readframes(rate // 4))
            assert not any(wav.readframes(rate // 2))
            assert any(wav.readframes(rate // 4))
        page.goto("/workspace/assets")
        page.get_by_role("button", name="预览 脚本.txt", exact=True).click()
        editor = open_editor(page, "文本拆段")
        expect(editor.get_by_role("heading", name="拆分结果（2 段）")).to_be_visible()
        editor.screenshot(path=tmp_path / "text-mobile.png", animations="disabled")
        editor.get_by_role("button", name="分别保存 2 段", exact=True).click()
        expect(editor).not_to_be_visible()
        parts = client.get(
            "/api/v1/assets", params={"workspace_team": team["id"], "kind": "text"}
        ).json()["items"]
        assert sorted(
            client.get(p["media"]["src"]).text for p in parts if p["filename"] != "脚本.txt"
        ) == ["  保留缩进\n第二行", "第一段"]


def stereo_audio():
    rate = 16000
    samples = b"".join(struct.pack("<hh", i, -i) for i in range(rate))
    stream = BytesIO()
    with wave.open(stream, "wb") as wav:
        wav.setparams((2, 2, rate, 0, "NONE", ""))
        wav.writeframes(samples)
    return rate, samples, stream.getvalue()


@pytest.mark.parametrize("width", [1280, 360])
def test_audio_split_tool(tv_site, web_engine, width, tmp_path):
    origin, auth, _, client = tv_site
    rate, samples, content = stereo_audio()
    asset = upload_edit_source(client, "分段.wav", content)
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, width, 800, service_workers="block")
        page.set_default_timeout(8000)
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        if width > 700:
            source = node("audio", name="原音", x=40, y=280, assetId=asset["id"])
            save_canvas(client, client.get(path).json(), [source]).raise_for_status()
            page.reload()
            page.get_by_role("article", name="原音", exact=True).click(position={"x": 6, "y": 28})
            page.get_by_role("button", name="音频工具", exact=True).click()
        else:
            page.get_by_role("button", name="全部功能", exact=True).click()
            page.get_by_label("搜索功能").fill("切分")
        page.get_by_role("button", name="自定义切分", exact=True).click()
        if width <= 700:
            page.get_by_role("button", name="使用 分段.wav", exact=True).click()
            expect(page.locator(".tv-save-status")).to_have_text("已保存")
        editor = page.get_by_role("dialog", name="音频剪辑")
        rail = editor.locator(".media-edit-waveform")
        expect(rail).to_be_visible()
        box = rail.bounding_box()
        for fraction in (0.75, 0.25, 0.5):
            rail.click(position={"x": round(box["width"] * fraction), "y": box["height"] / 2})
            editor.get_by_role("button", name="添加切点", exact=True).click()
        editor.get_by_role("button", name="撤销", exact=True).click()
        expect(rail.locator(".media-edit-cut")).to_have_count(2)
        editor.screenshot(path=tmp_path / "split.png", animations="disabled")
        assert editor.locator(".media-edit-body").evaluate("e=>e.scrollWidth <= e.clientWidth")
        editor.get_by_role("button", name="试听本段", exact=True).click()
        expect(editor.get_by_role("button", name="暂停", exact=True)).to_be_visible()
        with page.expect_response(
            lambda r: r.url.endswith(path) and r.request.method == "PUT"
        ) as saved:
            editor.get_by_role("button", name="新建 3 个节点并连线", exact=True).click()
        graph = saved.value.json()["graph"]
        assert len(graph["nodes"]) == 4 and len(graph["edges"]) == 3
        assert graph["nodes"][0]["assetId"] == asset["id"]
        assert {edge["source"] for edge in graph["edges"]} == {graph["nodes"][0]["id"]}
        joined = bytearray()
        for item in graph["nodes"][1:]:
            audio = client.get(f"/api/v1/assets/{item['assetId']}/file").raise_for_status().content
            with wave.open(BytesIO(audio)) as wav:
                assert wav.getframerate() == rate and wav.getnchannels() == 2
                joined.extend(wav.readframes(rate))
        assert joined == samples
        page.get_by_role("button", name="撤销", exact=True).click()
        expect(page.locator(".react-flow__node")).to_have_count(1)


def test_audio_clip_nodes_from_tv(tv_site, web_engine):
    origin, auth, _, client = tv_site
    rate, samples, content = stereo_audio()
    asset = upload_edit_source(client, "立体声.wav", content)
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1280, 800, service_workers="block")
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        source = node("audio", name="对白", x=40, y=280, assetId=asset["id"])
        save_canvas(client, client.get(path).json(), [source]).raise_for_status()
        page.reload()
        for operation, action in [("删除选区", "新建节点并连线"), ("保留选区", "覆盖原节点")]:
            # 点击播放器左侧的空白，避开节点左上角的缩放手柄。
            page.get_by_role("article", name="对白", exact=True).click(position={"x": 6, "y": 28})
            page.get_by_role("button", name="音频工具", exact=True).click()
            page.get_by_role("button", name="音频截取", exact=True).click()
            editor = page.get_by_role("dialog", name="音频剪辑")
            set_range(editor, 0.25, 0.5)
            editor.get_by_role("button", name=operation, exact=True).click()
            graph = save_graph_edit(page, editor, action, path)
            assert len(graph["nodes"]) == 2 and len(graph["edges"]) == 1
            assert (
                graph["edges"][0]["source"] == source["id"]
                and graph["edges"][0]["target"] == graph["nodes"][1]["id"]
            )
            keep = operation == "保留选区"
            item = graph["nodes"][0 if keep else 1]
            audio = client.get(f"/api/v1/assets/{item['assetId']}/file").raise_for_status().content
            with wave.open(BytesIO(audio)) as wav:
                assert wav.getframerate() == rate and wav.getnchannels() == 2
                assert wav.readframes(rate) == (
                    samples[rate : 2 * rate] if keep else samples[:rate] + samples[2 * rate :]
                )


def test_audio_speed_and_pitch_from_tv(tv_site, web_engine, sample_audio, tmp_path):
    origin, auth, _, client = tv_site
    original = sample_audio("wav", 4)
    asset = upload_edit_source(client, "测试信号.wav", original)
    with web_engine.launch() as browser:
        page = tv_page(browser, origin, auth, 1280, 800, service_workers="block")
        path = "/api/v1/tvs/" + page.url.rsplit("/", 1)[-1]
        source = node("audio", name="变速", x=40, y=280, assetId=asset["id"])
        save_canvas(client, client.get(path).json(), [source]).raise_for_status()
        page.reload()
        for speed, pitch, duration, hz in [
            ("2×", "保持音高", 1, 440),
            ("0.5×", "随速度变调", 4, 220),
        ]:
            page.get_by_role("article", name="变速", exact=True).click(position={"x": 6, "y": 28})
            page.get_by_role("button", name="音频工具", exact=True).click()
            page.get_by_role("button", name="变速", exact=True).click()
            expect(page.get_by_role("option", name="2×", exact=True)).to_be_visible()
            page.keyboard.press("Escape")
            editor = page.get_by_role("dialog", name="音频剪辑")
            rail = editor.locator(".media-edit-waveform")
            box = rail.bounding_box()
            rail.click(position={"x": round(box["width"] / 4), "y": box["height"] / 2})
            page.keyboard.press("i")
            start = editor.get_by_role("spinbutton", name="起点（秒）")
            end = editor.get_by_role("spinbutton", name="终点（秒）")
            assert float(start.input_value()) == pytest.approx(1, abs=0.01)
            rail.click(position={"x": round(box["width"] / 2), "y": box["height"] / 2})
            assert float(end.input_value()) == 4
            page.keyboard.press("Space")
            expect(editor.get_by_role("button", name="暂停", exact=True)).to_be_visible()
            page.wait_for_function(
                """() => Number(document.querySelector('.media-edit-seek [role=slider]')
                    .getAttribute('aria-valuenow')) > 2.1"""
            )
            page.keyboard.press("o")
            expect(editor.get_by_role("button", name="播放原音", exact=True)).to_be_visible()
            assert float(end.input_value()) >= 2.1
            set_range(editor, 1, 3)
            editor.get_by_role("combobox", name="变速").click()
            page.get_by_role("option", name=speed, exact=True).click()
            pitch_control = editor.get_by_role("combobox", name="音高")
            expect(pitch_control).to_have_text("保持音高")
            if pitch != "保持音高":
                pitch_control.click()
                page.get_by_role("option", name=pitch, exact=True).click()
            expect(editor.get_by_text(f"0:0{duration}.000 · WAV")).to_be_visible()
            editor.get_by_role("button", name="试听结果", exact=True).click()
            page.wait_for_function(
                """() => {
                  const t = Number(document.querySelector('.media-edit-seek [role=slider]')
                    .getAttribute('aria-valuenow'));
                  return t > 1.02 && t < 2.9;
                }"""
            )
            editor.get_by_role("button", name="暂停", exact=True).click()
            editor.screenshot(path=tmp_path / f"audio-{speed}.png", animations="disabled")
            graph = save_graph_edit(page, editor, "新建节点并连线", path)
            result = graph["nodes"][-1]
            assert graph["edges"][-1]["target"] == result["id"]
            data = client.get(f"/api/v1/assets/{result['assetId']}/file").raise_for_status().content
            with wave.open(BytesIO(data)) as wav, wave.open(BytesIO(original)) as before:
                rate = wav.getframerate()
                assert rate == before.getframerate() and wav.getnchannels() == 1
                assert wav.getnframes() == rate * duration
                # 从测试信号中部取半秒，按正向过零次数核对两种变速的实际音高。
                wav.setpos((wav.getnframes() - rate // 2) // 2)
                samples = struct.unpack(f"<{rate // 2}h", wav.readframes(rate // 2))
                crossings = sum(a <= 0 < b for a, b in pairwise(samples))
                assert crossings * 2 == pytest.approx(hz, abs=6)


@pytest.mark.parametrize("width", [390, 1280])
def test_text_editor_limits_from_library(tv_site, web_engine, width):
    origin, auth, _, client = tv_site
    original = upload_edit_source(client, "长文本.txt", b"x" * 300_000)
    upload_edit_source(client, "多行.txt", ("短句\n" * 3000).encode())
    with web_engine.launch() as browser:
        page = browser.new_page(
            base_url=origin,
            viewport={"width": width, "height": 800},
            locale="zh-CN",
            service_workers="block",
        )
        assert page.request.post("/api/v1/auth/login", data=auth, headers={"Origin": origin}).ok
        page.goto("/workspace/assets")
        page.get_by_role("button", name="预览 长文本.txt", exact=True).click()
        editor = open_editor(page, "文本拆段")
        expect(editor.get_by_role("alert")).to_have_text("文本超过 65,536 字符")
        expect(editor.get_by_role("textbox")).to_have_count(0)
        editor.get_by_role("button", name="关闭", exact=True).click()
        assert len(client.get(original["media"]["src"]).content) == 300_000
        page.goto("/workspace/assets")
        page.get_by_role("button", name="预览 多行.txt", exact=True).click()
        editor = open_editor(page, "文本拆段")
        editor.get_by_role("button", name="按行拆段", exact=True).click()
        expect(editor.get_by_role("alert")).to_contain_text("每次最多拆分 100 段")
        expect(editor.get_by_role("listitem")).to_have_count(0)
        expect(editor.get_by_role("button", name="分别保存 3000 段")).to_be_disabled()
        assert editor.evaluate("el => el.scrollWidth === el.clientWidth")
        editor.get_by_role("textbox").fill("甲\n乙")
        expect(editor.get_by_role("listitem")).to_have_count(2)
        expect(editor.get_by_role("button", name="分别保存 2 段")).to_be_enabled()
