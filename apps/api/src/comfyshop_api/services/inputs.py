"""把工作流版本与工作机目录编成网页表单，再将用户输入冻结为可执行的任务快照。"""

import hashlib
import json
import math
import re
import sys
from collections import Counter
from collections.abc import Mapping, Sequence
from copy import deepcopy
from dataclasses import dataclass
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal, DecimalException, localcontext

from fastapi import HTTPException
from sqlalchemy.orm import Session

from comfyshop_api.core.i18n import SOURCE_LANGUAGE, localize, message_from_text, msg
from comfyshop_api.models import Asset, Machine, TaskAsset, WorkAsset, WorkflowVersion
from comfyshop_api.schemas import (
    MAX_TEXT_INPUT_LENGTH,
    MAX_WORKFLOW_JSON_BYTES,
    MEDIA_INPUT_KINDS,
    AssetReference,
    InputValue,
    NodeCatalog,
    NodeInput,
    OfficialInput,
    ParameterSlider,
    PromptReferences,
    RecordedInput,
    ScalarInput,
    WorkflowForm,
    WorkflowFormData,
    WorkflowInput,
    WorkflowParameterCondition,
    WorkflowParameterControls,
    WorkflowParameterDisplay,
    WorkflowParameterPresentation,
    WorkflowPromptReference,
)
from comfyshop_api.security import owned_record
from comfyshop_api.services.asset_formats import (
    asset_content_types,
    atlas_asset_content_types,
    atlas_asset_minimums,
    atlas_prompt_references,
    atlas_reference_groups,
    missing_asset_fields,
    source_line_count,
)
from comfyshop_api.services.connections import matched
from comfyshop_api.services.originals import input_dimensions
from comfyshop_api.services.parameter_features import (
    MASK_NODE,
    OUTPAINT_LABELS,
    OUTPAINT_NODE,
    native_mask_nodes,
    parameter_presentation_for,
    qwen_mask_pair,
)
from comfyshop_api.services.prompt_references import (
    native_prompt_references,
    prompt_reference_placeholder,
    prompt_soundtrack_fields,
    resolve_prompt_references,
)
from comfyshop_api.services.reference_inputs import (
    REFERENCE_LABELS,
    ReferenceGroup,
    reference_groups,
)
from comfyshop_api.services.worker_types import worker_type
from comfyshop_media.storage import MediaStorage

MAX_SAFE_INTEGER = 2**53 - 1
SEED_INPUT_NAMES = {"seed", "noise_seed"}

LABELS = {
    "text": "提示词",
    "prompt": "提示词",
    "text_g": "提示词",
    "text_l": "提示词",
    "negative_prompt": "负向提示词",
    **REFERENCE_LABELS,
    "file": REFERENCE_LABELS["video"],
    "video_path": REFERENCE_LABELS["video"],
    "model_file": "参考模型",
    "seed": "随机种子",
    "noise_seed": "随机种子",
    "steps": "步数",
    "cfg": "引导强度",
    "denoise": "降噪强度",
    "width": "宽度",
    "height": "高度",
    "batch_size": "批量大小",
    "sampler_name": "采样器",
    "scheduler": "调度器",
    "unet_name": "扩散模型",
    "ckpt_name": "模型",
    "clip_name": "文本编码器",
    "vae_name": "VAE",
    "lora_name": "LoRA",
    "weight_dtype": "权重精度",
    "aspect_ratio": "画面比例",
    "megapixels": "像素规模",
    "strength": "强度",
    "strength_model": "模型强度",
    "strength_clip": "文本强度",
    "guidance": "引导强度",
    "shift": "偏移",
    "length": "帧数",
    "frame_rate": "帧率",
    "fps": "帧率",
    "upscale_method": "放大方式",
    "scale_by": "放大倍数",
    "filename_prefix": "文件名前缀",
}


ASSET_PLACEHOLDER_PREFIX = "__comfyshop_asset__:"


def _is_seed(kind: str, name: str) -> bool:
    return kind == "integer" and name in SEED_INPUT_NAMES


PROMPT_INPUT_NAMES = {"text", "prompt", "positive_prompt", "text_g", "text_l"}
OFFICIAL_POSITIVE_PROMPT_NAMES = {"prompt", "positive_prompt", "user_prompt"}


def _negative_prompt_nodes(graph: dict) -> set[str]:
    """只把单独提供负向条件的编码器视为负向，双输出编码器仍按字段名区分。"""
    sources: dict[str, set[str]] = {"positive": set(), "negative": set()}
    for node in graph.values():
        for port, upstream in sources.items():
            value = node.get("inputs", {}).get(port)
            if isinstance(value, list) and len(value) == 2 and isinstance(value[0], str):
                upstream.add(value[0])
    return sources["negative"] - sources["positive"]


def _prompt_sources(graph: dict, negatives: set[str]) -> tuple[set[str], set[str]]:
    """返回输出直接接到提示词输入的文本源节点，依次为正向和负向。

    只认没有任何连接输入的节点，例如多行文本原语。它们的文本字段就是用户要写的提示词。
    """
    positive: set[str] = set()
    negative: set[str] = set()
    for node_id, node in graph.items():
        for name, value in node.get("inputs", {}).items():
            if (
                name in PROMPT_INPUT_NAMES
                and isinstance(value, list)
                and len(value) == 2
                and isinstance(value[0], str)
            ):
                (negative if node_id in negatives else positive).add(value[0])
    linked = {
        node_id
        for node_id, node in graph.items()
        if any(isinstance(value, list) for value in node.get("inputs", {}).values())
    }
    return positive - linked, negative - positive - linked


def field_id(node_id: str, name: str) -> str:
    return hashlib.sha256(json.dumps([node_id, name], separators=(",", ":")).encode()).hexdigest()


def _integer_as_string(spec: NodeInput, name: str, value: ScalarInput) -> bool:
    """整数是否可能超出 JavaScript 安全范围，需要以十进制字符串传给网页。

    当前值、字段上限或种子字段缺少安全上下限时为真。`value` 不是整数时抛出
    `TypeError` 或 `ValueError`。
    """
    if spec.kind != "integer":
        return False
    return (
        abs(int(value)) > MAX_SAFE_INTEGER
        or (spec.maximum is not None and Decimal(spec.maximum) > MAX_SAFE_INTEGER)
        or (
            _is_seed(spec.kind, name)
            and (
                spec.maximum is None
                or (spec.minimum is not None and Decimal(spec.minimum) < -MAX_SAFE_INTEGER)
            )
        )
    )


