"""个人客户端的本机服务。进程随窗口退出，工作机复用独立版执行和断线恢复。"""

import json
import os
import socket
import subprocess
import sys
from pathlib import Path
from secrets import compare_digest, token_urlsafe
from threading import Event, Lock, Thread
from typing import Annotated, Literal

import httpx
import uvicorn
from alembic import command
from alembic.config import Config as MigrationConfig
from cryptography.fernet import Fernet
from desktop_library import CaseLibrary
from fastapi import APIRouter, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
from filelock import FileLock
from pydantic import Field, SecretStr, StrictInt
from pydantic_settings import SettingsConfigDict
from sqlalchemy import delete, select
from sqlalchemy.orm import Session
from starlette.middleware.base import RequestResponseEndpoint

from comfyshop_api.core.config import Settings
from comfyshop_api.core.i18n import msg
from comfyshop_api.db import make_engine
from comfyshop_api.main import create_app
from comfyshop_api.models import LoginSession, User, now_ms
from comfyshop_api.schemas import DTO
from comfyshop_api.security import DB, CurrentUser, LockedWriter, digest, establish_session
from comfyshop_api.services.accounts import register
from comfyshop_api.services.machines import create_machine, owned_machine
from comfyshop_worker.config import write_json

LOCAL_USER = "ComfyShop.Local"
DEFAULT_PORTS = (8188, 8000)


class DesktopSettings(Settings):
    """桌面服务使用应用数据目录，忽略工作目录里的服务端 .env。"""

    model_config = SettingsConfigDict(env_file=None)


class LocalComfyPort(DTO):
    port: Annotated[StrictInt, Field(ge=1, le=65535)] | None


class LocalComfyConnection(LocalComfyPort):
    machine_id: str
    active_port: int | None


def prepare(bundle: Path, settings: Settings) -> tuple[str, str]:
    """只管理这个安装目录专属的本机身份和工作机。重启时保留密钥及未完成的租约。"""
    migration = MigrationConfig(str(bundle / "alembic.ini"))
    migration.set_main_option("script_location", str(bundle / "migrations").replace("%", "%%"))
    migration.attributes["database_url"] = settings.database_dsn
    command.upgrade(migration, "head")
    engine = make_engine(settings.database_dsn)
    config = settings.data_dir / "worker.json"
    try:
        with Session(engine, expire_on_commit=False) as db:
            user = db.scalar(select(User).where(User.username_key == LOCAL_USER.casefold()))
            first = user is None
            if user is None:
                user, _ = register(
                    db, LOCAL_USER, token_urlsafe(48), None, settings.email_confirm_ttl_seconds
                )
                user.nickname = "Local"
                machine, key = create_machine(db, user.id, "ComfyUI")
                write_json(config, {"apiKey": key, "machineId": machine.id})
            else:
                record = json.loads(config.read_text("utf-8"))
                machine = owned_machine(db, record["machineId"], user.id)
                if (
                    user.deleted_at
                    or machine.revoked_at
                    or not compare_digest(machine.key_hash, digest(record["apiKey"]))
                ):
                    raise RuntimeError("本机工作机配置与数据库不匹配")
                # 上次的心跳和浏览器会话不能证明新进程已经就绪。
                machine.last_seen = machine.comfy_status = None
                db.execute(delete(LoginSession).where(LoginSession.user_id == user.id))
            CaseLibrary(bundle, settings).initialize(db, user.id, first)
            db.commit()
            return user.id, machine.id
    finally:
        engine.dispose()


def detect_comfy(client: httpx.Client, configured: int | None) -> int | None:
    """只探测指定的回环端口，拒绝重定向和其他应用的 HTTP 响应。"""
    for port in (configured,) if configured else DEFAULT_PORTS:
        try:
            reply = client.get(f"http://127.0.0.1:{port}/system_stats")
            if reply.status_code != 200:
                continue
            stats = reply.json()
            if (
                isinstance(stats, dict)
                and isinstance(stats.get("devices"), list)
                and isinstance(stats.get("system"), dict)
                and "comfyui_version" in stats["system"]
            ):
                return port
        except (httpx.HTTPError, ValueError):
            continue
    return None


def launch(args: list[str], environment: dict[str, str], log: Path) -> subprocess.Popen[bytes]:
    with log.open("ab") as output:
        return subprocess.Popen(
            [sys.executable, "-I", "-B", "-u", *args],
            env=environment,
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )


