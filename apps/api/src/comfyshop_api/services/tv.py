"""从空间内的画布读取输入，并把任务及其成品关联到目标节点。"""

from collections.abc import Sequence
from contextlib import closing
from itertools import groupby
from typing import cast

from fastapi import HTTPException
from sqlalchemy import Select, delete, select, tuple_
from sqlalchemy.orm import Session, lazyload, undefer

from comfyshop_api.core.config import Settings
from comfyshop_api.core.i18n import msg
from comfyshop_api.db import write_lock
from comfyshop_api.models import (
    Artifact,
    Asset,
    Execution,
    Status,
    Task,
    Team,
    TvAsset,
    TvCanvas,
    TvRun,
    User,
    UserPreference,
    Workflow,
    WorkflowVersion,
    now_ms,
)
from comfyshop_api.pagination import decode_cursor, split_page
from comfyshop_api.schemas import (
    MAX_TEXT_INPUT_LENGTH,
    MEDIA_INPUT_KINDS,
    TV_MEDIA_KINDS,
    AssetReference,
    InputValue,
    MediaRead,
    TaskCreate,
    TvCreate,
    TvDefaultWorkflows,
    TvExpandResults,
    TvGraph,
    TvMediaKind,
    TvNode,
    TvOutput,
    TvPage,
    TvRead,
    TvResultLayout,
    TvRunCreate,
    TvSave,
    TvSummary,
    TvViewport,
    TvViewportRead,
    TvViewportSave,
    TvWorkflowSelection,
    WorkflowFormData,
    WorkflowInput,
    WorkflowRead,
    WorkflowReferenceGroup,
)
from comfyshop_api.security import digest, owned_record, workspace_records
from comfyshop_api.services.asset_formats import missing_asset_fields
from comfyshop_api.services.assets import (
    asset_scope,
    ensure_quota_for_reuse,
    reuse_original_as_asset,
)
from comfyshop_api.services.image_tool_inputs import INPAINT_ID, OUTPAINT_ID
from comfyshop_api.services.inputs import inactive_parameter_ids
from comfyshop_api.services.media_records import (
    artifact_media,
    asset_read,
    media_kind,
)
from comfyshop_api.services.prompt_references import (
    prompt_soundtrack_fields,
    resolve_prompt_references,
)
from comfyshop_api.services.tasks import (
    cancel_task,
    managed_task,
    submit_task,
    task_read,
)
from comfyshop_api.services.teams import TeamAccess
from comfyshop_api.services.tv_results import (
    CanvasResults,
    ResultProjection,
    canvas_artifacts,
    canvas_results,
    current_output,
    snapshot_result_display,
)
from comfyshop_api.services.workflow_tv_results import result_layout
from comfyshop_api.services.workflows import (
    tv_output_condition,
    tv_version_condition,
    workflow_covers,
    workflow_read,
)


def scoped_canvas(
    db: Session,
    tv_id: str,
    actor_id: str,
    team: TeamAccess | None,
    *,
    include_deleted: bool = False,
) -> TvCanvas:
    return owned_record(
        db,
        TvCanvas,
        tv_id,
        actor_id,
        msg("tv.notFound"),
        team_id=team.team.id if team else None,
        include_deleted=include_deleted,
    )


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
        graph=TvGraph(
            nodes=[], edges=[], dismissed=[], viewport=TvViewport(), saved_views=[]
        ).model_dump(),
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
            if node.asset_id in assets and (
                not node.result_artifact_id or node.active_output == "input"
            ):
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
    return TvPage(items=canvas_summaries(db, items, owner_id, team_id), next_cursor=next_cursor)


def canvas_summaries(
    db: Session, items: Sequence[TvCanvas], owner_id: str, team_id: str | None
) -> list[TvSummary]:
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
        rows = db.execute(canvas_artifacts(canvas_ids).execution_options(yield_per=256)).tuples()
        for tv_id, artifacts in groupby(rows, key=lambda entry: entry[0].tv_id):
            results = ResultProjection(graphs[tv_id], artifacts, assets).finish({})
            covers[tv_id] = canvas_cover(results.graph, results.outputs, assets)
        for tv_id in canvas_ids:
            if tv_id not in covers:
                covers[tv_id] = canvas_cover(graphs[tv_id], {}, assets)
    return [summary(tv, covers.get(tv.id)) for tv in items]


