"""在同一次分页中检索账号当前可读取的空间和公开目录。"""

from collections import defaultdict
from enum import IntEnum

from sqlalchemy import (
    ColumnElement,
    Select,
    SQLColumnExpression,
    case,
    false,
    func,
    literal,
    select,
    true,
    tuple_,
    union_all,
)
from sqlalchemy.orm import Session, undefer

from comfyshop_api.models import Asset, Project, Team, TvCanvas, User, Work, Workflow
from comfyshop_api.pagination import decode_cursor, split_page
from comfyshop_api.schemas import (
    SearchAsset,
    SearchProject,
    SearchTv,
    SearchWork,
    SearchWorkflow,
    WorkspaceSearchMatch,
    WorkspaceSearchPage,
    WorkspaceSearchSource,
)
from comfyshop_api.security import workspace_records
from comfyshop_api.services.media_records import asset_read
from comfyshop_api.services.projects import project_list_items
from comfyshop_api.services.public_catalog import (
    listed_workflow,
    public_catalog_workflow,
    public_work_condition,
)
from comfyshop_api.services.teams import active_team_memberships
from comfyshop_api.services.tv import canvas_summaries
from comfyshop_api.services.workflow_catalog import workflow_list_items, workflow_name_matches
from comfyshop_api.services.workflows import browse_version_id
from comfyshop_api.services.works import work_reads
from comfyshop_api.services.workspace_shares import shared_workspace_accounts


class SearchKind(IntEnum):
    ASSET = 1
    WORK = 2
    WORKFLOW = 3
    TV = 4
    PROJECT = 5


type Candidate = tuple[int, int | None, int, str, str, str | None, bool, bool]


def _readable_spaces(
    owner: SQLColumnExpression[str], team: SQLColumnExpression[str | None], actor_id: str | None
) -> ColumnElement[bool]:
    if actor_id is None:
        return false()
    return (
        workspace_records(owner, team, actor_id, None)
        | (
            team.is_(None)
            & owner.in_(shared_workspace_accounts(actor_id).with_only_columns(User.id))
        )
        | team.in_(active_team_memberships(actor_id).with_only_columns(Team.id))
    )


def _candidate(
    kind: SearchKind,
    id_: SQLColumnExpression[str],
    name: SQLColumnExpression[str],
    changed: SQLColumnExpression[int | None],
    owner: SQLColumnExpression[str],
    team: SQLColumnExpression[str | None],
    text: str,
    in_workspace: ColumnElement[bool],
    *,
    in_catalog: ColumnElement[bool] | None = None,
) -> Select[Candidate]:
    rank = case(
        (func.lower(name) == text.lower(), 2),
        (name.istartswith(text, autoescape=True), 1),
        else_=0,
    )
    return select(
        rank.label("rank"),
        changed.label("changed"),
        literal(int(kind)).label("kind"),
        id_.label("id"),
        owner.label("owner_id"),
        team.label("team_id"),
        in_workspace.label("in_workspace"),
        (in_catalog if in_catalog is not None else false()).label("in_catalog"),
    )


def _candidates(actor_id: str | None, language: str, text: str) -> list[Select[Candidate]]:
    matches: list[Select[Candidate]] = []
    if actor_id is not None and len(text) <= 80:
        projects = _readable_spaces(Project.owner_id, Project.team_id, actor_id)
        tvs = _readable_spaces(TvCanvas.owner_id, TvCanvas.team_id, actor_id)
        matches.extend(
            [
                _candidate(
                    SearchKind.PROJECT,
                    Project.id,
                    Project.name,
                    Project.created_at,
                    Project.owner_id,
                    Project.team_id,
                    text,
                    projects,
                ).where(
                    projects,
                    Project.visible(),
                    Project.archived_at.is_(None),
                    Project.name.icontains(text, autoescape=True),
                ),
                _candidate(
                    SearchKind.TV,
                    TvCanvas.id,
                    TvCanvas.name,
                    TvCanvas.created_at,
                    TvCanvas.owner_id,
                    TvCanvas.team_id,
                    text,
                    tvs,
                ).where(
                    tvs,
                    TvCanvas.visible(),
                    TvCanvas.archived_at.is_(None),
                    TvCanvas.name.icontains(text, autoescape=True),
                ),
            ]
        )
    if len(text) <= 120:
        catalog = public_catalog_workflow() & workflow_name_matches(
            text, language, Workflow.published_version_id
        )
        private_workflow = _readable_spaces(Workflow.owner_id, Workflow.team_id, actor_id)
        # 同一工作流只返回一次，空间版本匹配时优先打开该版本。
        private_workflow &= workflow_name_matches(text, language, browse_version_id(true()))
        private_work = _readable_spaces(Work.owner_id, Work.team_id, actor_id)
        matches.extend(
            [
                _candidate(
                    SearchKind.WORKFLOW,
                    Workflow.id,
                    Workflow.name,
                    Workflow.updated_at,
                    Workflow.owner_id,
                    Workflow.team_id,
                    text,
                    private_workflow,
                    in_catalog=catalog,
                ).where(listed_workflow(), private_workflow | catalog),
                _candidate(
                    SearchKind.WORK,
                    Work.id,
                    Work.title,
                    Work.created_at,
                    Work.owner_id,
                    Work.team_id,
                    text,
                    private_work,
                )
                .select_from(Work)
                .join(Workflow, Workflow.id == Work.workflow_id)
                .where(
                    Work.visible(),
                    private_work | public_work_condition(),
                    Work.title.icontains(text, autoescape=True),
                ),
            ]
        )
    if actor_id is not None:
        assets = _readable_spaces(Asset.owner_id, Asset.team_id, actor_id)
        matches.append(
            _candidate(
                SearchKind.ASSET,
                Asset.id,
                Asset.filename,
                Asset.saved_at,
                Asset.owner_id,
                Asset.team_id,
                text,
                assets,
            ).where(
                assets, Asset.saved_at.is_not(None), Asset.filename.icontains(text, autoescape=True)
            )
        )
    return matches


