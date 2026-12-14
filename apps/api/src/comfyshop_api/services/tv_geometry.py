"""按与画布相同的尺寸与间距排列媒体节点。"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from itertools import accumulate
from math import ceil, floor, sqrt

from comfyshop_api.design_tokens import SIZE_PX, SPACE_PX
from comfyshop_api.models import MediaObject
from comfyshop_api.schemas import MAX_TV_MATERIAL_DIMENSION, TV_COORDINATE_LIMIT

type Point = tuple[float, float]
type Size = tuple[float, float]

NODE_GAP = SPACE_PX["6"]
CAPTION_HEIGHT = SIZE_PX["touch"]
_DEFAULT_WIDTH = SIZE_PX["tv-node-width"]
_DEFAULT_HEIGHT = SIZE_PX["tv-node-height"]
_DEFAULT_SIZES = {
    "text": (_DEFAULT_WIDTH, _DEFAULT_WIDTH),
    "video": (SIZE_PX["tv-video-width"], _DEFAULT_HEIGHT),
    "audio": (_DEFAULT_WIDTH, SIZE_PX["tv-audio-height"]),
    "sequence": (SIZE_PX["tv-sequence-width"], SIZE_PX["tv-sequence-height"]),
}


def media_node_size(
    kind: str, width: float | None, height: float | None, media: MediaObject | None
) -> Size:
    """与画布共用默认尺寸、手动尺寸和媒体比例约束。"""
    default_width, default_height = _DEFAULT_SIZES.get(kind, (_DEFAULT_WIDTH, _DEFAULT_HEIGHT))
    if kind in ("image", "video", "sequence") and media and media.width and media.height:
        original_width, original_height = media.width, media.height
        if (
            width is not None
            and height is not None
            and abs(width - height * original_width / original_height) < 1e-6
        ):
            return width, height
        target_width = (
            width
            if width is not None
            else (height * original_width / original_height if height is not None else None)
        )
        limit_height = (
            SIZE_PX["tv-media-height-limit"] if target_width is None else MAX_TV_MATERIAL_DIMENSION
        )
        scale = min(
            min(target_width or default_width, MAX_TV_MATERIAL_DIMENSION) / original_width,
            limit_height / original_height,
        )
        return max(80, floor(original_width * scale + 0.5)), max(
            80, floor(original_height * scale + 0.5)
        )
    return width or default_width, height or default_height


@dataclass(frozen=True)
class Rect:
    x: float
    y: float
    width: float
    height: float

    @property
    def right(self) -> float:
        return self.x + self.width

    @property
    def bottom(self) -> float:
        return self.y + self.height


def result_grid(sizes: Sequence[Size], columns: int) -> tuple[Size, list[Point]]:
    """按输出顺序排在各行，各列按本列最宽卡片，各行按本行最高卡片计算。"""
    widths = [0.0] * columns
    heights = [0.0] * ((len(sizes) + columns - 1) // columns)
    for index, (width, height) in enumerate(sizes):
        row, column = divmod(index, columns)
        widths[column] = max(widths[column], width)
        heights[row] = max(heights[row], height + CAPTION_HEIGHT)
    xs = list(accumulate((width + NODE_GAP for width in widths), initial=0.0))
    ys = list(accumulate((height + NODE_GAP for height in heights), initial=0.0))
    offsets = [
        (xs[index % columns], ys[index // columns] + CAPTION_HEIGHT) for index in range(len(sizes))
    ]
    return (xs[-1] - NODE_GAP, ys[-1] - NODE_GAP), offsets


def result_group(sizes: Sequence[Size]) -> tuple[Size, list[Point]]:
    """与造型室「整套放入画布」的 layoutGrid 同序，保留组内边距和原图比例。"""
    columns = ceil(sqrt(len(sizes)))
    widths = [0.0] * columns
    heights = [0.0] * columns
    average = sum(height + NODE_GAP for _, height in sizes) / columns - NODE_GAP
    limit = max(average + max(NODE_GAP, average / 8), max(height for _, height in sizes))
    positions = [(0, 0.0)] * len(sizes)
    ordered = sorted(range(len(sizes)), key=lambda i: -sizes[i][0] * sizes[i][1])
    for offset, index in enumerate(ordered):
        width, height = sizes[index]
        total_width = sum(widths) + (columns - 1) * NODE_GAP
        current_height = max(average, max(heights))
        fill_empty = len(sizes) - offset == heights.count(0)
        # 与前端同样先限制单列溢出，再选增加面积最小的列，面积相同则优先较短列。
        candidates = []
        for i, used in enumerate(heights):
            if fill_empty and used:
                continue
            bottom = used + height + (NODE_GAP if used else 0)
            area = (total_width + max(0, width - widths[i])) * max(current_height, bottom)
            candidates.append((max(0, bottom - limit), area, bottom, i))
        _, _, bottom, column = min(candidates)
        positions[index] = column, bottom - height + NODE_GAP
        heights[column] = bottom
        widths[column] = max(widths[column], width)
    xs = list(accumulate((width + NODE_GAP for width in widths), initial=NODE_GAP))
    return (xs[-1], max(heights) + 2 * NODE_GAP), [(xs[col], y) for col, y in positions]


def _vertical_candidates(blocked: Iterable[tuple[float, float]], y: float) -> tuple[float, ...]:
    # 输入按上边排序。相接的开区间之间仍留有一个符合标准间距的位置。
    top = bottom = float("-inf")
    for start, end in blocked:
        if start < bottom:
            bottom = max(bottom, end)
        else:
            if top < y < bottom:
                return top, bottom
            if start >= y:
                return (y,)
            top, bottom = start, end
    return (top, bottom) if top < y < bottom else (y,)


def nearest_open_origin(
    preferred: Point,
    size: Size,
    obstacles: Iterable[Rect],
    *,
    right_of: float | None = None,
    keep: Point | None = None,
) -> Point | None:
    """用整组边界避让，优先尝试原位，再找离偏好位置最近的空位。"""
    width, height = size
    min_x = min_y = -TV_COORDINATE_LIMIT
    max_x, max_y = TV_COORDINATE_LIMIT - width, TV_COORDINATE_LIMIT - height
    if max_x < min_x or max_y < min_y:
        return None
    forbidden = sorted(
        (
            (
                rect.y - height - NODE_GAP,
                rect.bottom + NODE_GAP,
                rect.x - width - NODE_GAP,
                rect.right + NODE_GAP,
            )
            for rect in obstacles
        ),
    )
    if keep:
        x, y = keep
        if (
            min_x <= x <= max_x
            and min_y <= y <= max_y
            and not any(
                top < y < bottom and left < x < right for top, bottom, left, right in forbidden
            )
        ):
            return keep

    if right_of is not None and right_of <= max_x:
        min_x = max(min_x, right_of)
    x0 = max(min_x, min(max_x, preferred[0]))
    y0 = max(min_y, min(max_y, preferred[1]))
    # 横坐标只需检查偏好位置和障碍两侧。在相邻边界之间，可用的竖直区间相同。
    candidates = {x0, min_x, max_x}
    for _, _, left, right in forbidden:
        candidates.update(x for x in (left, right) if min_x <= x <= max_x)
    best: tuple[float, float, float, float] | None = None
    for x in sorted(candidates, key=lambda x: (abs(x - x0), x)):
        dx = (x - x0) ** 2
        if best and dx > best[0]:
            break
        for y in _vertical_candidates(
            ((top, bottom) for top, bottom, left, right in forbidden if left < x < right), y0
        ):
            if min_y <= y <= max_y:
                score = (dx + (y - y0) ** 2, abs(y - y0), x, y)
                if best is None or score < best:
                    best = score
    return (best[2], best[3]) if best else None
