import { useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Group, Image as KonvaImage } from 'react-konva/lib/ReactKonvaCore.js';
import { CheckIcon, DragHandleDots2Icon } from '@radix-ui/react-icons';
import { IconButton, Input } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import FrameSelection from './frame-selection';
import type { CanvasPoint, CanvasView } from './canvas-viewport';
import GridGuides from './grid-guides';
import {
  dragCrop,
  type Box,
  allEdges,
  dragPadding,
  gridBoundaries,
  imageTransform,
  imageSize,
  moveGridLine,
  oriented,
  outputSize,
  type GridAxis,
  type ImageEdits,
  type Mark,
  type MarkKind,
} from './image-edits';
import { dragImageLayer, layerBounds } from './image-layers';
import { renderOverlays, renderPhoto } from './image-render';

export type EditTool = 'crop' | 'resize' | 'pad' | 'orientation' | 'tone' | 'annotate' | 'layers';
export type DrawingTool = { kind: MarkKind; color: string; weight: number };
export type ChangeEdit = (next: ImageEdits, commit: boolean) => void;

function TextEntry({
  point,
  apply,
  cancel,
}: {
  point: CanvasPoint;
  apply: (text: string) => void;
  cancel: () => void;
}) {
  const [text, setText] = useState('');
  function submit(e: FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (text.trim()) apply(text.trim());
  }
  return (
    <form
      className="ui-floating image-edit-text-entry"
      style={{
        left: `clamp(0px, ${point.x}px, max(0px, 100% - var(--size-submenu)))`,
        top: `clamp(0px, ${point.y}px, max(0px, 100% - var(--size-touch) - var(--space-2)))`,
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onSubmit={submit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          cancel();
        }
      }}
    >
      <Input
        autoFocus
        aria-label={t('imageEdit.text')}
        value={text}
        maxLength={200}
        onChange={(e) => setText(e.target.value)}
      />
      <IconButton type="submit" label={t('imageEdit.addText')} disabled={!text.trim()}>
        <CheckIcon />
      </IconButton>
    </form>
  );
}

function screenRect(box: Box, view: CanvasView) {
  return {
    left: view.x + box.x * view.scale,
    top: view.y + box.y * view.scale,
    width: box.width * view.scale,
    height: box.height * view.scale,
  };
}

