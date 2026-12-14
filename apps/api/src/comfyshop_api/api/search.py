"""顶栏搜索接口，搜索范围由账号的读取权限决定。"""

from typing import Annotated

from fastapi import APIRouter, Query

from comfyshop_api.core.i18n import Language
from comfyshop_api.pagination import DEFAULT_PAGE_SIZE, Cursor, Limit
from comfyshop_api.schemas import WorkspaceSearchPage
from comfyshop_api.security import DB, MaybeSession
from comfyshop_api.services.search import search_workspaces

router = APIRouter(tags=["search"])


@router.get("/search")
def search(
    db: DB,
    session: MaybeSession,
    language: Language,
    search: Annotated[str, Query(max_length=200)],
    cursor: Cursor = None,
    limit: Limit = DEFAULT_PAGE_SIZE,
) -> WorkspaceSearchPage:
    return search_workspaces(
        db, session.user_id if session else None, language, search, cursor, limit
    )
