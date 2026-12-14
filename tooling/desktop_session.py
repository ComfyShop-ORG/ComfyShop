"""桌面包自检与演示共用的隔离启动、一次性登录和退出流程。"""

import os
import subprocess
import sys
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit


@contextmanager
def running_desktop(bundle: Path, root: Path) -> Iterator[str]:
    python = bundle / "python" / ("python.exe" if sys.platform == "win32" else "bin/python3")
    args = [
        str(python),
        "-I",
        "-B",
        "-u",
        str(bundle / "desktop_runtime.py"),
        str(bundle),
        str(root),
        "0",
    ]
    environment = {k: v for k, v in os.environ.items() if not k.upper().startswith("COMFYSHOP_")}
    with subprocess.Popen(
        args, cwd=root, env=environment, stdin=subprocess.PIPE, stdout=subprocess.PIPE
    ) as child:
        assert child.stdin and child.stdout
        with ThreadPoolExecutor(max_workers=1) as pool:
            try:
                line = pool.submit(child.stdout.readline).result(timeout=60).decode().strip()
                if not line.startswith("comfyshop-ready "):
                    raise RuntimeError("客户端服务未就绪")
                address = line.split(" ", 1)[1]
                url = urlsplit(address)
                if url.hostname != "127.0.0.1" or not url.port:
                    raise RuntimeError("客户端没有使用本机地址")
                yield address
            finally:
                child.stdin.close()
                try:
                    child.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    child.kill()
                    raise
            if child.returncode:
                raise RuntimeError(f"服务退出异常，退出码 {child.returncode}")