def _node_title(node: dict, definition: NodeCatalog) -> str:
    meta = node.get("_meta")
    return str((meta.get("title") if isinstance(meta, dict) else None) or definition.title)


def _reachable_graph(graph: dict, catalog: dict) -> dict:
    """从已知输出节点回溯依赖。未知节点可能是输出，保留全图供缺失节点校验。"""
    if any(node["class_type"] not in catalog for node in graph.values()):
        return graph
    pending = []
    for node_id, node in graph.items():
        spec = catalog[node["class_type"]]
        if spec.get("output_node"):
            pending.append(node_id)
    if not pending:
        return graph

    reachable = set()
    while pending:
        node_id = pending.pop()
        if node_id in reachable:
            continue
        reachable.add(node_id)
        for value in graph[node_id]["inputs"].values():
            if (
                isinstance(value, list)
                and len(value) == 2
                and isinstance(value[0], str)
                and value[0] in graph
                and type(value[1]) is int
            ):
                pending.append(value[0])
    if len(reachable) == len(graph):
        return graph
    return {node_id: node for node_id, node in graph.items() if node_id in reachable}


def _custom_combo_choices(inputs: dict) -> list[str]:
    """从 ComfyUI 导出的 option1、option2 等输入恢复工作流内的选项。"""
    count = sum(bool(re.fullmatch(r"option[1-9][0-9]*", key)) for key in inputs)
    if not 1 <= count <= 5000:
        return []
    values = [inputs.get(f"option{index}") for index in range(1, count + 1)]
    choices = [value for value in values if isinstance(value, str) and value]
    return choices if len(set(choices)) == count else []


def _graph_fields(
    graph: dict, catalog: dict, *, worker_preflight: bool
) -> tuple[list[WorkflowInput], list[str]]:
    """把目录已知的简单输入转成表单字段，其余继续使用原生图中的值。

    连接、复杂值和输出节点的输入保留在图内。字段默认值取自图，素材字段没有默认值。
    """
    fields: list[WorkflowInput] = []
    issues: list[str] = []
    negatives = _negative_prompt_nodes(graph)
    prompt_sources, negative_sources = _prompt_sources(graph, negatives)
    for node_id, node in graph.items():
        node_type = node["class_type"]
        raw = catalog.get(node_type)
        if raw is None:
            if not worker_preflight:
                issues.append("缺少节点：" + node_type)
            continue
        definition = NodeCatalog.model_validate(raw)
        if definition.output_node:
            continue
        inputs = node["inputs"]
        custom_choices = _custom_combo_choices(inputs) if node_type == "CustomCombo" else []
        specs = (
            {"choice": NodeInput(kind="choice", choices=list(custom_choices))}
            if custom_choices
            else definition.inputs
        )
        node_labels = {
            OUTPAINT_NODE: OUTPAINT_LABELS,
            "ImageCrop": {"x": "水平位置", "y": "垂直位置"},
            "ImageCompositeMasked": {"x": "水平位置", "y": "垂直位置"},
            "ImageRotate": {"rotation": "旋转角度"},
            MASK_NODE: {"image": "遮罩图片"},
        }.get(node_type, {})
        for name, value in inputs.items():
            spec = specs.get(name)
            if not spec or isinstance(value, (list, dict)) or value is None:
                continue
            try:
                large_int = _integer_as_string(spec, name, value)
            except (TypeError, ValueError):
                issues.append("无效的数值默认值：" + name)
                continue
            media = spec.kind in MEDIA_INPUT_KINDS
            # 文本源节点上的文本字段按它接入的提示词输入归类。
            sourced = spec.kind == "string" and (
                spec.multiline
                or (node_type == "StringConcatenate" and name in {"string_a", "string_b"})
                or sum(
                    1
                    for other, raw_value in node["inputs"].items()
                    if isinstance(raw_value, str)
                    and (other_spec := definition.inputs.get(other))
                    and other_spec.kind == "string"
                )
                == 1
            )
            negative = (
                name == "negative_prompt"
                or (node_id in negatives and name in PROMPT_INPUT_NAMES)
                or (sourced and node_id in negative_sources)
            )
            prompt = spec.kind == "string" and (
                name in PROMPT_INPUT_NAMES or (sourced and node_id in prompt_sources)
            )
            known = (
                spec.label
                or node_labels.get(name)
                or LABELS.get(name)
                or ("提示词" if prompt else "")
            )
            fields.append(
                WorkflowInput(
                    **{
                        **spec.model_dump(),
                        "id": field_id(node_id, name),
                        "node_id": node_id,
                        "input_name": name,
                        "node_title": _node_title(node, definition),
                        "default": None if media else str(value) if large_int else value,
                        "accepted_content_types": asset_content_types([spec.kind]) if media else [],
                        "label": "负向提示词" if negative else known or name.replace("_", " "),
                        "named": negative or bool(known),
                        # 提示词与参考素材优先显示，其余进入高级参数。
                        "primary": media or (prompt and not negative),
                        "positive_prompt": prompt and not negative,
                        "optional": negative and spec.kind == "string",
                        "integer_as_string": large_int,
                        "runtime_choice": worker_preflight
                        and not custom_choices
                        and spec.kind == "choice"
                        and isinstance(value, str),
                    }
                )
            )
    return fields, issues


def _apply_author_defaults(
    fields: list[WorkflowInput], layout: list[WorkflowParameterDisplay], *, keep_original: bool
) -> dict[str, ScalarInput]:
    """用作者在参数布局里保存的默认值覆盖字段默认值。

    `keep_original` 为真时返回覆盖前的图默认值，供作者恢复。与当前工作机的类型、
    范围或步长不兼容的作者默认值被跳过，字段保留图默认值。
    """
    overrides = {entry.field_id: entry.default_value for entry in layout}
    original_defaults: dict[str, ScalarInput] = {}
    for field in fields:
        original = field.default
        if keep_original and original is not None and not isinstance(original, AssetReference):
            original_defaults[field.id] = (
                _float_default(field, original)
                if field.kind == "number" and type(original) is float
                else original
            )
        override = overrides.get(field.id)
        if override is not None:
            try:
                field.default = _encode_scalar(field, _scalar_value(field, override))
            except HTTPException:
                # 保留作者配置；不兼容的工作机使用原图默认值。
                continue
    return original_defaults


