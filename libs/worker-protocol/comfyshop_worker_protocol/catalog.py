"""传输可移植的控件元数据，过滤连接、私有凭据和文件列表。"""

import math

MAX_AUTOGROW_SLOTS = 100


def same_catalog_choice(value: object, choice: object) -> bool:
    return (
        type(value) is type(choice)
        or (type(value) in {int, float} and type(choice) in {int, float})
    ) and value == choice


def autogrow_media(definition: list) -> dict | None:
    """保留原生 ComfyUI 媒体端口声明中可跨工作机使用的部分。"""
    if definition[0] != "COMFY_AUTOGROW_V3" or len(definition) < 2:
        return None
    options = definition[1]
    template = options.get("template") if isinstance(options, dict) else None
    if not isinstance(template, dict) or not isinstance(template.get("input"), dict):
        return None
    required = template["input"].get("required", {})
    optional = template["input"].get("optional", {})
    if not isinstance(required, dict) or not isinstance(optional, dict):
        return None
    inputs = list(required.values()) + list(optional.values())
    if len(inputs) != 1 or not isinstance(inputs[0], list) or not inputs[0]:
        return None
    media_kind = inputs[0][0]
    if media_kind not in ("IMAGE", "VIDEO", "AUDIO"):
        return None
    slots = template.get("names")
    if slots is None:
        prefix, maximum = template.get("prefix"), template.get("max")
        if not isinstance(prefix, str) or type(maximum) is not int:
            return None
        if not 1 <= maximum <= MAX_AUTOGROW_SLOTS:
            return None
        slots = [f"{prefix}{index}" for index in range(maximum)]
    if not isinstance(slots, list) or not 1 <= len(slots) <= MAX_AUTOGROW_SLOTS:
        return None
    if any(not isinstance(slot, str) or not 1 <= len(slot) <= 160 or "." in slot for slot in slots):
        return None
    minimum = template.get("min") if required else 0
    if len(set(slots)) != len(slots) or type(minimum) is not int or not 0 <= minimum <= len(slots):
        return None
    return {"kind": media_kind.lower(), "slots": slots, "minimum": minimum}


def asset_kind(name: str, field: str, options: dict) -> str | None:
    if options.get("model_upload") or (
        name in {"Load3D", "Load3DAdvanced"} and field == "model_file"
    ):
        return "3d"
    if options.get("audio_upload") or (name == "LoadAudio" and field == "audio"):
        return "audio"
    if options.get("video_upload") or (
        name in {"LoadVideo", "VHS_LoadVideo", "VHS_LoadVideoPath"}
        and field in {"file", "video", "video_path"}
    ):
        return "video"
    if options.get("image_upload") or (name in {"LoadImage", "LoadImageMask"} and field == "image"):
        return "image"
    return None


def make_catalog(info: dict) -> dict:
    nodes = {}
    for name, node in info.items():
        inputs = {}
        reference_ports = {}
        schema = node.get("input", {})
        for field, definition in {
            **schema.get("required", {}),
            **schema.get("optional", {}),
        }.items():
            if not definition or not isinstance(definition, list):
                continue
            if any(
                part in field.lower()
                for part in [
                    "api_key",
                    "apikey",
                    "access_token",
                    "password",
                    "secret",
                    "authorization",
                ]
            ):
                continue
            if reference := autogrow_media(definition):
                if 1 <= len(field) <= 160 and "." not in field:
                    reference_ports[field] = reference
                continue
            kind = definition[0]
            options = (
                definition[1] if len(definition) > 1 and isinstance(definition[1], dict) else {}
            )
            choices = []
            if asset := asset_kind(name, field, options):
                kind = asset
            elif isinstance(kind, list):
                choices, kind = kind, "choice"
            elif kind == "COMBO":
                choices, kind = options.get("options", []), "choice"
            else:
                kind = (
                    {
                        "STRING": "string",
                        "INT": "integer",
                        "FLOAT": "number",
                        "BOOLEAN": "boolean",
                    }.get(kind)
                    if isinstance(kind, str)
                    else None
                )
            if not kind or options.get("forceInput"):
                continue
            choices = [
                v
                for v in choices
                if isinstance(v, (str, bool, int, float))
                and (not isinstance(v, float) or math.isfinite(v))
            ]
            if kind == "choice" and len(choices) > 5000:
                # 保留字段类型，用于识别工作机目录无法确认的模型或选项。
                choices = []
            inputs[field] = {
                "kind": kind,
                "label": str(options.get("display_name", ""))[:160],
                "choices": choices,
                "minimum": str(options["min"]) if "min" in options else None,
                "maximum": str(options["max"]) if "max" in options else None,
                "step": str(options["step"]) if "step" in options else None,
                "multiline": bool(options.get("multiline")),
            }
        nodes[name] = {
            "title": str(node.get("display_name", name))[:160],
            "outputNode": bool(node.get("output_node")),
            "inputs": inputs,
        }
        if reference_ports:
            nodes[name]["referencePorts"] = reference_ports
    return {"nodes": nodes}
