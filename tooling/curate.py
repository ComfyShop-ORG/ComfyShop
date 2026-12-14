"""盘点 ComfyUI 模板，校验精选案例，导出独立、可复现的素材包。只处理本地文件。"""

import argparse
import hashlib
import json
import re
import zipfile
from pathlib import Path

LIBRARY = Path(__file__).resolve().parents[1] / "apps/desktop/starters"
WEIGHTS = {
    "quality": 30,
    "fidelity": 20,
    "stability": 15,
    "diversity": 15,
    "efficiency": 10,
    "ease": 10,
}
MEDIA = {"LoadImage": "image", "LoadVideo": "file", "LoadAudio": "audio"}


def read(path: Path) -> dict:
    return json.loads(path.read_bytes())


def digest(path: Path) -> str:
    with path.open("rb") as fp:
        return hashlib.file_digest(fp, "sha256").hexdigest()


def local(directory: Path, name: str) -> Path:
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", name):
        raise ValueError(f"非法文件名 {name!r}")
    path = directory / name
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"缺少文件 {name}")
    return path


def discover(root: Path, info: dict, author: str) -> list[dict]:
    """官方清单里同一个图可能出现在多个分类。忽略说明节点，展开嵌套子图。"""
    inventory: dict[str, dict] = {}
    for group in json.loads((root / "index.json").read_bytes()):
        for item in group["templates"]:
            if item.get("username") != author:
                continue
            name = item["name"]
            path = local(root, name + ".json")
            checksum = digest(path)
            if checksum in inventory:
                inventory[checksum]["aliases"].append(name)
                continue
            graph = read(path)
            subs = graph.get("definitions", {}).get("subgraphs", [])
            ignored = {"MarkdownNote", "Note", "Reroute", *(s["id"] for s in subs)}
            nodes = [
                n
                for part in [graph, *subs]
                for n in part.get("nodes", [])
                if n["type"] not in ignored
            ]
            classes = {n["type"] for n in nodes}
            models = {
                m["name"]
                for n in nodes
                for m in n.get("properties", {}).get("models", [])
                if m.get("name")
            }
            inventory[checksum] = {
                "name": name,
                "aliases": [],
                "sha256": checksum,
                "type": item.get("mediaType"),
                "minimum": item.get("minComfyUIVersion"),
                "tags": item.get("tags", []),
                "declaredModels": sorted(models),
                "nodes": sorted(classes),
                "subgraphs": len(subs),
                "missing": sorted(classes.difference(info)),
                "unparsed": not nodes,
                "api": name.startswith("api_")
                or any(info.get(k, {}).get("api_node") for k in classes),
            }
    return sorted(inventory.values(), key=lambda row: row["name"])


def score(review: dict) -> float:
    if set(review) != WEIGHTS.keys() or any(
        type(v) not in (float, int) or not 0 <= v <= 5 for v in review.values()
    ):
        raise ValueError("六项评审分数均须为 0 到 5")
    return round(sum(review[k] * w for k, w in WEIGHTS.items()) / 5, 2)


def members(case: dict, library: dict) -> set[str]:
    files = {"LICENSE", "SOURCES.md", case["cover"]}
    for key in case["workflows"]:
        flow = library["workflows"][key]
        files.update([key + ".json", flow["cover"]])
        if source := flow.get("source"):
            files.add(source)
        for run in flow["samples"]:
            files.update([run["file"], *run["inputs"].values()])
    return files


def subset(case: dict, library: dict) -> dict:
    files = members(case, library)
    return {
        **library,
        "cases": [case],
        "workflows": {key: library["workflows"][key] for key in case["workflows"]},
        "files": {name: library["files"][name] for name in sorted(files)},
    }


def verify(root: Path) -> dict:
    library = read(root / "library.json")
    cases = library["cases"]
    if len({case["id"] for case in cases}) != len(cases) or any(
        not re.fullmatch(r"[a-z][a-z0-9-]*", case["id"]) for case in cases
    ):
        raise ValueError("案例标识重复或无效")
    if {key for case in cases for key in case["workflows"]} != set(library["workflows"]):
        raise ValueError("案例与工作流未对应")
    if set(library["files"]) != set().union(*(members(case, library) for case in cases)):
        raise ValueError("文件清单与案例引用不符")
    for file, expected in library["files"].items():
        if digest(local(root, file)) != expected:
            raise ValueError(f"文件校验失败 {file}")
    for key, entry in library["workflows"].items():
        graph = read(local(root, key + ".json"))
        inputs = {
            i: n["inputs"][MEDIA[n["class_type"]]]
            for i, n in graph.items()
            if n["class_type"] in MEDIA
        }
        if not inputs or entry["samples"][0]["inputs"] != inputs:
            raise ValueError(f"{key} 默认输入未对应首个样例")
        for sample in entry["samples"]:
            if sample["inputs"].keys() != inputs.keys() or any(
                not re.fullmatch("[0-9a-f]{64}", sample.get(field, ""))
                for field in ("outputSha256", "decodedSha256")
            ):
                raise ValueError(f"{key} 样例缺少输入、原件摘要或解码摘要")
        if entry.get("model") and entry["model"]["name"] not in json.dumps(graph):
            raise ValueError(f"{key} 模型文件名未对应")
    return library


def export(root: Path, library: dict, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    for case in library["cases"]:
        pack = subset(case, library)
        path = out / f"comfyshop-{case['id']}-v{library['version']}.zip"
        with zipfile.ZipFile(path, "w") as archive:
            archive.writestr(
                zipfile.ZipInfo("library.json"),
                json.dumps(pack, ensure_ascii=False, indent=2) + "\n",
            )
            for name in pack["files"]:
                archive.writestr(zipfile.ZipInfo(name), local(root, name).read_bytes())
        print(digest(path), path.name)


def main() -> None:
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="command", required=True)
    inventory = commands.add_parser("discover")
    inventory.add_argument("templates", type=Path)
    inventory.add_argument("object_info", type=Path)
    inventory.add_argument("--author", default="ComfyUI")
    evaluate = commands.add_parser("score")
    evaluate.add_argument("reviews", type=Path)
    for cmd in ("verify", "export"):
        parser = commands.add_parser(cmd)
        parser.add_argument("--root", type=Path, default=LIBRARY)
        if cmd == "export":
            parser.add_argument("destination", type=Path)
    args = cli.parse_args()
    if args.command == "discover":
        print(
            json.dumps(
                discover(args.templates, read(args.object_info), args.author),
                ensure_ascii=False,
                indent=2,
            )
        )
    elif args.command == "score":
        for key, review in read(args.reviews).items():
            print(key, score(review))
    else:
        library = verify(args.root)
        if args.command == "verify":
            print(
                len(library["cases"]),
                "个案例，",
                len(library["workflows"]),
                "条工作流，文件校验通过",
            )
        else:
            export(args.root, library, args.destination)


if __name__ == "__main__":
    main()
