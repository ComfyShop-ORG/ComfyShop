from comfyshop_api.schemas import WorkflowInput
from comfyshop_api.services.parameter_features import parameter_presentation_for


def _field(node_id, name, kind):
    return WorkflowInput(
        id=f"{node_id}.{name}", node_id=node_id, input_name=name, node_title=node_id, kind=kind
    )


def test_outpaint_links_the_four_padding_fields_to_their_source_image():
    directions = ("left", "top", "right", "bottom")
    graph = {
        "source": {"class_type": "LoadImage", "inputs": {"image": "source.png"}},
        "pad": {
            "class_type": "ImagePadForOutpaint",
            "inputs": {"image": ["source", 0], **dict.fromkeys(directions, 0)},
        },
    }
    fields = [
        _field("source", "image", "image"),
        *[_field("pad", side, "integer") for side in directions],
    ]
    outpaint = parameter_presentation_for(graph, fields)["source.image"].outpaint
    assert outpaint is not None
    assert (outpaint.left, outpaint.top, outpaint.right, outpaint.bottom) == tuple(
        f"pad.{side}" for side in directions
    )
    assert not parameter_presentation_for(graph, fields[:-1])

    graph["other_pad"] = graph["pad"]
    assert not parameter_presentation_for(graph, fields)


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


def test_crop_editor_requires_one_direct_crop_with_four_scalar_inputs():
    graph = {
        "source": {"class_type": "LoadImage", "inputs": {"image": "sample.png"}},
        "crop": {"class_type": "ImageCrop", "inputs": {"image": ["source", 0]}},
    }
    names = ("x", "y", "width", "height")
    fields = [
        _field("source", "image", "image"),
        *[_field("crop", name, "integer") for name in names],
    ]
    crop = parameter_presentation_for(graph, fields)["source.image"].crop
    assert crop is not None and crop.model_dump() == {name: "crop." + name for name in names}
    assert not parameter_presentation_for(graph, fields[:-1])
    graph["other"] = graph["crop"]
    assert not parameter_presentation_for(graph, fields)


def test_placement_preserves_stack_order_and_rejects_unmatched_masks_or_branches():
    def node(kind, **inputs):
        return {"class_type": kind, "inputs": inputs}

    graph = {
        "base": node("LoadImage", image="background.png"),
        "a": node("LoadImage", image="a.png"),
        "b": node("LoadImage", image="b.png"),
        "join": node("JoinImageWithAlpha", image=["a", 0], alpha=["a", 1]),
        "scale": node("ImageScaleBy", image=["join", 0], scale_by=1.0),
        "rotate": node("ImageRotate", image=["scale", 0], rotation="none"),
        "split": node("SplitImageWithAlpha", image=["rotate", 0]),
        "alpha": node("InvertMask", mask=["split", 1]),
        "first": node(
            "ImageCompositeMasked",
            destination=["base", 0],
            source=["split", 0],
            mask=["alpha", 0],
            x=0,
            y=0,
            resize_source=False,
        ),
        "second": node(
            "ImageCompositeMasked",
            destination=["first", 0],
            source=["b", 0],
            x=12,
            y=8,
            resize_source=False,
        ),
    }
    fields = [
        *[_field(n, "image", "image") for n in ("a", "b", "base")],
        _field("scale", "scale_by", "number"),
        _field("rotate", "rotation", "choice"),
        *[
            _field(n, key, kind)
            for n in ("first", "second")
            for key, kind in (("x", "integer"), ("y", "integer"), ("resize_source", "boolean"))
        ],
    ]
    layers = parameter_presentation_for(graph, fields)["base.image"].layers
    assert [(layer.image, layer.scale, layer.rotation, layer.alpha) for layer in layers] == [
        ("a.image", "scale.scale_by", "rotate.rotation", True),
        ("b.image", None, None, False),
    ]
    graph["fork"] = graph["second"]
    assert not parameter_presentation_for(graph, fields)
    del graph["fork"]
    graph["alpha"]["inputs"]["mask"] = ["b", 1]
    assert not parameter_presentation_for(graph, fields)
