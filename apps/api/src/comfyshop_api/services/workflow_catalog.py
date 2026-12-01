"""在公开目录和个人、团队空间中按可见范围筛选工作流版本。"""

from typing import Literal

from fastapi import HTTPException
from sqlalchemy import exists, func, or_, select, tuple_
from sqlalchemy.orm import Session

from comfyshop_api.core.categories import WorkflowCategoryFilter
from comfyshop_api.core.i18n import msg
from comfyshop_api.models import ProjectWorkflow, User, Workflow, WorkflowVersion
from comfyshop_api.pagination import decode_cursor, split_page
from comfyshop_api.schemas import TvMediaKind, WorkflowPage
from comfyshop_api.security import workspace_records
from comfyshop_api.services.inpainting import inpaint_targets
from comfyshop_api.services.projects import project_workflow_scope, scoped_project
from comfyshop_api.services.public_catalog import public_catalog_workflow
from comfyshop_api.services.public_teams import from_public_team, public_team_identities
from comfyshop_api.services.workflows import (
    browse_version_id,
    favorite_workflow_filter,
    favorite_workflow_ids,
    tv_output_condition,
    tv_version_condition,
    visible_version,
    workflow_covers,
    workflow_read,
    workflow_stats,
)


def browse_workflows(
    db: Session,
    *,
    viewer_id: str | None,
    actor_id: str | None,
    team_id: str | None,
    language: str,
    scope: Literal["public", "mine", "favorites"],
    category: WorkflowCategoryFilter,
    search: str,
    author: str,
    public_team_id: str | None,
    project_id: str | None,
    inpaint_artifact_id: str | None,
    output_kind: Literal[TvMediaKind, "any"] | None,
    sort: Literal["updated", "popular"],
    cursor: str | None,
    limit: int,
) -> WorkflowPage:
    query = select(Workflow).where(Workflow.visible())
    if inpaint_artifact_id is not None:
        if actor_id is None or viewer_id != actor_id:
            raise HTTPException(403, msg("workflow.signInToContinue"))
        targets = inpaint_targets(db, actor_id, team_id, language, inpaint_artifact_id)
        query = query.where(Workflow.id.in_({target.workflow_id for target in targets}))
        # 先在当前空间匹配工作机，再按常规公开目录范围浏览。
        if scope == "public":
            team_id = None
    public = scope == "public" and (team_id is None or output_kind is not None)
    if public_team_id:
        if not public or team_id is not None:
            raise HTTPException(422, msg("team.publicFilterRequiresCatalog"))
        query = query.where(from_public_team(Workflow.team_id, public_team_id))
    if project_id:
        if scope != "mine":
            raise HTTPException(422, msg("project.workspaceFilterRequired"))
        if viewer_id is None:
            raise HTTPException(401, msg("workflow.signInToContinue"))
        project = scoped_project(db, project_id, viewer_id, team_id)
        query = query.where(
            project_workflow_scope(project),
            Workflow.id.in_(
                select(ProjectWorkflow.workflow_id).where(ProjectWorkflow.project_id == project.id)
            ),
        )
    elif scope == "favorites":
        if viewer_id is None:
            raise HTTPException(401, msg("workflow.signInToContinue"))
        query = query.where(favorite_workflow_filter(viewer_id, team_id))
    elif team_id is not None:
        query = query.where(Workflow.team_id == team_id)
    elif public:
        query = query.where(public_catalog_workflow())
    else:
        if viewer_id is None:
            raise HTTPException(401, msg("workflow.signInToContinue"))
        query = query.where(workspace_records(Workflow.owner_id, Workflow.team_id, viewer_id, None))

    matching_version = WorkflowVersion.id == Workflow.published_version_id
    if not public and viewer_id is not None:
        own = workspace_records(Workflow.owner_id, Workflow.team_id, viewer_id, team_id)
        matching_version = WorkflowVersion.id == browse_version_id(own)
    if output_kind is not None:
        query = query.where(
            exists().where(
                WorkflowVersion.workflow_id == Workflow.id,
                matching_version,
                tv_version_condition(viewer_id, team_id, public=public),
                tv_output_condition(output_kind),
            )
        )
    if category != "all":
        query = query.where(Workflow.category == category)
    if text := search.strip():
        query = query.where(
            or_(
                Workflow.name.icontains(text, autoescape=True),
                exists().where(
                    WorkflowVersion.workflow_id == Workflow.id,
                    matching_version,
                    WorkflowVersion.translations[language]["name"]
                    .as_string()
                    .icontains(text, autoescape=True),
                ),
            )
        )
    if author.strip():
        query = query.where(
            Workflow.owner_id.in_(select(User.id).where(User.username == author.strip()))
        )
    position = decode_cursor(cursor, 3)
    if sort == "popular":
        favorites = favorite_workflow_ids(team_id).subquery()
        count = (
            select(func.count())
            .select_from(favorites)
            .where(favorites.c.workflow_id == Workflow.id)
            .correlate(Workflow)
            .scalar_subquery()
        )
        if position:
            query = query.where(tuple_(count, Workflow.updated_at, Workflow.id) < tuple(position))
        query = query.order_by(count.desc())
    elif position:
        query = query.where(tuple_(Workflow.updated_at, Workflow.id) < tuple(position[1:]))
    records = db.scalars(
        query.order_by(Workflow.updated_at.desc(), Workflow.id.desc()).limit(limit + 1)
    ).all()

    stats = workflow_stats(db, records, team_id)
    items, next_cursor = split_page(
        records,
        limit,
        lambda last: (stats[last.id][0] if sort == "popular" else 0, last.updated_at, last.id),
    )
    covers = workflow_covers(db, items, None if public else viewer_id, team_id=team_id)
    profiles = public_team_identities(db, (item.team_id for item in items if item.published))
    return WorkflowPage(
        items=[
            workflow_read(
                item,
                covers.get(item.id),
                visible_version(item, viewer_id, public=public, team_id=team_id),
                stats[item.id],
                language=language,
                public_team=profiles.get(item.team_id) if item.team_id else None,
            )
            for item in items
        ],
        next_cursor=next_cursor,
    )