def _parameter_conditions(
    layout: Sequence[WorkflowParameterDisplay], field_ids: set[str]
) -> dict[str, WorkflowParameterCondition]:
    return {
        entry.field_id: rule
        for entry in layout
        if (rule := entry.show_when) and entry.field_id in field_ids and rule.field_id in field_ids
    }


def _schema_hash(
    version: WorkflowVersion,
    graph: dict,
    fields: list[WorkflowInput],
    issues: list[str],
    references: Sequence[ReferenceGroup] = (),
    *,
    layout: Sequence[WorkflowParameterDisplay],
    prompt_references: Sequence[WorkflowPromptReference] = (),
) -> str:
    """表单定义的指纹，绑定版本、执行节点和提交所需的有效字段。"""
    definitions = []
    for field in fields:
        definition = field.model_dump(exclude={"positive_prompt"})
        if field.runtime_choice:
            # 当前安装的字符串选项只用于展示，变化时已打开的表单仍可提交。
            definition["choices"] = [
                choice for choice in field.choices if not isinstance(choice, str)
            ]
        definitions.append(definition)
    conditions = _parameter_conditions(layout, {field.id for field in fields})
    encoded = json.dumps(
        {
            "graph": version.graph_hash,
            "nodes": list(graph),
            "fields": definitions,
            "issues": issues,
            **(
                {"conditions": {key: rule.model_dump() for key, rule in sorted(conditions.items())}}
                if conditions
                else {}
            ),
            **(
                {
                    "reference_groups": [
                        {
                            **group.definition.model_dump(),
                            "sockets": [list(slot.links) for slot in group.slots],
                        }
                        for group in references
                    ]
                }
                if references
                else {}
            ),
            **(
                {"prompt_references": [rule.model_dump() for rule in prompt_references]}
                if prompt_references
                else {}
            ),
        },
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )
    return hashlib.sha256(encoded.encode()).hexdigest()


def form_for(
    version: WorkflowVersion, machine: Machine, *, include_original_defaults: bool = False
) -> WorkflowForm:
    """根据 `version` 的节点和 `machine` 的输入定义生成表单与校验哈希。

    ComfyUI 工作机在执行前检查节点和模型。界面 JSON 返回 HTTP 422。
    图中的连接与复杂值保留在图内，只有已识别的简单输入会出现在表单。
    """
    matched(
        machine,
        version.worker_kind,
        version.connection_scope,
        machine.owner_id,
        team_id=machine.team_id,
    )
    if worker_type(version.worker_kind).form == "fields":
        data = official_form_for(version, include_original_defaults=include_original_defaults)
        return WorkflowForm(machine_id=machine.id, **data.model_dump())
    form, graph, _ = _form_and_graph(
        version, machine, include_original_defaults=include_original_defaults
    )
    form.parameter_presentation = parameter_presentation_for(graph, form.fields)
    return form


def _form_and_graph(
    version: WorkflowVersion, machine: Machine, *, include_original_defaults: bool = False
) -> tuple[WorkflowForm, dict, list[ReferenceGroup]]:
    if version.format not in {"api", "remote"}:
        raise HTTPException(422, msg("input.exportTheApiVersionOfThe"))
    data = version.worker_data or {}
    catalog = data.get("catalog") if version.format == "remote" else machine.catalog
    worker_preflight = version.format == "api"
    if not catalog:
        raise HTTPException(409, msg("input.theWorkMachineHasNotSynced"))
    # 不完整的节点目录可能缺少自定义输出节点的标记。
    graph = version.graph if data.get("limited") else _reachable_graph(version.graph, catalog)
    fields, issues = _graph_fields(graph, catalog, worker_preflight=worker_preflight)
    references, warnings = (
        reference_groups(graph, catalog, fields, field_id) if worker_preflight else ([], [])
    )
    grouped = {slot.field.id: group for group in references for slot in group.slots}
    if grouped:
        ordered = []
        emitted = set()
        for field in fields:
            group = grouped.get(field.id)
            if group is None:
                ordered.append(field)
            elif group.definition.field_ids[0] not in emitted:
                emitted.add(group.definition.field_ids[0])
                ordered.extend(slot.field for slot in group.slots)
        fields = ordered
    if version.format == "api" and MASK_NODE in catalog:
        images = {
            field.node_id: field
            for field in fields
            if field.input_name == "image" and field.kind == "image"
        }
        for source, mask_node in native_mask_nodes(graph).items():
            if source not in images:
                continue
            fields.append(
                WorkflowInput(
                    id=field_id(mask_node, "image"),
                    node_id=mask_node,
                    input_name="image",
                    node_title=images[source].node_title,
                    kind="image",
                    label="遮罩图片",
                    optional=True,
                    accepted_content_types=["image/png"],
                )
            )
    optional = {tuple(item) for item in data.get("optional_assets", [])}
    allowed = worker_type(version.worker_kind).input_kinds
    for field in fields:
        if (field.node_id, field.input_name) in optional:
            field.optional = True
        if field.kind not in allowed:
            issues.append("工作机不支持此输入类型：" + field.kind)
    layout = [row for row in parameter_layout_for(version) if row.field_id not in grouped]
    original_defaults = _apply_author_defaults(
        fields, layout, keep_original=include_original_defaults
    )
    prompt_references = (
        native_prompt_references(graph, fields, references, layout) if worker_preflight else []
    )
    explicit_prompts = {rule.prompt_field_id for rule in prompt_references}
    for field in fields:
        if field.id in explicit_prompts:
            field.positive_prompt = True
    form = WorkflowForm(
        version_id=version.id,
        machine_id=machine.id,
        catalog_limited=bool(data.get("limited")),
        schema_hash=_schema_hash(
            version,
            graph,
            fields,
            issues,
            references,
            layout=layout,
            prompt_references=prompt_references,
        ),
        fields=fields,
        issues=issues,
        reference_groups=[group.definition for group in references],
        prompt_references=prompt_references,
        reference_warnings=warnings,
        parameter_layout=layout,
        original_defaults=original_defaults,
    )
    return form, graph, references


