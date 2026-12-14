"""从客户端清单、已审阅的实录与仓库文档构建可离线浏览的静态站点。"""

import base64
import os
import posixpath
import re
import shutil
from pathlib import Path
from urllib.parse import urlsplit

from curate import LIBRARY, digest, export, verify
from jinja2 import Environment, FileSystemLoader, StrictUndefined
from markdown_it import MarkdownIt

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "apps/web/showcase"
OUT = SITE / "dist/site"
REPO = "https://github.com/ComfyShop-ORG/ComfyShop"
GUIDES = {
    "start": ("docs/quickstart.md", "docs/quickstart.en.md"),
    "desktop": ("apps/desktop/README.md",),
    "deploy": ("docs/deployment.md",),
    "workflow": ("docs/workflow-import-guide.md",),
    "curation": ("docs/curation.md",),
    "sources": ("apps/desktop/starters/SOURCES.md",),
    "videos": ("docs/showcase.md",),
    "contribute": ("CONTRIBUTING.md",),
    "extensions": ("docs/extensions.md",),
    "release": ("docs/release.md",),
    "audit": ("docs/open-source-audit.md",),
    "security": ("SECURITY.md",),
    "roadmap": ("ROADMAP.md",),
    "changes": ("CHANGELOG.md",),
}
EN_TITLES = {
    "start": "Getting started",
    "desktop": "Personal client (中文)",
    "deploy": "Docker (中文)",
    "workflow": "Workflow import (中文)",
    "curation": "Case review (中文)",
    "sources": "Credits",
    "videos": "Demos and subtitles (中文)",
    "contribute": "Contributing",
    "extensions": "Integrations (中文)",
    "release": "Release builds (中文)",
    "audit": "Readiness audit (中文)",
    "security": "Security",
    "roadmap": "Roadmap",
    "changes": "Changelog",
}
FILMS = [
    ("start", "cases", "第一次生成", "First run"),
    ("edit", "editor", "图片编辑", "Image editor"),
    ("tv", "storyboard", "TV 分镜", "TV storyboard"),
    ("spaces", "demo", "Demo 团队", "Demo team"),
]


def page(key: str, lang: str) -> str:
    return (key if lang == "zh" else "en" if key == "index" else key + ".en") + ".html"


def guide(name: str, lang: str) -> dict:
    path = GUIDES[name][-1 if lang == "en" else 0]
    source = (ROOT / path).read_text(encoding="utf-8")
    md = MarkdownIt("commonmark", {"html": False}).enable("table")
    tokens = md.parse(source)
    links = {s: page(k, lang) for k, paths in GUIDES.items() for s in paths}
    headings = []
    for i, token in enumerate(tokens):
        if token.type == "heading_open":
            title = tokens[i + 1].content
            anchor = re.sub(r"[^\w\s-]", "", title.lower()).replace(" ", "-")
            token.attrSet("id", anchor)
            headings.append(title)
        for child in token.children or []:
            field = "src" if child.type == "image" else "href"
            url = child.attrGet(field)
            if not isinstance(url, str) or url.startswith(("#", "//")) or urlsplit(url).scheme:
                continue
            target, _, fragment = url.partition("#")
            file = posixpath.normpath(posixpath.join(posixpath.dirname(path), target))
            href = links.get(file, f"{REPO}/blob/main/{file}")
            if file.startswith("docs/showcase/"):
                href = file.removeprefix("docs/")
            child.attrSet(field, href + ("#" + fragment if fragment else ""))
    return {
        "title": EN_TITLES[name] if lang == "en" else headings[0],
        "index": " ".join([EN_TITLES[name], *headings]).lower(),
        "href": page(name, lang),
        "html": md.renderer.render(tokens, md.options, {}),
    }


def main() -> None:
    if not all((OUT / f"site.{ext}").is_file() for ext in ("js", "css")):
        raise RuntimeError("请从仓库根目录执行 pnpm site:build")
    origin = os.environ.get("COMFYSHOP_SITE_URL", "").rstrip("/")
    if origin:
        url = urlsplit(origin)
        if url.scheme != "https" or not url.hostname or url.query or url.fragment or url.username:
            raise ValueError("站点地址应为 HTTPS 网址，可包含部署子目录")
    template = Environment(
        loader=FileSystemLoader(SITE), autoescape=True, undefined=StrictUndefined
    ).get_template("page.jinja")
    library = verify(LIBRARY)
    packs = OUT / "packs"
    export(LIBRARY, library, packs)
    (packs / "SHA256SUMS").write_text(
        "".join(f"{digest(f)}  {f.name}\n" for f in sorted(packs.glob("*.zip"))), encoding="utf-8"
    )
    media = OUT / "media"
    media.mkdir(exist_ok=True)
    for filename in library["files"]:
        shutil.copyfile(LIBRARY / filename, media / filename)
    shutil.copyfile(LIBRARY / "library.json", media / "library.json")
    shutil.copyfile(ROOT / "packages/tokens/src/brand/comfyshop-logo.svg", OUT / "logo.svg")
    shutil.copyfile(ROOT / "packages/tokens/src/brand/comfyshop-wordmark.svg", OUT / "wordmark.svg")
    for file in (ROOT / "docs/showcase").iterdir():
        if file.suffix in {".jpg", ".mp4", ".vtt"}:
            (OUT / "showcase").mkdir(exist_ok=True)
            shutil.copyfile(file, OUT / "showcase" / file.name)

    # file:// 下浏览器会拦截跨文件字幕。内嵌小型文本轨，原文件保留给下载。
    tracks = {
        f.stem: "data:text/vtt;base64," + base64.b64encode(f.read_bytes()).decode("ascii")
        for f in (OUT / "showcase").glob("*.vtt")
    }
    pages = []
    for lang, other in (("zh", "en"), ("en", "zh")):
        docs = {key: guide(key, lang) for key in GUIDES}
        cards = []
        for case in library["cases"]:
            models = [
                library["workflows"][k]["title"][lang].split(" · ")[-1]
                for k in case["workflows"]
                if "model" in library["workflows"][k]
            ]
            cards.append(
                {
                    "id": case["id"],
                    "title": case["title"][lang],
                    "width": case["width"],
                    "height": case["height"],
                    "cover": "media/" + case["cover"],
                    "href": page("case-" + case["id"], lang),
                    "requirement": ", ".join(models)
                    or ("无需额外模型" if lang == "zh" else "No extra models"),
                    "needsModel": bool(models),
                }
            )
        for key in ["index", *docs, *("case-" + c["id"] for c in library["cases"])]:
            filename = page(key, lang)
            case = next((c for c in library["cases"] if "case-" + c["id"] == key), None)
            (OUT / filename).write_text(
                template.render(
                    lang=lang,
                    key=key,
                    origin=origin,
                    filename=filename,
                    alternate=page(key, other),
                    home=page("index", lang),
                    repo=REPO,
                    docs=docs,
                    library=library,
                    cards=cards,
                    case=case,
                    films=FILMS,
                    tracks=tracks,
                ),
                encoding="utf-8",
            )
            pages.append(filename)
    if origin:
        (OUT / "sitemap.txt").write_text(
            "".join(f"{origin}/{name}\n" for name in pages), encoding="utf-8"
        )
    (OUT / ".nojekyll").touch()
    shutil.make_archive(str(OUT.parent / "ComfyShop-site"), "zip", OUT)
    print(len(pages), "页，静态站点已写入", OUT)


if __name__ == "__main__":
    main()
