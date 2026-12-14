"""用已打包的客户端复跑精选案例或录制双语演示。只向明确指定的本机 ComfyUI 提交。"""

import argparse
import hashlib
import json
import subprocess
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory

from desktop_session import running_desktop
from playwright.sync_api import BrowserContext, Locator, Page, expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VIEW = {"width": 1440, "height": 900}


def button(page: Page | Locator, label: str) -> Locator:
    return page.get_by_role("button", name=label, exact=True)


def tab(page: Page, label: str) -> None:
    page.get_by_role("tab", name=label, exact=True).click()


def card(page: Page, title: str) -> Locator:
    return page.locator("button.media-card-open").filter(has_text=title).first


def submit(page: Page) -> dict:
    def task(request):
        return request.method == "POST" and request.url.endswith("/api/v1/tasks")

    sent = []

    def observe(request):
        if task(request):
            sent.append(request)

    page.on("request", observe)
    try:
        with page.expect_response(lambda response: task(response.request)) as reply:
            button(page, "生成").last.click()
        if not reply.value.ok:
            raise RuntimeError(f"提交失败，HTTP {reply.value.status}")
        expect(page.locator('.generation-summary[data-status="succeeded"]')).to_be_visible(
            timeout=180000
        )
        if len(sent) != 1:
            raise RuntimeError(f"预期一次提交，实际 {len(sent)} 次")
        return reply.value.json()
    finally:
        page.remove_listener("request", observe)


def run_sample(page: Page, source: Path, flow: dict, sample: dict) -> dict:
    """走工作流表单，校验下载并用包内 FFmpeg 对解码内容取摘要。"""
    page.goto("/")
    card(page, flow["title"]["zh"]).click()
    controls = page.locator("form.run-fields input[type=file]")
    names = list(sample["inputs"].values())
    expect(controls).to_have_count(len(names), timeout=20000)
    for i, name in enumerate(names):
        controls.nth(i).set_input_files(source / name)
    begin = time.monotonic()
    result = submit(page)
    api = page.context.request
    (execution,) = api.get("/api/v1/executions", params={"task_id": result["id"]}).json()["items"]
    (artifact,) = api.get("/api/v1/artifacts", params={"execution_id": execution["id"]}).json()[
        "items"
    ]
    raw = api.get("/api/v1/artifacts/" + artifact["id"] + "/file", fail_on_status_code=True).body()
    seconds = round(time.monotonic() - begin, 2)
    if not raw or hashlib.sha256(raw).hexdigest() != artifact["sha256"]:
        raise RuntimeError("输出原件校验失败")
    ffmpeg = source.parent / "media" / ("ffmpeg.exe" if sys.platform == "win32" else "ffmpeg")
    decoded = (
        subprocess.check_output(
            [
                ffmpeg,
                "-nostdin",
                "-v",
                "error",
                "-xerror",
                "-i",
                "pipe:0",
                "-f",
                "hash",
                "-hash",
                "sha256",
                "pipe:1",
            ],
            input=raw,
        )
        .decode("ascii")
        .strip()
        .removeprefix("SHA256=")
    )
    if len(decoded) != 64 or decoded == hashlib.sha256(b"").hexdigest():
        raise RuntimeError("未解码出有效媒体")
    return {
        "type": artifact["contentType"],
        "bytes": len(raw),
        "seconds": seconds,
        "sha256": artifact["sha256"],
        "decodedSha256": decoded,
    }