def _localized_issue(issue: str, language: str) -> str:
    prefix, separator, argument = issue.partition("：")
    key = {"缺少节点": "input.missingNode", "无效的数值默认值": "input.invalidNumericDefault"}.get(
        prefix
    )
    return localize(msg(key, argument) if separator and key else issue, language)


def localize_form[T: WorkflowFormData](
    form: T, language: str, *, version: WorkflowVersion | None = None
) -> T:
    """先计算执行表单的规范哈希，再翻译响应文案。"""
    if language != SOURCE_LANGUAGE:
        for field in form.fields:
            field.label = localize(field.label, language)
        form.issues = [_localized_issue(issue, language) for issue in form.issues]
        for presentation in form.parameter_presentation.values():
            presentation.choice_labels = {
                choice: localize(label, language)
                for choice, label in presentation.choice_labels.items()
            }
    form.reference_warnings = [
        localize(msg("input.referenceWiringUnavailable", warning), language)
        for warning in form.reference_warnings
    ]
    official = version is not None and worker_type(version.worker_kind).form == "fields"
    if language != SOURCE_LANGUAGE and form.reference_groups:
        by_id = {field.id: field for field in form.fields}
        for group in form.reference_groups:
            label, separator, port = group.label.partition(" · ")
            group.label = localize(label, language) + separator + port
            if not official:
                for index, field_id in enumerate(group.field_ids, 1):
                    by_id[field_id].label = f"{group.label} {index}"
    if version is None or not version.translations:
        return form
    texts = version.translations.get(language) or version.translations.get(SOURCE_LANGUAGE, {})
    field_texts = texts.get("fields", {})
    for field in form.fields:
        text = field_texts.get(field.id, {})
        field.label = text.get("label") or field.label
        if labels := text.get("choice_labels"):
            presentation = form.parameter_presentation.setdefault(
                field.id, WorkflowParameterPresentation()
            )
            presentation.choice_labels = labels
    if version.parameter_layout is None:
        layout_texts = texts.get("parameter_layout", {})
        form.parameter_layout = [
            entry.model_copy(update=layout_texts.get(entry.field_id, {}))
            for entry in form.parameter_layout
        ]
    if official:
        labels = Counter(group.label for group in form.reference_groups)
        by_id = {field.id: field.label for field in form.fields}
        for group in form.reference_groups:
            if labels[group.label] > 1:
                first = by_id[group.field_ids[0]]
                group.label = first.removesuffix("1").rstrip(" _-") or first
    return form


def parameter_layout_for(version: WorkflowVersion) -> list[WorkflowParameterDisplay]:
    stored = version.parameter_layout
    if stored is None and worker_type(version.worker_kind).form == "fields":
        stored = version.graph.get("parameter_layout")
    return [WorkflowParameterDisplay.model_validate(entry) for entry in stored or []]


def _slider_for(field: WorkflowInput) -> ParameterSlider | None:
    if field.integer_as_string or field.minimum is None or field.maximum is None:
        return None
    minimum = Decimal(field.minimum)
    maximum = Decimal(field.maximum)
    step = Decimal(field.step or ("1" if field.kind == "integer" else "0"))
    with localcontext(prec=100, rounding=ROUND_FLOOR):
        if not -MAX_SAFE_INTEGER <= minimum < maximum <= MAX_SAFE_INTEGER:
            return None
        if not 0 < step <= maximum - minimum:
            return None
        # 将 Radix 滑块换算成整数步，确保每个位置都满足小数步长。
        places = max(
            0,
            -int(minimum.normalize().as_tuple().exponent),
            -int(step.normalize().as_tuple().exponent),
        )
        if places > 15 or (field.kind == "integer" and places):
            return None
        scale = 10**places
        low = int(minimum * scale)
        high = int((maximum * scale).to_integral_value(rounding=ROUND_FLOOR))
        stride = int(step * scale)
        if minimum != Decimal(low) / scale or step != Decimal(stride) / scale:
            return None
    # 小数值还需经由 JavaScript 数值类型往返并保留精度。
    limit = 10**15 - 1 if places else MAX_SAFE_INTEGER
    if not 0 < stride <= high - low <= limit or max(abs(low), abs(high)) > limit:
        return None
    return ParameterSlider(
        minimum=low, maximum=high - (high - low) % stride, step=stride, scale=scale
    )


def _controls_for(field: WorkflowInput) -> WorkflowParameterControls | None:
    if field.kind == "string":
        return WorkflowParameterControls(options=["text", "textarea"])
    if field.kind == "boolean":
        return WorkflowParameterControls(options=["checkbox"])
    if field.kind == "choice" and 2 <= len(field.choices) <= 8:
        return WorkflowParameterControls(options=["radio"])
    if field.kind in {"integer", "number"} and (slider := _slider_for(field)):
        return WorkflowParameterControls(options=["slider"], slider=slider)
    return None


def parameter_controls_for(fields: list[WorkflowInput]) -> dict[str, WorkflowParameterControls]:
    return {field.id: controls for field in fields if (controls := _controls_for(field))}


