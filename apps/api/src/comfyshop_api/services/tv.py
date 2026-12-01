"""从空间内的画布读取输入，并把任务及其成品关联到目标节点。"""

from collections import defaultdict
from collections.abc import Collection, Iterable
from contextlib import closing
from dataclasses import dataclass
from itertools import groupby
from typing import cast
from uuid import NAMESPACE_URL, uuid5

from fastapi import HTTPException
from sqlalchemy import Select, delete, func, select, tuple_
from sqlalchemy.orm import Session, undefer

from comfyshop_api.core.config import Settings
from comfyshop_api.core.i18n import msg
from comfyshop_api.db import write_lock
from comfyshop_api.models import (
    Artifact,
    Asset,
    Execution,
    Status,
    Task,
    TvAsset,
    TvCanvas,
    TvRun,
    User,
    Workflow,
    WorkflowVersion,
    now_ms,
)
from comfyshop_api.pagination import decode_cursor, split_page
from comfyshop_api.schemas import (
    MAX_TEXT_INPUT_LENGTH,
    MAX_TV_NODES,
    MEDIA_INPUT_KINDS,
    TV_COORDINATE_LIMIT,
    TV_MEDIA_KINDS,
    AssetReference,
    InputValue,
    MediaRead,
    TaskCreate,
    TvCreate,
    TvGraph,
    TvMediaKind,
    TvNode,
    TvOutput,
    TvPage,
    TvRead,
    TvRunCreate,
    TvSave,
    TvSummary,
    TvViewport,
    TvViewportRead,
    TvViewportSave,
    WorkflowFormData,
    WorkflowInput,
    WorkflowReferenceGroup,
)
from comfyshop_api.security import digest, owned_record, workspace_records
from comfyshop_api.services.assets import (
    asset_scope,
    ensure_quota_for_reuse,
    reuse_original_as_asset,
)
from comfyshop_api.services.media_records import artifact_media, asset_read, media_kind
from comfyshop_api.services.tasks import (
    cancel_task,
    managed_task,
    submit_task,
    task_read,
)
from comfyshop_api.services.teams import TeamAccess
from comfyshop_api.services.workflows import (
    tv_output_condition,
    tv_version_condition,
    workflow_covers,
    workflow_read,
)


@dataclass
class CanvasResults:
    graph: TvGraph
    tasks: dict[str, Task]
    outputs: dict[str, list[Artifact]]
    generated: list[str]


def scoped_canvas(
    db: Session,
    tv_id: str,
    actor_id: str,
    team: TeamAccess | None,
    *,
    include_deleted: bool = False,
) -> TvCanvas:
    tv = owned_record(
        db, TvCanvas, tv_id, actor_id, msg("tv.notFound"), team_id=team.team.id if team else None
    )
    if tv.deleted_at is not None and not include_deleted:
        raise HTTPException(404, msg("tv.notFound"))
    return tv


def canvas_task_ids(tv: TvCanvas) -> Select[tuple[str]]:
    return select(TvRun.task_id).where(TvRun.tv_id == tv.id)


def canvas_has_task(db: Session, tv: TvCanvas, task_id: str) -> bool:
    return db.scalar(canvas_task_ids(tv).where(TvRun.task_id == task_id)) is not None


def lock_canvas(
    db: Session,
    tv_id: str,
    actor_id: str,
    team: TeamAccess | None,
    *,
    include_deleted: bool = False,
) -> TvCanvas:
    tv = scoped_canvas(db, tv_id, actor_id, team, include_deleted=include_deleted)
    write_lock(db, TvCanvas, tv.id)
    db.refresh(tv)
    if tv.deleted_at is not None and not include_deleted:
        raise HTTPException(404, msg("tv.notFound"))
    return tv


def require_active_canvas(tv: TvCanvas) -> None:
    if tv.archived_at is not None:
        raise HTTPException(409, msg("tv.archived"))


def assert_revision(tv: TvCanvas, revision: int) -> None:
    if tv.revision != revision:
        raise HTTPException(409, msg("tv.revisionConflict"))


