"""工作流表单与任务提交共用的本地素材格式。"""

from collections.abc import Sequence

from comfyshop_api.schemas import (
    WorkflowAssetMaximum,
    WorkflowAssetMinimum,
    WorkflowInput,
    WorkflowReferenceGroup,
)
from comfyshop_api.services.media_records import media_kind
from comfyshop_api.services.reference_inputs import REFERENCE_LABELS
from comfyshop_media.model_exports import GLB_CONTENT_TYPE
from comfyshop_media.uploads import ASSET_UPLOAD_CONTENT_TYPES

_DEFAULT_CONTENT_TYPES = {
    "image": ("image/png", "image/jpeg", "image/webp", "image/gif"),
    "video": ("video/mp4", "video/webm"),
    "audio": ("audio/flac", "audio/wav", "audio/mpeg"),
    "3d": (GLB_CONTENT_TYPE,),
}

# 选择器可以识别这些别名，平台入库时使用右侧的规范 MIME。
_CONTENT_TYPE_ALIASES = {
    "audio/mp3": "audio/mpeg",
    "audio/wave": "audio/wav",
    "audio/x-wav": "audio/wav",
    "video/quicktime": "video/mp4",
    "video/x-m4v": "video/mp4",
}


def asset_content_types(kinds: Sequence[str], declared: list[str] | None = None) -> list[str]:
    if declared is None:
        return [mime for kind in kinds for mime in _DEFAULT_CONTENT_TYPES[kind]]
    return [
        mime
        for mime in dict.fromkeys(declared)
        if media_kind(mime) in kinds
        and (mime in ASSET_UPLOAD_CONTENT_TYPES or _CONTENT_TYPE_ALIASES.get(mime) in declared)
    ]


def _atlas_config(execution: dict[str, object]) -> dict:
    config = execution.get("config")
    return config if execution.get("adapter") == "atlas-cloud" and isinstance(config, dict) else {}


def atlas_asset_content_types(execution: dict[str, object]) -> dict[str, list[str]]:
    """从现有素材槽位的字段名和 content_types 解析上传名单。"""
    config = _atlas_config(execution)
    pending: list[object] = [config.get("image_subjects")]
    for section in ("media", "reference_arrays"):
        if isinstance(bindings := config.get(section), dict):
            pending.extend(bindings.values())

    by_field: dict[str, list[str]] = {}
    while pending:
        binding = pending.pop()
        if isinstance(binding, list):
            pending.extend(binding)
        if not isinstance(binding, dict):
            continue
        pending.extend(
            binding[key] for key in ("groups", "slots", "asset", "images") if key in binding
        )
        fields = binding.get("fields")
        declared = binding.get("content_types")
        if not isinstance(fields, list) or not isinstance(declared, list) or not declared:
            continue
        formats = [mime for mime in declared if isinstance(mime, str)]
        for field in fields:
            if isinstance(field, str):
                by_field[field] = formats
    return by_field


def atlas_asset_minimums(execution: dict[str, object]) -> list[WorkflowAssetMinimum]:
    """返回工作机媒体绑定中始终适用的最小要求。"""
    config = _atlas_config(execution)
    bindings = config.get("media")
    enabled_by = config.get("enabled_by", {})
    if not isinstance(bindings, dict) or not isinstance(enabled_by, dict):
        return []
    result = []
    for name, binding in bindings.items():
        if name in enabled_by or not isinstance(binding, dict):
            continue
        fields = binding.get("fields", [])
        minimum = binding.get("min_items", 0)
        if (
            not isinstance(fields, list)
            or type(minimum) is not int
            or not 0 < minimum <= len(fields)
        ):
            continue
        if not all(isinstance(field, str) for field in fields):
            continue
        source = binding.get("external_sources_field")
        ordered = binding.get("ordered_source_fields", [])
        if not isinstance(ordered, list) or (
            ordered
            and (len(ordered) != len(fields) or not all(isinstance(id_, str) for id_ in ordered))
        ):
            continue
        result.append(
            WorkflowAssetMinimum(
                field_ids=fields,
                minimum=minimum,
                source_field_id=source if isinstance(source, str) else None,
                ordered_source_field_ids=ordered,
            )
        )
    return result


def atlas_reference_groups(
    execution: dict[str, object], fields: Sequence[WorkflowInput]
) -> tuple[list[WorkflowReferenceGroup], list[WorkflowAssetMinimum], list[WorkflowAssetMaximum]]:
    """按清单声明的上传槽位顺序生成共享参考素材控件配置。"""
    config = _atlas_config(execution)
    bindings = config.get("media")
    enabled_by = config.get("enabled_by", {})
    if not isinstance(bindings, dict) or not isinstance(enabled_by, dict):
        return [], [], []
    by_id = {field.id: field for field in fields}

    def group(binding: object, conditional: bool) -> WorkflowReferenceGroup | None:
        if not isinstance(binding, dict):
            return None
        kind, ids = binding.get("kind"), binding.get("fields")
        if (
            not isinstance(kind, str)
            or kind not in REFERENCE_LABELS
            or not isinstance(ids, list)
            or not ids
            or not all(
                isinstance(id_, str) and id_ in by_id and by_id[id_].kind == kind for id_ in ids
            )
            or len(set(ids)) != len(ids)
        ):
            return None
        minimum = binding.get("min_items", 0)
        if type(minimum) is not int or not 0 <= minimum <= len(ids):
            return None
        return WorkflowReferenceGroup(
            label=REFERENCE_LABELS[kind],
            field_ids=ids,
            minimum=0 if conditional or binding.get("external_sources_field") else minimum,
        )

    groups: list[WorkflowReferenceGroup] = []
    minimums: list[WorkflowAssetMinimum] = []
    maximums: list[WorkflowAssetMaximum] = []
    for name, binding in bindings.items():
        if not isinstance(binding, dict):
            continue
        conditional = name in enabled_by
        if isinstance(obj_groups := binding.get("groups"), list):
            valid = [
                (raw, item) for raw in obj_groups if (item := group(raw, conditional)) is not None
            ]
            if not valid or len(valid) != len(obj_groups):
                continue
            groups.extend(item for _, item in valid)
            if conditional:
                continue
            minimum_kinds = binding.get("requires_any_kind")
            if not isinstance(minimum_kinds, list):
                minimum_kinds = []
            required = [(raw, item) for raw, item in valid if raw["kind"] in minimum_kinds]
            if required:
                minimums.append(
                    WorkflowAssetMinimum(
                        field_ids=[id_ for _, item in required for id_ in item.field_ids],
                        minimum=1,
                        source_field_ids=[
                            source
                            for raw, _ in required
                            if isinstance(source := raw.get("external_sources_field"), str)
                        ],
                    )
                )
            if type(limit := binding.get("max_items")) is int and limit > 0:
                maximums.append(
                    WorkflowAssetMaximum(
                        field_ids=[id_ for _, item in valid for id_ in item.field_ids],
                        maximum=limit,
                        source_field_ids=[
                            source
                            for raw, _ in valid
                            if isinstance(source := raw.get("external_sources_field"), str)
                        ],
                    )
                )
        elif binding.get("array") is True and not binding.get("ordered_source_fields"):
            if (item := group(binding, conditional)) is not None and len(item.field_ids) > 1:
                groups.append(item)
    return groups, minimums, maximums