def read_canvas(db: Session, tv: TvCanvas, language: str) -> TvRead:
    graph = TvGraph.model_validate(tv.graph)
    assets = canvas_assets(db, tv, graph)
    results = canvas_results(db, tv, graph, assets)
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
                    task_id=item.task_id,
                    execution_id=item.execution_id,
                    output_node_id=item.output_node_id,
                    output_slot=item.output_slot,
                    source_node_ids=results.source_node_ids[item.execution_id],
                    expandable=item.id in results.expandable,
                )
                for item in artifacts
            ]
            for node_id, artifacts in results.outputs.items()
        },
        result_versions=results.result_versions,
        generated=results.generated,
    )


def _validate_graph(graph: TvGraph, old_nodes: dict[str, TvNode]) -> dict[str, TvNode]:
    nodes = {node.id: node for node in graph.nodes}
    pins = [node.result_artifact_id for node in graph.nodes if node.result_artifact_id]
    if (
        len(pins) != len(set(pins))
        or len(nodes) != len(graph.nodes)
        or set(graph.dismissed).intersection(nodes)
        or len({view.id for view in graph.saved_views}) != len(graph.saved_views)
    ):
        raise HTTPException(422, msg("tv.invalidGraph"))
    for node in graph.nodes:
        parent = nodes.get(node.parent_id or "")
        if (
            (node.id in old_nodes and old_nodes[node.id].kind != node.kind)
            or (node.parent_id and (node.kind == "group" or not parent or parent.kind != "group"))
            or (node.result_artifact_id and node.kind not in TV_MEDIA_KINDS)
            or (node.kind == "group" and (node.asset_id or node.text or node.workflow))
            or (
                node.kind == "sequence"
                and (node.asset_id or node.workflow or node.active_output is not None)
            )
            or (node.kind != "group" and node.color is not None)
            or (node.kind == "sequence" and "sequence_clips" not in node.model_fields_set)
            or (node.kind != "sequence" and node.sequence_clips is not None)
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
            or source not in nodes
            or target not in nodes
            or nodes[source].kind not in TV_MEDIA_KINDS
            or nodes[target].kind == "group"
            or (nodes[target].kind == "sequence" and nodes[source].kind not in ("image", "video"))
            for source, target in pairs
        )
    ):
        raise HTTPException(422, msg("tv.invalidGraph"))
    targets = {edge.id: edge.target for edge in graph.edges}
    for node in graph.nodes:
        clips = node.sequence_clips
        if clips and (
            len({clip.id for clip in clips}) != len(clips)
            or any(targets.get(clip.edge_id) != node.id for clip in clips)
            or any(clip.id != clip.edge_id and targets.get(clip.id) == node.id for clip in clips)
        ):
            raise HTTPException(422, msg("tv.invalidGraph"))
    return nodes


def _validate_result_refs(
    db: Session, tv: TvCanvas, nodes: dict[str, TvNode], old: dict[str, TvNode]
) -> None:
    added = {
        node.result_artifact_id: node.kind
        for node in nodes.values()
        if node.result_artifact_id
        and (node.id not in old or old[node.id].result_artifact_id != node.result_artifact_id)
    }
    if not added:
        return
    found = {
        id_: media_kind(content_type)
        for id_, content_type in db.execute(
            select(Artifact.id, Artifact.content_type)
            .join(Execution, Execution.id == Artifact.execution_id)
            .join(TvRun, TvRun.task_id == Artifact.task_id)
            .where(
                TvRun.tv_id == tv.id,
                TvRun.targets_node(),
                Artifact.id.in_(added),
                Artifact.visible(),
                Execution.status == Status.SUCCEEDED,
            )
        )
    }
    if added != found:
        raise HTTPException(422, msg("tv.invalidResultReference"))


def expand_canvas_results(
    db: Session, tv: TvCanvas, node_id: str, body: TvExpandResults, team: TeamAccess | None
) -> None:
    require_active_canvas(tv)
    graph = TvGraph.model_validate(tv.graph)
    projection = ResultProjection(
        graph, db.execute(canvas_artifacts((tv.id,))).tuples(), canvas_assets(db, tv, graph)
    )
    node = projection.nodes.get(node_id)
    if node is None:
        raise HTTPException(404, msg("tv.resultUnavailable"))
    if node.result_artifact_id == body.artifact_id:
        return
    assert_revision(tv, body.revision)
    output = current_output(node, projection.outputs_for(node))
    if output is None or output.id != body.artifact_id:
        raise HTTPException(409, msg("tv.resultUnavailable"))
    group = projection.groups[output.execution_id]
    visible = projection.finish({}).expandable
    if output.id not in visible:
        raise HTTPException(422, msg("tv.resultUnavailable"))
    display = group.run.result_display
    layout = TvResultLayout.model_validate(display["layout"]) if display["layout"] else None
    if layout and (
        (layout.output_node_id and output.output_node_id != layout.output_node_id)
        or (layout.output_slot and output.output_slot != layout.output_slot)
    ):
        layout = None
    if not projection.expand(group, layout, display["shape"] if layout else None, selected=node):
        raise HTTPException(422, msg("tv.resultSpaceUnavailable"))
    tv.graph = projection.finish({}).graph.model_dump()
    tv.revision += 1
    tv.updated_at = now_ms()
    if team:
        team.record(db, "tv.updated", tv.id)
    db.commit()