def stop(process: subprocess.Popen[bytes] | None) -> None:
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


class LocalWorker:
    """应用等待本机服务启动。选定实例后断线重试仍交给 Runner，不将任务切到其他实例。"""

    def __init__(self, root: Path, machine_id: str, environment: dict[str, str]):
        self.root = root
        self.settings = root / "comfyui.json"
        self.env = environment
        self.lock = Lock()
        self.wake = Event()
        port = (
            LocalComfyPort.model_validate_json(self.settings.read_bytes()).port
            if self.settings.exists()
            else None
        )
        self.connection = LocalComfyConnection(machine_id=machine_id, port=port, active_port=None)
        self.process: subprocess.Popen[bytes] | None = None

    def read(self) -> LocalComfyConnection:
        with self.lock:
            return self.connection.model_copy()

    def configure(self, port: int | None) -> None:
        with self.lock:
            write_json(self.settings, {"port": port})
            stop(self.process)
            self.process = None
            self.connection.port = port
            self.connection.active_port = None
            self.wake.set()

    def run(self, server: uvicorn.Server) -> None:
        try:
            with httpx.Client(timeout=1, trust_env=False) as http:
                while not server.should_exit:
                    self.wake.clear()
                    state = self.read()
                    if self.process is None or self.process.poll() is not None:
                        port = detect_comfy(http, state.active_port or state.port)
                        with self.lock:
                            if (
                                port
                                and not server.should_exit
                                and self.connection.port == state.port
                            ):
                                env = {
                                    **self.env,
                                    "COMFYSHOP_COMFY_URL": f"http://127.0.0.1:{port}",
                                    "COMFYSHOP_WORKER_CONFIG": str(self.root / "worker.json"),
                                    "COMFYSHOP_WORKER_STATE_DIR": str(self.root / "worker"),
                                }
                                self.process = launch(
                                    ["-m", "comfyshop_worker"], env, self.root / "logs/comfyui.log"
                                )
                                self.connection.active_port = port
                    self.wake.wait(2)
        finally:
            stop(self.process)


def desktop_app(
    settings: Settings, owner_id: str, worker: LocalWorker, ticket: str, bundle: Path
) -> FastAPI:
    app = create_app(settings)
    # 本机设置只在原生客户端注册。工作机在线状态、心跳、任务仍使用现有接口。
    desktop = APIRouter(prefix="/_desktop", include_in_schema=False)

    @desktop.get("/comfy")
    def local_connection(user: CurrentUser) -> LocalComfyConnection:
        if owner_id != user.id:
            raise HTTPException(404, msg("machine.notFound"))
        return worker.read()

    @desktop.put("/comfy", status_code=204)
    def change_port(body: LocalComfyPort, db: DB, user: LockedWriter) -> Response:
        local = local_connection(user)
        machine = owned_machine(db, local.machine_id, user.id)
        if machine.busy_until > now_ms():
            raise HTTPException(409, msg("machine.waitForTheCurrentTaskTo"))
        if local.port != body.port:
            worker.configure(body.port)
            machine.last_seen = machine.comfy_status = machine.catalog_synced_at = None
            machine.startup_issue = machine.startup_issue_at = None
            db.commit()
        return Response(status_code=204)

    library = CaseLibrary(bundle, settings)

    @desktop.get("/cases")
    def list_cases(db: DB, user: CurrentUser) -> dict:
        local_connection(user)
        return library.listing(db, user.id)

    @desktop.get("/examples/{name}")
    def example(name: str, user: CurrentUser) -> FileResponse:
        local_connection(user)
        return FileResponse(library.media(name), headers={"Cache-Control": "private, no-store"})

    @desktop.post("/cases/{key}")
    def copy_case(
        key: str, db: DB, user: LockedWriter, language: Literal["zh", "en"] = "zh"
    ) -> dict:
        local_connection(user)
        return library.copy(db, user.id, key, language)

    # create_app 的最后一条路由提供网页，桌面路由需要在网页路由之前匹配。
    app.router.routes[:0] = desktop.routes
    managed = f"/api/v1/machines/{worker.read().machine_id}"

    launch_path = f"/_launch/{ticket}"

    @app.middleware("http")
    async def desktop_only(request: Request, call_next: RequestResponseEndpoint) -> Response:
        nonlocal launch_path
        path = request.url.path
        if str(request.base_url).rstrip("/") != settings.public_url:
            return Response(status_code=403)
        if path.startswith("/_launch/"):
            if request.method != "GET" or not compare_digest(path.encode(), launch_path.encode()):
                return Response(status_code=404)
            # 仅持有启动管道一次性票据的原生窗口可领取会话，不能仅凭访问 localhost 登录。
            launch_path = ""
            response = RedirectResponse(
                "/",
                status_code=303,
                headers={
                    "Cache-Control": "no-store",
                    "Referrer-Policy": "no-referrer",
                },
            )
            with Session(app.state.engine) as db:
                establish_session(db.get_one(User, owner_id), request, response, db, settings)
            return response
        if path in {managed + "/rotate", managed + "/revoke"}:
            return Response(status_code=403)
        if path.startswith("/api/v1/auth/") and path not in {
            "/api/v1/auth/session",
            "/api/v1/auth/profile",
            "/api/v1/auth/profile/avatar",
        }:
            return Response(status_code=404)
        return await call_next(request)

    return app


