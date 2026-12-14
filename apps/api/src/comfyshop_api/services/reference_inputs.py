"""从 API 图里的原生 Autogrow 连线推导可重复的文件输入。"""

import json
from collections import Counter, defaultdict
from collections.abc import Callable
from copy import deepcopy
from dataclasses import dataclass

from comfyshop_api.schemas import (
    MAX_GENERATION_INPUTS,
    MAX_WORKFLOW_JSON_BYTES,
    MAX_WORKFLOW_NODES,
    NodeReferencePort,
    WorkflowInput,
    WorkflowReferenceGroup,
)
from comfyshop_api.services.parameter_features import qwen_mask_pair

type Link = tuple[str, int]
type Socket = tuple[str, str]


def _link(value: object, graph: dict) -> Link | None:
    if (
        isinstance(value, list)
        and len(value) == 2
        and isinstance(value[0], str)
        and value[0] in graph
        and type(value[1]) is int
    ):
        return value[0], value[1]
    return None


@dataclass(frozen=True)
class _Path:
    output: Link
    nodes: tuple[str, ...]

    @property
    def loader(self) -> str:
        return self.nodes[-1]


@dataclass(frozen=True)
class _Port:
    target: str
    name: str
    declaration: NodeReferencePort
    paths: tuple[_Path, ...]
    limit: int | None

    @property
    def maximum(self) -> int:
        return self.limit if self.limit is not None else len(self.declaration.slots)

    def socket(self, index: int) -> Socket:
        return self.target, f"{self.name}.{self.declaration.slots[index]}"


@dataclass(frozen=True)
class ReferenceSlot:
    field: WorkflowInput
    nodes: dict[str, str]
    links: dict[Socket, Link]


@dataclass(frozen=True)
class ReferenceGroup:
    definition: WorkflowReferenceGroup
    slots: tuple[ReferenceSlot, ...]
    original_count: int

    def unused_nodes(self, count: int) -> set[str]:
        return {
            node for slot in self.slots[count : self.original_count] for node in slot.nodes.values()
        }

    def apply(self, graph: dict, count: int) -> None:
        for index, slot in enumerate(self.slots[:count]):
            if index >= self.original_count:
                for source, target in slot.nodes.items():
                    node = deepcopy(graph[source])
                    for name, value in node["inputs"].items():
                        if (link := _link(value, graph)) and link[0] in slot.nodes:
                            node["inputs"][name] = [slot.nodes[link[0]], link[1]]
                    graph[target] = node
            for (node, name), link in slot.links.items():
                graph[node]["inputs"][name] = list(link)
        for slot in self.slots[count : self.original_count]:
            for node, name in slot.links:
                graph[node]["inputs"].pop(name)
        for node in self.unused_nodes(count):
            del graph[node]


def _path(
    start: Link, upstream: dict[str, dict[str, Link]], uploads: dict[str, WorkflowInput]
) -> _Path | None:
    node = start[0]
    nodes: list[str] = []
    while node not in nodes:
        nodes.append(node)
        if node in uploads:
            return _Path(start, tuple(nodes))
        links = upstream[node]
        if len(links) != 1:
            break
        node = next(iter(links.values()))[0]
    return None


def _shape(path: _Path, graph: dict, uploads: dict[str, WorkflowInput]) -> tuple:
    # 各原始槽位的字面量和输出索引须一致。
    # 每个副本各自填写上传文件名。
    positions = {node: index for index, node in enumerate(path.nodes)}
    return (
        path.output[1],
        uploads[path.loader].input_name,
        tuple(
            (
                graph[node]["class_type"],
                {
                    key: (positions[link[0]], link[1])
                    if (link := _link(value, graph)) and link[0] in positions
                    else value
                    for key, value in graph[node]["inputs"].items()
                    if node != path.loader or key != uploads[node].input_name
                },
            )
            for node in path.nodes
        ),
    )


