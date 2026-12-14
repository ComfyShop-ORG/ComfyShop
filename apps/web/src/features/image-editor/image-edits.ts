import type { CanvasPoint } from './canvas-viewport';
import type { FrameHandle } from './frame-handles';

export type Edge = 'top' | 'right' | 'bottom' | 'left';
export type Padding = Record<Edge, number>;
export type Tone = Record<'exposure' | 'contrast' | 'saturation' | 'temperature', number>;
export type MarkKind = 'arrow' | 'rectangle' | 'text' | 'pen' | 'redact';
export type Mark = {
  kind: MarkKind;
  points: CanvasPoint[];
  toSource: DOMMatrix;
  color: string;
  weight: number;
  text?: string;
};
export type GridAxis = 'columnCuts' | 'rowCuts';
export type Grid = {
  rows: number;
  columns: number;
  excluded?: readonly number[];
  // 拖过的分割线用输出尺寸的比例记录，其余分割线按行列数均分。
  columnCuts?: readonly number[];
  rowCuts?: readonly number[];
};
export type ImageLayer = {
  id: string;
  image: HTMLImageElement;
  name: string;
  opacity: number;
  toSource: DOMMatrix;
};
export type ImageEdits = {
  image: HTMLImageElement;
  layers: ImageLayer[];
  crop: Box;
  ratio: ReturnType<typeof frameRatio> | null;
  turns: number;
  angle: number;
  flipX: boolean;
  flipY: boolean;
  percent: number;
  pixels: ImageSize | null;
  padding: Padding;
  fill: string;
  tone: Tone;
  marks: Mark[];
  grid: Grid;
};

export const neutralTone: Tone = { exposure: 0, contrast: 0, saturation: 0, temperature: 0 };
export const edges: Edge[] = ['top', 'right', 'bottom', 'left'];
export function allEdges(n: number): Padding {
  return { top: n, right: n, bottom: n, left: n };
}

export function fullImage(image: HTMLImageElement): ImageEdits {
  return {
    image,
    layers: [],
    crop: { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight },
    ratio: null,
    turns: 0,
    angle: 0,
    flipX: false,
    flipY: false,
    percent: 100,
    pixels: null,
    padding: allEdges(0),
    fill: 'transparent',
    tone: neutralTone,
    marks: [],
    grid: { rows: 1, columns: 1 },
  };
}

export function frameRatio(width: number, height: number) {
  return { width, height, value: width + ':' + height, aspect: width / height };
}

export function imageSize(image: HTMLImageElement) {
  return { width: image.naturalWidth, height: image.naturalHeight };
}

export async function decodeImage(src: string | File) {
  const image = new Image();
  image.src = typeof src === 'string' ? src : URL.createObjectURL(src);
  try {
    await image.decode();
    return image;
  } finally {
    if (typeof src !== 'string') URL.revokeObjectURL(image.src);
  }
}

export function oriented(size: ImageSize, turns: number): ImageSize {
  return turns % 2
    ? { width: size.height, height: size.width }
    : { width: size.width, height: size.height };
}

export function rotate(edit: ImageEdits, source: ImageSize, direction: -1 | 1): ImageEdits {
  const bounds = oriented(source, edit.turns);
  const { x, y, width, height } = edit.crop;
  const { top, right, bottom, left } = edit.padding;
  const clockwise = direction === 1;
  return {
    ...edit,
    crop: {
      x: clockwise ? bounds.height - y - height : y,
      y: clockwise ? x : bounds.width - x - width,
      width: height,
      height: width,
    },
    ratio: edit.ratio && frameRatio(edit.ratio.height, edit.ratio.width),
    turns: (edit.turns + direction + 4) % 4,
    flipX: edit.flipY,
    flipY: edit.flipX,
    pixels: edit.pixels && oriented(edit.pixels, 1),
    padding: clockwise
      ? { top: left, right: top, bottom: right, left: bottom }
      : { top: right, right: bottom, bottom: left, left: top },
  };
}

