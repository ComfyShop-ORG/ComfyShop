"""目录列表和直接访问公共内容使用的可见条件。"""

from sqlalchemy import ColumnElement

from comfyshop_api.models import Team, Work, Workflow, WorkflowVersion
from comfyshop_api.services.image_tool_inputs import SYSTEM_AUTHOR_ID


def listed_workflow() -> ColumnElement[bool]:
    """目录、搜索、收藏、项目和自选重绘共用。图片编辑器仍可按版本读取和执行内部工作流。"""
    return Workflow.visible() & (Workflow.owner_id != SYSTEM_AUTHOR_ID)


def public_catalog_workflow() -> ColumnElement[bool]:
    return Workflow.publicly_visible() & (
        Workflow.team_id.is_(None) | Workflow.official_key.is_(None)
    )


def public_work_condition() -> ColumnElement[bool]:
    return (
        Work.visible()
        & Work.published.is_(True)
        & Team.active_scope(Work.team_id)
        & Workflow.visible()
        & Team.active_scope(Workflow.team_id)
        & (Work.outputs_only | Workflow.published)
    )


def public_workflow_version(*, catalog: bool = False) -> ColumnElement[bool]:
    workflow = public_catalog_workflow() if catalog else Workflow.publicly_visible()
    return workflow & WorkflowVersion.published
