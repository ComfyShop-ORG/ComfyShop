"""当前空间的 TV 瀑布流、画布和节点生成入口。"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, Response
from fastapi.concurrency import run_in_threadpool

from comfyshop_api.core.i18n import Language
from comfyshop_api.schemas import (
    ProjectArchive,
    TaskRead,
    TvCreate,
    TvPage,
    TvRead,
    TvRunCreate,
    TvSave,
    TvViewportRead,
    TvViewportSave,
    request_aliases,
)
from comfyshop_api.security import DB, Config, CurrentUser
from comfyshop_api.services.connections import cancel_remote
from comfyshop_api.services.tasks import task_read
from comfyshop_api.services.tv import (
    create_canvas,
    list_canvases,
    lock_canvas,
    read_canvas,
    run_node,
    save_canvas,
    save_viewport,
    scoped_canvas,
    set_canvas_archived,
    set_canvas_deleted,
)
from comfyshop_api.workspace_access import (
    SignedInWorkspaceReader,
    TeamEditor,
    TeamManager,
    TeamReader,
)

router = APIRouter(prefix="/tvs", tags=["tvs"])


@router.get("")
def list_tvs(
    db: DB,
    owner_id: SignedInWorkspaceReader,
    team: TeamReader,
    search: Annotated[str, Query(max_length=80)] = "",
    archived: bool = False,
    cursor: Annotated[str | None, Query(max_length=512)] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 24,
) -> TvPage:
    return list_canvases(
        db,
        owner_id,
        team.team.id if team else None,
        cursor,
        limit,
        search=search,
        archived=archived,
    )


@router.post("", status_code=201)
def create_tv(
    body: TvCreate, db: DB, user: CurrentUser, team: TeamEditor, language: Language
) -> TvRead:
    return read_canvas(db, create_canvas(db, body, user, team), language)


@router.get("/{tv_id}")
def get_tv(
    tv_id: UUID, db: DB, owner_id: SignedInWorkspaceReader, team: TeamReader, language: Language
) -> TvRead:
    return read_canvas(db, scoped_canvas(db, str(tv_id), owner_id, team), language)


@router.put("/{tv_id}")
async def update_tv(
    tv_id: UUID,
    body: Annotated[TvSave, request_aliases(TvSave)],
    db: DB,
    user: CurrentUser,
    team: TeamEditor,
    config: Config,
    language: Language,
) -> TvRead:
    tv, cancelled = await run_in_threadpool(save_canvas, db, str(tv_id), body, user, team, config)
    for task in cancelled:
        await cancel_remote(db, task, config)
    return await run_in_threadpool(read_canvas, db, tv, language)


@router.put("/{tv_id}/viewport")
def update_tv_viewport(
    tv_id: UUID,
    body: Annotated[TvViewportSave, request_aliases(TvViewportSave)],
    db: DB,
    user: CurrentUser,
    team: TeamEditor,
) -> TvViewportRead:
    return save_viewport(db, str(tv_id), body, user, team)


@router.put("/{tv_id}/archive")
def archive_tv(
    tv_id: UUID,
    body: ProjectArchive,
    db: DB,
    user: CurrentUser,
    team: TeamManager,
    language: Language,
) -> TvRead:
    tv = lock_canvas(db, str(tv_id), user.id, team)
    set_canvas_archived(db, tv, body.archived, team)
    return read_canvas(db, tv, language)


@router.delete("/{tv_id}", status_code=204)
def delete_tv(tv_id: UUID, db: DB, user: CurrentUser, team: TeamManager) -> None:
    tv = lock_canvas(db, str(tv_id), user.id, team, include_deleted=True)
    set_canvas_deleted(db, tv, True, team)


@router.post("/{tv_id}/restore")
def restore_tv(
    tv_id: UUID, db: DB, user: CurrentUser, team: TeamManager, language: Language
) -> TvRead:
    tv = lock_canvas(db, str(tv_id), user.id, team, include_deleted=True)
    set_canvas_deleted(db, tv, False, team)
    return read_canvas(db, tv, language)


@router.post(
    "/{tv_id}/nodes/{node_id}/generate", status_code=201, responses={200: {"model": TaskRead}}
)
def generate_tv_node(
    tv_id: UUID,
    node_id: UUID,
    body: Annotated[TvRunCreate, request_aliases(TvRunCreate)],
    response: Response,
    db: DB,
    user: CurrentUser,
    team: TeamEditor,
    config: Config,
    language: Language,
) -> TaskRead:
    tv = lock_canvas(db, str(tv_id), user.id, team)
    task, created = run_node(db, tv, str(node_id), body, user, team, config, language)
    if not created:
        response.status_code = 200
    return task_read(task, language=language)