def _upload_sources(
    graph: dict,
    catalog: dict,
    upstream: dict[str, dict[str, Link]],
    uploads: dict[str, WorkflowInput],
) -> dict[str, str | None]:
    """追踪上传和预处理。合并多份素材时记为 None，参考端口之后的结果不再追踪。"""
    sources: dict[str, str | None] = {node: node for node in uploads}
    consumers: dict[str, list[str]] = defaultdict(list)
    remaining = {}
    for target, links in upstream.items():
        declarations = catalog.get(graph[target]["class_type"], {}).get("reference_ports", {})
        if target in uploads or any(name.partition(".")[0] in declarations for name in links):
            continue
        parents = {source for source, _ in links.values()}
        remaining[target] = len(parents)
        for source in parents:
            consumers[source].append(target)
    pending = list(uploads)
    while pending:
        for target in consumers[pending.pop()]:
            remaining[target] -= 1
            if remaining[target] == 0:
                roots = {sources[source] for source, _ in upstream[target].values()}
                sources[target] = roots.pop() if len(roots) == 1 else None
                pending.append(target)
    return sources


def _ports(
    graph: dict,
    catalog: dict,
    upstream: dict[str, dict[str, Link]],
    uploads: dict[str, WorkflowInput],
) -> tuple[dict[tuple[str, ...], list[_Port]], list[str]]:
    ports: dict[tuple[str, ...], list[_Port]] = defaultdict(list)
    warnings = []
    sources = _upload_sources(graph, catalog, upstream, uploads)
    for target, node in graph.items():
        spec = catalog.get(node["class_type"], {})
        for name, raw in spec.get("reference_ports", {}).items():
            if name == "images" and qwen_mask_pair(graph, node):
                continue
            declaration = NodeReferencePort.model_validate(raw)
            keys = [f"{name}.{slot}" for slot in declaration.slots]
            occupied = [key for key in keys if key in node["inputs"]]
            links = upstream[target]
            if not occupied:
                continue
            if not all(key in links and links[key][0] in sources for key in occupied):
                continue
            paths = tuple(
                path for key in occupied if (path := _path(links[key], upstream, uploads))
            )
            roots = tuple(path.loader for path in paths)
            continuous = occupied == keys[: len(occupied)]
            if (
                len(paths) != len(occupied)
                or not continuous
                or len(set(roots)) != len(roots)
                or len({uploads[root].kind for root in roots}) != 1
                or any(
                    _shape(path, graph, uploads) != _shape(paths[0], graph, uploads)
                    for path in paths[1:]
                )
            ):
                origins = {sources[links[key][0]] for key in occupied}
                if not continuous or len(origins) > 1 or None in origins:
                    warnings.append(
                        f"{spec.get('title') or node['class_type']} [{target}] · {name}"
                    )
                continue
            meta = node.get("_meta")
            limits = meta.get("comfyshop_reference_limits") if isinstance(meta, dict) else None
            limit = limits.get(name) if isinstance(limits, dict) else None
            if type(limit) is not int or not max(declaration.minimum, len(paths)) <= limit <= len(
                declaration.slots
            ):
                limit = None
            ports[roots].append(_Port(target, name, declaration, paths, limit))
    return ports, warnings


REFERENCE_LABELS = {"image": "参考图", "video": "参考视频", "audio": "参考音频"}


def _byte_size(value: dict) -> int:
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode())


