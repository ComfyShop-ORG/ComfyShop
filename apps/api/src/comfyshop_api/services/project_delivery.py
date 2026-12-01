"""在项目空间内筛选、标记并打包已完成的成品。"""

import csv
import re
from collections.abc import Iterator
from contextlib import closing
from dataclasses import dataclass
from io import StringIO
from shutil import copyfileobj
from tempfile import TemporaryFile
from typing import BinaryIO
from urllib.parse import quote
from zipfile import ZipFile

from fastapi import HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy import Select, and_, delete, select, tuple_
from sqlalchemy.orm import Session

from comfyshop_api.core.config import Settings
from comfyshop_api.core.i18n import msg
from comfyshop_api.db import write_lock
from comfyshop_api.models import (
    Artifact,
    Execution,
    Project,
    ProjectBatch,
    ProjectBatchAttempt,
    ProjectBatchRow,
    ProjectPick,
    Status,
    Task,
    WorkflowVersion,
)
from comfyshop_api.pagination import decode_cursor, split_page
from comfyshop_api.schemas import ProjectPickChange, ProjectResultPage, ProjectResultRead
from comfyshop_api.security import workspace_records
from comfyshop_api.services.media_records import artifact_read
from comfyshop_api.services.project_batches import require_batch
from comfyshop_api.services.teams import TeamAccess


@dataclass(frozen=True)
class DeliveryFilters:
    batch_id: str | None = None
    workflow_name: str | None = None
    created_from: int | None = None
    created_before: int | None = None


def _outputs(project: Project) -> Select[tuple[Artifact, Task]]:
    return (
        select(Artifact, Task)
        .join(Task, Task.id == Artifact.task_id)
        .join(
            Execution,
            and_(Execution.id == Artifact.execution_id, Execution.task_id == Artifact.task_id),
        )
        .where(
            Task.project_id == project.id,
            workspace_records(Task.owner_id, Task.team_id, project.owner_id, project.team_id),
            Execution.status == Status.SUCCEEDED,
            Artifact.visible(),
        )
    )


def _results(
    db: Session, project: Project, filters: DeliveryFilters, picked: bool
) -> Select[tuple[Artifact, Task, str | None, int, bool]]:
    batch_rows = (
        select(ProjectBatchAttempt.task_id, ProjectBatchAttempt.batch_id, ProjectBatchRow.label)
        .join(ProjectBatchRow)
        .join(ProjectBatch, ProjectBatch.id == ProjectBatchAttempt.batch_id)
        .where(ProjectBatch.project_id == project.id)
        .subquery()
    )
    query = (
        _outputs(project)
        .add_columns(
            batch_rows.c.label,
            WorkflowVersion.number,
            ProjectPick.artifact_id.is_not(None),
        )
        .join(WorkflowVersion, WorkflowVersion.id == Task.version_id)
        .outerjoin(batch_rows, batch_rows.c.task_id == Task.id)
        .outerjoin(
            ProjectPick,
            and_(ProjectPick.project_id == project.id, ProjectPick.artifact_id == Artifact.id),
        )
    )
    if filters.batch_id:
        require_batch(db, project, filters.batch_id)
        query = query.where(batch_rows.c.batch_id == filters.batch_id)
    if picked:
        query = query.where(ProjectPick.artifact_id.is_not(None))
    if name := (filters.workflow_name or "").strip():
        query = query.where(Task.workflow_name.icontains(name, autoescape=True))
    if filters.created_from is not None:
        query = query.where(Execution.created_at >= filters.created_from)
    if filters.created_before is not None:
        query = query.where(Execution.created_at < filters.created_before)
    return query.order_by(Artifact.created_at.desc(), Artifact.id.desc())


def list_delivery_results(
    db: Session,
    project: Project,
    filters: DeliveryFilters,
    picked: bool,
    cursor: str | None,
    limit: int,
) -> ProjectResultPage:
    query = _results(db, project, filters, picked)
    if position := decode_cursor(cursor, 2):
        query = query.where(tuple_(Artifact.created_at, Artifact.id) < tuple(position))
    rows = db.execute(query.limit(limit + 1)).tuples().all()
    items, next_cursor = split_page(rows, limit, lambda row: (row[0].created_at, row[0].id))
    return ProjectResultPage(
        items=[
            ProjectResultRead(
                **artifact_read(artifact, task).model_dump(),
                batch_row=label,
                workflow_version=version,
                picked=marked,
            )
            for artifact, task, label, version, marked in items
        ],
        next_cursor=next_cursor,
    )


