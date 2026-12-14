"""检查完整的三份依赖锁。对 Rust 同时打印两个发行目标的实际依赖范围。"""

import argparse
import json
import re
import subprocess
from pathlib import Path

TARGETS = ("aarch64-apple-darwin", "x86_64-pc-windows-msvc")
LOCKS = ("pnpm-lock.yaml", "uv.lock", "apps/desktop/Cargo.lock")


def selected(target: str) -> set[tuple[str, str]]:
    tree = subprocess.check_output(
        [
            "cargo",
            "tree",
            "--manifest-path",
            "apps/desktop/Cargo.toml",
            "--locked",
            "--target",
            target,
            "--edges",
            "normal,build",
            "--prefix",
            "none",
            "--format",
            "{p}",
        ],
        text=True,
    )
    packages = set(re.findall(r"^(\S+) v(\S+)", tree, re.MULTILINE))
    if not {"comfyshop-personal", "tauri"}.issubset(name for name, _ in packages):
        raise ValueError(f"无法核对 {target} 的 Cargo 依赖")
    print(target, len(packages), "个构建和运行依赖（含根包）")
    return packages


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="使用已有 OSV 数据库")
    parser.add_argument("--strict", action="store_true", help="锁文件中任意告警均返回失败")
    args = parser.parse_args()
    for lock in LOCKS:
        if not Path(lock).is_file():
            parser.error("请从仓库根目录运行，缺少 " + lock)
    trees = {target: selected(target) for target in TARGETS}
    result = subprocess.run(
        [
            "osv-scanner",
            "scan",
            "source",
            "--format",
            "json",
            *(
                ["--offline"]
                if args.offline
                else ["--download-offline-databases", "--offline-vulnerabilities"]
            ),
            *(f"--lockfile={lock}" for lock in LOCKS),
        ],
        text=True,
        stdout=subprocess.PIPE,
        check=False,
    )
    if result.returncode not in (0, 1):
        raise SystemExit(result.returncode)
    failures = warnings = 0
    for source in json.loads(result.stdout)["results"] or []:
        for issue in source["packages"]:
            package = issue["package"]
            key = (package["name"], package["version"])
            ids = [entry["id"] for entry in issue.get("vulnerabilities", [])]
            if not ids:
                continue
            if package["ecosystem"] == "crates.io":
                targets = [t for t in TARGETS if key in trees[t]]
            else:
                targets = [Path(source["source"]["path"]).name]
            if targets:
                failures += 1
            else:
                warnings += 1
            print(
                *key,
                ", ".join(ids),
                "→",
                ", ".join(targets) or "仅在 Rust 锁文件，两个目标均未选择",
            )
    print(f"命中当前范围 {failures} 个依赖，其他目标告警 {warnings} 个依赖。")
    if failures or (warnings and args.strict) or (result.returncode and not warnings):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
