"""在临时目录验证桌面端独有的探测、启动和切换端口行为。"""

import shutil
from pathlib import Path
from secrets import token_urlsafe

import httpx
import pytest
from desktop_runtime import DesktopSettings, LocalWorker, desktop_app, detect_comfy, prepare
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from comfyshop_api.models import (
    Machine,
    Project,
    ProjectAsset,
    Task,
    TeamMember,
    TeamRole,
    TvCanvas,
    Workflow,
    now_ms,
)


def test_detect_comfy() -> None:
    ports: list[int | None] = []
    ready = False

    def stats(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "127.0.0.1" and request.url.path == "/system_stats"
        ports.append(request.url.port)
        if request.url.port == 8188:
            return httpx.Response(200, json={"system": {}, "devices": []})
        if request.url.port == 8189:
            return httpx.Response(302, headers={"Location": "http://127.0.0.1:8000/system_stats"})
        if not ready:
            raise httpx.ConnectError("服务尚未启动")
        return httpx.Response(200, json={"system": {"comfyui_version": "test"}, "devices": []})

    with httpx.Client(transport=httpx.MockTransport(stats)) as client:
        assert detect_comfy(client, None) is None
        ready = True
        assert detect_comfy(client, None) == 8000
        assert detect_comfy(client, 8189) is None
        assert detect_comfy(client, 12345) == 12345
    assert ports == [8188, 8000, 8188, 8000, 8189, 12345]


@pytest.fixture
def installation(tmp_path: Path) -> tuple[Path, DesktopSettings, str, str]:
    desktop = Path(__file__).resolve().parent
    api = desktop.parent / "api"
    bundle = tmp_path / "runtime"
    shutil.copytree(api / "migrations", bundle / "migrations")
    shutil.copyfile(api / "alembic.ini", bundle / "alembic.ini")
    shutil.copytree(desktop / "starters", bundle / "starters")
    origin = "http://127.0.0.1:18724"
    settings = DesktopSettings(
        data_dir=tmp_path,
        database_url=f"sqlite:///{tmp_path / 'test.db'}",
        static_dir=None,
        public_url=origin,
        allowed_hosts=["127.0.0.1"],
        allowed_origins=[],
        web_push_enabled=False,
    )
    owner, machine = prepare(bundle, settings)
    return bundle, settings, owner, machine


def test_personal_space_and_local_port(installation, tmp_path: Path) -> None:
    bundle, settings, owner, machine = installation
    origin = settings.public_url
    key = (tmp_path / "worker.json").read_bytes()
    endpoint = "/_desktop/comfy"
    for first in (True, False):
        if not first:
            assert prepare(bundle, settings) == (owner, machine)
            assert (tmp_path / "worker.json").read_bytes() == key
        worker = LocalWorker(tmp_path, machine, {})
        ticket = token_urlsafe(32)
        app = desktop_app(settings, owner, worker, ticket, bundle)
        with TestClient(app, base_url=origin, follow_redirects=False) as client:
            assert client.get(endpoint).status_code == 401
            assert client.get(f"/_launch/{ticket}").status_code == 303
            assert client.get(f"/_launch/{ticket}").status_code == 404
            assert client.post("/api/v1/auth/register").status_code == 404
            assert client.get("/api/v1/machines").json()["defaultMachineId"] == machine
            assert client.get(endpoint).json() == {
                "machineId": machine,
                "port": None if first else 9090,
                "activePort": None,
            }
            assert client.put(endpoint, json={"port": 9090}).status_code == 403
            session = client.get("/api/v1/auth/session").json()
            client.headers.update({"Origin": origin, "X-CSRF-Token": session["csrfToken"]})
            for port in (0, 65536, "8188", True):
                assert client.put(endpoint, json={"port": port}).status_code == 422
            assert client.put(endpoint, json={"port": 9090 if first else None}).status_code == 204
            with Session(app.state.engine) as db, db.begin():
                workflows = db.scalars(select(Workflow).where(Workflow.owner_id == owner)).all()
                assert len(workflows) == 2
                assert all(w.default_cover_sha256 for w in workflows)
                if first:
                    db.get_one(Machine, machine).busy_until = now_ms() + 60_000
            if first:
                assert client.put(endpoint, json={"port": 9091}).status_code == 409
                assert client.get(endpoint).json()["port"] == 9090
                with Session(app.state.engine) as db, db.begin():
                    db.get_one(Machine, machine).busy_until = 0
            else:
                assert client.get(endpoint).json()["port"] is None


def test_demo_and_case_copy(installation, tmp_path: Path) -> None:
    bundle, settings, owner, machine = installation
    ticket = token_urlsafe(32)
    app = desktop_app(settings, owner, LocalWorker(tmp_path, machine, {}), ticket, bundle)
    base = "/_desktop/cases"
    uri = base + "/expressions"
    with TestClient(app, base_url=settings.public_url, follow_redirects=False) as client:
        assert client.get(base).status_code == 401
        assert client.get("/_desktop/examples/coffee.png").status_code == 401
        client.get(f"/_launch/{ticket}")
        assert client.get("/_desktop/examples/coffee.png").headers["content-type"] == "image/png"
        assert client.get("/_desktop/examples/library.json").status_code == 404
        assert client.get("/_desktop/examples/other.png").status_code == 404
        assert client.post(uri).status_code == 403
        token = client.get("/api/v1/auth/session").json()["csrfToken"]
        client.headers.update({"Origin": settings.public_url, "X-CSRF-Token": token})
        assert client.post(base + "/unknown").status_code == 404
        index = client.get(base).json()
        demo = index["demo"]
        team = {"workspace_team": demo["teamId"]}
        projects = "/api/v1/projects"
        assert len(client.get(projects, params=team).json()["items"]) == len(index["cases"])
        demo_project = f"{projects}/{demo['projects']['expressions']['projectId']}"
        assert client.get(demo_project).status_code == 404
        edit = {"name": "我改过的分镜", "description": ""}
        assert client.put(demo_project, params=team, json=edit).status_code == 403

        # 在已写入首个工作流和素材之后损坏下一个图，整包应回滚。
        graph = bundle / "starters/beats.json"
        original = graph.read_bytes()
        graph.write_bytes(b"{}")
        with pytest.raises(ValueError, match="案例文件校验失败"):
            client.post(uri)
        graph.write_bytes(original)
        assert client.get(projects).json()["items"] == []
        assert not client.get(base).json()["copies"]["expressions"]

        response = client.post(uri)
        response.raise_for_status()
        receipt = response.json()
        project = f"{projects}/{receipt['projectId']}"
        assert client.put(project, json=edit).status_code == 200
        assert client.post(uri).json() == receipt
        assert client.get(project).json()["name"] == edit["name"]
        assert client.get(project, params=team).status_code == 404
        assert len(client.get(projects).json()["items"]) == 1
        assert client.get("/api/v1/tvs/" + receipt["canvasId"]).status_code == 200
        with Session(app.state.engine) as db:
            assert db.get_one(TeamMember, (demo["teamId"], owner)).role == TeamRole.READER
            assert db.get_one(Project, receipt["projectId"]).team_id is None
            assert (
                db.scalar(
                    select(func.count())
                    .select_from(ProjectAsset)
                    .where(ProjectAsset.project_id == receipt["projectId"])
                )
                == 16
            )
            graph_data = db.get_one(TvCanvas, receipt["canvasId"]).graph
            assert len(graph_data["edges"]) == 8
            assert all(n["workflow"]["bindings"] for n in graph_data["nodes"] if n.get("workflow"))
            assert (
                db.scalar(
                    select(func.count()).select_from(Workflow).where(Workflow.owner_id == owner)
                )
                == 4
            )
            assert db.scalar(select(func.count()).select_from(Task)) == 0
        assert client.get(base).json()["copies"]["expressions"] == receipt
    assert prepare(bundle, settings) == (owner, machine)