def validated_parameter_layout(
    fields: list[WorkflowInput],
    layout: list[WorkflowParameterDisplay],
    previous_layout: Sequence[WorkflowParameterDisplay] = (),
    *,
    prompt_group_ids: set[str] | None = None,
) -> list[WorkflowParameterDisplay]:
    """校验布局里的字段、控件和默认值，保留已存但当前目录未识别的字段。"""
    by_id = {field.id: field for field in fields}
    fixed_media_ids = {field.id for field in fields if field.kind in MEDIA_INPUT_KINDS}
    previous = {entry.field_id: entry for entry in previous_layout}
    seen = set()
    for entry in layout:
        field = by_id.get(entry.field_id)
        if field is None or entry.field_id in seen:
            raise HTTPException(422, msg("input.parametersChangedOrWereDuplicatedRefresh"))
        if entry.section == "hidden" and field.kind in MEDIA_INPUT_KINDS:
            raise HTTPException(
                422, msg("input.requiresAnUploadMoveItTo", message_from_text(field.label))
            )
        stored = previous.get(entry.field_id)
        # 换工作机时允许保留原有样式，新增或修改的样式必须与当前字段兼容。
        if entry.control is not None and (stored is None or entry.control != stored.control):
            controls = _controls_for(field)
            if controls is None or entry.control not in controls.options:
                raise HTTPException(
                    422,
                    msg("input.doesNotSupportTheSelectedControl", message_from_text(field.label)),
                )
        patterns = entry.prompt_reference_patterns
        previous_patterns = stored.prompt_reference_patterns if stored else None
        if (
            patterns is not None
            and patterns != previous_patterns
            and (
                prompt_group_ids is None
                or field.kind != "string"
                or any(
                    (previous_patterns or {}).get(source_id) != pattern
                    and source_id
                    not in (
                        prompt_group_ids
                        if prompt_reference_placeholder(pattern)
                        else fixed_media_ids
                    )
                    for source_id, pattern in patterns.items()
                )
            )
        ):
            raise HTTPException(422, msg("input.invalidPromptReferenceGroup"))
        rule = entry.show_when
        if rule is not None and (stored is None or rule != stored.show_when):
            source = by_id.get(rule.field_id)
            if (
                field.kind in MEDIA_INPUT_KINDS
                or source is None
                or source.id == field.id
                or source.kind not in {"choice", "boolean", "integer", "number"}
            ):
                raise HTTPException(422, msg("input.invalidParameterCondition"))
            rule.value = _encode_scalar(source, _scalar_value(source, rule.value))
        value = entry.default_value
        if value is not None and (
            stored is None
            or type(value) is not type(stored.default_value)
            or value != stored.default_value
        ):
            entry.default_value = _encode_scalar(field, _scalar_value(field, value))
        seen.add(entry.field_id)
    saved = layout + [entry for field_id, entry in previous.items() if field_id not in by_id]
    dependencies = {entry.field_id: entry.show_when.field_id for entry in saved if entry.show_when}
    checked: set[str] = set()
    for field_id in dependencies:
        target = field_id
        path: set[str] = set()
        while target in dependencies and target not in checked:
            if target in path:
                raise HTTPException(422, msg("input.circularParameterCondition"))
            path.add(target)
            target = dependencies[target]
        checked.update(path)
    return saved


def update_parameter_layout(
    version: WorkflowVersion, machine: Machine | None, layout: list[WorkflowParameterDisplay]
) -> list[WorkflowParameterDisplay]:
    definition = worker_type(version.worker_kind)
    if machine is not None:
        form = form_for(version, machine)
    elif definition.connection == "platform":
        form = official_form_for(version)
    else:
        raise HTTPException(422, msg("task.selectAnAvailableWorkMachine"))
    repeated = (
        {field_id for group in form.reference_groups for field_id in group.field_ids}
        if definition.form == "nodes"
        else set()
    )
    fields = [field for field in form.fields if field.id not in repeated]
    saved = validated_parameter_layout(
        fields,
        layout,
        parameter_layout_for(version),
        prompt_group_ids={group.field_ids[0] for group in form.reference_groups}
        if definition.form == "nodes" and version.format == "api"
        else None,
    )
    records = [entry.model_dump(exclude_none=True) for entry in saved]
    version.parameter_layout = records if definition.form == "fields" else records or None
    return saved


def _snap_float_noise(number: Decimal, origin: Decimal, step: Decimal, value: float) -> Decimal:
    """仅消除浮点运算尾差，保留刻度之间的合法值。"""
    try:
        remainder = (number - origin) % step
        if abs(remainder) > step / 2:
            remainder -= step.copy_sign(remainder)
        tolerance = min(4 * Decimal(str(math.ulp(value))), step / 1_000_000)
        return number - remainder if abs(remainder) <= tolerance else number
    except DecimalException:
        return number


def _check_number(
    field: WorkflowInput, number: Decimal, *, float_value: float | None = None
) -> Decimal:
    if not number.is_finite() or (field.kind == "integer" and number != number.to_integral_value()):
        raise ValueError()
    minimum = Decimal(field.minimum) if field.minimum is not None else None
    # 种子取范围内的任意整数，批量执行逐次加一，不受步长约束。
    if field.step is not None and (step := Decimal(field.step)) > 0:
        origin = minimum if minimum is not None else Decimal(0)
        if float_value is not None:
            number = _snap_float_noise(number, origin, step, float_value)
        elif (
            field.kind == "integer"
            and not _is_seed(field.kind, field.input_name)
            and (number - origin) % step
        ):
            raise ValueError()
    if minimum is not None and number < minimum:
        raise ValueError()
    if field.maximum is not None and number > Decimal(field.maximum):
        raise ValueError()
    return number


def _encode_integer(field: WorkflowInput, value: int) -> int | str:
    as_text = field.integer_as_string or (
        _is_seed(field.kind, field.input_name) and abs(value) > MAX_SAFE_INTEGER
    )
    return str(value) if as_text else value


def _numeric_value(field: WorkflowInput, value: InputValue) -> int | float:
    seed = _is_seed(field.kind, field.input_name)
    try:
        if field.kind == "integer":
            if field.integer_as_string or (seed and isinstance(value, str)):
                if not isinstance(value, str) or str(int(value)) != value:
                    raise ValueError()
            elif type(value) is not int:
                raise ValueError()
        elif type(value) not in {int, float}:
            raise ValueError()
        number = _check_number(
            field, Decimal(str(value)), float_value=value if type(value) is float else None
        )
        compiled = int(number) if field.kind == "integer" else float(number)
        if isinstance(compiled, float) and not math.isfinite(compiled):
            raise ValueError()
        return compiled
    except (DecimalException, ValueError, TypeError):
        reason = "input.invalidStep" if seed else "input.outOfRange"
        raise HTTPException(422, msg(reason, message_from_text(field.label))) from None


