"""从 ComfyUI 原生图像节点提取裁剪、扩图、叠放和遮罩的表单绑定。"""

import hashlib

from comfyshop_api.schemas import (
    WorkflowCropBox,
    WorkflowInput,
    WorkflowMask,
    WorkflowOutpaint,
    WorkflowParameterPresentation,
    WorkflowPlacementLayer,
)

OUTPAINT_NODE = "ImagePadForOutpaint"
OUTPAINT_LABELS = {"left": "左侧补画", "top": "上方补画", "right": "右侧补画", "bottom": "下方补画"}
MASK_NODE = "LoadImageMask"
INPAINT_NODES = {"InpaintModelConditioning", "VAEEncodeForInpaint", "SetLatentNoiseMask"}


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


def _inpaint_connections(graph: dict, node: dict) -> tuple[object, object]:
    inputs = node["inputs"]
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


def _placement_layer(
    graph: dict, fields: dict[tuple[str, str], WorkflowInput], node_id: str, inputs: dict
) -> WorkflowPlacementLayer | None:
    source = inputs.get("source")
    mask = inputs.get("mask")
    opacity = _linked_node(graph, mask, "InvertMask")
    split = _linked_node(graph, source, "SplitImageWithAlpha")
    if split:
        if not opacity or opacity[1].get("mask") != [split[0], 1]:
            return None
        source = split[1].get("image")
    rotation = _linked_node(graph, source, "ImageRotate")
    if rotation:
        source = rotation[1].get("image")
    scale = _linked_node(graph, source, "ImageScaleBy")
    if scale:
        source = scale[1].get("image")
    if split:
        joined = _linked_node(graph, source, "JoinImageWithAlpha")
        if not joined:
            return None
        source = joined[1].get("image")
    else:
        joined = None
    image = _image_field(graph, fields, source)
    if not image:
        return None
    alpha = [image.node_id, 1]
    if joined:
        if joined[1].get("alpha") != alpha:
            return None
    elif mask is not None and (not opacity or opacity[1].get("mask") != alpha or rotation):
        return None

    x = fields.get((node_id, "x"))
    y = fields.get((node_id, "y"))
    resize = fields.get((node_id, "resize_source"))
    factor = fields.get((scale[0], "scale_by")) if scale else None
    angle = fields.get((rotation[0], "rotation")) if rotation else None
    if (
        not x
        or not y
        or any(f.kind != "integer" or f.integer_as_string for f in (x, y))
        or not resize
        or resize.kind != "boolean"
        or (scale and (not factor or factor.kind != "number"))
        or (rotation and (not angle or angle.kind != "choice"))
    ):
        return None
    return WorkflowPlacementLayer(
        image=image.id,
        x=x.id,
        y=y.id,
        resize=resize.id,
        scale=factor.id if factor else None,
        rotation=angle.id if angle else None,
        alpha=mask is not None,
    )


def _placement_inputs(
    graph: dict, fields: dict[tuple[str, str], WorkflowInput]
) -> dict[str, list[WorkflowPlacementLayer]]:
    children: dict[str, list[str]] = {}
    for node_id, node in graph.items():
        link = node["inputs"].get("destination")
        if (
            node["class_type"] == "ImageCompositeMasked"
            and isinstance(link, list)
            and len(link) == 2
            and isinstance(link[0], str)
            and type(link[1]) is int
            and link[1] == 0
        ):
            children.setdefault(link[0], []).append(node_id)
    placements = {}
    for root in children:
        background = _image_field(graph, fields, [root, 0])
        if not background:
            continue
        layers = []
        used = set()
        parent = root
        while downstream := children.get(parent):
            if len(downstream) != 1:
                break
            parent = downstream[0]
            layer = _placement_layer(graph, fields, parent, graph[parent]["inputs"])
            if not layer:
                break
            controls = {key for key in (layer.x, layer.y, layer.scale, layer.rotation) if key}
            if used & controls:
                break
            used |= controls
            layers.append(layer)
        else:
            if layers:
                placements[background.id] = layers
    return placements


def parameter_presentation_for(
    graph: dict, fields: list[WorkflowInput]
) -> dict[str, WorkflowParameterPresentation]:
    by_input = {(field.node_id, field.input_name): field for field in fields}
    presentation: dict[str, WorkflowParameterPresentation] = {}
    for node_type, names in (
        (OUTPAINT_NODE, tuple(OUTPAINT_LABELS)),
        ("ImageCrop", ("x", "y", "width", "height")),
    ):
        nodes_by_image: dict[str, str | None] = {}
        for node_id, node in graph.items():
            if node["class_type"] == node_type and (
                image := _image_field(graph, by_input, node["inputs"].get("image"))
            ):
                nodes_by_image[image.id] = None if image.id in nodes_by_image else node_id
        for image_id, node_id in nodes_by_image.items():
            if node_id is None:
                continue
            mapping = {
                name: field.id
                for name in names
                if (field := by_input.get((node_id, name)))
                and field.kind == "integer"
                and not field.integer_as_string
            }
            if len(mapping) == len(names):
                entry = presentation.setdefault(image_id, WorkflowParameterPresentation())
                if node_type == OUTPAINT_NODE:
                    entry.outpaint = WorkflowOutpaint(**mapping)
                else:
                    entry.crop = WorkflowCropBox(**mapping)
    for image_id, layers in _placement_inputs(graph, by_input).items():
        presentation.setdefault(image_id, WorkflowParameterPresentation()).layers = layers
    for image_id, mask in _mask_inputs(graph, by_input).items():
        presentation.setdefault(image_id, WorkflowParameterPresentation()).mask = mask
    return presentation
