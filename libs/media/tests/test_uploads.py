from pathlib import Path

import pytest
from PIL import ExifTags, Image, ImageOps

from comfyshop_media.uploads import inspect_media


@pytest.mark.parametrize(
    ("format_", "orientation"),
    [("JPEG", 3), ("JPEG", 5), ("PNG", 6), ("WEBP", 7), ("JPEG", 8), ("TIFF", 6)],
)
def test_image_dimensions_follow_display_orientation_once(
    tmp_path: Path, format_: str, orientation: int
) -> None:
    path = tmp_path / "photo"
    exif = Image.Exif()
    exif[ExifTags.Base.Orientation] = orientation
    Image.new("RGB", (40, 23)).save(path, format_, exif=exif)
    _, width, height, _, _ = inspect_media(path, "ffprobe")
    with Image.open(path) as source:
        assert (width, height) == ImageOps.exif_transpose(source).size
