"""入队前校验内置图像工具的实际素材和执行图。普通导入图保留自己的遮罩和边距语义。"""

from uuid import NAMESPACE_URL, uuid5

from fastapi import HTTPException
from sqlalchemy.orm import Session

from comfyshop_api.core.config import Settings
from comfyshop_api.core.i18n import msg
from comfyshop_api.models import Asset, TaskAsset
from comfyshop_media.renditions import has_mask_pixels
from comfyshop_media.uploads import image_pixel_limit


def builtin_id(key: str) -> str:
    return str(uuid5(NAMESPACE_URL, "urn:comfyshop:builtin:" + key))


INPAINT_ID = builtin_id("qwen-inpaint")
OUTPAINT_ID = builtin_id("qwen-outpaint")
SYSTEM_AUTHOR_ID = builtin_id("author")


def validate_image_tool(
    db: Session, workflow_id: str, graph: dict, bindings: list[TaskAsset], config: Settings
) -> None:
    """只读取已通过空间归属、类型和尺寸校验的绑定。"""
    if workflow_id not in (INPAINT_ID, OUTPAINT_ID):
        return
    ids = {binding.node_id: binding.asset_id for binding in bindings}
    if "original" not in ids:
        raise HTTPException(422, msg("task.theSelectedAssetOrSourceIs"))
    if workflow_id == INPAINT_ID:
        if "mask" not in ids:
            raise HTTPException(422, msg("inpaint.paintFirst"))
        mask = db.get_one(Asset, ids["mask"]).media
        channel = graph["mask"]["inputs"]["channel"]
        with config.media_storage.local_original(mask.storage_name) as path:
            if not has_mask_pixels(path, channel):
                raise HTTPException(422, msg("inpaint.paintFirst"))
    else:
        padding = graph["canvas"]["inputs"]
        horizontal = padding["left"] + padding["right"]
        vertical = padding["top"] + padding["bottom"]
        if not (horizontal or vertical):
            raise HTTPException(422, msg("outpaint.noPadding"))
        media = db.get_one(Asset, ids["original"]).media
        width, height = media.width, media.height
        if width and height:
            limit = image_pixel_limit()
            if limit and (width + horizontal) * (height + vertical) > limit:
                raise HTTPException(422, msg("outpaint.tooLarge", limit))
