"""个人、团队及只读共享空间共用的项目入口。"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import StreamingResponse

from comfyshop_api.core.i18n import Language
from comfyshop_api.schemas import (
    ProjectArchive,
    ProjectBatchCreate,
    ProjectBatchDraft,
    ProjectBatchPage,
    ProjectBatchRead,
    ProjectBatchValidation,
    ProjectCreate,
    ProjectPage,
    ProjectPickChange,
    ProjectPresetCreate,
    ProjectPresetPage,
    ProjectPresetPreview,
    ProjectPresetRead,
    ProjectPresetTarget,
    ProjectRead,
    ProjectResultPage,
    request_aliases,
)
from comfyshop_api.security import DB, Config, CurrentUser, LockedWriter
from comfyshop_api.services import project_batches, project_delivery, project_presets
from comfyshop_api.services.projects import (
    ProjectMaterial,
    active_project,
    change_project_material,
    create_project,
    list_projects,
    project_read,
    scoped_project,
    set_project_archived,
    set_project_deleted,
    update_project,
)
from comfyshop_api.workspace_access import (
    SignedInWorkspaceReader,
    TeamEditor,
    TeamManager,
    TeamReader,
)

router = APIRouter(prefix="/projects", tags=["projects"])


@router.get("")
def projects(
    db: DB,
    team: TeamReader,
    owner_id: SignedInWorkspaceReader,
    search: Annotated[str, Query(max_length=80)] = "",
    archived: bool = False,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 24,
) -> ProjectPage:
    return list_projects(
        db, owner_id, team.team.id if team else None, search, cursor, limit, archived=archived
    )


@router.post("", status_code=201)
def add_project(body: ProjectCreate, db: DB, user: CurrentUser, team: TeamEditor) -> ProjectRead:
    return create_project(db, user.id, team, body)


@router.get("/{project_id}")
def get_project(
    project_id: UUID, db: DB, team: TeamReader, owner_id: SignedInWorkspaceReader
) -> ProjectRead:
    return project_read(
        scoped_project(db, str(project_id), owner_id, team.team.id if team else None)
    )


@router.put("/{project_id}")
def edit_project(
    project_id: UUID, body: ProjectCreate, db: DB, user: CurrentUser, team: TeamEditor
) -> ProjectRead:
    project = active_project(db, str(project_id), user.id, team.team.id if team else None)
    return update_project(db, project, body, team)


@router.put("/{project_id}/archive")
def archive_project(
    project_id: UUID, body: ProjectArchive, db: DB, user: CurrentUser, team: TeamManager
) -> ProjectRead:
    project = scoped_project(db, str(project_id), user.id, team.team.id if team else None)
    return set_project_archived(db, project, body.archived, team)


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: UUID, db: DB, user: CurrentUser, team: TeamManager) -> None:
    project = scoped_project(
        db, str(project_id), user.id, team.team.id if team else None, include_deleted=True
    )
    set_project_deleted(db, project, True, team)


@router.post("/{project_id}/restore")
def restore_project(project_id: UUID, db: DB, user: CurrentUser, team: TeamManager) -> ProjectRead:
    project = scoped_project(
        db, str(project_id), user.id, team.team.id if team else None, include_deleted=True
    )
    set_project_deleted(db, project, False, team)
    return project_read(project)


@router.post("/{project_id}/batches/validate")
def validate_project_batch(
    project_id: UUID,
    body: Annotated[ProjectBatchDraft, request_aliases(ProjectBatchDraft)],
    db: DB,
    user: LockedWriter,
    team: TeamEditor,
    config: Config,
    language: Language,
) -> ProjectBatchValidation:
    project = active_project(db, str(project_id), user.id, team.team.id if team else None)
    return project_batches.validate_batch(db, project, body, user, config, language)


@router.post("/{project_id}/batches", status_code=201, responses={200: {"model": ProjectBatchRead}})
def create_project_batch(
    project_id: UUID,
    body: Annotated[ProjectBatchCreate, request_aliases(ProjectBatchCreate)],
    response: Response,
    db: DB,
    user: LockedWriter,
    team: TeamEditor,
    config: Config,
    language: Language,
) -> ProjectBatchRead:
    project = scoped_project(db, str(project_id), user.id, team.team.id if team else None)
    result, created = project_batches.submit_batch(db, project, body, user, config, language, team)
    if not created:
        response.status_code = 200
    return result


@router.get("/{project_id}/batches")
def list_project_batches(
    project_id: UUID,
    db: DB,
    team: TeamReader,
    owner_id: SignedInWorkspaceReader,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 24,
) -> ProjectBatchPage:
    project = scoped_project(db, str(project_id), owner_id, team.team.id if team else None)
    return project_batches.list_batches(db, project, cursor, limit)


@router.get("/{project_id}/batches/{batch_id}")
def get_project_batch(
    project_id: UUID,
    batch_id: UUID,
    db: DB,
    team: TeamReader,
    owner_id: SignedInWorkspaceReader,
    language: Language,
) -> ProjectBatchRead:
    project = scoped_project(db, str(project_id), owner_id, team.team.id if team else None)
    return project_batches.read_batch(db, project, str(batch_id), language)


def delivery_filters(
    batch_id: UUID | None = None,
    workflow_name: Annotated[str | None, Query(max_length=120)] = None,
    created_from: int | None = None,
    created_before: int | None = None,
) -> project_delivery.DeliveryFilters:
    return project_delivery.DeliveryFilters(
        str(batch_id) if batch_id else None, workflow_name, created_from, created_before
    )


@router.get("/{project_id}/delivery")
def list_project_delivery(
    project_id: UUID,
    db: DB,
    team: TeamReader,
    owner_id: SignedInWorkspaceReader,
    filters: Annotated[project_delivery.DeliveryFilters, Depends(delivery_filters)],
    picked: bool = False,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 24,
) -> ProjectResultPage:
    project = scoped_project(db, str(project_id), owner_id, team.team.id if team else None)
    return project_delivery.list_delivery_results(db, project, filters, picked, cursor, limit)


@router.put("/{project_id}/delivery/selection", status_code=204)
def set_project_picks(
    project_id: UUID,
    body: Annotated[ProjectPickChange, request_aliases(ProjectPickChange)],
    db: DB,
    user: LockedWriter,
    team: TeamEditor,
) -> None:
    project = active_project(db, str(project_id), user.id, team.team.id if team else None)
    project_delivery.change_picks(db, project, body, team)


@router.get(
    "/{project_id}/delivery/archive",
    response_class=StreamingResponse,
    responses={
        200: {"content": {"application/zip": {"schema": {"type": "string", "format": "binary"}}}}
    },
)
def download_project_delivery(
    project_id: UUID,
    db: DB,
    team: TeamReader,
    owner_id: SignedInWorkspaceReader,
    config: Config,
    filters: Annotated[project_delivery.DeliveryFilters, Depends(delivery_filters)],
) -> StreamingResponse:
    project = scoped_project(db, str(project_id), owner_id, team.team.id if team else None)
    return project_delivery.download_delivery(db, project, filters, config)


@router.get("/{project_id}/presets")
def list_project_presets(
    project_id: UUID,
    workflow_id: UUID,
    db: DB,
    team: TeamReader,
    owner_id: SignedInWorkspaceReader,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 24,
) -> ProjectPresetPage:
    project = scoped_project(db, str(project_id), owner_id, team.team.id if team else None)
    return project_presets.list_presets(db, project, str(workflow_id), cursor, limit)


@router.post("/{project_id}/presets", status_code=201)
def save_project_preset(
    project_id: UUID,
    body: Annotated[ProjectPresetCreate, request_aliases(ProjectPresetCreate)],
    db: DB,
    user: LockedWriter,
    team: TeamEditor,
    language: Language,
) -> ProjectPresetRead:
    project = active_project(db, str(project_id), user.id, team.team.id if team else None)
    return project_presets.save_preset(db, project, user, body, language, team)


@router.post("/{project_id}/presets/{preset_id}/preview")
def preview_project_preset(
    project_id: UUID,
    preset_id: UUID,
    body: Annotated[ProjectPresetTarget, request_aliases(ProjectPresetTarget)],
    db: DB,
    user: CurrentUser,
    team: TeamEditor,
    language: Language,
) -> ProjectPresetPreview:
    project = active_project(db, str(project_id), user.id, team.team.id if team else None)
    return project_presets.preview_preset(db, project, user.id, str(preset_id), body, language)


@router.delete("/{project_id}/presets/{preset_id}", status_code=204)
def delete_project_preset(
    project_id: UUID, preset_id: UUID, db: DB, user: LockedWriter, team: TeamEditor
) -> None:
    project = active_project(db, str(project_id), user.id, team.team.id if team else None)
    project_presets.delete_preset(db, project, str(preset_id), user.id, team)


@router.put("/{project_id}/{kind}/{record_id}", status_code=204)
def link_project_material(
    project_id: UUID,
    kind: ProjectMaterial,
    record_id: UUID,
    db: DB,
    user: CurrentUser,
    team: TeamEditor,
) -> None:
    project = active_project(db, str(project_id), user.id, team.team.id if team else None)
    change_project_material(db, project, kind, str(record_id), True, team)


@router.delete("/{project_id}/{kind}/{record_id}", status_code=204)
def unlink_project_material(
    project_id: UUID,
    kind: ProjectMaterial,
    record_id: UUID,
    db: DB,
    user: CurrentUser,
    team: TeamEditor,
) -> None:
    project = active_project(db, str(project_id), user.id, team.team.id if team else None)
    change_project_material(db, project, kind, str(record_id), False, team)
