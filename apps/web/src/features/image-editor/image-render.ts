import { editedFile, type EditedFile } from '../media-editor/media-edit';
import { paintMaskSegment } from './mask-bitmap';
import {
  canExport,
  gridCells,
  imageTransform,
  imageSize,
  neutralTone,
  outputSize,
  type ImageEdits,
  type Mark,
  type Tone,
} from './image-edits';

function bitmap(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D');
  return ctx;
}

function applyTone(
  ctx: CanvasRenderingContext2D,
  tone: Tone,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  if (Object.keys(neutralTone).every((key) => tone[key as keyof Tone] === 0)) return;
  const pixels = ctx.getImageData(x, y, width, height);
  const gain = 2 ** tone.exposure;
  const contrast = (100 + tone.contrast) / (100 - tone.contrast * 0.9);
  const saturation = 1 + tone.saturation / 100;
  const warmth = tone.temperature / 300;
  const data = pixels.data;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] * gain * (1 + warmth);
    const g = data[i + 1] * gain;
    const b = data[i + 2] * gain * (1 - warmth);
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    data[i] = ((r - luma) * saturation + luma - 128) * contrast + 128;
    data[i + 1] = ((g - luma) * saturation + luma - 128) * contrast + 128;
    data[i + 2] = ((b - luma) * saturation + luma - 128) * contrast + 128;
  }
  ctx.putImageData(pixels, x, y);
}

function drawMark(ctx: CanvasRenderingContext2D, mark: Mark) {
  const { points, weight, color } = mark;
  const first = points[0],
    last = points[points.length - 1];
  const dx = last.x - first.x,
    dy = last.y - first.y;
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = weight;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  switch (mark.kind) {
    case 'pen': {
      const stroke = { tool: 'paint' as const, diameter: weight, points };
      points.forEach((p, i) => paintMaskSegment(ctx, stroke, color, p, points[i - 1]));
      break;
    }
    case 'rectangle':
      ctx.strokeRect(first.x, first.y, dx, dy);
      break;
    case 'text':
      ctx.font = '600 ' + weight * 5 + 'px sans-serif';
      ctx.textBaseline = 'top';
      ctx.fillText(mark.text ?? '', first.x, first.y);
      break;
    case 'arrow': {
      const angle = Math.atan2(dy, dx);
      const head = Math.min(Math.hypot(dx, dy) / 2, weight * 5);
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      ctx.lineTo(last.x, last.y);
      for (const side of [-1, 1]) {
        ctx.moveTo(last.x, last.y);
        ctx.lineTo(
          last.x - head * Math.cos(angle + side * 0.5),
          last.y - head * Math.sin(angle + side * 0.5),
        );
      }
      ctx.stroke();
      break;
    }
    case 'redact': {
      if (!dx || !dy) break;
      const transform = ctx.getTransform();
      const block = Math.max(1, weight * 3 * Math.hypot(transform.a, transform.b));
      const { width, height } = ctx.canvas;
      const small = bitmap(
        Math.max(1, Math.ceil(width / block)),
        Math.max(1, Math.ceil(height / block)),
      );
      small.drawImage(ctx.canvas, 0, 0, small.canvas.width, small.canvas.height);
      ctx.beginPath();
      ctx.rect(first.x, first.y, dx, dy);
      ctx.clip();
      ctx.resetTransform();
      ctx.imageSmoothingEnabled = false;
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(small.canvas, 0, 0, width, height);
      small.canvas.width = 0;
      break;
    }
  }
}