def _read_items(
    db: Session,
    kind: SearchKind,
    ids: list[str],
    owner_id: str | None,
    team_id: str | None,
    source: WorkspaceSearchSource,
    language: str,
) -> list[WorkspaceSearchMatch]:
    if kind == SearchKind.WORKFLOW:
        workflows = db.scalars(select(Workflow).where(Workflow.id.in_(ids))).all()
        return [
            SearchWorkflow(source=source, item=item)
            for item in workflow_list_items(
                db, workflows, owner_id, team_id, language, public=source.kind == "public"
            )
        ]
    if kind == SearchKind.WORK:
        works = db.scalars(select(Work).where(Work.id.in_(ids))).all()
        return [SearchWork(source=source, item=item) for item in work_reads(db, list(works))]
    assert owner_id is not None
    if kind == SearchKind.PROJECT:
        projects = db.scalars(select(Project).where(Project.id.in_(ids))).all()
        return [
            SearchProject(source=source, item=item)
            for item in project_list_items(db, projects, owner_id, team_id)
        ]
    if kind == SearchKind.TV:
        tvs = db.scalars(
            select(TvCanvas).options(undefer(TvCanvas.graph)).where(TvCanvas.id.in_(ids))
        ).all()
        return [
            SearchTv(source=source, item=item)
            for item in canvas_summaries(db, tvs, owner_id, team_id)
        ]
    assets = db.scalars(select(Asset).where(Asset.id.in_(ids))).all()
    return [SearchAsset(source=source, item=asset_read(asset)) for asset in assets]


def search_workspaces(
    db: Session, actor_id: str | None, language: str, search: str, cursor: str | None, limit: int
) -> WorkspaceSearchPage:
    position = decode_cursor(cursor, 4)
    text = search.strip()
    if not text or not (candidates := _candidates(actor_id, language, text)):
        return WorkspaceSearchPage(items=[], total=0)
    matches = union_all(*candidates).subquery()
    order = (matches.c.rank, matches.c.changed, matches.c.kind, matches.c.id)
    page = select(matches)
    if position:
        page = page.where(tuple_(*order) < tuple(position))
    else:
        page = page.add_columns(
            func.count().over().label("total"),
            func.max(case((matches.c.in_catalog, 1), else_=0)).over().label("has_public_workflows"),
        )
    rows = db.execute(page.order_by(*(column.desc() for column in order)).limit(limit + 1)).all()
    items, next_cursor = split_page(
        rows, limit, lambda row: (row.rank, row.changed, row.kind, row.id)
    )

    groups: dict[tuple[SearchKind, str | None, str | None], list[str]] = defaultdict(list)
    for row in items:
        team = row.team_id if row.in_workspace else None
        owner = (actor_id if team else row.owner_id) if row.in_workspace else None
        groups[(SearchKind(row.kind), owner, team)].append(row.id)
    teams = {team for _, _, team in groups if team}
    shared = {owner for _, owner, team in groups if owner and not team and owner != actor_id}
    team_names = (
        dict(db.execute(select(Team.id, Team.name).where(Team.id.in_(teams))).tuples().all())
        if teams
        else {}
    )
    account_names = (
        dict(db.execute(select(User.id, User.username).where(User.id.in_(shared))).tuples().all())
        if shared
        else {}
    )
    by_key: dict[tuple[SearchKind, str], WorkspaceSearchMatch] = {}
    for (kind, owner, team), ids in groups.items():
        if team:
            source = WorkspaceSearchSource(kind="team", id=team, name=team_names[team])
        elif owner is None:
            source = WorkspaceSearchSource(kind="public")
        elif owner == actor_id:
            source = WorkspaceSearchSource(kind="personal", id=owner)
        else:
            source = WorkspaceSearchSource(kind="shared", id=owner, name=account_names[owner])
        for item in _read_items(db, kind, ids, owner, team, source, language):
            by_key[(kind, item.item.id)] = item
    return WorkspaceSearchPage(
        items=[by_key[key] for row in items if (key := (SearchKind(row.kind), row.id)) in by_key],
        next_cursor=next_cursor,
        total=None if position else (rows[0].total if rows else 0),
        has_public_workflows=bool(not position and rows and rows[0].has_public_workflows),
    )
