"""项目批次保存行与任务的关系，校验和入队沿用普通生成。"""

import json
from collections import defaultdict
from uuid import UUID

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select, tuple_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from comfyshop_api.core.config import Settings
from comfyshop_api.core.i18n import Message, localize, msg
from comfyshop_api.db import write_lock
from comfyshop_api.models import (
    Asset,
    Execution,
    Project,
    ProjectBatch,
    ProjectBatchAttempt,
    ProjectBatchRow,
    Status,
    Task,
    User,
)
from comfyshop_api.pagination import decode_cursor, split_page
from comfyshop_api.schemas import (
    MEDIA_INPUT_KINDS,
    AssetReference,
    InputValue,
    ProjectBatchCreate,
    ProjectBatchDraft,
    ProjectBatchPage,
    ProjectBatchRead,
    ProjectBatchRowInput,
    ProjectBatchRowRead,
    ProjectBatchSummary,
    ProjectBatchTask,
    ProjectBatchValidation,
    TaskCreate,
    WorkflowInput,
)
from comfyshop_api.security import digest
from comfyshop_api.services.assets import asset_scope
from comfyshop_api.services.inputs import scalar_from_table
from comfyshop_api.services.machine_dispatch import dispatch_requirements
from comfyshop_api.services.projects import active_project, scoped_project
from comfyshop_api.services.tasks import (
    execution_can_retry,
    freeze_task_inputs,
    prepare_task_generation,
    submit_task,
    task_read,
)
from comfyshop_api.services.teams import TeamAccess
from comfyshop_api.services.works import reuse_work_inputs


def _summary(batch: ProjectBatch) -> ProjectBatchSummary:
    return ProjectBatchSummary(
        id=batch.id,
        workflow_name=batch.workflow_name,
        row_count=batch.row_count,
        created=batch.created_at,
    )


def list_batches(db: Session, project: Project, cursor: str | None, limit: int) -> ProjectBatchPage:
    query = select(ProjectBatch).where(ProjectBatch.project_id == project.id)
    if position := decode_cursor(cursor, 2):
        query = query.where(tuple_(ProjectBatch.created_at, ProjectBatch.id) < tuple(position))
    rows = db.scalars(
        query.order_by(ProjectBatch.created_at.desc(), ProjectBatch.id.desc()).limit(limit + 1)
    )
    items, next_cursor = split_page(list(rows), limit, lambda item: (item.created_at, item.id))
    return ProjectBatchPage(items=[_summary(batch) for batch in items], next_cursor=next_cursor)


def _batch_task(task: Task, execution: Execution | None, language: str) -> ProjectBatchTask:
    read = task_read(task, language=language)
    return ProjectBatchTask(
        id=read.id,
        execution_id=execution.id if execution else None,
        workflow_name=read.workflow_name,
        status=read.status,
        progress=read.progress,
        stage=read.stage,
        error=read.error,
        updated=read.updated,
        machine_id=read.machine_id,
        service=read.worker.connection != "machine",
        retryable=(
            task.status in (Status.FAILED, Status.CANCELLED)
            and task.claim_id is not None
            and execution is not None
            and execution_can_retry(execution)
        ),
    )


def require_batch(db: Session, project: Project, batch_id: str) -> ProjectBatch:
    batch = db.get(ProjectBatch, batch_id)
    if batch is None or batch.project_id != project.id:
        raise HTTPException(404, msg("projectBatch.notFound"))
    return batch


def batch_row_label(db: Session, task_id: str) -> str | None:
    return db.scalar(
        select(ProjectBatchRow.label)
        .join_from(ProjectBatchRow, ProjectBatchAttempt)
        .where(ProjectBatchAttempt.task_id == task_id)
    )


def read_batch(db: Session, project: Project, batch_id: str, language: str) -> ProjectBatchRead:
    batch = require_batch(db, project, batch_id)
    rows = db.execute(
        select(ProjectBatchRow, Task, Execution)
        .outerjoin(Task, (ProjectBatchRow.task_id == Task.id) & Task.visible())
        .outerjoin(Execution, (Execution.task_id == Task.id) & (Execution.index == 0))
        .where(ProjectBatchRow.batch_id == batch.id)
        .order_by(ProjectBatchRow.position)
    ).tuples()
    reworks: dict[int, list[ProjectBatchTask]] = defaultdict(list)
    for position, task, execution in db.execute(
        select(ProjectBatchAttempt.position, Task, Execution)
        .join(Task, Task.id == ProjectBatchAttempt.task_id)
        .outerjoin(Execution, (Execution.task_id == Task.id) & (Execution.index == 0))
        .where(
            ProjectBatchAttempt.batch_id == batch.id, ProjectBatchAttempt.reworked, Task.visible()
        )
        .order_by(Task.created_at, Task.id)
    ).tuples():
        reworks[position].append(_batch_task(task, execution, language))
    return ProjectBatchRead(
        **_summary(batch).model_dump(),
        rows=[
            ProjectBatchRowRead(
                position=row.position,
                label=row.label,
                task=_batch_task(task, execution, language) if task else None,
                reworks=reworks[row.position],
            )
            for row, task, execution in rows
        ],
    )