def verify(
    ctx: BrowserContext,
    base: str,
    source: Path,
    only: list[str],
    all_samples: bool,
    report: Path | None,
    strict: bool,
) -> None:
    """可选落盘逐条记录。中途失败保留前面结果，不把会话、任务或主机信息写入报告。"""
    page = ctx.new_page()
    token = ctx.request.get("/api/v1/auth/session").json()["csrfToken"]
    library = ctx.request.get("/_desktop/cases").json()
    keys = only or list(library["workflows"])
    if set(keys).difference(library["workflows"]):
        raise ValueError("清单中不存在指定工作流")
    for case in library["cases"]:
        if set(case["workflows"]).intersection(keys):
            ctx.request.post(
                "/_desktop/cases/" + case["id"],
                headers={"X-CSRF-Token": token, "Origin": base},
                fail_on_status_code=True,
            )
    if report:
        report.parent.mkdir(parents=True, exist_ok=True)
        report.touch(exist_ok=False)
    for key in keys:
        flow = library["workflows"][key]
        for sample in flow["samples"] if all_samples else flow["samples"][:1]:
            entry = {"workflow": key, "sample": sample["file"], "inputs": sample["inputs"]}
            print(key, sample["file"], flush=True)
            try:
                entry.update(run_sample(page, source, flow, sample))
                matches = entry["decodedSha256"] == sample["decodedSha256"]
                entry["matchesReference"] = matches
                if strict and not matches:
                    raise RuntimeError(f"{sample['file']} 与参考解码结果不同")
                print(key, entry["type"], entry["bytes"], "OK" if matches else "需复核", flush=True)
            except Exception as error:
                entry["error"] = type(error).__name__
                raise
            finally:
                if report:
                    with report.open("a", encoding="utf-8") as out:
                        print(json.dumps(entry, ensure_ascii=False), file=out)
    page.close()


def timestamp(seconds: int) -> str:
    return f"00:{seconds // 60:02d}:{seconds % 60:02d}.000"


class Tour:
    def __init__(self, page: Page, folder: Path, name: str):
        self.page = page
        self.folder = folder
        self.name = name
        self.start = time.monotonic()
        self.scenes: list[tuple[float, float, int, str, str]] = []

    @contextmanager
    def scene(self, seconds: int, zh: str, en: str) -> Iterator[None]:
        print(self.name, zh, flush=True)
        begin = time.monotonic()
        # 留出点击前的画面，剪辑时不把下一步的加载过程停在上一个镜头末尾。
        self.page.wait_for_timeout(650)
        yield
        self.page.wait_for_timeout(1500)
        self.scenes.append((begin - self.start, time.monotonic() - self.start, seconds, zh, en))

    def still(self, name: str) -> None:
        self.page.wait_for_timeout(700)
        if self.page.evaluate("document.documentElement.scrollWidth > innerWidth"):
            raise RuntimeError(f"页面超出窗口宽度 {name}")
        self.page.screenshot(
            type="jpeg", path=self.folder / (name + ".jpg"), quality=91, animations="disabled"
        )

    def finish(self) -> None:
        """保留真实交互顺序，压缩等待时间，字幕时间按各段成片长度生成。"""
        video = self.page.video
        self.page.close()
        if not video:
            raise RuntimeError("需要启用 Playwright 视频录制")
        source = video.path()
        filters = []
        cues = {"zh": ["WEBVTT\n"], "en": ["WEBVTT\n"]}
        offset = 0
        for i, (begin, end, length, zh, en) in enumerate(self.scenes):
            factor = min(length / (end - begin), 1.5)
            filters.append(
                f"[0:v]trim=start={begin:.3f}:end={end:.3f},setpts={factor:.5f}*(PTS-STARTPTS),"
                f"fps=24,tpad=stop_mode=clone:stop_duration={length},trim=duration={length},"
                f"setpts=PTS-STARTPTS[s{i}]"
            )
            for lang, text in [("zh", zh), ("en", en)]:
                cues[lang].append(f"{timestamp(offset)} --> {timestamp(offset + length)}\n{text}\n")
            offset += length
        filters.append(
            "".join(f"[s{i}]" for i in range(len(self.scenes)))
            + f"concat=n={len(self.scenes)}:v=1:a=0[out]"
        )
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-y",
                "-i",
                str(source),
                "-filter_complex",
                ";".join(filters),
                "-map",
                "[out]",
                "-c:v",
                "libx264",
                "-pix_fmt",
                "yuv420p",
                "-threads",
                "3",
                "-crf",
                "18",
                "-movflags",
                "+faststart",
                str(self.folder / f"{self.name}.mp4"),
            ],
            check=True,
        )
        for language, lines in cues.items():
            (self.folder / f"{self.name}.{language}.vtt").write_text(
                "\n".join(lines), encoding="utf-8"
            )


