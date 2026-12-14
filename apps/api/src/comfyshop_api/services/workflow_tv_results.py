"""工作流版本的 TV 输出展示设置。"""

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from comfyshop_api.core.i18n import msg
from comfyshop_api.models import Artifact, Execution, Status, Task, WorkflowVersion
from comfyshop_api.schemas import (
    TvResultLayout,
    TvResultOption,
    TvResultOutputNode,
    TvResultSettings,
)
from comfyshop_api.services.inputs import field_id
from comfyshop_api.services.worker_types import worker_type


def result_layout(version: WorkflowVersion) -> TvResultLayout | None:
    return (
        TvResultLayout.model_validate(version.tv_result_layout)
        if version.tv_result_layout
        else None
    )


def _dimensions(version: WorkflowVersion) -> list[TvResultOption]:
    labels = {
        row["field_id"]: row["display_name"]
        for row in version.parameter_layout or []
        if row.get("display_name")
    }
    if version.format in ("api", "remote"):
        return [
            TvResultOption(id=key, label=labels.get(key) or f"{name} · {node_id}")
            for node_id, node in version.graph.items()
            for name, default in node["inputs"].items()
            if type(default) in (int, float) or (isinstance(default, str) and default.isdecimal())
            for key in (field_id(node_id, name),)
        ]
    if version.format == "service":
        return [
            TvResultOption(
                id=field["name"],
                label=labels.get(field["name"]) or field.get("label") or field["name"],
            )
            for field in version.graph["fields"]
            if field["kind"] in ("integer", "number")
        ]
    return []


def _output_labels(version: WorkflowVersion) -> dict[str, str]:
    labels = {}
    if version.format in ("api", "remote"):
        graph = version.graph
        upstream = {
            value[0]
            for node in graph.values()
            for value in node["inputs"].values()
            if isinstance(value, list)
            and len(value) == 2
            and isinstance(value[0], str)
            and type(value[1]) is int
        }
        for id_ in sorted(graph, key=lambda id_: id_ in upstream):
            node = graph[id_]
            meta = node.get("_meta")
            title = meta.get("title") if isinstance(meta, dict) else None
            labels[id_] = str(title or node["class_type"])
    if node_id := worker_type(version.worker_kind).output_node:
        labels.setdefault(node_id, node_id)
    return labels


def read_result_settings(db: Session, version: WorkflowVersion) -> TvResultSettings:
    labels = _output_labels(version)
    known_slots: dict[str, list[str]] = {}
    recorded = db.execute(
        select(Artifact.output_node_id, Artifact.output_slot)
        .join(Execution, Execution.id == Artifact.execution_id)
        .join(Task, Task.id == Artifact.task_id)
        .where(
            Task.version_id == version.id, Execution.status == Status.SUCCEEDED, Artifact.visible()
        )
        .distinct()
        .order_by(Artifact.output_node_id, Artifact.output_slot)
    )
    for node_id, slot in recorded:
        if node_id in labels and slot:
            known_slots.setdefault(node_id, []).append(slot)
    # 已验证的输出优先。原生图中的其他节点也可在首次生成前按 ID 配置。
    node_ids = dict.fromkeys([*known_slots, *labels])
    return TvResultSettings(
        layout=result_layout(version),
        output_nodes=[
            TvResultOutputNode(
                id=node_id, label=labels[node_id], slots=known_slots.get(node_id, [])
            )
            for node_id in node_ids
        ],
        dimension_fields=_dimensions(version),
    )


def set_result_layout(version: WorkflowVersion, layout: TvResultLayout | None) -> None:
    if layout:
        if (
            version.format == "ui"
            or (layout.output_node_id and layout.output_node_id not in _output_labels(version))
            or (layout.output_slot and not layout.output_node_id)
        ):
            raise HTTPException(422, msg("workflow.invalidTvOutput"))
        if layout.mode == "grid":
            fields = {entry.id for entry in _dimensions(version)}
            if layout.rows_field_id not in fields or layout.columns_field_id not in fields:
                raise HTTPException(422, msg("workflow.invalidTvGrid"))
        elif layout.rows_field_id or layout.columns_field_id:
            raise HTTPException(422, msg("workflow.invalidTvGrid"))
    version.tv_result_layout = layout.model_dump() if layout else None
