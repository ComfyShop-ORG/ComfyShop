"""在本地检查静态站点、字幕、下载和中英文窄屏交互，无需访问网络。"""

import json
import zipfile
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlsplit

from curate import digest
from playwright.sync_api import Page, expect, sync_playwright

OUT = Path(__file__).resolve().parents[1] / "apps/web/showcase/dist/site"


class Links(HTMLParser):
    def __init__(self, file: Path):
        super().__init__()
        self.name = file.name
        self.links = []
        self.anchors = set()
        self.feed(file.read_text(encoding="utf-8"))

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        for key, value in attrs:
            if not value:
                continue
            if key == "id":
                self.anchors.add(value)
            if key in {"src", "href", "poster"}:
                url = urlsplit(value)
                if url.scheme:
                    if key != "href" and url.scheme != "data":
                        raise ValueError(f"{self.name} 依赖外部资源 {url.hostname}")
                    continue
                path = unquote(url.path) or self.name
                if not (OUT / path).resolve().is_relative_to(OUT) or not (OUT / path).is_file():
                    raise ValueError(f"{self.name} 缺少 {path}")
                self.links.append((path, unquote(url.fragment)))


def visit(page: Page, name: str) -> None:
    page.goto((OUT / name).as_uri())
    if page.evaluate("document.documentElement.scrollWidth > innerWidth"):
        raise ValueError(f"{name} 溢出视口")


def walkthrough(page: Page, en: bool) -> None:
    visit(page, "en.html" if en else "index.html")
    compare = page.locator('input[type="range"]')
    compare.press("End")
    expect(page.locator(".compare")).to_have_css("--split", "100%")
    cases = page.locator("#cases")
    cases.scroll_into_view_if_needed()
    for index, count in [(1, 4), (2, 3), (0, 7)]:
        cases.locator("button").nth(index).click()
        expect(cases.locator("a.case")).to_have_count(count)
    for button in page.locator("button[data-film]").all():
        button.click()
        player = page.locator("#films video:visible")
        expect(player).to_have_attribute("id", button.get_attribute("data-film") or "")
        expect(player.locator("track[default]")).to_have_attribute("srclang", "en" if en else "zh")
        page.wait_for_function(
            """() => {
          const video = document.querySelector('#films video:not([hidden])');
          return [...video.textTracks].some(t => t.mode === 'showing' && t.cues?.length);
        }""",
            timeout=5000,
        )
    cases.locator('a.case[href*="objects"]').click()
    expect(page.locator("details[open] img")).to_be_visible()
    with page.expect_download() as download:
        page.locator(".primary").click()
    name = download.value.suggested_filename
    if digest(download.value.path()) != digest(OUT / "packs" / name):
        raise ValueError(f"下载校验失败 {name}")
    page.locator(".intro .buttons a").last.click()
    page.locator("aside input").fill("docker")
    expect(page.locator('aside a[href^="deploy"]')).to_be_visible()
    page.locator("aside input").fill("not-a-heading-9876")
    expect(page.locator("#empty")).to_be_visible()


def main() -> None:
    files = {f.name: Links(f) for f in OUT.glob("*.html")}
    for file in files.values():
        for path, fragment in file.links:
            if path in files and fragment and fragment not in files[path].anchors:
                raise ValueError(f"{file.name} 锚点失效 {path}#{fragment}")
    for line in (OUT / "packs/SHA256SUMS").read_text().splitlines():
        expected, name = line.split()
        pack = OUT / "packs" / name
        with zipfile.ZipFile(pack) as z:
            if digest(pack) != expected or len(json.loads(z.read("library.json"))["cases"]) != 1:
                raise ValueError(f"案例压缩包校验失败 {name}")
    with sync_playwright() as pw, pw.chromium.launch() as browser:
        errors = []
        for width in [1440, 320]:
            page = browser.new_page(viewport={"width": width, "height": 900}, offline=True)
            page.on("pageerror", lambda e: errors.append(str(e)))
            for name in files:
                visit(page, name)
            for en in [False, True]:
                walkthrough(page, en)
            page.close()
        if errors:
            raise RuntimeError(errors)
    print(len(files), "页通过本地链接、摘要、离线桌面与手机宽度测试")


if __name__ == "__main__":
    main()
