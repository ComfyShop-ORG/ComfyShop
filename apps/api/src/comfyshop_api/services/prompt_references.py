"""按原生图的素材槽位生成引用规则，并将正文中的引用转换为模型标签。"""

import re
from collections import Counter
from collections.abc import Mapping, Sequence

from fastapi import HTTPException

from comfyshop_api.core.i18n import msg
from comfyshop_api.schemas import (
    MEDIA_INPUT_KINDS,
    AssetReference,
    InputValue,
    PromptReferences,
    WorkflowFormData,
    WorkflowInput,
    WorkflowParameterDisplay,
    WorkflowPromptReference,
)
from comfyshop_api.services.asset_formats import source_line_count
from comfyshop_api.services.parameter_features import QWEN_EDIT
from comfyshop_api.services.reference_inputs import ReferenceGroup

_MARKER = re.compile(r"@\[([^\[\]\r\n]{1,80})\]")
_NATIVE_PORT_PATTERNS = {
    QWEN_EDIT: {"images.image_1": "<image{n}>"},
    "MiniMaxH3ReferenceToVideo": {
        "ref_images.ref_image_0": "<Picture {n}>",
        "ref_videos.ref_video_0": "<Video {n}>",
        "ref_audios.ref_audio_0": "<Audio {n}>",
    },
}
_H3_VIDEO_AUDIO = "ref_video_audios.ref_video_audio_"


def prompt_reference_placeholder(pattern: str) -> str | None:
    if "{n}" in pattern:
        return "{n}"
    if "{n0}" in pattern:
        return "{n0}"
    return None


def _h3_soundtracks(
    graph: dict, target: str, groups: Mapping[str, ReferenceGroup]
) -> list[str] | None:
    """成对接入的视频原声排在独立音频前，静音视频在运行时跳过。"""
    wired = {key for key in graph[target]["inputs"] if key.startswith(_H3_VIDEO_AUDIO)}
    videos = groups.get("ref_videos.ref_video_0")
    fields = []
    if videos:
        for index, slot in enumerate(videos.slots):
            key = f"{_H3_VIDEO_AUDIO}{index}"
            audio = slot.links.get((target, key))
            picture = slot.links.get((target, f"ref_videos.ref_video_{index}"))
            if not audio or audio[1] != 1 or picture != (audio[0], 0):
                continue
            source = next(
                (original for original, copy in slot.nodes.items() if copy == audio[0]), ""
            )
            if graph.get(source, {}).get("class_type") == "GetVideoComponents":
                fields.append(slot.field.id)
                wired.discard(key)
    # 只有覆盖全部原声连线时，才能自动生成独立音频编号。
    return None if wired else fields


def native_prompt_references(
    graph: dict,
    fields: Sequence[WorkflowInput],
    references: Sequence[ReferenceGroup],
    layout: Sequence[WorkflowParameterDisplay],
) -> list[WorkflowPromptReference]:
    authored = {
        row.field_id: row.prompt_reference_patterns
        for row in layout
        if row.prompt_reference_patterns is not None
    }
    if not references and not authored:
        return []
    prompt_fields: dict[str, list[str]] = {}
    for field in fields:
        if field.positive_prompt:
            prompt_fields.setdefault(field.node_id, []).append(field.id)

    by_socket = {socket: group for group in references for socket in group.slots[0].links}
    defaults: dict[str, dict[str, str]] = {}
    soundtracks: dict[tuple[str, str], list[str]] = {}
    consumers: Counter[str] = Counter()
    for node_id, node in graph.items():
        patterns = _NATIVE_PORT_PATTERNS.get(node["class_type"])
        if not by_socket or not patterns:
            continue
        prompt = node["inputs"].get("prompt")
        source_id = prompt[0] if isinstance(prompt, list) and len(prompt) == 2 else node_id
        candidates = prompt_fields.get(source_id, []) if isinstance(source_id, str) else []
        if len(candidates) != 1:
            continue
        field_id = candidates[0]
        consumers[field_id] += 1
        port_groups = {
            port: by_socket[node_id, port] for port in patterns if (node_id, port) in by_socket
        }
        for port, group in port_groups.items():
            group_id = group.definition.field_ids[0]
            if port == "ref_audios.ref_audio_0":
                offsets = _h3_soundtracks(graph, node_id, port_groups)
                if offsets is None:
                    continue
                soundtracks[field_id, group_id] = offsets
            defaults.setdefault(field_id, {})[group_id] = patterns[port]

    groups = {group.definition.field_ids[0]: group.definition.field_ids for group in references}
    repeated = {id_ for field_ids in groups.values() for id_ in field_ids}
    fixed = {field.id for field in fields if field.kind in MEDIA_INPUT_KINDS} - repeated
    rules = []
    for field in fields:
        if field.kind != "string":
            continue
        detected = defaults.get(field.id, {}) if consumers[field.id] == 1 else {}
        for source_id, pattern in authored.get(field.id, detected).items():
            placeholder = prompt_reference_placeholder(pattern)
            if placeholder and source_id in groups:
                prefix, suffix = pattern.split(placeholder)
                rules.append(
                    WorkflowPromptReference(
                        prompt_field_id=field.id,
                        field_ids=groups[source_id],
                        prefix=prefix,
                        suffix=suffix,
                        start_index=0 if placeholder == "{n0}" else 1,
                        audio_track_field_ids=soundtracks.get((field.id, source_id), []),
                    )
                )
            elif placeholder is None and source_id in fixed:
                rules.append(
                    WorkflowPromptReference(
                        prompt_field_id=field.id, field_ids=[source_id], prefix="", literal=pattern
                    )
                )
    return rules


def prompt_soundtrack_fields(form: WorkflowFormData, references: PromptReferences) -> set[str]:
    return {
        field_id
        for rule in form.prompt_references
        if references.get(rule.prompt_field_id)
        for field_id in rule.audio_track_field_ids
    }


def resolve_prompt_references(
    form: WorkflowFormData,
    field_id: str,
    text: str,
    references: Mapping[str, str | None],
    values: Mapping[str, InputValue],
    video_audio: Mapping[str, bool | None],
) -> str:
    """按实际发送的素材顺序替换用户在编辑器中选择的引用。"""
    if not references:
        return text
    present = {id_ for id_, value in values.items() if isinstance(value, AssetReference)}
    tokens = {}
    for group in form.prompt_references:
        if group.prompt_field_id != field_id:
            continue
        if group.literal is not None:
            tokens.update((id_, group.literal) for id_ in group.field_ids if id_ in present)
            continue
        tracks = [video_audio.get(id_) for id_ in group.audio_track_field_ids if id_ in present]
        offset = sum(
            id_ in present or bool(isinstance(value := values.get(id_), str) and value.strip())
            for id_ in group.preceding_field_ids
        ) + sum(source_line_count(values.get(id_)) for id_ in group.preceding_line_field_ids)
        tokens.update(
            (id_, None if None in tracks else f"{group.prefix}{position}{group.suffix}")
            for position, id_ in enumerate(
                (id_ for id_ in group.field_ids if id_ in present),
                group.start_index + tracks.count(True) + offset,
            )
        )

    def replace(match: re.Match[str]) -> str:
        name = match[1]
        if name not in references:
            return match[0]
        target = references[name]
        if target not in tokens:
            raise HTTPException(422, msg("input.promptReferenceMissing", name))
        if (token := tokens[target]) is None:
            raise HTTPException(422, msg("input.promptVideoAudioUnavailable"))
        return token

    return _MARKER.sub(replace, text)