export default function EditCanvas({
  selectedLayer,
  selectLayer,
  initial,
  current,
  edit,
  tool,
  original,
  split,
  setSplit,
  maxBorder,
  linked,
  drawing,
  picking,
  picked,
  change,
  cancel,
}: {
  selectedLayer?: string;
  selectLayer: (id: string) => void;
  initial: ImageEdits;
  current: ImageEdits;
  edit: ImageEdits;
  tool: EditTool;
  original: boolean;
  split: number | null;
  setSplit: (n: number) => void;
  maxBorder: number;
  linked: boolean;
  drawing: DrawingTool;
  picking: boolean;
  picked: (color: string) => void;
  change: ChangeEdit;
  cancel: () => void;
}) {
  const stroke = useRef<Mark | null>(null);
  const gridDrag = useRef<{ axis: GridAxis; index: number; offset: number } | null>(null);
  const compare = split !== null;
  const editing = !original && !compare;
  const crop = editing && tool === 'crop' && edit.grid.rows * edit.grid.columns === 1;
  const pad = editing && tool === 'pad';
  const active = original ? initial : edit;
  const image = initial.image;
  const base = useMemo(() => ({ ...imageSize(active.image), x: 0, y: 0 }), [active.image]);
  const source = oriented(base, edit.turns);
  const layer =
    editing && tool === 'layers'
      ? active.layers.find((item) => item.id === selectedLayer)
      : undefined;
  const { turns, angle, flipX, flipY, percent, pixels, padding, fill, tone } = active;
  const selection = crop ? base : active.crop;
  const geometry = useMemo(
    () => ({
      ...initial,
      image: active.image,
      crop: crop ? { ...oriented(selection, turns), x: 0, y: 0 } : selection,
      turns,
      angle,
      flipX,
      flipY,
      tone,
      percent: crop ? 100 : percent,
      pixels: crop ? null : pixels,
      padding: crop ? initial.padding : padding,
      fill,
    }),
    [
      initial,
      active.image,
      crop,
      selection,
      turns,
      angle,
      flipX,
      flipY,
      tone,
      percent,
      pixels,
      padding,
      fill,
    ],
  );
  const photo = useMemo(() => renderPhoto(geometry, 1800), [geometry]);
  const raster = useMemo(
    () => renderOverlays(photo, { ...geometry, marks: active.marks, layers: active.layers }),
    [photo, geometry, active.marks, active.layers],
  );
  const size = outputSize(geometry);
  const bounds = pad
    ? { width: size.innerWidth + maxBorder * 2, height: size.innerHeight + maxBorder * 2 }
    : editing && tool === 'resize'
      ? {
          width:
            Math.max(edit.crop.width, size.innerWidth) + edit.padding.left + edit.padding.right,
          height:
            Math.max(edit.crop.height, size.innerHeight) + edit.padding.top + edit.padding.bottom,
        }
      : size;
  const paper = {
    x: pad ? maxBorder - edit.padding.left : (bounds.width - size.width) / 2,
    y: pad ? maxBorder - edit.padding.top : (bounds.height - size.height) / 2,
    width: size.width,
    height: size.height,
  };
  const box = crop ? edit.crop : pad ? paper : layer ? layerBounds(edit, layer) : undefined;
  const output = outputSize(active);
  const inner = {
    x: paper.x + geometry.padding.left,
    y: paper.y + geometry.padding.top,
    width: size.innerWidth,
    height: size.innerHeight,
  };
  const inside = (p: CanvasPoint, b: Box) =>
    p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
  const local = (p: CanvasPoint) => ({
    x: Math.min(inner.x + inner.width, Math.max(inner.x, p.x)) - paper.x,
    y: Math.min(inner.y + inner.height, Math.max(inner.y, p.y)) - paper.y,
  });
  const slide = (p: CanvasPoint) =>
    setSplit(Math.max(0, Math.min(100, (100 * (p.x - paper.x)) / paper.width)));
  const textMark =
    editing && tool === 'annotate' && edit !== current && edit.marks.at(-1)?.kind === 'text'
      ? edit.marks.at(-1)
      : undefined;
  const referenceScale = Math.min(
    size.width / image.naturalWidth,
    size.height / image.naturalHeight,
  );
  const referenceWidth = image.naturalWidth * referenceScale,
    referenceHeight = image.naturalHeight * referenceScale;
  const gridExtent = (axis: GridAxis) => (axis === 'columnCuts' ? output.width : output.height);
  const gridPoint = (axis: GridAxis, p: CanvasPoint) =>
    axis === 'columnCuts' ? p.x - paper.x : p.y - paper.y;
  function moveLine(axis: GridAxis, index: number, pixel: number, end: boolean) {
    change(
      { ...current, grid: moveGridLine(current.grid, axis, index, gridExtent(axis), pixel) },
      end,
    );
  }
  function start(p: CanvasPoint, target: EventTarget) {
    if (target instanceof HTMLElement && target.getAttribute('role') === 'slider') {
      const axis = target.dataset.gridAxis;
      if (axis === 'columnCuts' || axis === 'rowCuts') {
        const index = Number(target.dataset.gridIndex);
        const pixel = gridBoundaries(current.grid, axis, gridExtent(axis))[index];
        gridDrag.current = { axis, index, offset: pixel - gridPoint(axis, p) };
        target.focus({ preventScroll: true });
        return true;
      }
    }
    if (compare && inside(p, paper)) {
      slide(p);
      return true;
    }
    if (!editing || !inside(p, inner)) return false;
    const point = local(p);
    if (picking) {
      const x = Math.min(raster.width - 1, Math.floor((point.x * raster.width) / size.width));
      const y = Math.min(raster.height - 1, Math.floor((point.y * raster.height) / size.height));
      const color = raster.getContext('2d')!.getImageData(x, y, 1, 1).data;
      picked(
        color[3] === 0
          ? 'transparent'
          : '#' +
              Array.from(color.slice(0, color[3] === 255 ? 3 : 4), (n) =>
                n.toString(16).padStart(2, '0'),
              ).join(''),
      );
      return true;
    }
    if (tool !== 'annotate') return false;
    const mark: Mark = {
      kind: drawing.kind,
      color: drawing.color,
      weight: Math.max(1, (Math.min(inner.width, inner.height) * drawing.weight) / 150),
      toSource: imageTransform(base, geometry).inverse(),
      points: [point],
    };
    stroke.current = mark.kind === 'text' ? null : mark;
    change({ ...current, marks: [...current.marks, mark] }, false);
    return true;
  }
  function move(p: CanvasPoint, end: boolean) {
    if (gridDrag.current) {
      const { axis, index, offset } = gridDrag.current;
      if (end) gridDrag.current = null;
      moveLine(axis, index, gridPoint(axis, p) + offset, end);
      return;
    }
    if (compare) {
      slide(p);
      return;
    }
    const previous = stroke.current;
    if (!previous) return;
    const point = local(p);
    const mark = {
      ...previous,
      points: previous.kind === 'pen' ? [...previous.points, point] : [previous.points[0], point],
    };
    stroke.current = end ? null : mark;
    if (
      end &&
      mark.kind !== 'pen' &&
      point.x === mark.points[0].x &&
      point.y === mark.points[0].y
    ) {
      cancel();
      return;
    }
    change({ ...current, marks: [...current.marks, mark] }, end);
  }
  const grid = active.grid;
  const rotating = editing && tool === 'orientation' && edit.angle !== current.angle;
  return (
    <div
      className="image-edit-stage"
      data-cropping={crop}
      data-padding={pad}
      data-handles={!!box}
      data-drawing={editing && (tool === 'annotate' || picking)}
      data-comparing={compare}
    >
      <FrameSelection
        scene={{
          size: bounds,
          paper,
          input: { start, move },
          content: (
            <Group x={paper.x} y={paper.y}>
              {compare && (
                <Group
                  clipX={0}
                  clipY={0}
                  clipWidth={(size.width * split) / 100}
                  clipHeight={size.height}
                >
                  <KonvaImage
                    image={image}
                    x={(size.width - referenceWidth) / 2}
                    y={(size.height - referenceHeight) / 2}
                    width={referenceWidth}
                    height={referenceHeight}
                  />
                </Group>
              )}
              <Group
                clipX={compare ? (size.width * split) / 100 : 0}
                clipY={0}
                clipWidth={size.width * (1 - (split ?? 0) / 100)}
                clipHeight={size.height}
              >
                <KonvaImage image={raster} width={size.width} height={size.height} />
              </Group>
            </Group>
          ),
          overlay: (view) => (
            <>
              {editing && (rotating || grid.rows * grid.columns > 1) && (
                <GridGuides
                  grid={rotating ? { rows: 6, columns: 6 } : grid}
                  frame={screenRect(paper, view)}
                  size={output}
                  onExclude={
                    tool === 'crop' && !picking
                      ? (excluded) =>
                          change({ ...current, grid: { ...current.grid, excluded } }, true)
                      : undefined
                  }
                  onMove={
                    rotating || picking || tool === 'annotate'
                      ? undefined
                      : (axis, index, pixel) => moveLine(axis, index, pixel, true)
                  }
                />
              )}
              {compare && (
                <div
                  className="comparison-frame image-edit-compare"
                  style={screenRect(paper, view)}
                >
                  <div
                    className="comparison-divider"
                    style={{ left: split + '%' }}
                    role="slider"
                    tabIndex={0}
                    aria-label={t('comparison.divider')}
                    aria-valuenow={Math.round(split)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    onKeyDown={(e) => {
                      const keys: Record<string, number> = {
                        ArrowLeft: split - 1,
                        ArrowRight: split + 1,
                        Home: 0,
                        End: 100,
                      };
                      const next = keys[e.key];
                      if (next !== undefined) {
                        e.preventDefault();
                        e.stopPropagation();
                        setSplit(Math.max(0, Math.min(100, next)));
                      }
                    }}
                  >
                    <DragHandleDots2Icon />
                  </div>
                </div>
              )}
              {textMark && (
                <TextEntry
                  key={textMark.points[0].x + ',' + textMark.points[0].y}
                  point={{
                    x: view.x + (paper.x + textMark.points[0].x) * view.scale,
                    y: view.y + (paper.y + textMark.points[0].y) * view.scale,
                  }}
                  cancel={cancel}
                  apply={(text) =>
                    change({ ...current, marks: [...current.marks, { ...textMark, text }] }, true)
                  }
                />
              )}
            </>
          ),
        }}
        box={picking ? undefined : box}
        shade={crop}
        movable={crop || !!layer}
        onPick={
          layer
            ? (point) => {
                if (box && inside(point, box)) return true;
                const picked = edit.layers.findLast((item) =>
                  inside(point, layerBounds(edit, item)),
                );
                if (picked) selectLayer(picked.id);
                return !!picked;
              }
            : undefined
        }
        viewStatus={
          <output className="image-edit-dimensions" aria-label={t('imageEdit.dimensions')}>
            <span>
              {output.width} × {output.height} px
            </span>
            <span>{original ? t('frame.originalSize') : 'PNG'}</span>
          </output>
        }
        onCancel={() => {
          stroke.current = null;
          gridDrag.current = null;
          cancel();
        }}
        onDrag={(handle, delta, end) => {
          if (crop)
            change(
              {
                ...current,
                crop: dragCrop(
                  current.crop,
                  handle,
                  delta.x,
                  delta.y,
                  source,
                  current.ratio?.aspect ?? null,
                ),
              },
              end,
            );
          else if (layer) {
            const before = current.layers.find((item) => item.id === layer.id);
            if (before) change(dragImageLayer(current, before, handle, delta), end);
          } else if (pad && handle)
            change(
              {
                ...current,
                padding: dragPadding(current.padding, handle, delta, linked, allEdges(maxBorder)),
              },
              end,
            );
        }}
      />
    </div>
  );
}