def first_run(tour: Tour, source: Path) -> None:
    page = tour.page
    with tour.scene(
        5,
        "启动本机 ComfyUI，打开个人版，查看连接状态。",
        "Start ComfyUI locally and check the connection in Personal.",
    ):
        page.locator('button[title="本机 ComfyUI"]').click()
        expect(page.get_by_label("端口号")).to_be_visible()
        page.wait_for_timeout(1350)
        page.keyboard.press("Escape")
    with tour.scene(6, "在「精选案例」里浏览实测样片。", "Browse real samples in Featured cases."):
        tab(page, "精选案例")
        expect(card(page, "静物换景")).to_be_visible()
        tour.still("cases")
    with tour.scene(
        6,
        "选择「静物换景」，检查透明图片和画布尺寸要求。",
        "Open Still life in sand. Check the PNG and canvas requirements.",
    ):
        card(page, "静物换景").click()
    with tour.scene(
        7,
        "导入个人空间，一次获得项目、素材、工作流和 TV 画布。",
        "Import the project, media, workflow and TV canvas together.",
    ):
        button(page, "导入个人空间").click()
        expect(button(page, "预览 cyan-flask.png")).to_be_visible()
        tour.still("project")
    with tour.scene(5, "打开项目内关联的工作流。", "Open the workflow linked to this project."):
        tab(page, "工作流")
        expect(card(page, "商品换底色")).to_be_visible()
    with tour.scene(
        6, "打开商品换底色，参数来自导入的 API 图。", "The graph supplies the default parameters."
    ):
        card(page, "商品换底色").click()
        expect(page.locator("form.run-fields input[type=file]")).to_have_count(1, timeout=20000)
    with tour.scene(
        6,
        "选一张透明商品图，这里使用案例中的蓝色水瓶。",
        "Choose a transparent product image, such as the blue bottle.",
    ):
        page.locator("form.run-fields input[type=file]").set_input_files(source / "cyan-flask.png")
        expect(button(page, "生成").last).to_be_enabled()
    with tour.scene(
        9,
        "只提交一次。工作机在本机 ComfyUI 执行并回传成品。",
        "Submit once. The worker runs ComfyUI and returns the result.",
    ):
        submit(page)
    with tour.scene(
        5,
        "查看生成结果，检查瓶身边缘和背景。",
        "Check the bottle edges against the new background.",
    ):
        tour.still("generation")
    with tour.scene(
        5,
        "关掉详情，项目中的资料和生成记录会保留。",
        "Close the workflow. Your project and run history are saved.",
    ):
        page.keyboard.press("Escape")
        tab(page, "结果")


def edit(tour: Tour) -> None:
    page = tour.page
    with tour.scene(
        4, "打开「静物换景」中的商品样片。", "Open the vase sample from Still life in sand."
    ):
        button(page, "预览 product-background-3.webp").click()
    with tour.scene(4, "从预览进入图片编辑。", "Choose the image editor from the preview."):
        button(page, "图片编辑").click()
        editor = page.get_by_role("dialog", name="图片编辑", exact=True)
        expect(editor).to_be_visible()
    with tour.scene(
        5, "打开调色面板，给瓶身增加对比度。", "Open color controls and increase contrast."
    ):
        button(editor, "调色").click()
        panel = page.get_by_role("dialog", name="调色", exact=True)
        for _ in range(16):
            panel.get_by_role("slider", name="对比度", exact=True).press("ArrowRight")
    with tour.scene(
        5,
        "逐步调整色温，比较背景与陶釉的变化。",
        "Cool the image and compare the backdrop with the glaze.",
    ):
        for _ in range(24):
            panel.get_by_role("slider", name="色温", exact=True).press("ArrowLeft")
        tour.still("editor")
    with tour.scene(
        5, "另存为新素材，保留原始输入。", "Save a new asset and keep the original input."
    ):
        button(editor, "调色").click()
        button(editor, "另存为新素材").click()
        expect(editor).to_have_count(0)


