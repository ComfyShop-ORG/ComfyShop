"""从 ComfyUI 原生图像节点提取图片与遮罩的表单绑定。"""

import hashlib

from comfyshop_api.schemas import (
    WorkflowInput,
    WorkflowMask,
    WorkflowParameterPresentation,
)

OUTPAINT_NODE = "ImagePadForOutpaint"
OUTPAINT_LABELS = {"left": "左侧补画", "top": "上方补画", "right": "右侧补画", "bottom": "下方补画"}
MASK_NODE = "LoadImageMask"
QWEN_EDIT = "TextEncodeQwenImage21"
INPAINT_NODES = {"InpaintModelConditioning", "VAEEncodeForInpaint", "SetLatentNoiseMask", QWEN_EDIT}


def _linked_node(
    graph: dict, link: object, node_type: str, *, output: int = 0
) -> tuple[str, dict] | None:
    if (
        not isinstance(link, list)
        or len(link) != 2
        or not isinstance(link[0], str)
        or type(link[1]) is not int
        or link[1] != output
    ):
        return None
    node = graph.get(link[0])
    if node and node["class_type"] == node_type:
        return link[0], node["inputs"]
    return None


def _image_field(graph: dict, fields: dict, link: object) -> WorkflowInput | None:
    image = _linked_node(graph, link, "LoadImage")
    field = fields.get((image[0], "image")) if image else None
    return field if field and field.kind == "image" else None


def qwen_mask_pair(graph: dict, node: dict) -> tuple[str, str] | None:
    """仅识别原图与黑白遮罩，普通多参考图仍使用可增减的素材槽位。"""
    inputs = node["inputs"]
    if node["class_type"] != QWEN_EDIT or {key for key in inputs if key.startswith("images.")} != {
        "images.image_1",
        "images.image_2",
    }:
        return None
    converted = _linked_node(graph, inputs["images.image_2"], "MaskToImage")
    if not converted:
        return None
    image = _linked_node(graph, inputs["images.image_1"], "LoadImage")
    mask = _linked_node(graph, converted[1].get("mask"), MASK_NODE)
    return (image[0], mask[0]) if image and mask else None


def _inpaint_connections(graph: dict, node: dict) -> tuple[object, object]:
    inputs = node["inputs"]
    if node["class_type"] == QWEN_EDIT:
        pair = qwen_mask_pair(graph, node)
        return ([pair[0], 0], [pair[1], 0]) if pair else (None, None)
    pixels = inputs.get("pixels")
    if node["class_type"] == "SetLatentNoiseMask":
        encoder = _linked_node(graph, inputs.get("samples"), "VAEEncode")
        pixels = encoder[1].get("pixels") if encoder else None
    mask = inputs.get("mask")
    # 扩张和羽化作用于来源遮罩，沿用其黑白含义。
    seen: set[str] = set()
    while step := (
        _linked_node(graph, mask, "GrowMask") or _linked_node(graph, mask, "FeatherMask")
    ):
        if step[0] in seen:
            return pixels, None
        seen.add(step[0])
        mask = step[1].get("mask")
    return pixels, mask


def native_mask_nodes(graph: dict) -> dict[str, str]:
    """为每组可唯一确定的 LoadImage 配对返回稳定的可选遮罩节点 ID。"""
    uses: dict[str, list] = {}
    mask_users: dict[str, set[str | None]] = {}
    for node in graph.values():
        if node["class_type"] not in INPAINT_NODES:
            continue
        pixels, mask_link = _inpaint_connections(graph, node)
        image = _linked_node(graph, pixels, "LoadImage")
        mask = _linked_node(graph, mask_link, "LoadImage", output=1)
        if image:
            uses.setdefault(image[0], []).append(mask_link)
        if mask:
            mask_users.setdefault(mask[0], set()).add(image[0] if image else None)
    nodes = {}
    for source, links in uses.items():
        if mask_users.get(source) != {source} or any(link != [source, 1] for link in links):
            continue
        base = "comfyshop_mask_" + hashlib.sha256(source.encode()).hexdigest()
        candidate = base
        suffix = 0
        while candidate in graph:
            suffix += 1
            candidate = f"{base}_{suffix}"
        nodes[source] = candidate
    return nodes


def _mask_inputs(
    graph: dict, fields: dict[tuple[str, str], WorkflowInput]
) -> dict[str, WorkflowMask]:
    by_image: dict[str, dict[str | None, WorkflowMask | None]] = {}
    sources_by_mask: dict[str, set[str]] = {}
    for node in graph.values():
        if node["class_type"] not in INPAINT_NODES:
            continue
        pixels, mask_link = _inpaint_connections(graph, node)
        image = _image_field(graph, fields, pixels)
        linked = _linked_node(graph, mask_link, MASK_NODE)
        if not image:
            continue
        if not linked:
            by_image.setdefault(image.id, {})[None] = None
            continue
        mask = fields.get((linked[0], "image"))
        channel = fields.get((linked[0], "channel"))
        if not mask or mask.kind != "image":
            continue
        masks = by_image.setdefault(image.id, {})
        sources_by_mask.setdefault(mask.id, set()).add(image.id)
        masks[mask.id] = (
            WorkflowMask(field_id=mask.id, channel_field_id=channel.id)
            if channel and channel.kind == "choice" and channel.default == "red"
            else None
        )
    bindings = {
        image_id: binding
        for image_id, masks in by_image.items()
        if len(masks) == 1
        for mask_id, binding in masks.items()
        if binding is not None and mask_id is not None and len(sources_by_mask[mask_id]) == 1
    }
    for source, node_id in native_mask_nodes(graph).items():
        image = fields.get((source, "image"))
        override = fields.get((node_id, "image"))
        if image and override:
            bindings[image.id] = WorkflowMask(field_id=override.id)
    return bindings


def parameter_presentation_for(
    graph: dict, fields: list[WorkflowInput]
) -> dict[str, WorkflowParameterPresentation]:
    by_input = {(field.node_id, field.input_name): field for field in fields}
    return {
        image_id: WorkflowParameterPresentation(mask=mask)
        for image_id, mask in _mask_inputs(graph, by_input).items()
    }