def change_picks(
    db: Session, project: Project, body: ProjectPickChange, team: TeamAccess | None
) -> None:
    write_lock(db, Project, project.id)
    db.refresh(project)
    if project.deleted_at is not None:
        raise HTTPException(404, msg("project.notFound"))
    if project.archived_at is not None:
        raise HTTPException(409, msg("project.archived"))
    ids = {str(value) for value in body.artifact_ids}
    eligible = _outputs(project).with_only_columns(Artifact.id).where(Artifact.id.in_(ids))
    if set(db.scalars(eligible)) != ids:
        raise HTTPException(404, msg("projectDelivery.resultUnavailable"))
    present = set(
        db.scalars(
            select(ProjectPick.artifact_id).where(
                ProjectPick.project_id == project.id, ProjectPick.artifact_id.in_(ids)
            )
        )
    )
    if body.picked:
        changed = ids - present
        db.add_all(ProjectPick(project_id=project.id, artifact_id=value) for value in changed)
    else:
        changed = present
        if changed:
            db.execute(
                delete(ProjectPick).where(
                    ProjectPick.project_id == project.id, ProjectPick.artifact_id.in_(changed)
                )
            )
    if team and changed:
        team.record(db, "project.picksChanged", project.id)
    db.commit()


@dataclass(frozen=True)
class DeliveryFile:
    filename: str
    storage_name: str
    batch_row: str
    workflow_version: int


def _csv_text(value: str) -> str:
    # 文件名与行名称来自用户。表格按文本打开这些值。
    return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) else value


def _archive_filename(filename: str) -> str:
    return (
        re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", filename)
        .encode("utf-8")[:200]
        .decode("utf-8", errors="ignore")
        .strip(" .")
        or "file"
    )


def _archive_chunks(source: BinaryIO) -> Iterator[bytes]:
    with source:
        while chunk := source.read(1024 * 1024):
            yield chunk


def download_delivery(
    db: Session, project: Project, filters: DeliveryFilters, config: Settings
) -> StreamingResponse:
    rows = db.execute(_results(db, project, filters, True)).tuples()
    files = [
        DeliveryFile(artifact.filename, artifact.media.storage_name, label or "", version)
        for artifact, _, label, version, _ in rows
    ]
    if not files:
        raise HTTPException(409, msg("projectDelivery.empty"))
    filename = quote(project.name + ".zip", safe="")
    db.rollback()

    # 归档先完整落盘，原件读取失败时不会返回残缺的 ZIP。
    stream = TemporaryFile(mode="w+b")
    try:
        manifest = StringIO(newline="")
        writer = csv.writer(manifest)
        writer.writerow(("batch_row", "filename", "workflow_version", "archive_path"))
        storage = config.media_storage
        with ZipFile(stream, "w") as archive:
            for index, file in enumerate(files, 1):
                name = f"originals/{index:04d}-{_archive_filename(file.filename)}"
                path = storage.original_path(file.storage_name)
                source = path.open("rb") if path else storage.open_original(file.storage_name).body
                with closing(source), archive.open(name, "w", force_zip64=True) as output:
                    copyfileobj(source, output, length=1024 * 1024)
                writer.writerow(
                    (
                        _csv_text(file.batch_row),
                        _csv_text(file.filename),
                        f"v{file.workflow_version}",
                        name,
                    )
                )
            archive.writestr("manifest.csv", manifest.getvalue().encode("utf-8-sig"))
        size = stream.tell()
        stream.seek(0)
        return StreamingResponse(
            _archive_chunks(stream),
            media_type="application/zip",
            headers={
                "Content-Disposition": f"attachment; filename*=UTF-8''{filename}",
                "Content-Length": str(size),
                "Cache-Control": "private, no-store",
            },
        )
    except BaseException:
        stream.close()
        raise
