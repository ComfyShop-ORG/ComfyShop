"""用成功执行的成品清单还原画布结果。手动和自动展开共用节点、位置及来源连线规则。"""

from collections import defaultdict
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import cast
from uuid import NAMESPACE_URL, uuid5

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from comfyshop_api.models import (
    Artifact,
    Asset,
    Execution,
    MediaObject,
    Status,
    Task,
    TvCanvas,
    TvRun,
)
from comfyshop_api.schemas import (
    TV_COORDINATE_LIMIT,
    TV_MEDIA_KINDS,
    TvEdge,
    TvGraph,
    TvMediaKind,
    TvNode,
    TvResultLayout,
    TvResultVersion,
)
from comfyshop_api.services.media_records import media_kind
from comfyshop_api.services.tv_geometry import (
    CAPTION_HEIGHT,
    NODE_GAP,
    Point,
    Rect,
    media_node_size,
    nearest_open_origin,
    result_grid,
    result_group,
)


@dataclass
class CanvasResults:
    graph: TvGraph
    tasks: dict[str, Task]
    outputs: dict[str, list[Artifact]]
    result_versions: dict[str, list[TvResultVersion]]
    generated: list[str]
    expandable: set[str]
    source_node_ids: dict[str, list[str]]


def _result_id(key: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"comfyshop/tv/{key}"))


def _tile_id(artifact_id: str) -> str:
    return _result_id(f"result/{artifact_id}")


def grid_shape(layout: TvResultLayout, values: dict) -> tuple[int, int] | None:
    def count(value: object) -> int:
        if isinstance(value, str) and value.isdecimal():
            try:
                value = int(value)
            except ValueError:
                return 0
        if (
            isinstance(value, (int, float))
            and not isinstance(value, bool)
            and value >= 1
            and value % 1 == 0
        ):
            return int(value)
        return 0

    rows = count(values.get(layout.rows_field_id))
    columns = count(values.get(layout.columns_field_id))
    return (rows, columns) if rows and columns else None


def snapshot_result_display(
    layout: TvResultLayout | None, values: dict, sources: list[str], group: str | None = None
) -> dict:
    return {
        "sources": sources,
        "group": group,
        "layout": layout.model_dump() if layout else None,
        "shape": grid_shape(layout, values) if layout and layout.mode == "grid" else None,
    }


def current_output(node: TvNode, outputs: list[Artifact]) -> Artifact | None:
    if node.active_output == "input":
        return None
    if active := next(
        (artifact for artifact in outputs if artifact.id == node.active_output), None
    ):
        return active
    if node.result_artifact_id:
        return next(
            (artifact for artifact in outputs if artifact.id == node.result_artifact_id), None
        )
    return outputs[0] if outputs else None


def _matches(layout: TvResultLayout, artifact: Artifact) -> bool:
    return (layout.output_node_id is None or layout.output_node_id == artifact.output_node_id) and (
        layout.output_slot is None or layout.output_slot == artifact.output_slot
    )


@dataclass
class ExecutionOutputs:
    run: TvRun
    artifacts: list[Artifact]