def create_canvas(db: Session, body: TvCreate, user: User, team: TeamAccess | None) -> TvCanvas:
    tv = TvCanvas(
        name=body.name,
        description=body.description,
        owner_id=user.id,
        team_id=team.team.id if team else None,
        graph=TvGraph(grid_style="dots").model_dump(),
    )
    db.add(tv)
    db.flush()
    if team:
        team.record(db, "tv.created", tv.id)
    db.commit()
    return tv


def set_canvas_archived(db: Session, tv: TvCanvas, archived: bool, team: TeamAccess | None) -> None:
    if (tv.archived_at is not None) == archived:
        return
    tv.archived_at = now_ms() if archived else None
    if team:
        team.record(db, "tv.archived" if archived else "tv.unarchived", tv.id)
    db.commit()


def set_canvas_deleted(db: Session, tv: TvCanvas, deleted: bool, team: TeamAccess | None) -> None:
    changed = tv.mark_deleted() if deleted else tv.restore()
    if changed:
        if team:
            team.record(db, "tv.deleted" if deleted else "tv.restored", tv.id)
        db.commit()


def _canvas_artifacts(canvas_ids: Collection[str]) -> Select[tuple[TvRun, Artifact]]:
    return (
        select(TvRun, Artifact)
        .join(Task, Task.id == TvRun.task_id)
        .join(Artifact, Artifact.task_id == Task.id)
        .join(Execution, Execution.id == Artifact.execution_id)
        .where(
            TvRun.tv_id.in_(canvas_ids), Artifact.visible(), Execution.status == Status.SUCCEEDED
        )
        .order_by(
            TvRun.tv_id,
            Task.created_at.desc(),
            Task.id.desc(),
            Execution.index,
            Artifact.output_index,
            Artifact.created_at,
            Artifact.id,
        )
    )


def canvas_results(db: Session, tv: TvCanvas, graph: TvGraph) -> CanvasResults:
    if not graph.nodes:
        return CanvasResults(graph, {}, {}, [])
    latest = (
        select(
            TvRun.node_id,
            TvRun.task_id,
            func.row_number()
            .over(
                partition_by=TvRun.node_id,
                order_by=(
                    Task.status.in_(Status.ACTIVE).desc(),
                    Task.created_at.desc(),
                    Task.id.desc(),
                ),
            )
            .label("position"),
        )
        .join(Task, Task.id == TvRun.task_id)
        .where(
            TvRun.tv_id == tv.id,
            TvRun.node_id.in_([node.id for node in graph.nodes]),
            Task.visible(),
        )
    ).subquery()
    tasks = {
        node_id: task
        for node_id, task in db.execute(
            select(latest.c.node_id, Task)
            .join(Task, Task.id == latest.c.task_id)
            .where(latest.c.position == 1)
        )
    }
    artifacts = db.execute(_canvas_artifacts((tv.id,))).tuples()
    return _reconcile_canvas_results(graph, artifacts, tasks)


def _reconcile_canvas_results(
    graph: TvGraph, artifacts: Iterable[tuple[TvRun, Artifact]], tasks: dict[str, Task]
) -> CanvasResults:
    """只使用该画布已登记任务的成功清单。附带产物由任务 ID 和类型确定节点 ID。"""
    nodes = {node.id: node for node in graph.nodes}
    dismissed = set(graph.dismissed)

    occupied = [
        (node.x + parent.x, node.y + parent.y)
        if (parent := nodes.get(node.parent_id or ""))
        else (node.x, node.y)
        for node in graph.nodes
        if node.kind != "group"
    ]
    extra_nodes: list[TvNode] = []
    available_slots = MAX_TV_NODES - len(graph.nodes)
    generated: list[str] = []
    outputs: defaultdict[str, list[Artifact]] = defaultdict(list)
    seen_extras: set[str] = set()
    for run, artifact in artifacts:
        kind = media_kind(artifact.content_type)
        if kind not in TV_MEDIA_KINDS:
            continue
        source = nodes.get(run.node_id)
        if kind == run.kind:
            if source and source.kind == kind:
                outputs[source.id].append(artifact)
            continue
        node_id = str(uuid5(NAMESPACE_URL, f"comfyshop/tv/{run.task_id}/{kind}"))
        if node_id in dismissed:
            continue
        if node_id not in seen_extras:
            if node_id not in nodes:
                if source is None or len(extra_nodes) >= available_slots:
                    continue
                parent = nodes.get(source.parent_id or "")
                x = max(
                    -TV_COORDINATE_LIMIT,
                    min(TV_COORDINATE_LIMIT, source.x + (parent.x if parent else 0) + 320),
                )
                y = max(
                    -TV_COORDINATE_LIMIT,
                    min(TV_COORDINATE_LIMIT - 280, source.y + (parent.y if parent else 0)),
                )
                while any(abs(x - a) < 264 and abs(y - b) < 280 for a, b in occupied):
                    y += 280
                    if y > TV_COORDINATE_LIMIT:
                        y = -TV_COORDINATE_LIMIT
                occupied.append((x, y))
                extra_nodes.append(TvNode(id=node_id, kind=cast(TvMediaKind, kind), x=x, y=y))
            seen_extras.add(node_id)
            generated.append(node_id)
        outputs[node_id].append(artifact)
    return CanvasResults(
        graph.model_copy(update={"nodes": [*graph.nodes, *extra_nodes]}),
        tasks,
        dict(outputs),
        generated,
    )


