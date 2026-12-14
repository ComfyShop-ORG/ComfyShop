"""对本地镜像做全新安装和重启自检。只清理本进程创建的容器及其匿名卷。"""

import argparse
import json
import secrets
import statistics
import subprocess
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection, HTTPException
from urllib.parse import urlencode


def docker(*args: str) -> str:
    return subprocess.check_output(["docker", *args], text=True).strip()


def ready(container: str) -> int:
    for _ in range(90):
        if docker("inspect", "-f", "{{.State.Running}}", container) != "true":
            raise RuntimeError("容器提前退出")
        port = int(docker("port", container, "8688/tcp").rsplit(":", 1)[1])
        client = HTTPConnection("127.0.0.1", port, timeout=3)
        try:
            client.request("GET", "/api/v1/health")
            response = client.getresponse()
            if response.status == 200 and json.loads(response.read())["status"] == "ok":
                return port
        except (OSError, HTTPException):
            pass
        finally:
            client.close()
        time.sleep(1)
    raise RuntimeError("镜像启动超时")


def measure(call: Callable[..., dict], project_id: str) -> None:
    """仅对当前测试容器写入数据，检查连续分页与同账号并发读取。"""
    projects = "/api/v1/projects"
    expected = {project_id}
    for index in range(48):
        item = call(projects, {"name": f"Page check {index}", "description": ""})
        expected.add(item["id"])
    pages = []
    seen = set()
    query = projects + "?limit=24"
    while True:
        result = call(query)
        ids = [entry["id"] for entry in result["items"]]
        if not ids or len(ids) != len(set(ids)) or seen.intersection(ids):
            raise RuntimeError("分页为空或包含重复项目")
        seen.update(ids)
        pages.append((query, ids))
        if not result["nextCursor"]:
            break
        query = projects + "?" + urlencode({"limit": 24, "cursor": result["nextCursor"]})
    if seen != expected or len(seen) != 49 or len(pages) != 3:
        raise RuntimeError("分页缺少已保存的项目")

    def read(index: int) -> float:
        path, previous = pages[index % len(pages)]
        begin = time.perf_counter()
        response = call(path)
        if [item["id"] for item in response["items"]] != previous:
            raise RuntimeError("并发读取时游标结果发生变化")
        return (time.perf_counter() - begin) * 1000

    with ThreadPoolExecutor(max_workers=4) as pool:
        times = list(pool.map(read, range(120)))
    print(
        f"项目分页 49 条，4 并发，{len(times)} 次，"
        f"p50={statistics.median(times):.1f} ms，"
        f"p95={statistics.quantiles(times, n=20, method='inclusive')[-1]:.1f} ms"
    )


def verify(image: str, platform: str | None, benchmark: bool) -> None:
    architecture = docker("image", "inspect", "--format", "{{.Architecture}}", image)
    if platform and architecture != platform:
        raise RuntimeError(f"镜像标记为 {architecture}，预期 {platform}")
    # VOLUME /data 由 Docker 自动分配，不访问 compose 的用户数据卷。
    container = docker(
        "run",
        "-d",
        "--pull=never",
        "--platform",
        f"linux/{architecture}",
        "-p",
        "127.0.0.1::8688",
        image,
    )
    try:
        port = ready(container)
        # 宿主缓存可能给 amd64 标签装入 ARM 基础层。直接核对 ELF 文件的 e_machine。
        machine = docker(
            "exec",
            container,
            "python",
            "-c",
            "import sys; print(int.from_bytes(open(sys.executable, 'rb').read(20)[18:], 'little'))",
        )
        if {"arm64": "183", "amd64": "62"}.get(architecture) != machine:
            raise RuntimeError(f"镜像架构 {architecture} 与 Python ELF 机器类型 {machine} 不符")
        if docker("exec", container, "id", "-u") == "0":
            raise RuntimeError("镜像以 root 身份运行")
        headers = {}

        def call(path: str, data: dict | None = None, *, status: int | None = None) -> dict:
            client = HTTPConnection("127.0.0.1", port, timeout=15)
            try:
                client.request(
                    "POST" if data is not None else "GET",
                    path,
                    body=json.dumps(data) if data is not None else None,
                    headers={
                        "Content-Type": "application/json",
                        "Origin": f"http://127.0.0.1:{port}",
                        **headers,
                    },
                )
                reply = client.getresponse()
                raw = reply.read()
                if (status is not None and reply.status != status) or (
                    status is None and not 200 <= reply.status < 300
                ):
                    raise RuntimeError(f"{path} 返回 HTTP {reply.status}")
                if cookie := reply.getheader("Set-Cookie"):
                    headers["Cookie"] = cookie.split(";", 1)[0]
                if path == "/":
                    if b'id="root"' not in raw:
                        raise RuntimeError("缺少应用入口")
                    return {}
                return json.loads(raw)
            finally:
                client.close()

        call("/")
        api = "/api/v1"
        if any(key.startswith("/_desktop") for key in call("/openapi.json")["paths"]):
            raise RuntimeError("公开接口包含桌面端路由")
        # 桌面私有接口即使挂载也不会进入 OpenAPI，应实际探测路由。
        for path in ("/_desktop/comfy", "/_desktop/cases"):
            client = HTTPConnection("127.0.0.1", port, timeout=10)
            try:
                client.request("GET", path)
                response = client.getresponse()
                body = response.read()
                if not (
                    response.status == 404 or (response.status == 200 and b'id="root"' in body)
                ):
                    raise RuntimeError(f"服务端未隔离桌面接口 {path}")
            finally:
                client.close()
        call(api + "/projects", status=401)
        account = {
            "username": "smoke-" + secrets.token_hex(6),
            "password": secrets.token_urlsafe(24),
        }
        session = call(api + "/auth/register", account)
        project = {"name": "Fresh install", "description": ""}
        call(api + "/projects", project, status=403)
        headers["X-CSRF-Token"] = session["csrfToken"]
        saved = call(api + "/projects", project)
        docker("restart", container)
        port = ready(container)
        headers.clear()
        logged_in = call(api + "/auth/login", account)
        if (
            logged_in["user"]["id"] != session["user"]["id"]
            or call(api + "/projects/" + saved["id"])["name"] != project["name"]
        ):
            raise RuntimeError("容器重启后未能读取项目")
        if benchmark:
            headers["X-CSRF-Token"] = logged_in["csrfToken"]
            measure(call, saved["id"])
        print("镜像自检通过，健康检查、首页、权限、注册、写入和重启登录正常")
    finally:
        subprocess.run(["docker", "rm", "-fv", container], check=True, stdout=subprocess.DEVNULL)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("image")
    cli.add_argument("--arch", choices=["arm64", "amd64"])
    cli.add_argument(
        "--benchmark", action="store_true", help="在一次性容器中验证项目游标并测量分页延迟"
    )
    args = cli.parse_args()
    verify(args.image, args.arch, args.benchmark)
