"""收集客户端所需的 FFmpeg 和 FFprobe，按系统处理依赖并验证工具能独立启动。"""

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

SYSTEM_LIBRARIES = ("/usr/lib/", "/System/Library/")


def dependencies(binary: Path) -> list[str]:
    report = subprocess.check_output(["otool", "-L", str(binary)], text=True)
    return [line.strip().split(" (compatibility version", 1)[0] for line in report.splitlines()[1:]]


def collect_macos(ffmpeg: Path, ffprobe: Path, output: Path) -> None:
    """复制 Homebrew 安装的工具及动态库，重写加载路径后执行本机签名。"""
    shipped: dict[str, Path] = {}

    def copy(source: Path, name: str) -> None:
        source = source.resolve(strict=True)
        if name in shipped:
            if shipped[name] != source:
                raise RuntimeError(f"媒体工具包含两个同名依赖：{name}")
            return
        shipped[name] = source
        target = output / name
        shutil.copy(source, target)
        target.chmod(0o755)
        changes = []
        for dependency in dependencies(source):
            if dependency.startswith(SYSTEM_LIBRARIES):
                continue
            if dependency.startswith("@loader_path/"):
                path = source.parent / dependency.removeprefix("@loader_path/")
            else:
                path = Path(dependency)
            if not path.is_absolute():
                raise RuntimeError(f"无法定位媒体工具依赖：{dependency}")
            if path.resolve() != source:
                copy(path, path.name)
                changes.extend(("-change", dependency, f"@loader_path/{path.name}"))
        if name.endswith(".dylib"):
            changes.extend(("-id", f"@loader_path/{name}"))
        if changes:
            subprocess.run(["install_name_tool", *changes, str(target)], check=True)
        subprocess.run(["codesign", "--force", "--sign", "-", str(target)], check=True)

    copy(ffmpeg, "ffmpeg")
    copy(ffprobe, "ffprobe")


def collect(ffmpeg: Path, ffprobe: Path, output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    if sys.platform == "darwin":
        collect_macos(ffmpeg, ffprobe, output)
    elif sys.platform == "win32":
        # Windows 使用静态发行版。只复制两个工具，防止误用构建机 PATH 中的 DLL。
        shutil.copy2(ffmpeg, output / "ffmpeg.exe")
        shutil.copy2(ffprobe, output / "ffprobe.exe")
    else:
        raise RuntimeError(f"尚不支持此系统：{sys.platform}")
    environment = {**os.environ, "PATH": str(output)}
    notices = []
    for tool in ("ffmpeg", "ffprobe"):
        executable = output / (tool + ".exe" if sys.platform == "win32" else tool)
        version = subprocess.check_output(
            [executable, "-version"], env=environment, cwd=output, text=True, encoding="utf-8"
        )
        # 不收录编译路径、用户名及工具链参数。
        notices.append(version.splitlines()[0])
        notices.append(" ".join(re.findall(r"--enable-[\w-]+", version)))
    notices.append(
        subprocess.check_output(
            [
                output / ("ffmpeg.exe" if sys.platform == "win32" else "ffmpeg"),
                "-hide_banner",
                "-L",
            ],
            env=environment,
            cwd=output,
            text=True,
            encoding="utf-8",
        )
    )
    notices.append("https://ffmpeg.org/legal.html")
    (output / "FFmpeg.txt").write_text("\n".join(notices) + "\n", encoding="utf-8")
    prefix = ffmpeg.resolve().parent.parent
    if not (prefix.name.lower().startswith("ffmpeg-") or prefix.parent.name.startswith("ffmpeg")):
        return
    for name in (
        "COPYING.GPLv2",
        "COPYING.GPLv3",
        "COPYING.LGPLv2.1",
        "COPYING.LGPLv3",
        "LICENSE.md",
        "LICENSE",
        "LICENSE.txt",
    ):
        if (prefix / name).is_file():
            shutil.copyfile(prefix / name, output / ("FFmpeg-" + name))


if __name__ == "__main__":
    collect(*(Path(value) for value in sys.argv[1:]))