export function flip(edit: ImageEdits, source: ImageSize, axis: 'flipX' | 'flipY'): ImageEdits {
  const bounds = oriented(source, edit.turns);
  const horizontal = axis === 'flipX';
  const { crop, padding } = edit;
  return {
    ...edit,
    [axis]: !edit[axis],
    angle: -edit.angle,
    crop: horizontal
      ? { ...crop, x: bounds.width - crop.x - crop.width }
      : { ...crop, y: bounds.height - crop.y - crop.height },
    padding: horizontal
      ? { ...padding, left: padding.right, right: padding.left }
      : { ...padding, top: padding.bottom, bottom: padding.top },
  };
}

export function paddedSize({ width, height }: ImageSize, padding: Padding) {
  return {
    width: width + padding.left + padding.right,
    height: height + padding.top + padding.bottom,
  };
}

export function outputSize(edit: ImageEdits) {
  const innerWidth =
    edit.pixels?.width ?? Math.max(1, Math.round((edit.crop.width * edit.percent) / 100));
  const innerHeight =
    edit.pixels?.height ?? Math.max(1, Math.round((edit.crop.height * edit.percent) / 100));
  return {
    innerWidth,
    innerHeight,
    ...paddedSize({ width: innerWidth, height: innerHeight }, edit.padding),
  };
}

export function dragPadding(
  padding: Padding,
  handle: FrameHandle,
  delta: CanvasPoint,
  linked: boolean,
  max: Padding,
  step = 1,
) {
  const horizontal = 'horizontal' in handle ? handle.horizontal : undefined;
  const vertical = 'vertical' in handle ? handle.vertical : undefined;
  const dx = Math.round(delta.x / step) * step * (horizontal === 'left' ? -1 : 1);
  const dy = Math.round(delta.y / step) * step * (vertical === 'top' ? -1 : 1);
  const clamp = (side: Edge, n: number) => Math.min(max[side], Math.max(0, n));
  if (linked) {
    const edge = horizontal && (!vertical || Math.abs(dx) >= Math.abs(dy)) ? horizontal : vertical!;
    return allEdges(clamp(edge, padding[edge] + (edge === horizontal ? dx : dy)));
  }
  const next = { ...padding };
  if (horizontal) next[horizontal] = clamp(horizontal, padding[horizontal] + dx);
  if (vertical) next[vertical] = clamp(vertical, padding[vertical] + dy);
  return next;
}

export const maxImageSide = 16384;

export function canExport({ width, height }: ImageSize) {
  return (
    width > 0 &&
    height > 0 &&
    width <= maxImageSide &&
    height <= maxImageSide &&
    width * height <= 32 * 1024 * 1024
  );
}

// 同一个变换用于预览、导出及标注拾取。拉直时补偿旋转后的空角。
export function imageTransform(source: ImageSize, edit: ImageEdits) {
  const bounds = oriented(source, edit.turns);
  const { innerWidth, innerHeight } = outputSize(edit);
  const radians = (edit.angle * Math.PI) / 180;
  const cover =
    Math.cos(radians) +
    Math.abs(Math.sin(radians)) *
      Math.max(bounds.width / bounds.height, bounds.height / bounds.width);
  return new DOMMatrix()
    .translate(edit.padding.left, edit.padding.top)
    .scale(innerWidth / edit.crop.width, innerHeight / edit.crop.height)
    .translate(-edit.crop.x, -edit.crop.y)
    .translate(bounds.width / 2, bounds.height / 2)
    .rotate(edit.angle)
    .scale(cover)
    .scale(edit.flipX ? -1 : 1, edit.flipY ? -1 : 1)
    .rotate(edit.turns * 90)
    .translate(-source.width / 2, -source.height / 2);
}