// 预览只按显示所需分辨率处理像素，导出按原输出尺寸复用同一绘制顺序。
export function renderPhoto(edit: ImageEdits, maxSide = Infinity) {
  const { image } = edit;
  const { width, height, innerWidth, innerHeight } = outputSize(edit);
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const ctx = bitmap(
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  );
  const sx = ctx.canvas.width / width,
    sy = ctx.canvas.height / height;
  ctx.scale(sx, sy);
  const { left, top } = edit.padding;
  if (edit.fill !== 'transparent') {
    ctx.fillStyle = edit.fill;
    ctx.fillRect(0, 0, width, height);
    ctx.clearRect(left, top, innerWidth, innerHeight);
  }
  const matrix = imageTransform({ width: image.naturalWidth, height: image.naturalHeight }, edit);
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, innerWidth, innerHeight);
  ctx.clip();
  ctx.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
  ctx.drawImage(image, 0, 0);
  ctx.restore();
  const x = Math.round(left * sx),
    y = Math.round(top * sy);
  applyTone(
    ctx,
    edit.tone,
    x,
    y,
    Math.max(1, Math.round((left + innerWidth) * sx) - x),
    Math.max(1, Math.round((top + innerHeight) * sy) - y),
  );
  return ctx.canvas;
}

export function renderOverlays(base: HTMLCanvasElement, edit: ImageEdits) {
  if (!edit.marks.length && !edit.layers.length) return base;
  const { width, height, innerWidth, innerHeight } = outputSize(edit);
  const ctx = bitmap(base.width, base.height);
  ctx.drawImage(base, 0, 0);
  ctx.scale(base.width / width, base.height / height);
  const matrix = imageTransform(imageSize(edit.image), edit);
  for (const layer of edit.layers) {
    ctx.save();
    const m = matrix.multiply(layer.toSource);
    ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    ctx.globalAlpha = layer.opacity / 100;
    ctx.drawImage(layer.image, 0, 0);
    ctx.restore();
  }
  ctx.beginPath();
  ctx.rect(edit.padding.left, edit.padding.top, innerWidth, innerHeight);
  ctx.clip();
  for (const mark of edit.marks) {
    ctx.save();
    const m = matrix.multiply(mark.toSource);
    ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    drawMark(ctx, mark);
    ctx.restore();
  }
  return ctx.canvas;
}

// PNG 签名及 IHDR 共 33 字节。在其后写入宫格坐标，相同颜色的格子也能按行列拼回。
function tilePng(blob: Blob, row: number, column: number, edit: ImageEdits) {
  const description = row + 1 + ',' + (column + 1) + '/' + edit.grid.rows + ',' + edit.grid.columns;
  const content = new TextEncoder().encode('tEXtComfyShop grid\0' + description);
  const chunk = new Uint8Array(content.length + 8);
  const numbers = new DataView(chunk.buffer);
  numbers.setUint32(0, content.length - 4);
  chunk.set(content, 4);
  let crc = 0xffffffff;
  for (const byte of content) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  numbers.setUint32(4 + content.length, ~crc);
  return new Blob([blob.slice(0, 33), chunk, blob.slice(33)], { type: 'image/png' });
}

export async function exportImages(edit: ImageEdits, filename: string): Promise<EditedFile[]> {
  const size = outputSize(edit);
  if (!canExport(size) || size.width < edit.grid.columns || size.height < edit.grid.rows)
    throw new RangeError('PNG');
  const base = renderPhoto(edit);
  const result = renderOverlays(base, edit);
  const cells = gridCells(size, edit.grid);
  const files: EditedFile[] = [];
  try {
    for (const [index, cell] of cells.entries()) {
      if (edit.grid.excluded?.includes(index)) continue;
      let canvas = result;
      if (cells.length > 1) {
        const tile = bitmap(cell.width, cell.height);
        tile.drawImage(
          result,
          cell.x,
          cell.y,
          cell.width,
          cell.height,
          0,
          0,
          cell.width,
          cell.height,
        );
        canvas = tile.canvas;
      }
      try {
        const blob = await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(
            (value) => (value ? resolve(value) : reject(new Error('PNG'))),
            'image/png',
          ),
        );
        const suffix = cells.length > 1 ? '-r' + (cell.row + 1) + '-c' + (cell.column + 1) : '';
        files.push(
          editedFile(
            cells.length > 1 ? tilePng(blob, cell.row, cell.column, edit) : blob,
            filename,
            'edited' + suffix + '.png',
            cell.row,
            cell.column,
          ),
        );
      } finally {
        if (canvas !== result) canvas.width = 0;
      }
    }
    return files;
  } finally {
    base.width = 0;
    result.width = 0;
  }
}