def _workflow_choice(
    owner_id: str, team_id: str | None, kind: TvMediaKind, selection: TvWorkflowSelection
) -> Select[tuple[WorkflowVersion, bool]]:
    return (
        select(WorkflowVersion, tv_output_condition(kind))
        .join(Workflow)
        .where(
            Workflow.id == selection.workflow_id,
            WorkflowVersion.id == selection.version_id,
            tv_version_condition(owner_id, team_id),
        )
    )


def _require_workflow_version(
    db: Session, statement: Select[tuple[WorkflowVersion, bool]]
) -> WorkflowVersion:
    result = db.execute(statement).tuples().one_or_none()
    if result is None:
        raise HTTPException(404, msg("workflow.versionNotFound"))
    version, compatible = result
    if not compatible:
        raise HTTPException(422, msg("tv.outputMismatch"))
    return version


def _selected_version(db: Session, tv: TvCanvas, node: TvNode) -> WorkflowVersion:
    if node.workflow is None:
        raise HTTPException(422, msg("tv.chooseWorkflow"))
    return _require_workflow_version(
        db, _workflow_choice(tv.owner_id, tv.team_id, cast(TvMediaKind, node.kind), node.workflow)
    )


def _settings_record(
    db: Session, owner_id: str, team: TeamAccess | None
) -> UserPreference | Team | None:
    return team.team if team else db.get(UserPreference, owner_id)


def read_default_workflows(
    db: Session, owner_id: str, team: TeamAccess | None, language: str
) -> TvDefaultWorkflows:
    record = _settings_record(db, owner_id, team)
    saved = record.tv_default_workflows if record else None
    defaults: dict[TvMediaKind, WorkflowRead | None] = {}
    for kind in TV_MEDIA_KINDS:
        if not saved or kind not in saved:
            continue
        selection = TvWorkflowSelection.model_validate(saved[kind])
        statement = (
            _workflow_choice(owner_id, team.team.id if team else None, kind, selection)
            .add_columns(Workflow)
            .options(lazyload(Workflow.versions))
        )
        match = db.execute(statement).one_or_none()
        defaults[kind] = (
            workflow_read(match[2], version=match[0], language=language)
            if match is not None and match[1]
            else None
        )
    return TvDefaultWorkflows(defaults=defaults)


def set_default_workflow(
    db: Session,
    owner_id: str,
    team: TeamAccess | None,
    kind: TvMediaKind,
    selection: TvWorkflowSelection | None,
    language: str,
) -> TvDefaultWorkflows:
    record = _settings_record(db, owner_id, team)
    current = (record.tv_default_workflows or {}) if record else {}
    updated = dict(current)
    if selection is None:
        updated.pop(kind, None)
    else:
        _require_workflow_version(
            db, _workflow_choice(owner_id, team.team.id if team else None, kind, selection)
        )
        updated[kind] = selection.model_dump()
    # 路由沿用账号与团队写锁，同一空间内不同类型的设置可独立更新。
    if updated != current:
        if record is None:
            record = UserPreference(user_id=owner_id)
            db.add(record)
        record.tv_default_workflows = updated
        if team:
            team.record(db, "team.tvDefaultsChanged", team.team.id)
        db.commit()
    return read_default_workflows(db, owner_id, team, language)