def current_output(node: TvNode, outputs: list[Artifact]) -> Artifact | None:
    if node.active_output == "input" or not outputs:
        return None
    return next((item for item in outputs if item.id == node.active_output), outputs[0])


def canvas_assets(db: Session, tv: TvCanvas, graph: TvGraph) -> dict[str, Asset]:
    ids = {node.asset_id for node in graph.nodes if node.asset_id}
    return (
        {
            asset.id: asset
            for asset in db.scalars(
                select(Asset).where(Asset.id.in_(ids), asset_scope(tv.owner_id, tv.team_id))
            )
        }
        if ids
        else {}
    )


def canvas_cover(
    graph: TvGraph, outputs: dict[str, list[Artifact]], assets: dict[str, Asset]
) -> MediaRead | None:
    for node in graph.nodes:
        if node.kind in {"video", "image"}:
            artifact = current_output(node, outputs.get(node.id, []))
            if artifact:
                return artifact_media(artifact)
            if node.asset_id in assets:
                return asset_read(assets[node.asset_id]).media
    return None


def summary(tv: TvCanvas, cover: MediaRead | None) -> TvSummary:
    return TvSummary(
        id=tv.id,
        name=tv.name,
        description=tv.description,
        created=tv.created_at,
        updated=tv.updated_at,
        archived_at=tv.archived_at,
        cover=cover,
    )


def list_canvases(
    db: Session,
    owner_id: str,
    team_id: str | None,
    cursor: str | None,
    limit: int,
    *,
    search: str = "",
    archived: bool = False,
) -> TvPage:
    query = (
        select(TvCanvas)
        .options(undefer(TvCanvas.graph))
        .where(
            workspace_records(TvCanvas.owner_id, TvCanvas.team_id, owner_id, team_id),
            TvCanvas.visible(),
            TvCanvas.archived_at.is_not(None) if archived else TvCanvas.archived_at.is_(None),
        )
    )
    if text := search.strip():
        query = query.where(TvCanvas.name.icontains(text, autoescape=True))
    if position := decode_cursor(cursor, 2):
        query = query.where(tuple_(TvCanvas.created_at, TvCanvas.id) < tuple(position))
    items, next_cursor = split_page(
        db.scalars(
            query.order_by(TvCanvas.created_at.desc(), TvCanvas.id.desc()).limit(limit + 1)
        ).all(),
        limit,
        lambda tv: (tv.created_at, tv.id),
    )
    graphs = {tv.id: TvGraph.model_validate(tv.graph) for tv in items}
    canvas_ids = [id_ for id_, graph in graphs.items() if graph.nodes]
    covers: dict[str, MediaRead | None] = {}
    if canvas_ids:
        asset_ids = select(TvAsset.asset_id).where(TvAsset.tv_id.in_(canvas_ids))
        assets = {
            asset.id: asset
            for asset in db.scalars(
                select(Asset).where(Asset.id.in_(asset_ids), asset_scope(owner_id, team_id))
            )
        }
        rows = db.execute(_canvas_artifacts(canvas_ids).execution_options(yield_per=256)).tuples()
        for tv_id, artifacts in groupby(rows, key=lambda entry: entry[0].tv_id):
            results = _reconcile_canvas_results(graphs[tv_id], artifacts, {})
            covers[tv_id] = canvas_cover(results.graph, results.outputs, assets)
        for tv_id in canvas_ids:
            if tv_id not in covers:
                covers[tv_id] = canvas_cover(graphs[tv_id], {}, assets)
    return TvPage(items=[summary(tv, covers.get(tv.id)) for tv in items], next_cursor=next_cursor)


