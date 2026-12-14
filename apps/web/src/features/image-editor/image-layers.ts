import type { CanvasPoint } from './canvas-viewport';
import type { FrameHandle } from './frame-handles';
import { createRequestId } from '../../data/request-id';
import {
  type ImageSize,
  imageSize,
  maxImageSide,
  imageTransform,
  outputSize,
  type ImageEdits,
  type ImageLayer,
} from './image-edits';

// 图层像标注一样以底图坐标记录，裁剪、旋转、缩放和撤销共用一份变换。
function transform(edit: ImageEdits) {
  return imageTransform(imageSize(edit.image), edit);
}

export function addLayer(edit: ImageEdits, image: HTMLImageElement, name: string): ImageLayer {
  const { width, height } = outputSize(edit);
  const { naturalWidth: w, naturalHeight: h } = image;
  const scale = Math.min(1, width / w, height / h);
  const toSource = transform(edit)
    .inverse()
    .translate(Math.round((width - w * scale) / 2), Math.round((height - h * scale) / 2))
    .scale(scale);
  return { image, name, id: createRequestId(), toSource, opacity: 100 };
}

export function layerBounds(edit: ImageEdits, layer: ImageLayer) {
  const { naturalWidth: w, naturalHeight: h } = layer.image;
  const m = transform(edit).multiply(layer.toSource);
  const width = Math.abs(m.a * w) + Math.abs(m.c * h);
  const height = Math.abs(m.b * w) + Math.abs(m.d * h);
  const center = m.transformPoint({ x: w / 2, y: h / 2 });
  return { x: center.x - width / 2, y: center.y - height / 2, width, height };
}

export function updateLayer(
  edit: ImageEdits,
  layer: ImageLayer,
  patch: Partial<Pick<ImageLayer, 'opacity' | 'toSource'>>,
) {
  return {
    ...edit,
    layers: edit.layers.map((item) => (item === layer ? { ...item, ...patch } : item)),
  };
}

function adjust(edit: ImageEdits, layer: ImageLayer, delta: DOMMatrix) {
  const base = transform(edit);
  return updateLayer(edit, layer, {
    toSource: base.inverse().multiply(delta).multiply(base).multiply(layer.toSource),
  });
}

export function positionLayer(
  edit: ImageEdits,
  layer: ImageLayer,
  action: 'center' | 'fit' | 'rotate' | 'stretch',
) {
  const { width, height } = outputSize(edit);
  const b = layerBounds(edit, layer);
  const x = b.x + b.width / 2,
    y = b.y + b.height / 2;
  const sx = width / b.width,
    sy = height / b.height;
  const change =
    action === 'rotate'
      ? new DOMMatrix().translate(x, y).rotate(90)
      : new DOMMatrix().translate(width / 2, height / 2);
  if (action === 'fit') change.scaleSelf(Math.min(sx, sy));
  if (action === 'stretch') change.scaleSelf(sx, sy);
  return adjust(edit, layer, change.translate(-x, -y));
}

function layerScaleDelta(before: ImageSize, handle: FrameHandle, dx: number, dy: number) {
  const hx = 'horizontal' in handle ? (handle.horizontal === 'left' ? -1 : 1) : 0;
  const hy = 'vertical' in handle ? (handle.vertical === 'top' ? -1 : 1) : 0;
  const delta =
    hx && (!hy || Math.abs(dx / before.width) >= Math.abs(dy / before.height))
      ? (hx * dx) / before.width
      : (hy * dy) / before.height;
  return { hx, hy, delta };
}

export function dragImageLayer(
  edit: ImageEdits,
  layer: ImageLayer,
  handle: FrameHandle | undefined,
  offset: CanvasPoint,
) {
  const dx = Math.round(offset.x),
    dy = Math.round(offset.y);
  if (!dx && !dy) return edit;
  const b = layerBounds(edit, layer);
  if (!handle) {
    const { width, height } = outputSize(edit);
    const x = Math.max(1 - b.width - b.x, Math.min(width - 1 - b.x, dx));
    const y = Math.max(1 - b.height - b.y, Math.min(height - 1 - b.y, dy));
    return adjust(edit, layer, new DOMMatrix().translate(x, y));
  }
  const { hx, hy, delta } = layerScaleDelta(b, handle, dx, dy);
  const x = b.x + (b.width * (1 - hx)) / 2,
    y = b.y + (b.height * (1 - hy)) / 2;
  const scale = Math.max(
    1 / Math.min(b.width, b.height),
    Math.min(1 + delta, maxImageSide / Math.max(b.width, b.height)),
  );
  return adjust(edit, layer, new DOMMatrix().translate(x, y).scale(scale).translate(-x, -y));
}
