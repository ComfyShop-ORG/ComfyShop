"""从当前工作区构建本机安装包。两种桌面系统共享锁文件、网页、工作机与启动检查。"""

import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import sysconfig
from importlib.metadata import distributions
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / "apps/desktop"
RUNTIME = DESKTOP / "runtime"
OUTPUT = DESKTOP / "dist"
WINDOWS = sys.platform == "win32"
TARGETS = {("darwin", "arm64"): ("macos-arm64", "app"), ("win32", "amd64"): ("windows-x64", "nsis")}
TAURI = ("dlx", "@tauri-apps/cli@2.12.6")


def executable(name: str) -> str:
    if path := shutil.which(name):
        return str(Path(path).absolute())
    raise SystemExit(f"未找到 {name}，请先安装并将它加入 PATH。")


def run(*args: str | Path, cwd: Path = ROOT, **variables: str) -> None:
    subprocess.run(args, check=True, cwd=cwd, env={**os.environ, **variables})


def inventory(target: Path, site: Path) -> None:
    """记录本次构建实际选中的依赖。仅收录名称、版本、声明的许可和文件摘要。"""
    packages = []
    for dist in distributions(path=[str(target / "python" / site)]):
        meta = dist.metadata
        packages.append(
            {
                "name": meta["Name"],
                "version": dist.version,
                "license": meta.get("License-Expression")
                or [c for c in meta.get_all("Classifier", []) if c.startswith("License ::")],
            }
        )
    tree = subprocess.check_output(
        [
            executable("cargo"),
            "tree",
            "--locked",
            "--prefix",
            "none",
            "--edges",
            "normal,build",
            "--format",
            "{p}\t{l}",
        ],
        cwd=DESKTOP,
        text=True,
        encoding="utf-8",
    )
    rust = {}
    for line in tree.splitlines():
        package, license_name = line.split("\t", 1)
        rust[" ".join(package.split()[:2])] = license_name.removesuffix(" (*)")
    media = {}
    for file in sorted((target / "media").iterdir()):
        with file.open("rb") as reader:
            media[file.name] = hashlib.file_digest(reader, "sha256").hexdigest()
    info = {
        "python": platform.python_version(),
        "distributions": sorted(packages, key=lambda item: item["name"]),
        "rust": dict(sorted(rust.items())),
        "mediaSha256": media,
    }
    shutil.copyfile(ROOT / "LICENSE", target / "LICENSE")
    (target / "components.json").write_text(
        json.dumps(info, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def prepare_runtime(stage: Path, pnpm: str) -> None:
    """只打包发布依赖，不读取开发虚拟环境中已安装的包或本机设置。"""
    deps = stage / "dependencies"
    python = Path(sys.base_prefix)
    site = Path(sysconfig.get_path("purelib")).relative_to(sys.prefix)
    run(
        executable("uv"),
        "sync",
        "--locked",
        "--no-dev",
        "--no-editable",
        "--link-mode",
        "copy",
        "--python",
        python / ("python.exe" if WINDOWS else "bin/python3"),
        "--package",
        "comfyshop-api",
        "--package",
        "comfyshop-worker",
        UV_PROJECT_ENVIRONMENT=str(deps),
    )
    target = stage / "runtime"
    skip = shutil.ignore_patterns(
        "__pycache__", "*.pyc", ".DS_Store", "direct_url.json", "uv_cache.json"
    )
    shutil.copytree(python, target / "python", symlinks=not WINDOWS, ignore=skip)
    shutil.copytree(deps / site, target / "python" / site, dirs_exist_ok=True, ignore=skip)
    shutil.copy2(DESKTOP / "desktop_runtime.py", target)
    # -I 隔离模式不会将脚本目录加入模块搜索路径。
    shutil.copy2(DESKTOP / "desktop_library.py", target / "python" / site)
    shutil.copytree(DESKTOP / "starters", target / "starters")
    shutil.copy2(ROOT / "apps/api/alembic.ini", target)
    shutil.copytree(ROOT / "apps/api/migrations", target / "migrations", ignore=skip)
    run(pnpm, "--filter", "@comfyshop/tokens", "build")
    run(pnpm, "exec", "tsc", "-p", DESKTOP / "tsconfig.json")
    run(
        pnpm,
        "--filter",
        "@comfyshop/web",
        "run",
        "build",
        "--config",
        DESKTOP / "vite.config.mts",
        "--mode",
        "personal-desktop",
        "--outDir",
        target / "web",
        "--emptyOutDir",
    )
    run(
        sys.executable,
        ROOT / "tooling/desktop-media.py",
        executable("ffmpeg"),
        executable("ffprobe"),
        target / "media",
    )
    inventory(target, site)
    run(sys.executable, ROOT / "tooling/check-desktop.py", target)
    run(pnpm, *TAURI, "icon", ROOT / "apps/web/public/app-icon-512.png", "-o", stage / "icons")
    for icon in ("icon.ico", "icon.icns"):
        shutil.copyfile(stage / "icons" / icon, DESKTOP / icon)
    # 只在新目录自检通过后替换上次的构建资源。
    if RUNTIME.exists():
        shutil.rmtree(RUNTIME)
    shutil.move(target, RUNTIME)


def make_dmg(bundle: Path, stage: Path, output: Path) -> None:
    installer = stage / "installer"
    installer.mkdir()
    app = installer / "ComfyShop Personal.app"
    run("ditto", bundle / "macos" / app.name, app)
    run("codesign", "--force", "--sign", "-", app)
    run("codesign", "--verify", "--strict", app)
    run(sys.executable, ROOT / "tooling/check-desktop.py", app / "Contents/Resources/runtime")
    (installer / "Applications").symlink_to("/Applications")
    run(
        "hdiutil",
        "create",
        "-ov",
        "-format",
        "UDZO",
        "-volname",
        "ComfyShop Personal",
        "-srcfolder",
        installer,
        output,
    )


def main() -> None:
    target = TARGETS.get((sys.platform, platform.machine().lower()))
    if target is None:
        raise SystemExit("请在 Apple 芯片 Mac 或 Windows x64 上构建对应平台的安装包。")
    label, kind = target
    # pnpm 12 的安装入口有时是无 shebang 的引导脚本，优先调用本次运行使用的二进制。
    launcher = os.getenv("npm_execpath", "")
    pnpm = (
        launcher
        if Path(launcher).name in {"pnpm-native", "pnpm.exe", "pnpm-native.exe"}
        else executable("pnpm")
    )
    with TemporaryDirectory(prefix="comfyshop-desktop-") as temp:
        stage = Path(temp)
        prepare_runtime(stage, pnpm)
        build = DESKTOP / "target/release/bundle"
        if kind == "nsis" and (build / "nsis").exists():
            shutil.rmtree(build / "nsis")
        run(
            pnpm,
            *TAURI,
            "build",
            "--bundles",
            kind,
            "--",
            "--locked",
            cwd=DESKTOP,
            CARGO_TARGET_DIR=str(DESKTOP / "target"),
        )
        OUTPUT.mkdir(parents=True, exist_ok=True)
        stem = f"ComfyShop-Personal-{label}"
        if kind == "nsis":
            (installer,) = (build / "nsis").glob("*-setup.exe")
            output = OUTPUT / f"{stem}-setup.exe"
            shutil.copy2(installer, output)
        else:
            output = OUTPUT / f"{stem}.dmg"
            make_dmg(build, stage, output)
    with output.open("rb") as package:
        checksum = hashlib.file_digest(package, "sha256").hexdigest()
    output.with_suffix(output.suffix + ".sha256").write_text(
        f"{checksum}  {output.name}\n", "utf-8"
    )
    print(f"安装包已生成 {output}\nSHA-256 {checksum}")


if __name__ == "__main__":
    main()
