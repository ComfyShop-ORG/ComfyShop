"""提示词库。官方、空间预设共用筛选，偏好只属于当前操作者。"""

from fastapi import HTTPException
from sqlalchemy import ColumnElement, and_, or_, select, tuple_
from sqlalchemy.orm import Session

from comfyshop_api.core.i18n import msg
from comfyshop_api.models import PromptPreference, PromptPreset, now_ms
from comfyshop_api.pagination import decode_cursor, split_page
from comfyshop_api.schemas import PromptPage, PromptPresetRead, PromptPresetWrite, PromptSource
from comfyshop_api.security import owned_record, workspace_records
from comfyshop_api.services.teams import TeamAccess, require_team


def _scope(user_id: str, team_id: str | None, source: PromptSource) -> ColumnElement[bool]:
    official = PromptPreset.owner_id.is_(None)
    space = workspace_records(PromptPreset.owner_id, PromptPreset.team_id, user_id, team_id)
    if source == "official":
        return official
    if source == "mine":
        return space
    return or_(space, official)


def _read(preset: PromptPreset, favorite: bool) -> PromptPresetRead:
    return PromptPresetRead(
        id=preset.id,
        name=preset.name,
        content=preset.content,
        category=preset.category,
        official=preset.owner_id is None,
        favorite=favorite,
    )


def list_presets(
    db: Session,
    user_id: str,
    team_id: str | None,
    source: PromptSource,
    search: str,
    category: str,
    cursor: str | None,
    limit: int,
) -> PromptPage:
    preference = PromptPreference
    order = preference.used_at if source == "recent" else PromptPreset.updated_at
    query = (
        select(PromptPreset, preference.favorite, order)
        .outerjoin(
            preference,
            and_(
                preference.preset_id == PromptPreset.id,
                preference.user_id == user_id,
                preference.space_id == (team_id or ""),
            ),
        )
        .where(PromptPreset.visible(), _scope(user_id, team_id, source))
    )
    if source == "recent":
        query = query.where(preference.used_at.is_not(None))
    elif source == "favorites":
        query = query.where(preference.favorite.is_(True))
    categories = db.scalars(
        query.with_only_columns(PromptPreset.category)
        .where(PromptPreset.category != "")
        .distinct()
        .order_by(PromptPreset.category)
    ).all()
    if text := search.strip():
        query = query.where(
            or_(
                PromptPreset.name.icontains(text, autoescape=True),
                PromptPreset.content.icontains(text, autoescape=True),
                PromptPreset.category.icontains(text, autoescape=True),
            )
        )
    if category:
        query = query.where(PromptPreset.category == category)
    if position := decode_cursor(cursor, 2):
        query = query.where(tuple_(order, PromptPreset.id) < tuple(position))
    rows = db.execute(
        query.order_by(order.desc(), PromptPreset.id.desc()).limit(limit + 1)
    ).tuples()
    items, next_cursor = split_page(list(rows), limit, lambda row: (row[2] or 0, row[0].id))
    return PromptPage(
        items=[_read(preset, bool(favorite)) for preset, favorite, _ in items],
        categories=list(categories),
        next_cursor=next_cursor,
    )


def _editable(db: Session, user_id: str, team: TeamAccess | None, preset_id: str) -> PromptPreset:
    return owned_record(
        db,
        PromptPreset,
        preset_id,
        user_id,
        msg("prompt.notFound"),
        team_id=team.team.id if team else None,
    )


def save_preset(
    db: Session,
    user_id: str,
    team: TeamAccess | None,
    body: PromptPresetWrite,
    preset_id: str | None = None,
) -> PromptPresetRead:
    team_id = team.team.id if team else None
    if preset_id:
        preset = _editable(db, user_id, team, preset_id)
    else:
        preset = PromptPreset(owner_id=user_id, team_id=team_id)
        db.add(preset)
    preset.name, preset.content, preset.category = body.name, body.content, body.category
    preset.updated_at = now_ms()
    db.flush()
    if team:
        team.record(db, "prompt.updated" if preset_id else "prompt.created", preset.id)
    preference = db.get(PromptPreference, (user_id, team_id or "", preset.id))
    result = _read(preset, bool(preference and preference.favorite))
    db.commit()
    return result


def delete_preset(db: Session, user_id: str, team: TeamAccess | None, preset_id: str) -> None:
    preset = _editable(db, user_id, team, preset_id)
    preset.mark_deleted()
    if team:
        team.record(db, "prompt.deleted", preset.id)
    db.commit()


def update_preferences(
    db: Session,
    user_id: str,
    team: TeamAccess | None,
    ids: list[str],
    *,
    favorite: bool | None = None,
) -> None:
    """一次组合使用只写一个事务。记录模板标识，绝不保存用户填入的变量。"""
    team_id = team.team.id if team else None
    if team_id:
        require_team(db, team_id, user_id, locked=True)
    keys = set(ids)
    visible_ids = db.scalars(
        select(PromptPreset.id).where(
            PromptPreset.id.in_(keys), PromptPreset.visible(), _scope(user_id, team_id, "recent")
        )
    )
    if set(visible_ids) != keys:
        raise HTTPException(404, msg("prompt.notFound"))
    existing = db.scalars(
        select(PromptPreference).where(
            PromptPreference.user_id == user_id,
            PromptPreference.space_id == (team_id or ""),
            PromptPreference.preset_id.in_(keys),
        )
    )
    by_id = {row.preset_id: row for row in existing}
    used_at = now_ms()
    for preset_id in keys:
        entry = by_id.get(preset_id)
        if entry is None:
            entry = PromptPreference(user_id=user_id, space_id=team_id or "", preset_id=preset_id)
            db.add(entry)
        if favorite is None:
            entry.used_at = used_at
        else:
            entry.favorite = favorite
    db.commit()