class ResultProjection:
    def __init__(
        self, graph: TvGraph, rows: Iterable[tuple[TvRun, Artifact]], assets: Mapping[str, Asset]
    ):
        self.assets = assets
        self.graph = graph
        self.nodes = {node.id: node for node in graph.nodes}
        self.edges = list(graph.edges)
        self.sequence_inputs: defaultdict[str, dict[str, TvEdge]] = defaultdict(dict)
        for edge in graph.edges:
            if (target := self.nodes.get(edge.target)) and target.kind == "sequence":
                self.sequence_inputs[edge.target][edge.id] = edge
        self.pairs = {(edge.source, edge.target) for edge in self.edges}
        self.dismissed = set(graph.dismissed)
        self.groups: dict[str, ExecutionOutputs] = {}
        self.artifacts: dict[str, Artifact] = {}
        self.bundled: defaultdict[str, list[Artifact]] = defaultdict(list)
        self.kind: dict[str, TvMediaKind] = {}
        self.generated = {
            node.id: None
            for node in graph.nodes
            if node.result_artifact_id and node.id == _tile_id(node.result_artifact_id)
        }
        self.claimed = {node.result_artifact_id for node in graph.nodes if node.result_artifact_id}
        for run, artifact in rows:
            kind = media_kind(artifact.content_type)
            if kind not in TV_MEDIA_KINDS:
                continue
            self.artifacts[artifact.id] = artifact
            self.kind[artifact.id] = cast(TvMediaKind, kind)
            self.groups.setdefault(
                artifact.execution_id, ExecutionOutputs(run, [])
            ).artifacts.append(artifact)
            if _tile_id(artifact.id) in self.dismissed:
                self.claimed.add(artifact.id)
            bucket = self._bucket(run, kind)
            if bucket in self.dismissed:
                self.claimed.add(artifact.id)
            else:
                self.bundled[bucket].append(artifact)
        self._add_sidecars()
        # 先放较早完成的执行。保留下来的原节点继续使用第一组的固定成品。
        for group in reversed(self.groups.values()):
            display = group.run.result_display
            if name := display.get("group"):
                self.expand(group, None, None, group_name=name)
            elif display["layout"] and group.run.node_id in self.nodes:
                layout = TvResultLayout.model_validate(display["layout"])
                self.expand(group, layout, display["shape"])

    def _bucket(self, run: TvRun, kind: str) -> str:
        return run.node_id if kind == run.kind else _result_id(f"{run.task_id}/{kind}")

    def _world(self, node: TvNode) -> tuple[float, float]:
        if parent := self.nodes.get(node.parent_id or ""):
            return node.x + parent.x, node.y + parent.y
        return node.x, node.y

    def _media(self, node: TvNode) -> MediaObject | None:
        if node.kind == "sequence":
            inputs = self.sequence_inputs.get(node.id, {})
            # 剪辑节点沿用片段顺序，仍未裁切的连线排在后面。
            order = dict.fromkeys([*(clip.edge_id for clip in node.sequence_clips or []), *inputs])
            for id_ in order:
                if (edge := inputs.get(id_)) and (source := self.nodes.get(edge.source)):
                    if source.kind in ("image", "video") and (media := self._media(source)):
                        return media
            return None
        if artifact := current_output(node, self.outputs_for(node)):
            return artifact.media
        if node.result_artifact_id and node.active_output != "input":
            return None
        asset = self.assets.get(node.asset_id or "")
        return asset.media if asset else None

    def _card(self, node: TvNode) -> Rect:
        x, y = self._world(node)
        width, height = media_node_size(node.kind, node.width, node.height, self._media(node))
        return Rect(x, y - CAPTION_HEIGHT, width, height + CAPTION_HEIGHT)

    def _occupied(self, excluded: set[str]) -> Iterable[Rect]:
        return (
            self._card(node)
            for node in self.nodes.values()
            if node.id not in excluded and node.kind != "group"
        )

    def _place_tiles(
        self,
        route: Sequence[Artifact],
        columns: int,
        anchor: TvNode,
        source: TvNode | None,
        reusable: Mapping[str, TvNode],
        selected: TvNode | None,
        prior: Artifact | None,
    ) -> dict[str, Point] | None:
        sizes = []
        for item in route:
            node = reusable.get(item.id)
            sizes.append(
                media_node_size(
                    self.kind[item.id],
                    node.width if node else None,
                    node.height if node else None,
                    item.media,
                )
            )
        size, offsets = result_grid(sizes, columns)
        origin = self._card(source or anchor)
        start_x = origin.right + NODE_GAP if source else origin.x
        start_y = origin.y + (origin.height - size[1]) / 2 if source else origin.y
        keep = None
        if selected:
            for item, (dx, dy) in zip(route, offsets, strict=True):
                if reusable.get(item.id) is selected:
                    x, y = self._world(selected)
                    keep = (x - dx, y - dy)
                    break

        excluded = {node.id for node in reusable.values()}
        if prior and selected:
            # 被新一组替换的旧成品还会留在这里。
            excluded.discard(selected.id)
        position = nearest_open_origin(
            (start_x, start_y),
            size,
            self._occupied(excluded),
            right_of=start_x if source else None,
            keep=keep,
        )
        if position is None:
            return None
        x, y = position
        return {item.id: (x + dx, y + dy) for item, (dx, dy) in zip(route, offsets, strict=True)}

    def _place_group(
        self, items: list[Artifact], anchor: TvNode, name: str, reuse_anchor: bool
    ) -> tuple[TvNode, dict[str, Point]] | None:
        """整套图沿用原生成节点。首次投影后保留用户保存的移动、解组和删图。"""
        id_ = _result_id(f"group/{items[0].execution_id}")
        if id_ in self.dismissed or id_ in self.nodes:
            return None
        sizes = [media_node_size("image", None, None, item.media) for item in items]
        (width, height), offsets = result_group(sizes)
        origin = self._card(anchor)
        preferred = (
            origin.x + (origin.width - width) / 2,
            origin.y + (origin.height - height) / 2,
        )
        position = nearest_open_origin(
            preferred,
            (width, height),
            (self._card(n) for n in self.nodes.values() if not reuse_anchor or n.id != anchor.id),
        )
        if not position or max(width, height) > TV_COORDINATE_LIMIT:
            return None
        frame = TvNode(
            id=id_,
            kind="group",
            name=name,
            x=position[0],
            y=position[1],
            width=width,
            height=height,
        )
        return frame, {item.id: offset for item, offset in zip(items, offsets, strict=True)}

    def _add_sidecars(self) -> None:
        for group in self.groups.values():
            run = group.run
            for artifact in group.artifacts:
                kind = self.kind[artifact.id]
                if kind == run.kind:
                    continue
                id_ = self._bucket(run, kind)
                if id_ in self.dismissed or id_ in self.generated:
                    continue
                if id_ not in self.nodes:
                    if artifact.id in self.claimed or not (source := self.nodes.get(run.node_id)):
                        continue
                    anchor = self._card(source)
                    width, height = media_node_size(kind, None, None, artifact.media)
                    right = anchor.right + NODE_GAP
                    position = nearest_open_origin(
                        (right, anchor.y),
                        (width, height + CAPTION_HEIGHT),
                        self._occupied(set()),
                        right_of=right,
                    )
                    if position is None:
                        continue
                    self.nodes[id_] = TvNode(
                        id=id_, kind=kind, x=position[0], y=position[1] + CAPTION_HEIGHT
                    )
                self.generated[id_] = None

    def outputs_for(self, node: TvNode) -> list[Artifact]:
        normal = [
            item
            for item in self.bundled.get(node.id, ())
            if item.id not in self.claimed and self.kind[item.id] == node.kind
        ]
        pinned = self.artifacts.get(node.result_artifact_id or "")
        return [pinned, *normal] if pinned and self.kind[pinned.id] == node.kind else normal

    def _sources(self, run: TvRun) -> Iterable[str]:
        return (
            id_
            for id_ in run.result_display["sources"]
            if (node := self.nodes.get(id_)) and node.kind in TV_MEDIA_KINDS
        )

    def expand(
        self,
        group: ExecutionOutputs,
        layout: TvResultLayout | None,
        shape: tuple[int, int] | None,
        *,
        selected: TvNode | None = None,
        group_name: str | None = None,
    ) -> bool:
        run = group.run
        anchor = selected or self.nodes.get(run.node_id)
        if anchor is None:
            return False
        route = [item for item in group.artifacts if not layout or _matches(layout, item)]
        if group_name:
            route = sorted(
                (item for item in route if self.kind[item.id] == "image"),
                key=lambda item: item.output_node_id,
            )
        items = [item for item in route if item.id not in self.claimed]
        if group_name and (len(items) != len(route) or len(items) < 2 or anchor.kind != "image"):
            return False
        if selected and layout and len(items) < 2:
            # 选中的输出所在一路只有一项时，手动操作可展开本次其余候选。
            route = group.artifacts
            items = [item for item in route if item.id not in self.claimed]
            shape = None
        if selected and shape is None:
            route = items
        if not items or (len(group.artifacts) < 2 and (selected or not anchor.result_artifact_id)):
            return False

        # 原节点优先保留当前成品。其它媒体类型可以沿用已有的附带结果节点。
        reusable: dict[str, TvNode] = {}
        buckets = dict.fromkeys(self._bucket(run, self.kind[item.id]) for item in items)
        item_ids = {item.id for item in items}
        for bucket in buckets:
            node = self.nodes.get(bucket)
            if node is None or (
                node.result_artifact_id and (selected is None or node.id != selected.id)
            ):
                continue
            output = current_output(node, self.outputs_for(node))
            if selected is None and node.active_output is None:
                candidates = [
                    item
                    for item in (route if group_name else group.artifacts)
                    if item.id not in self.claimed
                    and self._bucket(run, self.kind[item.id]) == bucket
                ]
                if any(item.id not in item_ids for item in candidates):
                    continue
                output = next(
                    iter(candidates),
                    None,
                )
            if output and output.id in item_ids:
                reusable[output.id] = node

        destinations = {
            item.id: reusable[item.id].id if item.id in reusable else _tile_id(item.id)
            for item in items
        }
        prior = (
            self.artifacts.get(selected.result_artifact_id or "")
            if selected and selected.id in {node.id for node in reusable.values()}
            else None
        )
        # 整套只在生成节点保留真实输入连线，避免给每张表情重复接线。
        sources = () if group_name else tuple(dict.fromkeys(self._sources(run)))
        pairs = [
            (source, target)
            for target in destinations.values()
            for source in sources
            if source != target and (source, target) not in self.pairs
        ]
        old_id = _tile_id(prior.id) if prior else None
        if prior and old_id:
            earlier = self.groups[prior.execution_id].run
            pairs.extend(
                (source, old_id)
                for source in dict.fromkeys(self._sources(earlier))
                if source != old_id and (source, old_id) not in self.pairs
            )
        columns = shape[1] if shape and shape[0] * shape[1] == len(route) else min(4, len(route))
        # 只有原有节点时保留位置，例如分离音视频的两个节点。
        positions: dict[str, Point] = {}
        frame = None
        if group_name:
            grouped = self._place_group(items, anchor, group_name, bool(reusable))
            if grouped is None:
                return False
            frame, positions = grouped
            self.nodes[frame.id] = frame
        elif len(reusable) != len(items):
            source = self.nodes[sources[0]] if sources else None
            placement = self._place_tiles(route, columns, anchor, source, reusable, selected, prior)
            if placement is None:
                return False
            positions = placement
        for artifact in items:
            id_ = destinations[artifact.id]
            node = reusable.get(artifact.id)
            x, y = (node.x, node.y) if node else self._world(anchor)
            if position := positions.get(artifact.id):
                x, y = position
                parent = self.nodes.get(node.parent_id or "") if node else None
                if parent and not frame:
                    x = max(-TV_COORDINATE_LIMIT, min(TV_COORDINATE_LIMIT, x - parent.x))
                    y = max(-TV_COORDINATE_LIMIT, min(TV_COORDINATE_LIMIT, y - parent.y))
            if node:
                self.nodes[id_] = node.model_copy(
                    update={
                        "x": x,
                        "y": y,
                        "active_output": artifact.id,
                        "result_artifact_id": artifact.id,
                    }
                )
            else:
                self.nodes[id_] = TvNode(
                    id=id_,
                    kind=self.kind[artifact.id],
                    x=x,
                    y=y,
                    active_output=artifact.id,
                    result_artifact_id=artifact.id,
                )
            if frame:
                tile = self.nodes[id_]
                tile.parent_id = frame.id
                tile.width, tile.height = media_node_size("image", None, None, artifact.media)
                if not tile.name:
                    tile.name = artifact.output_node_title.strip()[:80] or None
            self.claimed.add(artifact.id)
            if node is None:
                self.generated[id_] = None
        for source, target in pairs:
            self.edges.append(
                TvEdge(id=_result_id(f"edge/{source}/{target}"), source=source, target=target)
            )
        self.pairs.update(pairs)
        if prior and old_id and selected:
            # 原节点切到另一组候选后，将先前固定的成品留在原位置。
            self.nodes[old_id] = TvNode(
                id=old_id,
                kind=self.kind[prior.id],
                x=selected.x,
                y=selected.y,
                parent_id=selected.parent_id,
                width=selected.width,
                height=selected.height,
                active_output=prior.id,
                result_artifact_id=prior.id,
            )
            self.generated[old_id] = None
        return True

    def _versions(self, node: TvNode) -> list[TvResultVersion]:
        # bundled 保留按任务从新到旧查询的完整成品。展开和删图只影响展示，不改变原目标的历史。
        tasks: dict[str, list[Artifact]] = {}
        for item in self.bundled.get(node.id, ()):
            if self.kind[item.id] == node.kind:
                tasks.setdefault(item.task_id, []).append(item)
        # 独立成员只继承自己固定的那张图，之后也可以在该节点上生成新版本。
        pinned = self.artifacts.get(node.result_artifact_id or "")
        if pinned and self.kind[pinned.id] == node.kind:
            tasks.setdefault(pinned.task_id, [pinned])
        versions = []
        for task_id, items in reversed(tasks.items()):
            if self.groups[items[0].execution_id].run.result_display.get("group"):
                items.sort(key=lambda item: item.output_node_id)
            versions.append(
                TvResultVersion(task_id=task_id, artifact_ids=[item.id for item in items])
            )
        return versions

    def finish(self, tasks: dict[str, Task]) -> CanvasResults:
        outputs = {
            node.id: items for node in self.nodes.values() if (items := self.outputs_for(node))
        }
        expandable = set()
        for group in self.groups.values():
            items = [
                item.id
                for item in group.artifacts
                if item.id not in self.claimed
                and self._bucket(group.run, self.kind[item.id]) in outputs
            ]
            if len(items) > 1:
                expandable.update(items)
        return CanvasResults(
            self.graph.model_copy(update={"nodes": list(self.nodes.values()), "edges": self.edges}),
            tasks,
            outputs,
            {
                node.id: self._versions(node)
                for node in self.nodes.values()
                if node.id in outputs or node.id in self.bundled
            },
            list(self.generated),
            expandable,
            {key: list(self._sources(group.run)) for key, group in self.groups.items()},
        )