def _library_reference(
    db: Session, text: str, owner_id: str, team_id: str | None
) -> AssetReference:
    value = text.strip()
    matches = db.scalars(
        select(Asset.id)
        .where(
            asset_scope(owner_id, team_id),
            Asset.saved_at.is_not(None),
            (Asset.id == value) | (Asset.filename == value),
        )
        .order_by((Asset.id == value).desc())
        .limit(2)
    ).all()
    if not matches:
        raise HTTPException(404, msg("projectBatch.assetNotFound", value[:120]))
    if len(matches) > 1 and matches[0] != value:
        raise HTTPException(422, msg("projectBatch.ambiguousAsset", value[:120]))
    return AssetReference(asset_id=matches[0])


def _row_values(
    db: Session,
    body: ProjectBatchDraft,
    row: ProjectBatchRowInput,
    fields: dict[str, WorkflowInput],
    owner_id: str,
    team_id: str | None,
) -> dict[str, InputValue]:
    values = body.input_values.copy()
    for key, value in row.input_values.items():
        field = fields.get(key)
        if field is None:
            raise HTTPException(422, msg("input.thisParameterDoesNotBelongTo"))
        if isinstance(value, str):
            value = (
                _library_reference(db, value, owner_id, team_id)
                if field.kind in MEDIA_INPUT_KINDS
                else scalar_from_table(field, value)
            )
        values[key] = value
    return values


def _detail(error: HTTPException) -> str | Message:
    return error.detail if isinstance(error.detail, (str, Message)) else msg("api.invalidInput")


def validate_batch(
    db: Session,
    project: Project,
    body: ProjectBatchDraft,
    user: User,
    config: Settings,
    language: str,
) -> ProjectBatchValidation:
    team_id = project.team_id
    generation = prepare_task_generation(db, body, user.id, team_id, body.machine_id, language)
    fields = {field.id: field for field in generation.inputs.form.fields}
    errors: list[str | None] = []
    for row in body.rows:
        try:
            with db.begin_nested() as preview:
                values = _row_values(db, body, row, fields, user.id, team_id)
                if generation.source:
                    values = reuse_work_inputs(
                        db, generation.source, user.id, values, config, team_id=team_id
                    )
                graph, _, _, assets = freeze_task_inputs(
                    db, generation.inputs, values, user.id, team_id, config
                )
                if body.auto_assign:
                    dispatch_requirements(graph, generation.inputs.machine, team_id, assets)
                # 作品素材可能需要在当前空间登记引用，预检结束后撤销。
                preview.rollback()
            errors.append(None)
        except HTTPException as error:
            errors.append(localize(_detail(error), language))
    return ProjectBatchValidation(errors=errors)


def submit_batch(
    db: Session,
    project: Project,
    body: ProjectBatchCreate,
    user: User,
    config: Settings,
    language: str,
    team: TeamAccess | None,
) -> tuple[ProjectBatchRead, bool]:
    batch_id = str(body.id)
    fingerprint_fields = body.model_dump(
        mode="json", exclude={"auto_assign"} if not body.auto_assign else None
    )
    fingerprint = digest(json.dumps(fingerprint_fields, sort_keys=True, separators=(",", ":")))
    write_lock(db, Project, project.id)
    db.refresh(project)
    scoped_project(db, project.id, user.id, project.team_id)
    conflict = msg("task.theRepeatedRequestHasDifferentParameters")
    if prior := db.get(ProjectBatch, batch_id):
        if (
            prior.project_id != project.id
            or prior.owner_id != user.id
            or prior.request_hash != fingerprint
        ):
            raise HTTPException(409, conflict)
        return read_batch(db, project, batch_id, language), False
    active_project(db, project.id, user.id, project.team_id)
    generation = prepare_task_generation(
        db, body, user.id, project.team_id, body.machine_id, language
    )
    fields = {field.id: field for field in generation.inputs.form.fields}
    common = body.model_dump(exclude={"id", "rows", "input_values"})
    batch = ProjectBatch(
        id=batch_id,
        project_id=project.id,
        owner_id=user.id,
        workflow_name=generation.workflow.name,
        row_count=len(body.rows),
        request_hash=fingerprint,
    )
    db.add(batch)
    try:
        db.flush()
    except IntegrityError:
        raise HTTPException(409, conflict) from None
    for index, row in enumerate(body.rows):
        try:
            task_body = TaskCreate(
                **common,
                project_id=UUID(project.id),
                idempotency_key=digest(f"project-batch:{batch_id}:{index}"),
                input_values=_row_values(db, body, row, fields, user.id, project.team_id),
            )
            task, created = submit_task(
                db,
                user,
                task_body,
                config,
                language,
                team=team,
                commit=False,
                generation=generation,
                link_batch_replay=False,
            )
            if not created:
                raise HTTPException(409, conflict)
            db.add(
                ProjectBatchRow(batch_id=batch.id, position=index, label=row.label, task_id=task.id)
            )
            db.flush()
            db.add(
                ProjectBatchAttempt(
                    task_id=task.id, batch_id=batch.id, position=index, reworked=False
                )
            )
        except ValidationError:
            raise HTTPException(
                422, msg("projectBatch.rowError", index + 1, msg("api.invalidInput"))
            ) from None
        except HTTPException as error:
            raise HTTPException(
                error.status_code, msg("projectBatch.rowError", index + 1, _detail(error))
            ) from None
    db.commit()
    return read_batch(db, project, batch_id, language), True