def _same_scalar_value(left: InputValue, right: ScalarInput) -> bool:
    return (
        type(left) is type(right) or (type(left) in {int, float} and type(right) in {int, float})
    ) and left == right


def _scalar_value(field: WorkflowInput, value: InputValue) -> ScalarInput:
    if field.kind in {"integer", "number"}:
        return _numeric_value(field, value)
    if field.kind == "boolean":
        if type(value) is not bool:
            raise HTTPException(422, msg("input.mustBeOnOrOff", message_from_text(field.label)))
        return value
    if field.kind == "choice":
        for choice in field.choices:
            if _same_scalar_value(value, choice):
                return choice
        if field.runtime_choice and isinstance(value, str) and len(value) <= MAX_TEXT_INPUT_LENGTH:
            return value
        raise HTTPException(
            422,
            msg(
                "input.invalidChoiceForThisWorkMachine",
                message_from_text(field.label),
                str(value)[:120],
            ),
        )
    if field.kind in MEDIA_INPUT_KINDS:
        raise HTTPException(
            422, msg("input.provideAnAssetForWhenRunning", message_from_text(field.label))
        )
    if not isinstance(value, str):
        raise HTTPException(422, msg("input.onNodeMustBeText", field.node_id, field.input_name))
    limit = field.max_length or MAX_TEXT_INPUT_LENGTH
    if len(value) > limit:
        raise HTTPException(
            422,
            msg(
                "input.onNodeHasCharactersTheMaximum",
                field.node_id,
                field.input_name,
                len(value),
                limit,
            ),
        )
    return value


def _encode_scalar(field: WorkflowInput, value: ScalarInput) -> ScalarInput:
    if field.kind == "integer" and type(value) is int:
        return _encode_integer(field, value)
    return value


def official_input(
    definition: OfficialInput, declared_content_types: list[str] | None = None
) -> WorkflowInput:
    field = WorkflowInput(
        **definition.model_dump(exclude={"name", "choice_labels", "label"}),
        label=definition.label or definition.name,
        id=definition.name,
        node_id="inputs",
        input_name=definition.name,
        node_title="",
        positive_prompt=(
            definition.kind == "string" and definition.name in OFFICIAL_POSITIVE_PROMPT_NAMES
        ),
    )
    other_kinds = field.additional_asset_kinds or []
    if field.max_length is not None and field.kind != "string":
        raise HTTPException(422, msg("workflow.invalidData"))
    if definition.choice_labels and (
        field.kind != "choice"
        or definition.choice_labels.keys()
        - {value for value in field.choices if isinstance(value, str)}
    ):
        raise HTTPException(422, msg("workflow.invalidData"))
    if other_kinds and (
        field.kind not in MEDIA_INPUT_KINDS
        or field.kind in other_kinds
        or len(set(other_kinds)) != len(other_kinds)
    ):
        raise HTTPException(422, msg("workflow.invalidData"))
    if field.kind in MEDIA_INPUT_KINDS:
        if field.default is not None:
            raise HTTPException(422, msg("workflow.invalidData"))
        field.accepted_content_types = asset_content_types(
            [field.kind, *other_kinds], declared_content_types
        )
    elif field.default is not None or not field.optional:
        field.default = _encode_scalar(field, _scalar_value(field, field.default))
    return field


def official_form_for(
    version: WorkflowVersion, *, include_original_defaults: bool = False
) -> WorkflowFormData:
    if worker_type(version.worker_kind).form != "fields":
        raise HTTPException(404, msg("workflow.notFound"))
    definitions = [OfficialInput.model_validate(raw) for raw in version.graph["fields"]]
    execution = version.graph["execution"]
    content_types = atlas_asset_content_types(execution)
    fields = [
        official_input(definition, content_types.get(definition.name)) for definition in definitions
    ]
    groups, minimums, maximums = atlas_reference_groups(execution, fields)
    prompt_rules = atlas_prompt_references(execution, fields)
    prompt_ids = {rule.prompt_field_id for rule in prompt_rules}
    for field in fields:
        if field.id in prompt_ids:
            field.positive_prompt = True
    layout = parameter_layout_for(version)
    original_defaults = _apply_author_defaults(
        fields, layout, keep_original=include_original_defaults
    )
    return WorkflowFormData(
        version_id=version.id,
        schema_hash=_schema_hash(version, execution, fields, [], layout=layout),
        asset_minimums=[*atlas_asset_minimums(execution), *minimums],
        asset_maximums=maximums,
        reference_groups=groups,
        prompt_references=prompt_rules,
        fields=fields,
        parameter_layout=layout,
        parameter_presentation={
            definition.name: WorkflowParameterPresentation(choice_labels=definition.choice_labels)
            for definition in definitions
            if definition.choice_labels
        },
        original_defaults=original_defaults,
    )


def _float_default(field: WorkflowInput, value: float) -> float:
    try:
        return _numeric_value(field, value)
    except HTTPException:
        return value


def seed_fields(input_schema: dict) -> list[WorkflowInput]:
    return [
        WorkflowInput.model_validate(raw)
        for raw in input_schema["fields"]
        if _is_seed(raw["kind"], raw["input_name"])
    ]


def recorded_input(field: dict, language: str) -> RecordedInput:
    """读取提交时冻结的字段标识和展示信息。"""
    return RecordedInput(
        id=field["id"],
        label=localize(field["label"], language),
        node_id=field["node_id"],
        node_title=field["node_title"],
        input_name=field["input_name"],
        prompt=bool(
            field.get("positive_prompt")
            or field.get("multiline")
            or field["input_name"] in {"negative_prompt", "system_prompt"}
        ),
    )


def _wire_integer(value: Decimal) -> int:
    limit = sys.get_int_max_str_digits()
    if limit and value and value.adjusted() >= limit:
        raise ValueError()
    return int(value)


