"""个人、团队及只读共享空间共用的项目入口。"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Request

from comfyshop_api.pagination import DEFAULT_PAGE_SIZE, Cursor, Limit
from comfyshop_api.schemas import ProjectArchive, ProjectCreate, ProjectPage, ProjectRead
from comfyshop_api.security import DB, CurrentUser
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
    cursor: Cursor = None,
    limit: Limit = DEFAULT_PAGE_SIZE,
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
    set_project_deleted(db, str(project_id), user.id, team, deleted=True)


@router.post("/{project_id}/restore")
def restore_project(project_id: UUID, db: DB, user: CurrentUser, team: TeamManager) -> ProjectRead:
    return project_read(set_project_deleted(db, str(project_id), user.id, team, deleted=False))


@router.delete("/{project_id}/{kind}/{record_id}", name="unlink_project_material", status_code=204)
@router.put("/{project_id}/{kind}/{record_id}", name="link_project_material", status_code=204)
def set_project_material(
    project_id: UUID,
    kind: ProjectMaterial,
    record_id: UUID,
    request: Request,
    db: DB,
    user: CurrentUser,
    team: TeamEditor,
) -> None:
    project = active_project(db, str(project_id), user.id, team.team.id if team else None)
    change_project_material(db, project, kind, str(record_id), team, linked=request.method == "PUT")
