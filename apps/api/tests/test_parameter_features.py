from comfyshop_api.schemas import WorkflowInput
from comfyshop_api.services.parameter_features import parameter_presentation_for


def _field(node_id, name, kind):
    return WorkflowInput(
        id=f"{node_id}.{name}", node_id=node_id, input_name=name, node_title=node_id, kind=kind
    )


def test_mask_editor_binds_one_reference_to_one_red_channel_mask():
    graph = {
        "source": {"class_type": "LoadImage", "inputs": {"image": "source.png"}},
        "mask": {"class_type": "LoadImageMask", "inputs": {"image": "mask.png", "channel": "red"}},
        "paint": {
            "class_type": "InpaintModelConditioning",
            "inputs": {"pixels": ["source", 0], "mask": ["mask", 0]},
        },
    }
    channel = _field("mask", "channel", "choice").model_copy(update={"default": "red"})
    fields = [_field("source", "image", "image"), _field("mask", "image", "image"), channel]
    presentation = parameter_presentation_for(graph, fields)
    assert presentation["source.image"].mask is not None
    assert presentation["source.image"].mask.model_dump() == {
        "field_id": "mask.image",
        "channel_field_id": "mask.channel",
    }

    channel.default = "alpha"
    assert "source.image" not in parameter_presentation_for(graph, fields)
    channel.default = "red"
    graph["other"] = graph["source"]
    fields.append(_field("other", "image", "image"))
    graph["second_paint"] = {
        "class_type": "VAEEncodeForInpaint",
        "inputs": {"pixels": ["other", 0], "mask": ["mask", 0]},
    }
    assert not parameter_presentation_for(graph, fields)


def test_qwen_ordinary_reference_images_do_not_become_an_edit_mask():
    graph = {
        "source": {"class_type": "LoadImage", "inputs": {"image": "source.png"}},
        "other": {"class_type": "LoadImage", "inputs": {"image": "reference.png"}},
        "mask": {"class_type": "LoadImageMask", "inputs": {"image": "mask.png", "channel": "red"}},
        "converted": {"class_type": "MaskToImage", "inputs": {"mask": ["mask", 0]}},
        "encode": {
            "class_type": "TextEncodeQwenImage21",
            "inputs": {"images.image_1": ["source", 0], "images.image_2": ["other", 0]},
        },
    }
    fields = [
        *(_field(key, "image", "image") for key in ("source", "other", "mask")),
        _field("mask", "channel", "choice").model_copy(update={"default": "red"}),
    ]
    assert not parameter_presentation_for(graph, fields)
    graph["encode"]["inputs"].update(
        {"images.image_2": ["converted", 0], "images.image_3": ["other", 0]}
    )
    assert not parameter_presentation_for(graph, fields)


def test_native_mask_through_vae_and_grow_is_bound_to_its_own_image_only():
    from comfyshop_api.services.parameter_features import native_mask_nodes

    graph = {
        "a": {"class_type": "LoadImage", "inputs": {"image": "source.png"}},
        "b": {"class_type": "LoadImage", "inputs": {"image": "other.png"}},
        "encode": {"class_type": "VAEEncode", "inputs": {"pixels": ["a", 0]}},
        "grow": {"class_type": "GrowMask", "inputs": {"mask": ["a", 1], "expand": 4}},
        "noise": {
            "class_type": "SetLatentNoiseMask",
            "inputs": {"samples": ["encode", 0], "mask": ["grow", 0]},
        },
    }
    loader = native_mask_nodes(graph)["a"]
    fields = [_field("a", "image", "image"), _field(loader, "image", "image")]
    mask = parameter_presentation_for(graph, fields)["a.image"].mask
    assert mask is not None and mask.field_id == loader + ".image" and mask.channel_field_id is None
    graph["encode"]["inputs"]["pixels"] = ["b", 0]
    assert not native_mask_nodes(graph)
    graph["grow"]["inputs"]["mask"] = ["grow", 0]
    assert not native_mask_nodes(graph)
