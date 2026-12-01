"""项目参数方案沿用当前工作流版本和工作机的输入校验。"""

from fastapi import HTTPException
from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session

from comfyshop_api.core.i18n import msg
from comfyshop_api.db import write_lock
from comfyshop_api.models import Project, ProjectPreset, User, WorkflowVersion
from comfyshop_api.pagination import decode_cursor, split_page
from comfyshop_api.schemas import (
    MEDIA_INPUT_KINDS,
    GenerationInputs,
    ProjectPresetCreate,
    ProjectPresetPage,
    ProjectPresetPreview,
    ProjectPresetRead,
    ProjectPresetTarget,
)
from comfyshop_api.services.inputs import scalar_form_value
from comfyshop_api.services.projects import active_project
from comfyshop_api.services.tasks import TaskGeneration, prepare_task_generation
from comfyshop_api.services.teams import TeamAccess


def _preset_read(preset: ProjectPreset, version: int) -> ProjectPresetRead:
    return ProjectPresetRead(
        id=preset.id, name=preset.name, workflow_version=version, created=preset.created_at
    )


def list_presets(
    db: Session, project: Project, workflow_id: str, cursor: str | None, limit: int
) -> ProjectPresetPage:
    query = (
        select(ProjectPreset, WorkflowVersion.number)
        .join(WorkflowVersion, WorkflowVersion.id == ProjectPreset.version_id)
        .where(ProjectPreset.project_id == project.id, ProjectPreset.workflow_id == workflow_id)
    )
    if position := decode_cursor(cursor, 2):
        query = query.where(tuple_(ProjectPreset.created_at, ProjectPreset.id) < tuple(position))
    rows = (
        db.execute(
            query.order_by(ProjectPreset.created_at.desc(), ProjectPreset.id.desc()).limit(
                limit + 1
            )
        )
        .tuples()
        .all()
    )
    items, next_cursor = split_page(rows, limit, lambda row: (row[0].created_at, row[0].id))
    return ProjectPresetPage(
        items=[_preset_read(preset, version) for preset, version in items], next_cursor=next_cursor
    )


def _preset(db: Session, project: Project, preset_id: str) -> ProjectPreset:
    preset = db.get(ProjectPreset, preset_id)
    if preset is None or preset.project_id != project.id:
        raise HTTPException(404, msg("projectPreset.notFound"))
    return preset


def _parameter_form(
    db: Session,
    project: Project,
    actor_id: str,
    workflow_id: str,
    target: ProjectPresetTarget,
    language: str,
) -> TaskGeneration:
    body = GenerationInputs(
        workflow_id=workflow_id,
        version_id=target.version_id,
        input_schema_hash=target.input_schema_hash,
        input_values={},
    )
    return prepare_task_generation(db, body, actor_id, project.team_id, target.machine_id, language)


def _lock_project(db: Session, project: Project, actor_id: str) -> None:
    write_lock(db, Project, project.id)
    db.refresh(project)
    active_project(db, project.id, actor_id, project.team_id)


def save_preset(
    db: Session,
    project: Project,
    user: User,
    body: ProjectPresetCreate,
    language: str,
    team: TeamAccess | None,
) -> ProjectPresetRead:
    _lock_project(db, project, user.id)
    if db.scalar(
        select(ProjectPreset.id).where(
            ProjectPreset.project_id == project.id,
            ProjectPreset.workflow_id == body.workflow_id,
            ProjectPreset.name == body.name,
        )
    ):
        raise HTTPException(409, msg("projectPreset.nameExists"))
    generation = _parameter_form(db, project, user.id, body.workflow_id, body, language)
    fields = {field.id: field for field in generation.inputs.form.fields}
    parameters = {}
    for field_id, value in body.input_values.items():
        field = fields.get(field_id)
        if field is None or field.kind in MEDIA_INPUT_KINDS:
            raise HTTPException(422, msg("input.thisParameterDoesNotBelongTo"))
        parameters[field_id] = {
            "kind": field.kind,
            "label": field.label,
            "value": scalar_form_value(field, value),
        }
    preset = ProjectPreset(
        project_id=project.id,
        workflow_id=generation.workflow.id,
        version_id=generation.version.id,
        owner_id=user.id,
        name=body.name,
        parameters=parameters,
    )
    db.add(preset)
    db.flush()
    if team:
        team.record(db, "project.presetSaved", project.id)
    result = _preset_read(preset, generation.version.number)
    db.commit()
    return result


def preview_preset(
    db: Session,
    project: Project,
    actor_id: str,
    preset_id: str,
    body: ProjectPresetTarget,
    language: str,
) -> ProjectPresetPreview:
    preset = _preset(db, project, preset_id)
    generation = _parameter_form(db, project, actor_id, preset.workflow_id, body, language)
    fields = {field.id: field for field in generation.inputs.form.fields}
    values = {}
    incompatible = []
    for field_id, parameter in preset.parameters.items():
        field = fields.get(field_id)
        if field is not None and field.kind == parameter["kind"]:
            try:
                values[field_id] = scalar_form_value(
                    field, parameter["value"], allow_runtime_choice=False
                )
                continue
            except HTTPException as error:
                if error.status_code != 422:
                    raise
        incompatible.append(field.label if field else parameter["label"])
    return ProjectPresetPreview(input_values=values, incompatible=incompatible)


def delete_preset(
    db: Session, project: Project, preset_id: str, actor_id: str, team: TeamAccess | None
) -> None:
    _lock_project(db, project, actor_id)
    preset = _preset(db, project, preset_id)
    if team:
        team.record(db, "project.presetDeleted", project.id)
    db.delete(preset)
    db.commit()