def save_canvas(
    db: Session, tv_id: str, body: TvSave, actor: User, team: TeamAccess | None, config: Settings
) -> tuple[TvCanvas, list[Task]]:
    tv = lock_canvas(db, tv_id, actor.id, team)
    require_active_canvas(tv)
    old_graph = TvGraph.model_validate(tv.graph)
    graph = body.graph
    old_nodes = {node.id: node for node in old_graph.nodes}
    details_changed = (body.name, body.description) != (tv.name, tv.description)
    if body.revision + 1 == tv.revision and not details_changed and graph == old_graph:
        return tv, []
    assert_revision(tv, body.revision)
    nodes = _validate_graph(graph, old_nodes)
    _validate_result_refs(db, tv, nodes, old_nodes)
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
        task_ids = [
            task_id
            for task_id, node_id in db.execute(
                select(Task.id, TvRun.node_id)
                .join(TvRun, TvRun.task_id == Task.id)
                .where(
                    TvRun.tv_id == tv.id,
                    TvRun.targets_node(),
                    Task.status.in_(Status.ACTIVE),
                    Task.visible(),
                )
                .order_by(Task.id)
            )
            if node_id in cancellable
        ]
        for id_ in task_ids:
            task = managed_task(db, id_, actor.id, team, allow_submitter=True)
            if cancel_task(db, task, skip_finished=True):
                cancelled.append(task)
                if team:
                    team.record(db, "task.cancelled", task.id)
    tv.name = body.name
    tv.description = body.description
    tv.graph = graph.model_dump()
    tv.revision += 1
    tv.updated_at = now_ms()
    if team and (
        old_graph.nodes != graph.nodes
        or old_graph.edges != graph.edges
        or old_graph.saved_views != graph.saved_views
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
    source_ids: set[str],
    assets: dict[str, Asset],
    expected_outputs: dict[str, str] | None,
) -> dict[str, InputValue]:
    assert node.workflow is not None
    fields = form.fields
    editable = {row.field_id for row in form.parameter_layout if row.section != "hidden"}
    labels = {row.field_id: row.display_name for row in form.parameter_layout if row.display_name}
    overrides = node.workflow.values | node.workflow.hidden_values
    inactive = inactive_parameter_ids(form, overrides)
    linked = [field for field in _linked_fields(form) if field.id not in inactive]
    linked_ids = {field.id for field in linked}
    upstream = _upstream(results.graph, node, linked, form.reference_groups)
    # 工作机回填不会改变画布修订号。按本次实际引用的字段核对，忽略其他节点的回填。
    if expected_outputs is not None:
        outputs = {
            key: output.id
            for key, source in upstream.items()
            if (output := current_output(source, results.outputs.get(source.id, [])))
        }
        if outputs != expected_outputs:
            raise HTTPException(409, msg("tv.assistantInputChanged"))
    repeated = {field_id for group in form.reference_groups for field_id in group.field_ids}
    values: dict[str, InputValue] = {}
    missing: dict[str, str] = {}
    prompt_parts: dict[str, tuple[str | None, str]] = {}
    soundtrack_fields = prompt_soundtrack_fields(form, node.workflow.prompt_references)
    soundtracks = {}
    effective = {field.id: field.default for field in fields}
    for field in fields:
        if field.id in inactive:
            continue
        if field.id not in linked_ids:
            if field.id in overrides:
                values[field.id] = overrides[field.id]
                effective[field.id] = overrides[field.id]
            continue
        value = field.default
        source = upstream.get(field.id)
        artifact = current_output(source, results.outputs.get(source.id, [])) if source else None
        pinned = source and source.result_artifact_id and source.active_output != "input"
        label = labels.get(field.id) or field.label
        if source and source.kind == "text":
            text = (
                _artifact_text(artifact, config, field.max_length or MAX_TEXT_INPUT_LENGTH)
                if artifact
                else (None if pinned else source.text)
            )
            value = text if text and text.strip() else None
            if value is None and isinstance(field.default, str):
                value = ""
        elif source:
            media = artifact or (None if pinned else assets.get(source.asset_id or ""))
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
                if field.id in soundtrack_fields:
                    soundtracks[field.id] = asset.media.has_audio
        has_manual_prompt = False
        if field.kind == "string":
            if (
                not source
                and not field.positive_prompt
                and field.id in editable
                and field.id in overrides
            ):
                value = overrides[field.id]
                values[field.id] = value
            draft = node.workflow.values.get(field.id) if field.positive_prompt else None
            if isinstance(draft, str) and draft.strip():
                has_manual_prompt = True
                upstream_text = value.strip() if source and isinstance(value, str) else None
                prompt_parts[field.id] = upstream_text, draft
                value = _join_prompt(upstream_text, draft)
            absent = not isinstance(value, str) or not value.strip()
        else:
            absent = not isinstance(value, AssetReference)
        if absent and (not field.optional or (source and field.id in repeated)):
            missing[field.id] = label
        elif source or has_manual_prompt:
            values[field.id] = value
            if source:
                source_ids.add(source.id)
        effective[field.id] = value

    if node.workflow.prompt_references:
        edge_by_source = {
            edge.source: edge.id for edge in results.graph.edges if edge.target == node.id
        }
        fields_by_edge = {
            edge_by_source[source.id]: field_id for field_id, source in upstream.items()
        }
        for field_id, references in node.workflow.prompt_references.items():
            if field_id not in prompt_parts:
                continue
            prefix, draft = prompt_parts[field_id]
            resolved = resolve_prompt_references(
                form,
                field_id,
                draft,
                {name: fields_by_edge.get(edge_id) for name, edge_id in references.items()},
                effective,
                soundtracks,
            )
            values[field_id] = effective[field_id] = _join_prompt(prefix, resolved)

    needed = set(missing_asset_fields(form.asset_minimums, effective))
    missing.update(
        (field.id, labels.get(field.id) or field.label) for field in fields if field.id in needed
    )
    if missing:
        separator = "、" if language.startswith("zh") else ", "
        raise HTTPException(422, msg("tv.missingInputs", separator.join(missing.values())))
    return values