def storyboard(tour: Tour) -> None:
    page = tour.page
    with tour.scene(
        4, "在精选案例中打开「一封意外的来信」。", "Open An unexpected letter in Featured cases."
    ):
        tab(page, "精选案例")
        card(page, "一封意外的来信").click()
    with tour.scene(
        5,
        "导入两组角色表情、三镜头短片和片头音效。",
        "Import expressions, three-shot clips and opening chimes.",
    ):
        button(page, "导入个人空间").click()
        page.wait_for_url("**/projects/**")
        expect(page.locator("button.media-card-open img").first).to_be_visible()
        page.wait_for_timeout(700)
    with tour.scene(4, "从顶部的 TV 进入分镜。", "Choose TV from the main navigation."):
        page.locator("header").get_by_text("TV", exact=True).click()
        page.get_by_role("link", name="一封意外的来信", exact=True).click()
        expect(button(page, "适合画布")).to_be_visible(timeout=15000)
    with tour.scene(
        5,
        "适合画布，检查表情、画面、声音的输入和连线。",
        "Fit the board and inspect the image and sound connections.",
    ):
        button(page, "适合画布").click()
        tour.still("storyboard")
    with tour.scene(
        5,
        "用保存的画布视角定位三镜头预演。",
        "Use a saved view to focus on the three-shot animatic.",
    ):
        button(page, "画布视角").click()
        page.get_by_text("三镜头节奏预演", exact=True).last.click()
    with tour.scene(
        5,
        "预览真实生成的四秒短片，比较三个表情的节奏。",
        "Preview the rendered four-second cut and compare the reactions.",
    ):
        page.locator('.tv-material-body[data-kind="video"]').first.dblclick()
        preview = page.get_by_role("dialog").locator("video").first
        expect(preview).to_be_visible()
        if preview.evaluate("video => video.paused"):
            preview.evaluate("video => video.play()")
        page.wait_for_timeout(3600)


def spaces(tour: Tour) -> None:
    page = tour.page
    with tour.scene(
        4, "从账号菜单选择「切换空间」。", "Open the space switcher from the account menu."
    ):
        page.locator("header .account-button").click()
        page.get_by_role("menuitem", name="切换空间", exact=True).click()
    with tour.scene(4, "选择内置的 Demo 团队。", "Select the built-in Demo team."):
        button(page, "Demo").click()
        expect(card(page, "人像抠图")).to_be_visible()
    with tour.scene(
        5,
        "团队中的工作流可以查看，本机账号只有读取权限。",
        "Inspect shared workflows with read-only team access.",
    ):
        tour.still("demo")
        page.locator("header").get_by_text("项目", exact=True).click()
        expect(page.get_by_text("浪尖与鸢尾", exact=True).first).to_be_visible()
    with tour.scene(
        4,
        "在当前空间挑选案例，查看工作流和样片。",
        "Choose a case and inspect its workflow and output.",
    ):
        page.locator("header").get_by_text("工作流", exact=True).click()
        tab(page, "精选案例")
        card(page, "浪尖与鸢尾").click()
    with tour.scene(
        6,
        "复制到个人空间后再修改，保留团队原件。",
        "Import a personal copy to edit without changing the team original.",
    ):
        button(page, "导入个人空间").click()
        page.wait_for_url("**/projects/**")
        expect(button(page, "关联参考素材")).to_be_visible()