def plan_execution_seeds(
    fields: list[WorkflowInput], values: dict, count: int
) -> list[dict[str, int | str]]:
    """从 `values` 的已选种子起，为 `count` 次执行依次加一。

    输出列表与执行序号对齐。超过字段上限后回到下限，大整数按字段定义编码。
    缺少种子或起始值超出字段范围时返回 HTTP 422。
    """
    planned: list[dict[str, int | str]] = [{} for _ in range(count)]
    for field in fields:
        try:
            stored = values[field.id]
            if type(stored) not in {int, str}:
                raise ValueError()
            start = int(stored)
            _check_number(field, Decimal(start))
            lower = (
                _wire_integer(Decimal(field.minimum).to_integral_value(rounding=ROUND_CEILING))
                if field.minimum is not None
                else min(0, start)
            )
            span = (
                _wire_integer(Decimal(field.maximum).to_integral_value(rounding=ROUND_FLOOR))
                - lower
                + 1
                if field.maximum is not None
                else None
            )
            for index, seeds in enumerate(planned):
                seed = start + index
                if span:
                    seed = lower + (seed - lower) % span
                seeds[field.id] = _encode_integer(field, seed)
        except (DecimalException, KeyError, ValueError, TypeError):
            raise HTTPException(
                422, msg("input.mustBeWithinTheWorkMachine", message_from_text(field.label))
            ) from None
    return planned


@dataclass(frozen=True)
class PreparedInputs:
    form: WorkflowFormData
    execution_graph: dict
    machine: Machine | None
    uses_nodes: bool
    references: Sequence[ReferenceGroup] = ()


def prepare_inputs(
    version: WorkflowVersion,
    machine: Machine | None,
    schema_hash: str,
    *,
    language: str = SOURCE_LANGUAGE,
) -> PreparedInputs:
    """根据当前版本和工作机构建执行表单，校验提交时的表单哈希和依赖。"""
    nodes = worker_type(version.worker_kind).form == "nodes"
    if machine:
        matched(
            machine,
            version.worker_kind,
            version.connection_scope,
            machine.owner_id,
            team_id=machine.team_id,
        )
    references = []
    if nodes and machine:
        form, execution_graph, references = _form_and_graph(version, machine)
    else:
        form, execution_graph = official_form_for(version), version.graph["execution"]
    if form.schema_hash != schema_hash:
        message = (
            msg("workflow.theWorkflowChangedRefreshAndTry")
            if machine is None
            else msg("input.theWorkMachineSInputConfiguration")
        )
        raise HTTPException(409, message)
    if form.issues:
        separator = "；" if language == SOURCE_LANGUAGE else "\n"
        raise HTTPException(
            409, separator.join(_localized_issue(issue, language) for issue in form.issues)[:1000]
        )
    if not nodes:
        localize_form(form, language, version=version)
    return PreparedInputs(
        form=normalize_float_defaults(form),
        execution_graph=execution_graph,
        machine=machine,
        uses_nodes=nodes,
        references=references,
    )


def inactive_parameter_ids(form: WorkflowFormData, values: Mapping[str, InputValue]) -> set[str]:
    """解析本次运行的条件链，供画布解析连线和提交校验共用。"""
    by_id = {field.id: field for field in form.fields}
    conditions = _parameter_conditions(form.parameter_layout, set(by_id))
    active: dict[str, bool] = {}
    for field_id in conditions:
        target = field_id
        chain: list[str] = []
        while target in conditions and target not in active:
            chain.append(target)
            target = conditions[target].field_id

        enabled = active.get(target, True)
        for target in reversed(chain):
            if enabled:
                rule = conditions[target]
                source = by_id[rule.field_id]
                value = values.get(source.id, source.default)
                if source.optional and (
                    value is None or (source.kind in {"integer", "number"} and value == "")
                ):
                    # 留空的可选参数与任何条件值都不相等。
                    enabled = rule.negate
                else:
                    try:
                        _scalar_value(source, value)
                    except HTTPException:
                        # 条件字段本身仍走提交校验，并给出对应的输入错误。
                        pass
                    else:
                        # 按表单里的值比较。执行阶段再归整数值类型和浮点尾差。
                        enabled = _same_scalar_value(value, rule.value) != rule.negate
            active[target] = enabled
    return {field_id for field_id, enabled in active.items() if not enabled}