def _join_prompt(upstream: str | None, manual: str) -> str:
    return upstream + "\n" + manual.strip() if upstream else manual


def submit_canvas_edit(
    db: Session,
    actor: User,
    body: TaskCreate,
    config: Settings,
    language: str,
    *,
    team: TeamAccess | None,
) -> tuple[Task, bool]:
    """编辑器已冻结原图和选区。与普通生成共用一次提交，在同一事务中登记总览。"""
    source = body.tv_edit
    if not source or body.workflow_id not in (INPAINT_ID, OUTPAINT_ID):
        raise HTTPException(422, msg("tv.invalidGraph"))
    tv = lock_canvas(db, source.tv_id, actor.id, team)
    require_active_canvas(tv)
    graph = TvGraph.model_validate(tv.graph)
    # 自动展开的成品也能直接编辑，在下次保存前它们仅存在于画布的展示结果中。
    if not any(node.id == source.node_id for node in graph.nodes):
        graph = canvas_results(db, tv, graph, canvas_assets(db, tv, graph)).graph
    if not any(node.id == source.node_id and node.kind == "image" for node in graph.nodes):
        raise HTTPException(422, msg("tv.invalidGraph"))
    task, created = submit_task(db, actor, body, config, language, team=team, commit=False)
    if created:
        db.add(
            TvRun(
                task_id=task.id,
                tv_id=tv.id,
                node_id=source.node_id,
                kind=TvRun.EDIT,
                request_key=f"edit:{task.id}",
                result_display=snapshot_result_display(None, {}, [source.node_id]),
            )
        )
        db.commit()
    return task, created


def accepted_run(db: Session, tv: TvCanvas, node_id: str, key: str, actor: User) -> Task | None:
    """按原请求键核对受理，查询本身绝不创建任务。"""
    previous = db.execute(
        select(TvRun, Task)
        .join(Task, Task.id == TvRun.task_id)
        .where(TvRun.tv_id == tv.id, TvRun.targets_node(), TvRun.request_key == key)
    ).one_or_none()
    if not previous:
        return None
    run, task = previous
    if run.node_id != node_id or task.owner_id != actor.id or task.deleted_at is not None:
        raise HTTPException(409, msg("task.theRepeatedRequestHasDifferentParameters"))
    return task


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
    if task := accepted_run(db, tv, node_id, body.request_key, actor):
        return task, False
    require_active_canvas(tv)
    assert_revision(tv, body.revision)
    graph = TvGraph.model_validate(tv.graph)
    assets = canvas_assets(db, tv, graph)
    results = canvas_results(db, tv, graph, assets)
    node = next((item for item in results.graph.nodes if item.id == node_id), None)
    if not node or node.kind not in TV_MEDIA_KINDS or not node.workflow:
        raise HTTPException(422, msg("tv.chooseWorkflow"))
    existing = results.tasks.get(node_id)
    if body.guard and body.guard.previous_task_id != (existing.id if existing else None):
        raise HTTPException(409, msg("tv.assistantTaskChanged"))
    if existing and existing.status in Status.ACTIVE:
        raise HTTPException(409, msg("tv.alreadyRunning"))
    version = _selected_version(db, tv, node)
    source_ids: set[str] = set()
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
            db,
            tv,
            results,
            node,
            form,
            actor,
            config,
            language,
            source_ids,
            assets,
            body.guard.outputs if body.guard else None,
        ),
    )
    if not created:
        raise HTTPException(409, msg("task.theRepeatedRequestHasDifferentParameters"))
    layout = None if body.result_group else result_layout(version)
    run_values = (
        db.execute(
            select(Execution.input_values).where(Execution.task_id == task.id, Execution.index == 0)
        ).scalar_one()
        if layout and layout.mode == "grid"
        else {}
    )
    db.add(
        TvRun(
            task_id=task.id,
            tv_id=tv.id,
            node_id=node.id,
            kind=node.kind,
            request_key=body.request_key,
            result_display=snapshot_result_display(
                layout, run_values, sorted(source_ids), body.result_group
            ),
        )
    )
    db.commit()
    return task, True