// 画布与导出使用同一组整数边界，缩小图片时也为每格保留至少一个像素。
export function gridBoundaries(grid: Grid, axis: GridAxis, extent: number) {
  const count = axis === 'columnCuts' ? grid.columns : grid.rows;
  const gap = extent >= count ? 1 : 0;
  const boundaries = [0];
  for (let i = 1; i < count; i++) {
    const fraction = grid[axis]?.[i - 1];
    const pixel =
      fraction === undefined ? Math.floor((i * extent) / count) : Math.round(fraction * extent);
    boundaries.push(Math.min(extent - (count - i) * gap, Math.max(boundaries[i - 1] + gap, pixel)));
  }
  boundaries.push(extent);
  return boundaries;
}

export function moveGridLine(
  grid: Grid,
  axis: GridAxis,
  index: number,
  extent: number,
  value: number,
) {
  const bounds = gridBoundaries(grid, axis, extent);
  if (index < 1 || index >= bounds.length - 1 || extent < bounds.length - 1) return grid;
  const pixel = Math.max(bounds[index - 1] + 1, Math.min(bounds[index + 1] - 1, Math.round(value)));
  if (pixel === bounds[index]) return grid;
  const cuts = [...(grid[axis] ?? [])];
  cuts[index - 1] = pixel / extent;
  return { ...grid, [axis]: cuts };
}

export function gridCells(size: ImageSize, grid: Grid) {
  const xs = gridBoundaries(grid, 'columnCuts', size.width);
  const ys = gridBoundaries(grid, 'rowCuts', size.height);
  return Array.from({ length: grid.rows * grid.columns }, (_, i) => {
    const row = Math.floor(i / grid.columns);
    const column = i % grid.columns;
    return {
      row,
      column,
      x: xs[column],
      y: ys[row],
      width: xs[column + 1] - xs[column],
      height: ys[row + 1] - ys[row],
    };
  });
}

export type Box = { x: number; y: number; width: number; height: number };
export type ImageSize = Pick<Box, 'width' | 'height'>;
export const boxKeys = ['x', 'y', 'width', 'height'] as const;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(value)));

function moveCrop(box: Box, x: number, y: number, image: ImageSize): Box {
  return {
    ...box,
    x: clamp(x, 0, image.width - box.width),
    y: clamp(y, 0, image.height - box.height),
  };
}

export function cropForRatio(current: Box, image: ImageSize, ratio: number): Box {
  const width = Math.max(1, Math.min(image.width, Math.round(image.height * ratio)));
  const height = clamp(width / ratio, 1, image.height);
  return moveCrop(
    { ...current, width, height },
    current.x + (current.width - width) / 2,
    current.y + (current.height - height) / 2,
    image,
  );
}

export function dragCrop(
  box: Box,
  handle: FrameHandle | undefined,
  dx: number,
  dy: number,
  image: ImageSize,
  ratio: number | null,
): Box {
  if (!handle) return moveCrop(box, box.x + dx, box.y + dy, image);
  const hx = 'horizontal' in handle ? (handle.horizontal === 'left' ? -1 : 1) : 0;
  const hy = 'vertical' in handle ? (handle.vertical === 'top' ? -1 : 1) : 0;
  const anchorX = box.x + ((1 - hx) * box.width) / 2;
  const anchorY = box.y + ((1 - hy) * box.height) / 2;
  const available = (anchor: number, side: number, end: number) =>
    side < 0 ? anchor : side > 0 ? end - anchor : 2 * Math.min(anchor, end - anchor);
  const maxW = available(anchorX, hx, image.width);
  const maxH = available(anchorY, hy, image.height);
  let width = clamp(box.width + hx * dx, 1, maxW);
  let height = clamp(box.height + hy * dy, 1, maxH);
  if (ratio) {
    const requested = hx && (!hy || Math.abs(dx) >= Math.abs(dy * ratio)) ? width : height * ratio;
    width = clamp(requested, 1, Math.max(1, Math.min(maxW, Math.round(maxH * ratio))));
    height = clamp(width / ratio, 1, maxH);
  }
  return moveCrop(
    { ...box, width, height },
    anchorX - ((1 - hx) * width) / 2,
    anchorY - ((1 - hy) * height) / 2,
    image,
  );
}
