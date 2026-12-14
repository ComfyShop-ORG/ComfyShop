"""在路由入口解析个人空间、团队空间和 TV 筛选的访问权限。"""

from typing import Annotated
from uuid import UUID

from fastapi import Depends, HTTPException, Request

from comfyshop_api.core.i18n import msg
from comfyshop_api.models import TeamRole, TvCanvas, User
from comfyshop_api.security import DB, CurrentUser, LockedWriter, MaybeSession
from comfyshop_api.services.teams import TeamAccess, require_team
from comfyshop_api.services.tv import scoped_canvas
from comfyshop_api.services.workspace_shares import require_shared_workspace


def team_reader(
    db: DB, request: Request, session: MaybeSession, workspace_team: UUID | None = None
) -> TeamAccess | None:
    if workspace_team is None:
        return None
    if "workspace_owner" in request.query_params:
        raise HTTPException(422, msg("team.chooseOneWorkspace"))
    if session is None:
        raise HTTPException(401, msg("workflow.signInToContinue"))
    return require_team(db, str(workspace_team), session.user_id)


TeamReader = Annotated[TeamAccess | None, Depends(team_reader)]


def _scoped_team_writer(
    db: DB, user: User, team: TeamAccess | None, minimum: TeamRole
) -> TeamAccess | None:
    return require_team(db, team.team.id, user.id, minimum=minimum, locked=True) if team else None


def scoped_team_editor(db: DB, user: LockedWriter, team: TeamReader) -> TeamAccess | None:
    return _scoped_team_writer(db, user, team, TeamRole.EDITOR)


def scoped_team_manager(db: DB, user: LockedWriter, team: TeamReader) -> TeamAccess | None:
    return _scoped_team_writer(db, user, team, TeamRole.MANAGER)


TeamEditor = Annotated[TeamAccess | None, Depends(scoped_team_editor)]
TeamManager = Annotated[TeamAccess | None, Depends(scoped_team_manager)]


def team_editor(team_id: UUID, db: DB, user: User) -> TeamAccess:
    return require_team(db, str(team_id), user.id, minimum=TeamRole.EDITOR, locked=True)


def workspace_reader(
    db: DB, session: MaybeSession, workspace_owner: UUID | None = None
) -> str | None:
    """只用于读取，返回当前登录账号或已经授权的空间所有者 ID。"""
    if workspace_owner is None:
        return session.user_id if session else None
    if session is None:
        raise HTTPException(401, msg("workflow.signInToContinue"))
    return require_shared_workspace(db, str(workspace_owner), session.user_id).id


WorkspaceReader = Annotated[str | None, Depends(workspace_reader)]


def signed_in_workspace_reader(owner_id: WorkspaceReader) -> str:
    if owner_id is None:
        raise HTTPException(401, msg("workflow.signInToContinue"))
    return owner_id


SignedInWorkspaceReader = Annotated[str, Depends(signed_in_workspace_reader)]


def private_workspace_reader(user: CurrentUser, owner_id: SignedInWorkspaceReader) -> str:
    """账号私有数据不随个人空间的只读授权开放。"""
    if owner_id != user.id:
        raise HTTPException(403, msg("team.permissionDenied"))
    return owner_id


PrivateWorkspaceReader = Annotated[str, Depends(private_workspace_reader)]


def tv_filter(
    db: DB, owner_id: WorkspaceReader, team: TeamReader, tv_id: UUID | None = None
) -> TvCanvas | None:
    """列表沿用画布的空间权限，也接受经授权的个人空间访客。"""
    if tv_id is None:
        return None
    if owner_id is None:
        raise HTTPException(401, msg("workflow.signInToContinue"))
    return scoped_canvas(db, str(tv_id), owner_id, team)


TvFilter = Annotated[TvCanvas | None, Depends(tv_filter)]