def compile_prepared_inputs(
    db: Session,
    prepared: PreparedInputs,
    values: dict,
    *,
    storage: MediaStorage | None = None,
    owner_id: str | None = None,
    team_id: str | None = None,
    work_assets: dict[str, WorkAsset] | None = None,
    prompt_references: PromptReferences | None = None,
) -> tuple[dict, dict, dict, list[TaskAsset]]:
    """用同一份已校验的表单校验输入并冻结执行图、输入快照和素材绑定。"""
    form, machine, nodes = prepared.form, prepared.machine, prepared.uses_nodes
    if machine:
        owner_id = machine.owner_id
        team_id = machine.team_id
    by_id = {f.id: f for f in form.fields}
    if set(values) - by_id.keys():
        raise HTTPException(422, msg("input.thisParameterDoesNotBelongTo"))
    inactive = inactive_parameter_ids(form, values)
    values = {field_id: value for field_id, value in values.items() if field_id not in inactive}
    effective = {id_: values.get(id_, field.default) for id_, field in by_id.items()}
    for maximum in form.asset_maximums:
        count = sum(isinstance(effective.get(id_), AssetReference) for id_ in maximum.field_ids)
        count += sum(source_line_count(effective.get(id_)) for id_ in maximum.source_field_ids)
        if count > maximum.maximum:
            raise HTTPException(422, msg("input.referenceMaximum", maximum.maximum))
    for id_ in missing_asset_fields(form.asset_minimums, effective):
        if field := by_id.get(id_):
            raise HTTPException(422, msg("input.upload", message_from_text(field.label)))
    graph = deepcopy(prepared.execution_graph)
    reference_counts = []
    reference_ids = set()
    unused_nodes = set()
    for group in prepared.references:
        ids = group.definition.field_ids
        selected = [field_id for field_id in ids if values.get(field_id) is not None]
        count = len(selected)
        if count < group.definition.minimum or selected != ids[:count]:
            raise HTTPException(
                422, msg("input.referenceOrder", message_from_text(group.definition.label))
            )
        reference_counts.append((group, count))
        reference_ids.update(ids)
        unused_nodes.update(group.unused_nodes(count))
    native_masks = (
        {mask: source for source, mask in native_mask_nodes(graph).items()} if nodes else {}
    )
    media_sizes: dict[str, tuple[int | None, int | None]] = {}
    normalized = {}
    assets = []
    reference_assets = []
    bindings = prompt_references or {}
    soundtrack_fields = prompt_soundtrack_fields(form, bindings)
    soundtracks = {}
    fields = form.fields
    # 先校验和读取已选视频的元数据，再编译引用它们的提示词。
    if soundtrack_fields:
        fields = sorted(fields, key=lambda field: field.kind == "string" and field.id in bindings)
    for field in fields:
        if field.node_id in unused_nodes:
            continue
        value = values.get(field.id, field.default)
        if field.optional and (
            value is None
            or (machine is None and field.kind in {"number", "integer"} and value == "")
        ):
            continue
        if field.kind in MEDIA_INPUT_KINDS:
            if not isinstance(value, AssetReference):
                raise HTTPException(422, msg("input.upload", message_from_text(field.label)))
            if owner_id is None:
                raise HTTPException(404, msg("asset.notFound"))
            asset = (work_assets or {}).get(field.id) or owned_record(
                db, Asset, value.asset_id, owner_id, msg("asset.notFound"), team_id=team_id
            )
            if asset.content_type not in field.accepted_content_types:
                raise HTTPException(
                    422, msg("input.theFileTypeForDoesNot", message_from_text(field.label))
                )
            assets.append(
                TaskAsset(node_id=field.node_id, input_name=field.input_name, asset_id=asset.id)
            )
            normalized[field.id] = {"assetId": asset.id}
            if field.id in soundtrack_fields:
                soundtracks[field.id] = asset.media.has_audio
            if nodes:
                media_sizes[field.node_id] = input_dimensions(asset.media, storage)
                if field.id in reference_ids:
                    reference_assets.append(assets[-1])
                    continue
                if field.node_id in native_masks:
                    source = native_masks[field.node_id]
                    if media_sizes.get(source) != media_sizes[field.node_id]:
                        raise HTTPException(422, msg("mask.dimensionsMustMatch"))
                    # 保留原文件字节，包括透明像素下的 RGB 值。
                    for node in graph.values():
                        for key, link in node["inputs"].items():
                            if link == [source, 1]:
                                node["inputs"][key] = [field.node_id, 0]
                    graph[field.node_id] = {"class_type": MASK_NODE, "inputs": {"channel": "red"}}
                graph[field.node_id]["inputs"][field.input_name] = (
                    ASSET_PLACEHOLDER_PREFIX + asset.id
                )
            continue
        if isinstance(value, str) and field.id in bindings:
            value = resolve_prompt_references(
                form, field.id, value, bindings[field.id], effective, soundtracks
            )
        compiled = _scalar_value(field, value)
        if nodes:
            node = graph[field.node_id]
            node["inputs"][field.input_name] = compiled
            if (
                node["class_type"] == "CustomCombo"
                and field.input_name == "choice"
                and field.choices
                and not field.runtime_choice
            ):
                node["inputs"]["index"] = field.choices.index(compiled)
        normalized[field.id] = _encode_scalar(field, compiled)
    if media_sizes:
        for node in graph.values():
            if pair := qwen_mask_pair(graph, node):
                source, mask = pair
                if mask in media_sizes and media_sizes.get(source) != media_sizes[mask]:
                    raise HTTPException(422, msg("mask.dimensionsMustMatch"))
    for group, count in reference_counts:
        group.apply(graph, count)
    for reference in reference_assets:
        graph[reference.node_id]["inputs"][reference.input_name] = (
            ASSET_PLACEHOLDER_PREFIX + reference.asset_id
        )
    if (
        reference_counts
        and len(json.dumps(graph, ensure_ascii=False, separators=(",", ":")).encode())
        > MAX_WORKFLOW_JSON_BYTES
    ):
        raise HTTPException(413, msg("workflow.tooLarge"))
    snapshot = form.model_dump(
        exclude={
            "asset_minimums",
            "asset_maximums",
            "parameter_layout",
            "parameter_controls",
            "parameter_presentation",
            "original_defaults",
            "shared_assets",
            "cost_estimate",
            "reference_groups",
            "reference_warnings",
            "prompt_references",
        }
    )
    if unused_nodes:
        snapshot["fields"] = [
            field for field in snapshot["fields"] if field["node_id"] not in unused_nodes
        ]
    return graph, normalized, snapshot, assets


def compile_inputs(
    db: Session,
    version: WorkflowVersion,
    machine: Machine | None,
    values: dict,
    schema_hash: str,
    *,
    owner_id: str | None = None,
    team_id: str | None = None,
    language: str = SOURCE_LANGUAGE,
    work_assets: dict[str, WorkAsset] | None = None,
    prompt_references: PromptReferences | None = None,
) -> tuple[dict, dict, dict, list[TaskAsset]]:
    prepared = prepare_inputs(version, machine, schema_hash, language=language)
    return compile_prepared_inputs(
        db,
        prepared,
        values,
        owner_id=owner_id,
        team_id=team_id,
        work_assets=work_assets,
        prompt_references=prompt_references,
    )


def replay_defaults[T: WorkflowFormData](form: T, values: dict) -> T:
    for field in form.fields:
        if field.id in values:
            value = values[field.id]
            if field.kind in MEDIA_INPUT_KINDS:
                # 同一个节点在不同工作机上可分别提供文件名选项和素材上传。
                if not isinstance(value, dict):
                    continue
                value = AssetReference.model_validate(value)
            elif isinstance(value, dict):
                # 目标工作机需要标量时，素材引用无法用作该字段的默认值。
                continue
            elif field.kind == "integer" and type(value) in {int, str}:
                try:
                    integer = int(value)
                except ValueError:
                    raise HTTPException(409, msg("input.theSavedInputDoesNotMatch")) from None
                value = _encode_integer(field, integer)
            field.default = value
    return form


def normalize_float_defaults[T: WorkflowFormData](form: T) -> T:
    """消除表单默认值的浮点尾差，保留需要用户修正的值。"""
    for field in form.fields:
        if field.kind == "number" and type(field.default) is float:
            field.default = _float_default(field, field.default)
    return form