def read_canvas(db: Session, tv: TvCanvas, language: str) -> TvRead:
    graph = TvGraph.model_validate(tv.graph)
    results = canvas_results(db, tv, graph)
    assets = canvas_assets(db, tv, graph)
    choices = {node.workflow.version_id for node in graph.nodes if node.workflow}
    workflows = {}
    if choices:
        query = (
            select(Workflow, WorkflowVersion)
            .join(WorkflowVersion, WorkflowVersion.workflow_id == Workflow.id)
            .where(
                WorkflowVersion.id.in_(choices),
                tv_version_condition(tv.owner_id, tv.team_id),
            )
        )
        versions = db.execute(query).tuples().all()
        referenced = {workflow.id: workflow for workflow, _ in versions}
        covers = workflow_covers(db, list(referenced.values()), tv.owner_id, team_id=tv.team_id)
        workflows = {
            version.id: workflow_read(workflow, covers.get(workflow.id), version, language=language)
            for workflow, version in versions
        }
    return TvRead(
        **summary(tv, canvas_cover(results.graph, results.outputs, assets)).model_dump(),
        revision=tv.revision,
        graph=results.graph,
        assets={id_: asset_read(asset) for id_, asset in assets.items()},
        workflows=workflows,
        tasks={
            node_id: task_read(task, language=language) for node_id, task in results.tasks.items()
        },
        outputs={
            node_id: [
                TvOutput(
                    id=item.id,
                    media=artifact_media(item),
                    filename=item.filename,
                    content_type=item.content_type,
                )
                for item in artifacts
            ]
            for node_id, artifacts in results.outputs.items()
        },
        generated=results.generated,
    )


def _validate_graph(graph: TvGraph, old_nodes: dict[str, TvNode]) -> dict[str, TvNode]:
    nodes = {node.id: node for node in graph.nodes}
    if len(nodes) != len(graph.nodes) or set(graph.dismissed).intersection(nodes):
        raise HTTPException(422, msg("tv.invalidGraph"))
    for node in graph.nodes:
        parent = nodes.get(node.parent_id or "")
        if (
            (node.id in old_nodes and old_nodes[node.id].kind != node.kind)
            or (node.parent_id and (node.kind == "group" or not parent or parent.kind != "group"))
            or (node.kind == "group" and (node.asset_id or node.text or node.workflow))
            or (node.kind != "group" and node.color is not None)
            or (node.asset_id and node.kind == "text")
            or (node.text is not None and node.kind != "text")
        ):
            raise HTTPException(422, msg("tv.invalidGraph"))
    pairs = {(edge.source, edge.target) for edge in graph.edges}
    if (
        len({edge.id for edge in graph.edges}) != len(graph.edges)
        or len(pairs) != len(graph.edges)
        or any(
            source == target
            or any(id_ not in nodes or nodes[id_].kind == "group" for id_ in (source, target))
            for source, target in pairs
        )
    ):
        raise HTTPException(422, msg("tv.invalidGraph"))
    return nodes


def _selected_version(db: Session, tv: TvCanvas, node: TvNode) -> WorkflowVersion:
    settings = node.workflow
    if settings is None:
        raise HTTPException(422, msg("tv.chooseWorkflow"))
    matches = tv_output_condition(cast(TvMediaKind, node.kind))
    result = db.execute(
        select(WorkflowVersion, matches)
        .join(Workflow)
        .where(
            Workflow.id == settings.workflow_id,
            WorkflowVersion.id == settings.version_id,
            tv_version_condition(tv.owner_id, tv.team_id),
        )
    ).one_or_none()
    if result is None:
        raise HTTPException(404, msg("workflow.versionNotFound"))
    version, compatible = result
    if not compatible:
        raise HTTPException(422, msg("tv.outputMismatch"))
    return version


