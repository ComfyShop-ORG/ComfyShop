"""在隔离目录用包内 Python 验证真实启动、会话、工作机与关闭流程。"""

import hashlib
import json
import sys
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit

from desktop_session import running_desktop


def verify(bundle: Path, root: Path) -> None:
    inventory = json.loads((bundle / "components.json").read_text(encoding="utf-8"))
    if not inventory["distributions"] or not inventory["rust"] or not inventory["mediaSha256"]:
        raise RuntimeError("运行时组件清单不完整")
    for name, expected in inventory["mediaSha256"].items():
        with (bundle / "media" / name).open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != expected:
                raise RuntimeError(f"媒体文件校验失败 {name}")
    with running_desktop(bundle, root) as address:
        url = urlsplit(address)
        client = HTTPConnection("127.0.0.1", url.port, timeout=10)

        def request(path: str, status: int, cookie: str = "") -> tuple[bytes, str]:
            client.request("GET", path, headers={"Cookie": cookie})
            reply = client.getresponse()
            body = reply.read()
            if reply.status != status:
                raise RuntimeError(f"启动自检收到 HTTP {reply.status}，预期 {status}")
            return body, reply.getheader("set-cookie", "").split(";", 1)[0]

        _, cookie = request(url.path, 303)
        request(url.path, 404)
        request("/api/v1/machines", 401)
        request("/_desktop/cases", 401)
        catalog, _ = request("/_desktop/cases", 200, cookie)
        library = json.loads(catalog)
        if not library["cases"] or not library["demo"]:
            raise RuntimeError("客户端未提供精选案例或 Demo 空间")
        request("/_desktop/examples/" + library["cases"][0]["cover"], 200, cookie)
        page, _ = request("/", 200, cookie)
        state, _ = request("/api/v1/machines", 200, cookie)
        machines = json.loads(state)
        connection, _ = request("/_desktop/comfy", 200, cookie)
        if (
            b'id="root"' not in page
            or machines["defaultMachineId"] != json.loads(connection)["machineId"]
        ):
            raise RuntimeError("客户端首页或本机工作机初始化失败")
        client.close()


if __name__ == "__main__":
    with TemporaryDirectory(prefix="comfyshop-smoke-") as directory:
        verify(Path(sys.argv[1]).resolve(), Path(directory))
    print("桌面端启动自检通过")
