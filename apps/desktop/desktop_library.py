"""个人版内置案例。窗口只可选清单中的案例，不能传入图、文件路径或目标账号。"""

import hashlib
import json
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from secrets import token_urlsafe
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from comfyshop_api.core.config import Settings
from comfyshop_api.core.i18n import msg
from comfyshop_api.models import (
    Asset,
    MediaObject,
    Project,
    TeamRole,
    TvCanvas,
    User,
    Workflow,
    new_id,
)
from comfyshop_api.schemas import (
    MediaRead,
    ProjectCreate,
    ThumbnailRead,
    TvCreate,
    TvEdge,
    TvGraph,
    TvNode,
    TvSave,
    TvSavedView,
    TvViewport,
    TvWorkflow,
    WorkflowCreate,
)
from comfyshop_api.services.accounts import register
from comfyshop_api.services.assets import store_asset
from comfyshop_api.services.inputs import field_id
from comfyshop_api.services.originals import attach_original
from comfyshop_api.services.projects import active_project, change_project_material, create_project
from comfyshop_api.services.teams import (
    TeamAccess,
    create_team,
    find_team,
    require_team,
    set_member,
)
from comfyshop_api.services.tv import create_canvas, save_canvas
from comfyshop_api.services.workflows import import_workflow, parse_graph
from comfyshop_media.uploads import ReceivedMedia, inspect_media
from comfyshop_worker.config import write_json

DEMO_ACCOUNT = "ComfyShop.Demo"
STARTERS = ("utility_interpolation_image_upscale", "utility_image_stitch")
MEDIA_TYPES = {".png", ".webp", ".jpg", ".mp4", ".mp3", ".wav"}