def save_canvas(
    db: Session, tv_id: str, body: TvSave, actor: User, team: TeamAccess | None, config: Settings
) -> tuple[TvCanvas, list[Task]]:
    tv = lock_canvas(db, tv_id, actor.id, team)
    require_active_canvas(tv)
    old_graph = TvGraph.model_validate(tv.graph)
    graph = body.graph
    description = tv.description if body.description is None else body.description
    details_changed = (body.name, description) != (tv.name, tv.description)
    if body.revision + 1 == tv.revision and not details_changed and graph == old_graph:
        return tv, []
    assert_revision(tv, body.revision)
    old_nodes = {node.id: node for node in old_graph.nodes}
    nodes = _validate_graph(graph, old_nodes)
    for node in nodes.values():
        previous = old_nodes.get(node.id)
        if node.workflow and (
            not previous
            or not previous.workflow
            or (node.workflow.workflow_id, node.workflow.version_id)
            != (previous.workflow.workflow_id, previous.workflow.version_id)
        ):
            _selected_version(db, tv, node)

    ids = {node.asset_id for node in nodes.values() if node.asset_id}
    assets = (
        {
            asset.id: asset
            for asset in db.scalars(
                select(Asset)
                .where(Asset.id.in_(ids), asset_scope(actor.id, tv.team_id))
                .with_for_update(of=Asset)
            )
        }
        if ids
        else {}
    )
    for node in nodes.values():
        if node.asset_id:
            asset = assets.get(node.asset_id)
            if asset is None:
                raise HTTPException(404, msg("asset.notFound"))
            if media_kind(asset.content_type) != node.kind:
                raise HTTPException(422, msg("tv.assetMismatch"))
    existing_ids = set(db.scalars(select(TvAsset.asset_id).where(TvAsset.tv_id == tv.id)))
    added = ids - existing_ids
    ensure_quota_for_reuse(
        db, actor.id, list(added), config.asset_quota_for(tv.team_id), team_id=tv.team_id
    )
    db.add_all(TvAsset(tv_id=tv.id, asset_id=id_) for id_ in added)
    if removed := existing_ids - ids:
        db.execute(delete(TvAsset).where(TvAsset.tv_id == tv.id, TvAsset.asset_id.in_(removed)))

    cancellable = set(old_nodes) - nodes.keys()
    cancelled: list[Task] = []
    if cancellable:
        task_ids = list(
            db.scalars(
                select(Task.id)
                .join(TvRun, TvRun.task_id == Task.id)
                .where(
                    TvRun.tv_id == tv.id,
                    TvRun.node_id.in_(cancellable),
                    Task.status.in_(Status.ACTIVE),
                    Task.visible(),
                )
                .order_by(Task.id)
            )
        )
        for id_ in task_ids:
            task = managed_task(db, id_, actor.id, team, allow_submitter=True)
            if cancel_task(db, task, skip_finished=True):
                cancelled.append(task)
                if team:
                    team.record(db, "task.cancelled", task.id)
    tv.name = body.name
    tv.description = description
    tv.graph = graph.model_dump()
    tv.revision += 1
    tv.updated_at = now_ms()
    if team and (
        old_graph.nodes != graph.nodes
        or old_graph.edges != graph.edges
        or old_graph.grid_style != graph.grid_style
        or details_changed
    ):
        team.record(db, "tv.updated", tv.id)
    db.commit()
    return tv, cancelled


def save_viewport(
    db: Session, tv_id: str, body: TvViewportSave, actor: User, team: TeamAccess | None
) -> TvViewportRead:
    tv = lock_canvas(db, tv_id, actor.id, team)
    require_active_canvas(tv)
    assert_revision(tv, body.revision)
    if TvViewport.model_validate(tv.graph.get("viewport", {})) != body.viewport:
        tv.graph = {**tv.graph, "viewport": body.viewport.model_dump()}
        tv.revision += 1
        tv.updated_at = now_ms()
        db.commit()
    return TvViewportRead(revision=tv.revision, viewport=body.viewport, updated=tv.updated_at)


