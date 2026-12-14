"""个人和团队工作区的提示词库。"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query

from comfyshop_api.pagination import DEFAULT_PAGE_SIZE, Cursor, Limit
from comfyshop_api.schemas import (
    PromptFavorite,
    PromptPage,
    PromptPresetRead,
    PromptPresetWrite,
    PromptSource,
    PromptUse,
)
from comfyshop_api.security import DB, LockedWriter
from comfyshop_api.services.prompts import (
    delete_preset,
    list_presets,
    save_preset,
    update_preferences,
)
from comfyshop_api.workspace_access import (
    PrivateWorkspaceReader,
    TeamEditor,
    TeamManager,
    TeamReader,
)

router = APIRouter(prefix="/prompts", tags=["prompts"])


@router.get("")
def list_prompts(
    db: DB,
    owner_id: PrivateWorkspaceReader,
    team: TeamReader,
    source: PromptSource = "mine",
    search: Annotated[str, Query(max_length=80)] = "",
    category: Annotated[str, Query(max_length=40)] = "",
    cursor: Cursor = None,
    limit: Limit = DEFAULT_PAGE_SIZE,
) -> PromptPage:
    return list_presets(
        db, owner_id, team.team.id if team else None, source, search, category, cursor, limit
    )


@router.post("", status_code=201)
def create_prompt(
    body: PromptPresetWrite,
    db: DB,
    owner_id: PrivateWorkspaceReader,
    team: TeamEditor,
) -> PromptPresetRead:
    return save_preset(db, owner_id, team, body)


@router.post("/use", status_code=204)
def use_prompts(
    body: PromptUse, db: DB, user: LockedWriter, team: TeamReader, _owner: PrivateWorkspaceReader
) -> None:
    update_preferences(db, user.id, team, [str(key) for key in body.ids])


@router.put("/{preset_id}")
def edit_prompt(
    preset_id: UUID,
    body: PromptPresetWrite,
    db: DB,
    owner_id: PrivateWorkspaceReader,
    team: TeamEditor,
) -> PromptPresetRead:
    return save_preset(db, owner_id, team, body, str(preset_id))


@router.put("/{preset_id}/favorite", status_code=204)
def favorite_prompt(
    preset_id: UUID,
    body: PromptFavorite,
    db: DB,
    user: LockedWriter,
    team: TeamReader,
    _owner: PrivateWorkspaceReader,
) -> None:
    update_preferences(db, user.id, team, [str(preset_id)], favorite=body.favorite)


@router.delete("/{preset_id}", status_code=204)
def remove_prompt(
    preset_id: UUID, db: DB, owner_id: PrivateWorkspaceReader, team: TeamManager
) -> None:
    delete_preset(db, owner_id, team, str(preset_id))