def serve(bundle: Path, root: Path, port: int) -> None:
    os.umask(0o077)
    (root / "logs").mkdir(parents=True, exist_ok=True)
    with FileLock(root / "instance.lock", timeout=0), socket.socket() as listener:
        if sys.platform == "win32":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            listener.bind(("127.0.0.1", port))
        except OSError:
            listener.bind(("127.0.0.1", 0))
        listener.listen()
        origin = f"http://127.0.0.1:{listener.getsockname()[1]}"
        token = token_urlsafe(32)
        ticket = token_urlsafe(32)
        key_file = root / "settings.json"
        if not key_file.exists():
            write_json(key_file, {"connectionKey": Fernet.generate_key().decode()})
        suffix = ".exe" if sys.platform == "win32" else ""
        settings = DesktopSettings(
            data_dir=root,
            static_dir=bundle / "web",
            allowed_hosts=["127.0.0.1"],
            allowed_origins=[],
            public_url=origin,
            session_ttl_seconds=2592000,
            web_push_enabled=False,
            ffmpeg=str(bundle / "media" / f"ffmpeg{suffix}"),
            ffprobe=str(bundle / "media" / f"ffprobe{suffix}"),
            connection_encryption_key=SecretStr(
                json.loads(key_file.read_text("utf-8"))["connectionKey"]
            ),
            worker_service_tokens={"runninghub": SecretStr(token)},
        )
        owner_id, machine_id = prepare(bundle, settings)
        no_proxy = "127.0.0.1,localhost," + (os.getenv("NO_PROXY") or os.getenv("no_proxy") or "")
        env = {
            **os.environ,
            "NO_PROXY": no_proxy,
            "no_proxy": no_proxy,
            "COMFYSHOP_SERVER_URL": origin,
        }
        worker = LocalWorker(root, machine_id, env)
        app = desktop_app(settings, owner_id, worker, ticket, bundle)
        server = uvicorn.Server(
            uvicorn.Config(
                app,
                access_log=False,
                ws="none",
                loop="asyncio",
                http="h11",
                proxy_headers=False,
                timeout_graceful_shutdown=3,
            )
        )

        def wait_for_exit() -> None:
            sys.stdin.buffer.read(1)
            server.should_exit = True
            worker.wake.set()

        def supervise() -> None:
            while not server.started and not server.should_exit:
                worker.wake.wait(0.04)
            if server.should_exit:
                return
            cloud = None
            try:
                print(f"comfyshop-ready {origin}/_launch/{ticket}", flush=True)
                cloud = launch(
                    ["-c", "from comfyshop_runninghub_worker.worker import main; main()"],
                    {**env, "COMFYSHOP_WORKER_SERVICE_TOKENS__RUNNINGHUB": token},
                    root / "logs/runninghub.log",
                )
                worker.run(server)
            finally:
                server.should_exit = True
                stop(cloud)

        Thread(target=wait_for_exit, daemon=True).start()
        supervisor = Thread(target=supervise)
        supervisor.start()
        try:
            server.run(sockets=[listener])
        finally:
            server.should_exit = True
            worker.wake.set()
            supervisor.join()


if __name__ == "__main__":
    serve(Path(sys.argv[1]), Path(sys.argv[2]), int(sys.argv[3]))
