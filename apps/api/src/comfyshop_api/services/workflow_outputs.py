"""从服务声明和成功执行记录确定版本输出，发布后固定顺序。"""

from collections.abc import Iterable, Sequence
from typing import cast

from sqlalchemy import select
from sqlalchemy.orm import Session

from comfyshop_api.models import Artifact, Execution, Status, Task, Workflow, WorkflowVersion
from comfyshop_api.schemas import MEDIA_INPUT_KINDS, MediaKind
from comfyshop_api.services.media_records import media_kind


def output_order(kinds: Iterable[str | None], preferred: str | None = None) -> dict[str, int]:
    order = dict.fromkeys(kind for kind in kinds if kind in (*MEDIA_INPUT_KINDS, "text"))
    if preferred in order:
        order = {preferred: None, **order}
    return {kind: index for index, kind in enumerate(order) if kind is not None}


def declared_outputs(execution: dict) -> dict[str, int]:
    return output_order(
        [execution.get("output_kind"), *execution.get("additional_output_kinds", [])]
    )


def ordered_outputs(outputs: dict[str, int] | None) -> list[MediaKind]:
    values = outputs or {}
    return [cast(MediaKind, kind) for kind in sorted(values, key=values.__getitem__)]


def verified_output_order(content_types: Iterable[str], category: str) -> dict[str, int]:
    return _observed_outputs((media_kind(value) for value in content_types), category)


def _observed_outputs(kinds: Iterable[str], category: str) -> dict[str, int]:
    primary = {"llm": "text", "image_tool": "image", "video_tool": "video"}.get(category, category)
    return output_order(kinds, primary)


def record_execution_outputs(db: Session, task_id: str, artifacts: Sequence[Artifact]) -> None:
    record = db.execute(
        select(WorkflowVersion, Workflow.category)
        .join(Task, Task.version_id == WorkflowVersion.id)
        .join(Workflow, Workflow.id == WorkflowVersion.workflow_id)
        .where(Task.id == task_id, ~WorkflowVersion.published, WorkflowVersion.format != "service")
        .with_for_update(of=WorkflowVersion)
        .execution_options(populate_existing=True)
    ).one_or_none()
    if record:
        version, category = record
        kinds = [
            *ordered_outputs(version.outputs),
            *(media_kind(a.content_type) for a in artifacts),
        ]
        version.outputs = _observed_outputs(kinds, category)


def publish_outputs(db: Session, version: WorkflowVersion, category: str) -> None:
    if version.published:
        return
    if version.format == "service":
        version.outputs = declared_outputs(version.graph["execution"])
        return
    content_types = db.scalars(
        select(Artifact.content_type)
        .join(Execution, Execution.id == Artifact.execution_id)
        .join(Task, Task.id == Artifact.task_id)
        .where(Task.version_id == version.id, Execution.status == Status.SUCCEEDED)
        .order_by(Task.created_at, Task.id, Execution.index, Artifact.output_index, Artifact.id)
    )
    version.outputs = verified_output_order(content_types, category)