def record(ctx: BrowserContext, source: Path, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    for name in ("start", "edit", "tv", "spaces"):
        page = ctx.new_page()
        tour = Tour(page, out, name)
        try:
            if name == "edit":
                case = ctx.request.get("/_desktop/cases").json()["copies"]["objects"]
                page.goto("/projects/" + case["projectId"] + "?tab=assets")
                expect(button(page, "预览 product-background-3.webp")).to_be_visible()
            else:
                page.goto("/")
                expect(page.locator('button[title="本机 ComfyUI"]')).to_contain_text(
                    "已连接", timeout=20000
                )
                page.wait_for_function("""
                () => {
                  const images = [...document.querySelectorAll('button.media-card-open img')];
                  return images.length >= 2 && images.every(img=> img.complete && img.naturalWidth);
                }
                """)
                page.wait_for_timeout(1200)
            if name == "start":
                first_run(tour, source)
            elif name == "edit":
                edit(tour)
            elif name == "tv":
                storyboard(tour)
            else:
                spaces(tour)
            tour.finish()
        except Exception:
            if not page.is_closed():
                page.screenshot(path=out / "failed.png")
            raise
    page = ctx.new_page()
    page.set_viewport_size({"width": 390, "height": 844})
    page.goto("/")
    tab(page, "精选案例")
    expect(card(page, "静物换景")).to_be_visible()
    Tour(page, out, "mobile").still("mobile")
    page.close()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["verify", "record"])
    parser.add_argument(
        "--comfy-port", type=int, required=True, help="隔离测试用的本机 ComfyUI 端口"
    )
    parser.add_argument("--bundle", type=Path, default=ROOT / "apps/desktop/runtime")
    parser.add_argument("--output", type=Path, default=ROOT / "dist/showcase")
    parser.add_argument("--workflow", action="append", default=[], help="仅复跑指定工作流，可重复")
    parser.add_argument("--all-samples", action="store_true", help="逐组复跑所选流程的输入")
    parser.add_argument("--report", type=Path, help="逐条写入新的 JSONL 文件")
    parser.add_argument("--strict-reference", action="store_true", help="解码摘要不匹配时失败")
    args = parser.parse_args()
    if args.action == "record" and (
        args.workflow or args.all_samples or args.report or args.strict_reference
    ):
        parser.error("工作流选择、全部样例与报告仅供 verify 使用")
    if not 1 <= args.comfy_port <= 65535:
        parser.error("端口范围为 1–65535")
    bundle = args.bundle.resolve()
    with TemporaryDirectory(prefix="comfyshop-showcase-") as tmp:
        root = Path(tmp)
        (root / "comfyui.json").write_text(json.dumps({"port": args.comfy_port}), encoding="utf-8")
        with running_desktop(bundle, root) as link, sync_playwright() as pw:
            base = link.split("/_launch/")[0]
            browser = pw.chromium.launch()
            options = (
                {"record_video_dir": root / "clips", "record_video_size": VIEW}
                if args.action == "record"
                else {}
            )
            ctx = browser.new_context(base_url=base, locale="zh-CN", viewport=VIEW, **options)
            try:
                ctx.request.get(link, fail_on_status_code=True)
                for _ in range(90):
                    item = ctx.request.get("/api/v1/machines").json()["items"][0]
                    if item["online"] and item["nodeCount"] and item["comfyStatus"] == "idle":
                        break
                    time.sleep(1)
                else:
                    raise RuntimeError("工作机未就绪，请检查本机 ComfyUI 和节点目录")
                if ctx.request.get("/_desktop/comfy").json()["activePort"] != args.comfy_port:
                    raise RuntimeError("连接端口不符")
                ctx.set_default_timeout(18000)
                if args.action == "record":
                    record(ctx, bundle / "starters", args.output)
                else:
                    verify(
                        ctx,
                        base,
                        bundle / "starters",
                        args.workflow,
                        args.all_samples,
                        args.report,
                        args.strict_reference,
                    )
            finally:
                ctx.close()
                browser.close()


if __name__ == "__main__":
    main()