def _linked_fields(form: WorkflowFormData) -> list[WorkflowInput]:
    pending = {
        field.id: field for field in form.fields if field.kind in (*MEDIA_INPUT_KINDS, "string")
    }
    sections: dict[str, list[WorkflowInput]] = {"default": [], "advanced": []}
    for row in form.parameter_layout:
        field = pending.pop(row.field_id, None)
        if field is None:
            continue
        if row.section in sections:
            sections[row.section].append(field)
        elif field.kind in MEDIA_INPUT_KINDS:
            sections["default"].append(field)
    for field in pending.values():
        if field.primary:
            sections["default"].append(field)
        elif field.named or field.kind in MEDIA_INPUT_KINDS:
            sections["advanced"].append(field)
    return [*sections["default"], *sections["advanced"]]


def _upstream(
    graph: TvGraph,
    node: TvNode,
    fields: list[WorkflowInput],
    groups: list[WorkflowReferenceGroup],
) -> dict[str, TvNode]:
    nodes = {item.id: item for item in graph.nodes}
    sources = {edge.id: nodes[edge.source] for edge in graph.edges if edge.target == node.id}
    bindings = node.workflow.bindings if node.workflow else {}
    taken: set[str] = set()
    selected: dict[str, TvNode] = {}

    def accepts(field: WorkflowInput, source: TvNode) -> bool:
        if field.kind == "string":
            return source.kind == "text"
        return source.kind in (field.kind, *(field.additional_asset_kinds or ()))

    positions = {
        field_id: index for group in groups for index, field_id in enumerate(group.field_ids, 1)
    }
    for field in fields:
        edge_id = bindings.get(field.id, "")
        if (
            edge_id
            and edge_id not in taken
            and edge_id in sources
            and accepts(field, sources[edge_id])
        ):
            taken.add(edge_id)
            selected[field.id] = sources[edge_id]
    for field in sorted(
        fields, key=lambda field: positions.get(field.id, 0) if field.optional else 0
    ):
        if field.id in selected or (field.id in bindings and bindings[field.id] is None):
            continue
        for edge_id, source in sources.items():
            if edge_id not in taken and accepts(field, source):
                taken.add(edge_id)
                selected[field.id] = source
                break
    for group in groups:
        sources_in_order = [selected.pop(id_) for id_ in group.field_ids if id_ in selected]
        selected.update(zip(group.field_ids, sources_in_order, strict=False))
    return selected


def _artifact_text(artifact: Artifact, config: Settings, limit: int) -> str:
    storage = config.media_storage
    name = artifact.media.storage_name
    path = storage.original_path(name)
    # 读取足够的 UTF-8 字节，以判断内容是否超出字段的字符数上限。
    limit = limit * 4 + 4
    if path is not None:
        with path.open("rb") as file:
            data = file.read(limit)
    else:
        with closing(storage.open_original(name, f"bytes=0-{limit - 1}").body) as body:
            data = body.read(limit)
    return data.decode("utf-8-sig", errors="replace")


