"""工作流表单与任务提交共用的本地素材格式。"""

from collections.abc import Mapping, Sequence

from fastapi import HTTPException

from comfyshop_api.core.i18n import msg
from comfyshop_api.schemas import (
    AssetReference,
    InputValue,
    OfficialPromptReference,
    WorkflowAssetMaximum,
    WorkflowAssetMinimum,
    WorkflowInput,
    WorkflowPromptReference,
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


def atlas_prompt_references(
    execution: dict[str, object], fields: Sequence[WorkflowInput]
) -> list[WorkflowPromptReference]:
    """依照工作机已有的素材数组定义生成正文引用规则。"""
    rules = execution.get("prompt_references")
    if not isinstance(rules, dict) or not rules:
        return []
    config = _atlas_config(execution)
    media = config.get("media", {})
    arrays = config.get("reference_arrays", {})
    parameters = config.get("parameters", {})
    enabled_by = config.get("enabled_by", {})
    if not all(isinstance(value, dict) for value in (media, arrays, parameters, enabled_by)):
        raise HTTPException(422, msg("workflow.invalidData"))
    by_id = {field.id: field for field in fields}
    result = []
    assigned: set[tuple[str, str]] = set()

    def upload_ids(binding: dict) -> list[str]:
        ids = binding.get("fields", [])
        kind = binding.get("kind")
        if (
            not isinstance(ids, list)
            or not ids
            or not isinstance(kind, str)
            or kind not in REFERENCE_LABELS
            or any(
                not isinstance(id_, str) or id_ not in by_id or by_id[id_].kind != kind
                for id_ in ids
            )
            or len(set(ids)) != len(ids)
        ):
            raise HTTPException(422, msg("workflow.invalidData"))
        return ids

    def media_binding(name: str) -> dict:
        binding = media.get(name)
        if (
            not isinstance(binding, dict)
            or name in enabled_by
            or binding.get("ordered_source_fields")
        ):
            raise HTTPException(422, msg("workflow.invalidData"))
        ids = upload_ids(binding)
        if binding.get("array") is not True and len(ids) != 1:
            raise HTTPException(422, msg("workflow.invalidData"))
        source = binding.get("external_sources_field")
        if source is not None and (
            not isinstance(source, str) or source not in by_id or by_id[source].kind != "string"
        ):
            raise HTTPException(422, msg("workflow.invalidData"))
        return binding

    for parameter, raw in rules.items():
        rule = OfficialPromptReference.model_validate(raw)
        prompt_id = rule.prompt_field_id
        if (
            prompt_id not in by_id
            or by_id[prompt_id].kind != "string"
            or prompt_id not in parameters.values()
        ):
            raise HTTPException(422, msg("workflow.invalidData"))
        preceding: list[str] = []
        lines: list[str] = []
        groups = []
        if rule.slot_kind is None:
            binding = media_binding(parameter)
            order = [*rule.preceding_parameters, parameter]
            if len(set(order)) != len(order):
                raise HTTPException(422, msg("workflow.invalidData"))
            for name in rule.preceding_parameters:
                prior = media_binding(name)
                if prior["kind"] != binding["kind"]:
                    raise HTTPException(422, msg("workflow.invalidData"))
                preceding.extend(prior["fields"])
                if source := prior.get("external_sources_field"):
                    lines.append(source)
            groups.append((binding["fields"], preceding))
        else:
            array = arrays.get(parameter)
            if (
                not isinstance(array, dict)
                or not isinstance(array.get("slots"), list)
                or rule.preceding_parameters
                or parameter in enabled_by
            ):
                raise HTTPException(422, msg("workflow.invalidData"))
            for slot in array["slots"]:
                if not isinstance(slot, dict) or not isinstance(asset := slot.get("asset"), dict):
                    raise HTTPException(422, msg("workflow.invalidData"))
                if asset.get("kind") != rule.slot_kind:
                    continue
                ids = upload_ids(asset)
                alternatives = slot.get("values", {})
                if (
                    len(ids) != 1
                    or not isinstance(alternatives, dict)
                    or any(
                        id_ not in by_id or by_id[id_].kind not in {"string", "choice"}
                        for id_ in alternatives
                    )
                ):
                    raise HTTPException(422, msg("workflow.invalidData"))
                groups.append((ids, preceding.copy()))
                preceding.extend([*ids, *alternatives])
        if not groups:
            raise HTTPException(422, msg("workflow.invalidData"))
        for ids, before in groups:
            if (
                len(set(before)) != len(before)
                or len(set(lines)) != len(lines)
                or set(ids) & set(before)
                or any((prompt_id, id_) in assigned for id_ in ids)
            ):
                raise HTTPException(422, msg("workflow.invalidData"))
            assigned.update((prompt_id, id_) for id_ in ids)
            result.append(
                WorkflowPromptReference(
                    **rule.model_dump(exclude={"preceding_parameters", "slot_kind"}),
                    field_ids=ids,
                    preceding_field_ids=before,
                    preceding_line_field_ids=lines,
                )
            )
    return result


def source_line_count(value: InputValue) -> int:
    return sum(bool(line.strip()) for line in value.splitlines()) if isinstance(value, str) else 0


def missing_asset_fields(
    rules: Sequence[WorkflowAssetMinimum], values: Mapping[str, InputValue]
) -> list[str]:
    missing = []
    for rule in rules:
        empty = [
            id_
            for index, id_ in enumerate(rule.field_ids)
            if not isinstance(values.get(id_), AssetReference)
            and not (
                rule.ordered_source_field_ids
                and source_line_count(values.get(rule.ordered_source_field_ids[index]))
            )
        ]
        external = source_line_count(values.get(rule.source_field_id or "")) + sum(
            source_line_count(values.get(id_)) for id_ in rule.source_field_ids
        )
        needed = rule.minimum - (len(rule.field_ids) - len(empty)) - external
        if needed > 0:
            missing.extend(empty[:needed])
    return missing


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
    bindings = config.get("media", {})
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
    # 只把能够从当前表单计数的素材约束提前到提交时检查。
    counted: dict[str, tuple[list[str], list[str]]] = {}

    def maximum(names: list[str], limit: object) -> None:
        if (
            type(limit) is not int
            or limit <= 0
            or not names
            or any(name not in counted for name in names)
        ):
            return
        rule = WorkflowAssetMaximum(
            field_ids=[id_ for name in names for id_ in counted[name][0]],
            source_field_ids=[id_ for name in names for id_ in counted[name][1]],
            maximum=limit,
        )
        if rule not in maximums:
            maximums.append(rule)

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
            sources = []
            ids = []
            for raw, item in valid:
                ids.extend(item.field_ids)
                if isinstance(source := raw.get("external_sources_field"), str):
                    sources.append(source)
                    maximums.append(
                        WorkflowAssetMaximum(
                            field_ids=item.field_ids,
                            source_field_ids=[source],
                            maximum=len(item.field_ids),
                        )
                    )
            counted[name] = ids, sources
            maximum([name], binding.get("max_items"))
        elif (item := group(binding, conditional)) is not None:
            ids = item.field_ids
            ordered = binding.get("ordered_source_fields", [])
            if binding.get("array") is True and not ordered and len(ids) > 1:
                groups.append(item)
            if conditional:
                continue
            source = binding.get("external_sources_field")
            sources = [source] if isinstance(source, str) else []
            if ordered:
                if (
                    not isinstance(ordered, list)
                    or len(ids) != len(ordered)
                    or not all(isinstance(id_, str) for id_ in ordered)
                ):
                    continue
                for id_, alternate in zip(ids, ordered, strict=True):
                    maximums.append(
                        WorkflowAssetMaximum(
                            field_ids=[id_], source_field_ids=[alternate], maximum=1
                        )
                    )
                sources.extend(ordered)
            counted[name] = ids, sources
            if sources and not ordered and not binding.get("allow_additional_sources"):
                maximum([name], len(ids))
    for name, binding in bindings.items():
        if isinstance(binding, dict) and isinstance(linked := binding.get("count_parameter"), str):
            maximum([name, linked], binding.get("max_combined"))
    maximum(list(counted), config.get("max_media_items"))
    maximum(
        [
            name
            for name in ("image", "middle_images", "last_image", "reference_images")
            if name in counted
        ],
        config.get("kling_max_total_images"),
    )
    subjects = config.get("image_subjects")
    if isinstance(subjects, dict) and isinstance(subjects.get("slots"), list):
        subject_limits = []
        for slot in subjects["slots"]:
            if not isinstance(slot, dict) or not isinstance(images := slot.get("images"), dict):
                continue
            item = group(images, conditional=True)
            source = images.get("external_sources_field")
            if item is None or not isinstance(source, str) or source not in by_id:
                continue
            groups.append(item)
            subject_limits.append(
                WorkflowAssetMaximum(
                    field_ids=item.field_ids, source_field_ids=[source], maximum=len(item.field_ids)
                )
            )
        total = subjects.get("max_images")
        if (
            subject_limits
            and len(subject_limits) == len(subjects["slots"])
            and type(total) is int
            and total > 0
        ):
            all_ids = [id_ for rule in subject_limits for id_ in rule.field_ids]
            all_sources = [id_ for rule in subject_limits for id_ in rule.source_field_ids]
            maximums.extend(subject_limits)
            maximums.append(
                WorkflowAssetMaximum(field_ids=all_ids, source_field_ids=all_sources, maximum=total)
            )
            minimums.append(
                WorkflowAssetMinimum(field_ids=all_ids, source_field_ids=all_sources, minimum=1)
            )
    return groups, minimums, maximums
