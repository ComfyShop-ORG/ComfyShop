"""校验发布版本，按白名单汇总已验证的客户端、案例包和部署文件。"""

import argparse
import json
import re
import shutil
import tomllib
from pathlib import Path
from zipfile import ZipFile

from curate import LIBRARY, digest, verify

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / "apps/desktop"
INSTALLERS = (
    "ComfyShop-Personal-macos-arm64.dmg",
    "ComfyShop-Personal-windows-x64-setup.exe",
)


def validate(tag: str) -> None:
    if not re.fullmatch(r"v\d+\.\d+\.\d+(?:-[a-z]+\.\d+)?", tag):
        raise ValueError("请输入完整版本，如 v0.2.0-alpha.2")
    version = json.loads((DESKTOP / "tauri.conf.json").read_text(encoding="utf-8"))["version"]
    cargo = tomllib.loads((DESKTOP / "Cargo.toml").read_text(encoding="utf-8"))["package"]
    locked = tomllib.loads((DESKTOP / "Cargo.lock").read_text(encoding="utf-8"))["package"]
    (package,) = [p for p in locked if p["name"] == cargo["name"]]
    if not tag[1:] == version == cargo["version"] == package["version"]:
        raise ValueError("版本与 Tauri、Cargo 清单或锁文件不一致")
    if not re.search(
        rf"^## {re.escape(tag)}(?: |$)", (ROOT / "CHANGELOG.md").read_text(encoding="utf-8"), re.M
    ):
        raise ValueError("更新记录缺少该版本")
    print(tag, "版本一致")


def checksum(path: Path) -> str:
    return f"{digest(path)}  {path.name}"


def installer(path: Path) -> None:
    if path.name not in INSTALLERS or not path.stat().st_size:
        raise ValueError("未识别的安装包")
    if checksum(path) != path.with_name(path.name + ".sha256").read_text().strip():
        raise ValueError(f"{path.name} 校验失败")


def collect(source: Path, output: Path, tag: str) -> None:
    files = []
    for name in INSTALLERS:
        path = source / name
        installer(path)
        components = source / (name + ".components.json")
        info = json.loads(components.read_text(encoding="utf-8"))
        if not all(info[k] for k in ("distributions", "rust", "mediaSha256")):
            raise ValueError("组件清单不完整")
        if f"comfyshop-personal {tag}" not in info["rust"]:
            raise ValueError(f"{name} 的组件清单与版本不一致")
        files.extend([path, source / (name + ".sha256"), components])
    library = verify(LIBRARY)
    packs = source / "site/packs"
    sums = (packs / "SHA256SUMS").read_text().splitlines()
    site = source / "ComfyShop-site.zip"
    with ZipFile(site) as archive:
        if archive.testzip() or not {"index.html", "en.html"}.issubset(archive.namelist()):
            raise ValueError("离线站点不完整")
        for case in library["cases"]:
            name = f"comfyshop-{case['id']}-v{library['version']}.zip"
            path = packs / name
            if checksum(path) not in sums or archive.read("packs/" + name) != path.read_bytes():
                raise ValueError(f"{name} 与网站不一致")
            files.append(path)
    files.extend([site, ROOT / "compose.app.yaml", ROOT / "compose.image.yaml", ROOT / "LICENSE"])
    output.mkdir(parents=True, exist_ok=False)
    for file in files:
        shutil.copyfile(file, output / file.name)
    (output / "SHA256SUMS").write_text(
        "".join(checksum(file) + "\n" for file in sorted(output.iterdir())), encoding="utf-8"
    )


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    command = cli.add_mutually_exclusive_group(required=True)
    command.add_argument("--tag")
    command.add_argument("--desktop", action="store_true", help="验证本机安装包并附上组件清单")
    cli.add_argument("--source", type=Path, help="合并下载后的 Actions 产物目录")
    cli.add_argument("--output", type=Path, default=ROOT / "dist/release")
    args = cli.parse_args()
    if args.desktop:
        (checksum_file,) = (DESKTOP / "dist").glob("*.sha256")
        package = checksum_file.with_suffix("")
        installer(package)
        shutil.copyfile(
            DESKTOP / "runtime/components.json",
            package.with_name(package.name + ".components.json"),
        )
    else:
        validate(args.tag)
        if args.source:
            collect(args.source, args.output, args.tag)