def reference_groups(
    graph: dict,
    catalog: dict,
    fields: list[WorkflowInput],
    field_id: Callable[[str, str], str],
) -> tuple[list[ReferenceGroup], list[str]]:
    candidates = [field for field in fields if field.kind in REFERENCE_LABELS]
    if not candidates or not any(node.get("reference_ports") for node in catalog.values()):
        return [], []
    counts = Counter(field.node_id for field in fields if field.kind in {*REFERENCE_LABELS, "3d"})
    uploads = {field.node_id: field for field in candidates if counts[field.node_id] == 1}
    upstream = {
        node: {key: link for key, value in item["inputs"].items() if (link := _link(value, graph))}
        for node, item in graph.items()
    }
    ports_by_roots, warnings = _ports(graph, catalog, upstream, uploads)
    if not ports_by_roots:
        return [], warnings
    root_uses = Counter(root for roots in ports_by_roots for root in roots)
    kinds = Counter(uploads[roots[0]].kind for roots in ports_by_roots)
    outgoing: dict[str, set[Socket]] = defaultdict(set)
    for target, links in upstream.items():
        for key, (source, _) in links.items():
            outgoing[source].add((target, key))
    reserved = set(graph)
    result = []
    field_budget = MAX_GENERATION_INPUTS - len(fields)
    node_budget = MAX_WORKFLOW_NODES - len(graph)
    byte_budget = MAX_WORKFLOW_JSON_BYTES - _byte_size(graph)
    for roots, ports in ports_by_roots.items():
        if any(root_uses[root] > 1 for root in roots):
            warnings.extend(
                f"{graph[p.target]['class_type']} [{p.target}] · {p.name}" for p in ports
            )
            continue
        original_count = len(roots)
        minimum = max(port.declaration.minimum for port in ports)
        media = uploads[roots[0]]
        # 多个同类节点复用同一张图时，保留原上传。模板声明的多图数量优先。
        if (
            media.kind == "image"
            and original_count == 1
            and len(ports) > 1
            and len({(graph[p.target]["class_type"], p.name) for p in ports}) == 1
            and minimum <= 1
            and not any(p.limit and p.limit > 1 for p in ports)
        ):
            continue
        template = {node for port in ports for node in port.paths[0].nodes}
        # 估算提示词图大小时计入生成的节点 ID 和连线。
        bytes_per_slot = sum(_byte_size(graph[node]) + 256 for node in template)
        available = max(
            0, min(field_budget, node_budget // len(template), byte_budget // bytes_per_slot)
        )
        capacity = min(port.maximum for port in ports)
        maximum = min(capacity, original_count + available)
        if minimum > maximum:
            warnings.extend(
                f"{graph[p.target]['class_type']} [{p.target}] · {p.name}" for p in ports
            )
            continue
        additional = maximum - original_count
        field_budget -= additional
        node_budget -= additional * len(template)
        byte_budget -= additional * bytes_per_slot
        label = REFERENCE_LABELS[media.kind]
        if kinds[media.kind] > 1:
            port = ports[0]
            node_type = graph[port.target]["class_type"]
            title = catalog[node_type].get("title") or node_type
            label = f"{label} · {title} / {port.name}"
        group_sockets = {port.socket(i) for port in ports for i in range(original_count)}
        slots = []
        for i in range(maximum):
            source = i if i < original_count else 0
            nodes = dict.fromkeys(node for port in ports for node in port.paths[source].nodes)
            if i < original_count:
                copies = {node: node for node in nodes}
                if any(
                    (target, key) not in group_sockets and target not in nodes
                    for node in nodes
                    for target, key in outgoing[node]
                ):
                    # 即使 Autogrow 列表允许为空，输出对比等固定下游节点仍引用该位置。
                    minimum = max(minimum, i + 1)
            else:
                copies = {}
                for position, node in enumerate(nodes):
                    base = f"comfyshop-ref-{media.id}-{i}-{position}"
                    target = base
                    suffix = 1
                    while target in reserved:
                        target = f"{base}-{suffix}"
                        suffix += 1
                    copies[node] = target
                    reserved.add(target)
            loader = uploads[roots[source]]
            node_id = copies[loader.node_id]
            field = loader.model_copy(
                update={
                    "id": field_id(node_id, loader.input_name),
                    "node_id": node_id,
                    "label": f"{label} {i + 1}",
                }
            )
            slots.append(
                ReferenceSlot(
                    field,
                    copies,
                    {
                        port.socket(i): (
                            copies[port.paths[source].output[0]],
                            port.paths[source].output[1],
                        )
                        for port in ports
                    },
                )
            )
        # 作者主动把动态端口限制为唯一且必填的参考图时，沿用原素材的文案和画布控件。
        if minimum == maximum == 1 and any(p.maximum < len(p.declaration.slots) for p in ports):
            continue
        for i, slot in enumerate(slots):
            slot.field.optional = i >= minimum
        result.append(
            ReferenceGroup(
                WorkflowReferenceGroup(
                    label=label, field_ids=[slot.field.id for slot in slots], minimum=minimum
                ),
                tuple(slots),
                original_count,
            )
        )
    return result, warnings
