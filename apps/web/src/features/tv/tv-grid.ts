import type { ControlPosition, Rect, XYPosition } from '@xyflow/react';
import { nodeResizeBounds, tvCoordinateLimit } from './tv-graph';
import type { NodeKind } from './tv-graph';

export const tvGridStep = 24;

function snapWithin(value: number, min: number, max: number) {
  const first = Math.ceil(min / tvGridStep) * tvGridStep;
  const last = Math.floor(max / tvGridStep) * tvGridStep;
  return first <= last
    ? Math.max(first, Math.min(last, Math.round(value / tvGridStep) * tvGridStep))
    : Math.max(min, Math.min(max, value));
}

/** 对齐选区的画布左上角，并为所有节点保留同一个位移。 */
export function gridOffset(local: readonly XYPosition[], world: readonly XYPosition[] = local) {
  if (!local.length) return { x: 0, y: 0 };
  function offset(axis: keyof XYPosition) {
    const start = Math.min(...world.map((point) => point[axis]));
    const positions = local.map((point) => point[axis]);
    return (
      snapWithin(
        start,
        start - tvCoordinateLimit - Math.min(...positions),
        start + tvCoordinateLimit - Math.max(...positions),
      ) - start
    );
  }
  return { x: offset('x'), y: offset('y') };
}

/** 吸附活动边，固定对角；有比例的节点只对齐主拖动方向。 */
export function snapResize(
  start: Rect,
  proposed: Rect,
  parent: XYPosition,
  delta: XYPosition,
  corner: ControlPosition,
  kind: NodeKind,
  aspectRatio?: number,
): Rect {
  const fromLeft = corner.endsWith('left');
  const fromTop = corner.startsWith('top');
  const directionX = fromLeft ? -1 : 1;
  const directionY = fromTop ? -1 : 1;
  const anchorX = start.x + (fromLeft ? start.width : 0);
  const anchorY = start.y + (fromTop ? start.height : 0);
  const limits = nodeResizeBounds(kind, aspectRatio);
  const minWidth = fromLeft
    ? Math.max(limits.minWidth, anchorX - tvCoordinateLimit)
    : limits.minWidth;
  const minHeight = fromTop
    ? Math.max(limits.minHeight, anchorY - tvCoordinateLimit)
    : limits.minHeight;
  const maxWidth = fromLeft
    ? Math.min(limits.maxWidth, anchorX + tvCoordinateLimit)
    : limits.maxWidth;
  const maxHeight = fromTop
    ? Math.min(limits.maxHeight, anchorY + tvCoordinateLimit)
    : limits.maxHeight;

  function snapSize(size: number, anchor: number, direction: number, min: number, max: number) {
    const lower = anchor + direction * (direction < 0 ? max : min);
    const upper = anchor + direction * (direction < 0 ? min : max);
    const edge = snapWithin(anchor + direction * size, lower, upper);
    return Math.max(min, Math.min(max, (edge - anchor) * direction));
  }

  let { width, height } = proposed;
  const x = anchorX + parent.x;
  const y = anchorY + parent.y;
  if (!limits.keepAspectRatio) {
    if (maxWidth < minWidth || maxHeight < minHeight) return proposed;
    width = snapSize(width, x, directionX, minWidth, maxWidth);
    height = snapSize(height, y, directionY, minHeight, maxHeight);
  } else {
    const ratio =
      aspectRatio && aspectRatio >= minWidth / maxHeight && aspectRatio <= maxWidth / minHeight
        ? aspectRatio
        : start.width / start.height;
    const lowerWidth = Math.max(minWidth, minHeight * ratio);
    const upperWidth = Math.min(maxWidth, maxHeight * ratio);
    if (upperWidth < lowerWidth) return proposed;
    if (Math.abs(delta.x) >= Math.abs(delta.y)) {
      width = snapSize(start.width + directionX * delta.x, x, directionX, lowerWidth, upperWidth);
      height = Math.max(minHeight, Math.min(maxHeight, width / ratio));
    } else {
      height = snapSize(
        start.height + directionY * delta.y,
        y,
        directionY,
        lowerWidth / ratio,
        upperWidth / ratio,
      );
      width = Math.max(minWidth, Math.min(maxWidth, height * ratio));
    }
  }

  return {
    x: fromLeft ? anchorX - width : anchorX,
    y: fromTop ? anchorY - height : anchorY,
    width,
    height,
  };
}