def _input_values(
    db: Session,
    tv: TvCanvas,
    results: CanvasResults,
    node: TvNode,
    form: WorkflowFormData,
    actor: User,
    config: Settings,
    language: str,
) -> dict[str, InputValue]:
    assert node.workflow is not None
    fields = form.fields
    labels = {row.field_id: row.display_name for row in form.parameter_layout if row.display_name}
    linked = _linked_fields(form)
    linked_ids = {field.id for field in linked}
    upstream = _upstream(results.graph, node, linked, form.reference_groups)
    repeated = {field_id for group in form.reference_groups for field_id in group.field_ids}
    overrides = node.workflow.values | node.workflow.hidden_values
    assets = canvas_assets(db, tv, results.graph)
    values: dict[str, InputValue] = {}
    missing: dict[str, str] = {}
    effective = {field.id: field.default for field in fields}
    for field in fields:
        if field.id not in linked_ids:
            if field.id in overrides:
                values[field.id] = overrides[field.id]
                effective[field.id] = overrides[field.id]
            continue
        value = field.default
        source = upstream.get(field.id)
        artifact = current_output(source, results.outputs.get(source.id, [])) if source else None
        label = labels.get(field.id) or field.label
        if source and source.kind == "text":
            text = (
                _artifact_text(artifact, config, field.max_length or MAX_TEXT_INPUT_LENGTH)
                if artifact
                else source.text
            )
            value = text if text and text.strip() else None
            if value is None and isinstance(field.default, str):
                value = ""
        elif source:
            media = artifact or assets.get(source.asset_id or "")
            value = None
            if media:
                if media.content_type not in field.accepted_content_types:
                    raise HTTPException(422, msg("tv.incompatibleInput", label))
                if isinstance(media, Artifact):
                    if media.media.size > config.max_asset_bytes:
                        raise HTTPException(413, msg("media.theFileIsTooLarge"))
                    asset, _ = reuse_original_as_asset(
                        db, actor.id, media, config, team_id=tv.team_id
                    )
                    db.flush()
                else:
                    asset = media
                value = AssetReference(asset_id=asset.id)
        has_manual_prompt = False
        if field.kind == "string":
            draft = node.workflow.values.get(field.id) if field.positive_prompt else None
            if isinstance(draft, str) and draft.strip():
                has_manual_prompt = True
                value = (
                    value.strip() + "\n" + draft.strip()
                    if source and isinstance(value, str) and value.strip()
                    else draft
                )
            absent = not isinstance(value, str) or not value.strip()
        else:
            absent = not isinstance(value, AssetReference)
        if absent and (not field.optional or (source and field.id in repeated)):
            missing[field.id] = label
        elif source or has_manual_prompt:
            values[field.id] = value
        effective[field.id] = value

    def line_count(field_id: str | None) -> int:
        value = effective.get(field_id or "")
        return (
            sum(bool(line.strip()) for line in value.splitlines()) if isinstance(value, str) else 0
        )

    for rule in form.asset_minimums:
        empty = [
            field_id
            for index, field_id in enumerate(rule.field_ids)
            if not isinstance(effective.get(field_id), AssetReference)
            and not (
                rule.ordered_source_field_ids and line_count(rule.ordered_source_field_ids[index])
            )
        ]
        from_text = line_count(rule.source_field_id) + sum(map(line_count, rule.source_field_ids))
        needed = rule.minimum - (len(rule.field_ids) - len(empty)) - from_text
        if needed > 0:
            missing.update(
                (field.id, labels.get(field.id) or field.label)
                for field in fields
                if field.id in empty[:needed]
            )
    if missing:
        separator = "、" if language.startswith("zh") else ", "
        raise HTTPException(422, msg("tv.missingInputs", separator.join(missing.values())))
    return values


def run_node(
    db: Session,
    tv: TvCanvas,
    node_id: str,
    body: TvRunCreate,
    actor: User,
    team: TeamAccess | None,
    config: Settings,
    language: str,
) -> tuple[Task, bool]:
    previous = db.execute(
        select(TvRun, Task)
        .join(Task, Task.id == TvRun.task_id)
        .where(TvRun.tv_id == tv.id, TvRun.request_key == body.request_key)
    ).one_or_none()
    if previous:
        run, task = previous
        if run.node_id != node_id or task.owner_id != actor.id or task.deleted_at is not None:
            raise HTTPException(409, msg("task.theRepeatedRequestHasDifferentParameters"))
        return task, False
    require_active_canvas(tv)
    assert_revision(tv, body.revision)
    results = canvas_results(db, tv, TvGraph.model_validate(tv.graph))
    node = next((item for item in results.graph.nodes if item.id == node_id), None)
    if not node or node.kind == "group" or not node.workflow:
        raise HTTPException(422, msg("tv.chooseWorkflow"))
    if (existing := results.tasks.get(node_id)) and existing.status in Status.ACTIVE:
        raise HTTPException(409, msg("tv.alreadyRunning"))
    version = _selected_version(db, tv, node)
    task, created = submit_task(
        db,
        actor,
        TaskCreate(
            workflow_id=node.workflow.workflow_id,
            version_id=version.id,
            input_values={},
            input_schema_hash=body.input_schema_hash,
            machine_id=body.machine_id,
            idempotency_key=digest(f"tv:{tv.id}:{body.request_key}"),
        ),
        config,
        language,
        team=team,
        commit=False,
        resolve_inputs=lambda form: _input_values(
            db, tv, results, node, form, actor, config, language
        ),
    )
    if not created:
        raise HTTPException(409, msg("task.theRepeatedRequestHasDifferentParameters"))
    db.add(
        TvRun(
            task_id=task.id,
            tv_id=tv.id,
            node_id=node.id,
            kind=node.kind,
            request_key=body.request_key,
        )
    )
    db.commit()
    return task, True
