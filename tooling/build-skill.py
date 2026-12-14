"""从仓库里的 Skill 源码生成平台下载包和安装入口。"""

from pathlib import Path
from runpy import run_path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent.parent


def build_skill(output: Path) -> None:
    skill = ROOT / "integrations/skills/comfyshop"
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output) as temporary:
        installer = Path(temporary) / "install-comfyshop-skill.py"
        script = skill / "scripts/comfyshop.py"
        installer.write_bytes(script.read_bytes())
        archive = Path(temporary) / "comfyshop-skill.zip"
        with ZipFile(archive, "w", compression=ZIP_DEFLATED) as bundle:
            for name in sorted(run_path(str(script))["SKILL_FILES"]):
                bundle.writestr(f"comfyshop/{name}", (skill / name).read_bytes())
        archive.replace(output / archive.name)
        installer.replace(output / installer.name)


if __name__ == "__main__":
    build_skill(ROOT / "dist/downloads")