def canvas_artifacts(canvas_ids: Collection[str]) -> Select[tuple[TvRun, Artifact]]:
    return (
        select(TvRun, Artifact)
        .join(Task, Task.id == TvRun.task_id)
        .join(Artifact, Artifact.task_id == Task.id)
        .join(Execution, Execution.id == Artifact.execution_id)
        .where(
            TvRun.tv_id.in_(canvas_ids),
            TvRun.targets_node(),
            Artifact.visible(),
            Execution.status == Status.SUCCEEDED,
        )
        .order_by(
            TvRun.tv_id,
            Task.created_at.desc(),
            Task.id.desc(),
            Execution.index,
            Artifact.output_index,
            Artifact.id,
        )
    )


def canvas_results(
    db: Session, tv: TvCanvas, graph: TvGraph, assets: Mapping[str, Asset]
) -> CanvasResults:
    if not graph.nodes:
        return CanvasResults(graph, {}, {}, {}, [], set(), {})
    # 按画布查询，避免为每个节点创建一个 SQL 绑定参数。
    node_ids = {node.id for node in graph.nodes}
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
            TvRun.targets_node(),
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
        if node_id in node_ids
    }
    artifacts = db.execute(canvas_artifacts((tv.id,))).tuples()
    return ResultProjection(graph, artifacts, assets).finish(tasks)
