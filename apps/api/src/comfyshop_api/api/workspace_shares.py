from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Path

from comfyshop_api.pagination import DEFAULT_PAGE_SIZE, Cursor, Limit
from comfyshop_api.schemas import WorkspaceShareAccount, WorkspaceSharePage
from comfyshop_api.security import DB, CurrentUser, LockedWriter
from comfyshop_api.services.workspace_shares import (
    grant_workspace_share,
    list_workspace_shares,
    require_shared_workspace,
)
from comfyshop_api.services.workspace_shares import (
    revoke_workspace_share as revoke_share,
)

router = APIRouter(prefix="/workspace", tags=["workspace"])


@router.get("/shares")
def workspace_shares(
    db: DB,
    user: CurrentUser,
    direction: Literal["sent", "received"],
    cursor: Cursor = None,
    limit: Limit = DEFAULT_PAGE_SIZE,
) -> WorkspaceSharePage:
    return list_workspace_shares(db, user.id, direction, cursor, limit)


@router.put("/shares/by-name/{username}", status_code=204)
def add_workspace_share(
    username: Annotated[str, Path(min_length=2, max_length=32)], db: DB, user: LockedWriter
) -> None:
    grant_workspace_share(db, user.id, username)


@router.delete("/shares/{viewer_id}", status_code=204)
def revoke_workspace_share(viewer_id: UUID, db: DB, user: LockedWriter) -> None:
    revoke_share(db, user.id, str(viewer_id))


@router.get("/shared/{owner_id}")
def shared_workspace_account(owner_id: UUID, db: DB, user: CurrentUser) -> WorkspaceShareAccount:
    return require_shared_workspace(db, str(owner_id), user.id)