class CaseLibrary:
    def __init__(self, bundle: Path, settings: Settings) -> None:
        self.directory = bundle / "starters"
        self.settings = settings
        self.index = json.loads((self.directory / "library.json").read_bytes())
        self.cases = {entry["id"]: entry for entry in self.index["cases"]}
        self.receipts = settings.data_dir / "cases"
        self.receipts.mkdir(exist_ok=True)

    def file(self, name: str) -> Path:
        if name not in self.index["files"] or Path(name).name != name:
            raise HTTPException(404, msg("asset.notFound"))
        return self.directory / name

    def media(self, name: str) -> Path:
        if Path(name).suffix not in MEDIA_TYPES:
            raise HTTPException(404, msg("asset.notFound"))
        return self.file(name)

    def read(self, name: str) -> bytes:
        payload = self.file(name).read_bytes()
        if hashlib.sha256(payload).hexdigest() != self.index["files"][name]:
            raise ValueError(f"案例文件校验失败 {name}")
        return payload

    @contextmanager
    def transaction(self, outer: Session) -> Iterator[tuple[Session, list[str]]]:
        """账号已持写锁。服务内部的多次提交限于保存点，任一步失败均回滚整包。"""
        originals: list[str] = []
        try:
            with Session(
                outer.connection(), join_transaction_mode="create_savepoint", expire_on_commit=False
            ) as db:
                yield db, originals
                db.commit()
            outer.commit()
        except Exception:
            outer.rollback()
            for name in originals:
                self.settings.media_storage.delete(name)
            raise

    def original(self, db: Session, filename: str, originals: list[str]) -> ReceivedMedia:
        source = self.media(filename)
        payload = self.read(filename)
        sha = self.index["files"][filename]
        existing = db.get(MediaObject, sha)
        if existing:
            return ReceivedMedia(
                source,
                sha,
                existing.size,
                existing.content_type,
                existing.width,
                existing.height,
                existing.duration_ms,
                existing.has_audio,
            )
        info = inspect_media(source, self.settings.ffprobe)
        storage = self.settings.media_storage
        # 存储支持硬链接，先复制，避免修改或删除安装目录时影响资料库。
        with storage.staging_directory() as staging:
            copy = Path(staging) / uuid4().hex
            copy.write_bytes(payload)
            media = ReceivedMedia(copy, sha, len(payload), *info)
            storage.put(copy.name, copy, media.content_type)
            originals.append(copy.name)
            attach_original(db, media, True)
            return media

    def workflow(
        self,
        db: Session,
        actor: User,
        team: TeamAccess | None,
        key: str,
        originals: list[str],
        language: str,
    ) -> Workflow:
        entry = self.index["workflows"][key]
        graph = json.loads(self.read(key + ".json"))
        team_id = team.team.id if team else None
        # 仅复用内容仍一致的本机草稿，保留改名、改图或删除后的用户选择。
        if team is None:
            graph_hash = parse_graph(graph)[1]
            matches = db.scalars(
                select(Workflow).where(
                    Workflow.owner_id == actor.id,
                    Workflow.team_id.is_(None),
                    Workflow.visible(),
                    Workflow.name.in_(list(entry["title"].values())),
                )
            )
            for match in matches:
                if match.versions[-1].graph_hash == graph_hash:
                    return match
        workflow, _ = import_workflow(
            db,
            actor,
            WorkflowCreate(name=entry["title"][language], category=entry["category"], graph=graph),
            team_id=team_id,
        )
        workflow.description = entry["tip"][language]
        workflow.default_cover_sha256 = self.original(db, entry["cover"], originals).sha256
        db.flush()
        return workflow

    def initialize(self, outer: Session, owner_id: str, first: bool) -> None:
        """复用团队的只读角色。演示账号没有登录入口，也没有工作机或任务。"""
        if outer.scalar(select(User.id).where(User.username_key == DEMO_ACCOUNT.casefold())):
            return
        with self.transaction(outer) as (db, originals):
            owner = db.get_one(User, owner_id)
            demo, _ = register(
                db, DEMO_ACCOUNT, token_urlsafe(48), None, self.settings.email_confirm_ttl_seconds
            )
            demo.nickname = "ComfyShop"
            team = create_team(db, demo.id, "Demo")
            access = require_team(db, team.id, demo.id)
            set_member(db, access, owner, TeamRole.READER)
            projects = {
                key: self.install(db, demo, access, entry, originals, "zh")
                for key, entry in self.cases.items()
            }
            if first:
                for key in STARTERS:
                    self.workflow(db, owner, None, key, originals, "zh")
            write_json(self.receipts / "demo.json", {"teamId": team.id, "projects": projects})

    def previous(self, db: Session, actor_id: str, key: str) -> dict | None:
        record = self.receipts / f"{key}.json"
        if not record.is_file():
            return None
        receipt = json.loads(record.read_bytes())
        project = db.get(Project, receipt["projectId"])
        if not project or project.deleted_at or project.owner_id != actor_id or project.team_id:
            return None
        canvas = db.get(TvCanvas, receipt["canvasId"])
        if not canvas or canvas.deleted_at or canvas.owner_id != actor_id or canvas.team_id:
            receipt["canvasId"] = None
        return receipt

    def card(self, case: dict) -> dict:
        url = "/_desktop/examples/" + case["cover"]
        width, height = case["width"], case["height"]
        media = MediaRead(
            src=url,
            width=width,
            height=height,
            thumbnail=ThumbnailRead(src=url, sizes=[max(width, height)]),
        )
        return {**case, "media": media.model_dump(by_alias=True)}

    def listing(self, db: Session, actor_id: str) -> dict:
        demo = json.loads((self.receipts / "demo.json").read_bytes())
        return {
            "cases": [self.card(case) for case in self.cases.values()],
            "workflows": self.index["workflows"],
            "demo": demo if find_team(db, demo["teamId"], actor_id) else None,
            "copies": {key: self.previous(db, actor_id, key) for key in self.cases},
        }

    def copy(self, outer: Session, actor_id: str, key: str, language: str) -> dict:
        if key not in self.cases:
            raise HTTPException(404, msg("project.notFound"))
        if existing := self.previous(outer, actor_id, key):
            return existing
        with self.transaction(outer) as (db, originals):
            receipt = self.install(
                db, db.get_one(User, actor_id), None, self.cases[key], originals, language
            )
            # 写锁串行化重复点击。异常退出时下次仍以真实项目和归属为准。
            write_json(self.receipts / f"{key}.json", receipt)
        return receipt

    def install(
        self,
        db: Session,
        actor: User,
        team: TeamAccess | None,
        case: dict,
        originals: list[str],
        language: str,
    ) -> dict:
        title = case["title"][language]
        story = case["story"][language]
        record = create_project(db, actor.id, team, ProjectCreate(name=title, description=story))
        project = active_project(db, record.id, actor.id, team.team.id if team else None)
        assets: dict[str, Asset] = {}
        nodes = [
            TvNode(
                id=new_id(), kind="text", name=title, text=story, x=64, y=170, width=680, height=155
            )
        ]
        edges: list[TvEdge] = []
        views: list[TvSavedView] = []
        for column, key in enumerate(case["workflows"]):
            entry = self.index["workflows"][key]
            workflow = self.workflow(db, actor, team, key, originals, language)
            change_project_material(db, project, "workflows", workflow.id, team, linked=True)
            for run in entry["samples"]:
                for name in [*run["inputs"].values(), run["file"]]:
                    if name in assets:
                        continue
                    received = self.original(db, name, originals)
                    asset = store_asset(
                        db,
                        actor.id,
                        new_id(),
                        name,
                        received,
                        self.settings,
                        False,
                        save_to_library=True,
                        team=team,
                    )
                    assets[name] = asset
                    change_project_material(db, project, "assets", asset.id, team, linked=True)
            views.append(append_shot(column, workflow, entry["samples"][0], assets, nodes, edges))
        tv = create_canvas(db, TvCreate(name=title, description=story), actor, team)
        graph = TvGraph(
            nodes=nodes,
            edges=edges,
            dismissed=[],
            viewport=TvViewport(zoom=0.75 if len(views) == 1 else 0.5),
            saved_views=views,
        )
        save_canvas(
            db,
            tv.id,
            TvSave(name=title, description=story, revision=tv.revision, graph=graph),
            actor,
            team,
            self.settings,
        )
        return {"projectId": project.id, "canvasId": tv.id}


