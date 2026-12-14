"""将随项目发布的原生工作流安装为图片编辑器的内部工具。版本由个人或团队自己的工作机执行。"""

import json
import secrets
from dataclasses import dataclass
from importlib.resources import files

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as postgres_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session, undefer

from comfyshop_api.core.categories import WorkflowCategory
from comfyshop_api.db import write_lock
from comfyshop_api.models import SYSTEM_AUTHOR_USERNAME, User, Workflow, WorkflowVersion, now_ms
from comfyshop_api.schemas import ImageToolKey, ImageToolOutpaint, ImageToolRead
from comfyshop_api.security import passwords
from comfyshop_api.services.image_tool_inputs import OUTPAINT_ID, SYSTEM_AUTHOR_ID, builtin_id
from comfyshop_api.services.inputs import field_id
from comfyshop_api.services.worker_types import route
from comfyshop_api.services.workflows import new_version
from comfyshop_media.uploads import image_pixel_limit

type Parameter = tuple[str, str, str]


@dataclass(frozen=True)
class BuiltinWorkflow:
    key: ImageToolKey
    name: str
    description: str
    parameters: tuple[Parameter, ...]
    advanced: tuple[Parameter, ...] = ()
    revision: int = 1

    @property
    def workflow_id(self) -> str:
        return builtin_id(self.key)

    @property
    def version_id(self) -> str:
        return builtin_id(f"{self.key}/v{self.revision}")


_SAMPLING = (("sample", "seed", "随机种子"), ("sample", "steps", "采样步数"))
_PROMPT = ("instruction", "string_b")
BUILTINS = (
    BuiltinWorkflow(
        "qwen-inpaint",
        "Qwen 局部重绘",
        "在原图上画出要修改的区域，或上传同尺寸的黑白遮罩，再描述改动。使用 Qwen Image 2.1。",
        (
            ("original", "image", "原图"),
            ("mask", "image", "遮罩"),
            (*_PROMPT, "修改要求"),
        ),
        _SAMPLING,
        revision=2,
    ),
    BuiltinWorkflow(
        "qwen-outpaint",
        "Qwen 扩图",
        "在图片编辑器中调整画布四边，描述要补画的内容。扩图模型按原图的位置延续场景，在接缝处过渡。",
        (("original", "image", "原图"), (*_PROMPT, "补画要求")),
        (
            ("canvas", "left", "左侧补画"),
            ("canvas", "top", "上方补画"),
            ("canvas", "right", "右侧补画"),
            ("canvas", "bottom", "下方补画"),
            *_SAMPLING,
        ),
        revision=2,
    ),
)


def image_tools(db: Session) -> list[ImageToolRead]:
    """将可用的 AI 工作流版本和原图输入提供给图片编辑器。"""
    versions = {
        version.id: version
        for version in db.scalars(
            select(WorkflowVersion)
            .options(undefer(WorkflowVersion.graph))
            .join(Workflow, Workflow.id == WorkflowVersion.workflow_id)
            .where(
                WorkflowVersion.id.in_([tool.version_id for tool in BUILTINS]),
                WorkflowVersion.published.is_(True),
                Workflow.published.is_(True),
                Workflow.visible(),
            )
        )
    }
    return [
        ImageToolRead(
            key=tool.key,
            workflow_id=version.workflow_id,
            version_id=version.id,
            source_field_id=field_id(*tool.parameters[0][:2]),
            prompt_field_id=field_id(*_PROMPT),
            worker=route(version.worker_kind, version.connection_scope),
            mask_field_id=field_id("mask", "image") if tool.key == "qwen-inpaint" else None,
            outpaint=ImageToolOutpaint(
                left=field_id("canvas", "left"),
                top=field_id("canvas", "top"),
                right=field_id("canvas", "right"),
                bottom=field_id("canvas", "bottom"),
                defaults={
                    field_id("canvas", side): version.graph["canvas"]["inputs"][side]
                    for side in ("left", "top", "right", "bottom")
                },
                max_pixels=image_pixel_limit(),
            )
            if version.workflow_id == OUTPAINT_ID
            else None,
        )
        for tool in BUILTINS
        if (version := versions.get(tool.version_id))
    ]


def _layout(tool: BuiltinWorkflow, graph: dict) -> list[dict]:
    layout = {
        (node, name): {"field_id": field_id(node, name), "section": section, "display_name": label}
        for section, parameters in (("default", tool.parameters), ("advanced", tool.advanced))
        for node, name, label in parameters
    }
    for node, item in graph.items():
        if item["class_type"] == "SaveImage":
            continue
        for name, value in item["inputs"].items():
            if (node, name) not in layout and not isinstance(value, list):
                layout[node, name] = {"field_id": field_id(node, name), "section": "hidden"}
    return list(layout.values())


def install_builtin_workflows(db: Session) -> None:
    expected = {tool.version_id for tool in BUILTINS}
    if expected == set(
        db.scalars(select(WorkflowVersion.id).where(WorkflowVersion.id.in_(expected)))
    ):
        return
    # 专用作者名包含注册和登录表单均不接受的点号，且无可用密码。
    insert = postgres_insert if db.get_bind().dialect.name == "postgresql" else sqlite_insert
    db.execute(
        insert(User)
        .values(
            id=SYSTEM_AUTHOR_ID,
            username=SYSTEM_AUTHOR_USERNAME,
            username_key=SYSTEM_AUTHOR_USERNAME.casefold(),
            nickname="ComfyShop 系统",
            password_hash=passwords.hash(secrets.token_urlsafe(48)),
        )
        .on_conflict_do_nothing()
    )
    write_lock(db, User, SYSTEM_AUTHOR_ID)
    for tool in BUILTINS:
        workflow = db.get(Workflow, tool.workflow_id)
        if workflow is None:
            workflow = Workflow(id=tool.workflow_id, owner_id=SYSTEM_AUTHOR_ID)
            db.add(workflow)
        elif workflow.versions and workflow.versions[-1].number >= tool.revision:
            continue
        graph = json.loads(
            files("comfyshop_api").joinpath("builtin_graphs", f"{tool.key}.json").read_text("utf-8")
        )
        workflow.name = tool.name
        workflow.description = tool.description
        workflow.category = WorkflowCategory.IMAGE_TOOL
        version = new_version(workflow, graph)
        version.id = tool.version_id
        version.number = tool.revision
        version.parameter_layout = _layout(tool, graph)
        version.outputs = {"image": 0}
        version.published = workflow.published = True
        workflow.published_version_id = version.id
        workflow.updated_at = now_ms()