def append_shot(
    column: int,
    workflow: Workflow,
    sample: dict,
    assets: dict[str, Asset],
    nodes: list[TvNode],
    edges: list[TvEdge],
) -> TvSavedView:
    """将首组选片的输入逐一连到对应工作流字段，输出样片作为素材保留。"""
    version = workflow.versions[-1]
    target = new_id()
    start = 64 + column * 830
    bindings: dict[str, str | None] = {}
    for row, (key, filename) in enumerate(sample["inputs"].items()):
        asset = assets[filename]
        source = TvNode(
            id=new_id(),
            kind=asset.content_type.split("/")[0],
            asset_id=asset.id,
            name=filename,
            x=start,
            y=410 + row * 290,
            width=210,
        )
        edge = TvEdge(id=new_id(), source=source.id, target=target)
        nodes.append(source)
        edges.append(edge)
        field = next(iter(version.graph[key]["inputs"]))
        bindings[field_id(key, field)] = edge.id
    output = assets[sample["file"]]
    nodes.append(
        TvNode(
            id=target,
            kind=output.content_type.split("/")[0],
            asset_id=output.id,
            name=workflow.name,
            x=start + 360,
            y=410 + 145 * (len(bindings) - 1),
            width=340,
            workflow=TvWorkflow(workflow_id=workflow.id, version_id=version.id, bindings=bindings),
        )
    )

    return TvSavedView(
        id=new_id(),
        name=workflow.name,
        x=start + 350,
        y=555 + 145 * (len(bindings) - 1),
        zoom=0.6 if len(bindings) > 2 else 0.9,
    )
