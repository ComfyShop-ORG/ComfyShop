import { useRef, useState } from 'react';
import { Button, Disclosure, IconButton, Input, TrackSlider } from '@comfyshop/ui';
import {
  ArrowTopRightIcon,
  BoxIcon,
  Crosshair2Icon,
  FontSizeIcon,
  Link2Icon,
  Pencil2Icon,
  TransparencyGridIcon,
  LinkBreak2Icon,
  ViewGridIcon,
} from '@radix-ui/react-icons';
import { GridTileButton } from './grid-guides';
import { gridPresets } from '../media-editor/media-edit';
import { t } from '../../app/i18n';
import type { ChangeEdit, DrawingTool } from './edit-canvas';
import {
  allEdges,
  edges,
  maxImageSide,
  outputSize,
  type Edge,
  type ImageEdits,
} from './image-edits';

export function EditSlider({
  label,
  value,
  unit,
  min,
  max,
  step = 1,
  change,
  cancel,
}: {
  label: string;
  value: number;
  unit: string;
  min: number;
  max: number;
  step?: number;
  change: (value: number, commit: boolean) => void;
  cancel: () => void;
}) {
  const dragging = useRef(false);
  return (
    <div className="image-edit-slider">
      <div className="image-edit-caption">
        <span>{label}</span>
        <strong>
          {value}
          {unit}
        </strong>
      </div>
      <TrackSlider
        label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        thumbProps={{ 'aria-valuetext': value + unit }}
        onPointerDownCapture={() => {
          dragging.current = true;
        }}
        onLostPointerCapture={() => {
          dragging.current = false;
          cancel();
        }}
        onPointerCancel={() => {
          dragging.current = false;
          cancel();
        }}
        onValueChange={(n) => {
          if (dragging.current) change(n, false);
        }}
        onValueCommit={([n]) => change(n, true)}
      />
    </div>
  );
}

function PixelField({
  label,
  value,
  max,
  change,
  begin,
}: {
  begin?: () => void;
  label: string;
  value: number;
  max: number;
  change: (n: number, commit: boolean) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  function finish(raw: string) {
    if (typed === null) return;
    const n = Number(raw);
    setTyped(null);
    change(raw && Number.isFinite(n) ? Math.min(max, Math.max(1, Math.round(n))) : value, true);
  }
  return (
    <label className="image-edit-number">
      <span>{label}</span>
      <Input
        type="number"
        min={1}
        max={max}
        step={1}
        value={typed ?? value}
        onFocus={begin}
        onChange={(e) => {
          const raw = e.currentTarget.value;
          setTyped(raw);
          const n = Number(raw);
          if (raw && Number.isInteger(n) && n >= 1 && n <= max) change(n, false);
        }}
        onBlur={(e) => finish(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
    </label>
  );
}

export function ResizeOptions({
  edit,
  locked,
  lock,
  change,
  cancel,
}: {
  edit: ImageEdits;
  locked: boolean;
  lock: () => void;
  change: ChangeEdit;
  cancel: () => void;
}) {
  const { innerWidth: width, innerHeight: height } = outputSize(edit);
  const percent = edit.pixels ? Math.round((width / edit.crop.width) * 100) : edit.percent;
  const aspect = edit.pixels
    ? width / height
    : (edit.ratio?.aspect ?? edit.crop.width / edit.crop.height);
  const fieldAspect = useRef(aspect);
  const begin = () => {
    fieldAspect.current = aspect;
  };
  function number(axis: 'width' | 'height', n: number, end: boolean) {
    const next =
      axis === 'width'
        ? { width: n, height: locked ? Math.max(1, Math.round(n / fieldAspect.current)) : height }
        : { height: n, width: locked ? Math.max(1, Math.round(n * fieldAspect.current)) : width };
    change({ ...edit, pixels: next }, end);
  }
  function scale(n: number, end: boolean) {
    change({ ...edit, pixels: null, percent: n }, end);
  }
  return (
    <div className="image-edit-options">
      <div className="image-edit-numbers">
        <PixelField
          begin={begin}
          label={t('imageEdit.width')}
          value={width}
          max={maxImageSide}
          change={(n, end) => number('width', n, end)}
        />
        <IconButton label={t('imageEdit.lockRatio')} aria-pressed={locked} onClick={lock}>
          {locked ? <Link2Icon /> : <LinkBreak2Icon />}
        </IconButton>
        <PixelField
          begin={begin}
          label={t('imageEdit.height')}
          value={height}
          max={maxImageSide}
          change={(n, end) => number('height', n, end)}
        />
      </div>
      <div className="image-edit-presets">
        {[
          [1280, 720],
          [1920, 1080],
          [3840, 2160],
        ].map(([w, h]) => (
          <Button
            size="small"
            variant="ghost"
            key={w}
            aria-label={w + ' × ' + h}
            aria-pressed={w === width && h === height}
            onClick={() => change({ ...edit, pixels: { width: w, height: h } }, true)}
          >
            {h}p
          </Button>
        ))}
      </div>
      <EditSlider
        label={t('imageEdit.scale')}
        value={percent}
        min={1}
        max={Math.max(200, percent)}
        unit="%"
        change={scale}
        cancel={cancel}
      />
      <div className="image-edit-presets">
        {[25, 50, 100, 200].map((n) => (
          <Button
            size="small"
            variant="ghost"
            key={n}
            data-state={percent === n ? 'on' : 'off'}
            onClick={() => scale(n, true)}
          >
            {n}%
          </Button>
        ))}
      </div>
    </div>
  );
}

export function PaddingOptions({
  edit,
  linked,
  link,
  maxBorder,
  change,
  cancel,
  pick,
}: {
  edit: ImageEdits;
  linked: boolean;
  link: () => void;
  maxBorder: number;
  change: ChangeEdit;
  cancel: () => void;
  pick: () => void;
}) {
  const [edge, setEdge] = useState<Edge>('top');
  const label = t(linked ? 'imageEdit.border' : `imageEdit.edge.${edge}`);
  return (
    <div className="image-edit-options">
      <Button size="small" variant="ghost" aria-pressed={linked} onClick={link}>
        {linked ? <Link2Icon /> : <LinkBreak2Icon />}
        {t('imageEdit.linkEdges')}
      </Button>
      {!linked && (
        <div className="image-edit-presets">
          {edges.map((key) => (
            <Button
              key={key}
              size="small"
              variant="ghost"
              aria-pressed={edge === key}
              data-state={edge === key ? 'on' : 'off'}
              onClick={() => setEdge(key)}
            >
              {t(`imageEdit.edge.${key}`)}
            </Button>
          ))}
        </div>
      )}
      <EditSlider
        label={label}
        value={edit.padding[edge]}
        min={0}
        max={maxBorder}
        unit=" px"
        cancel={cancel}
        change={(n, end) =>
          change({ ...edit, padding: linked ? allEdges(n) : { ...edit.padding, [edge]: n } }, end)
        }
      />
      <div className="image-edit-presets" role="group" aria-label={t('imageEdit.fill')}>
        {(['transparent', 'white', 'black'] as const).map((fill) => (
          <Button
            key={fill}
            size="small"
            variant="ghost"
            aria-pressed={edit.fill === fill}
            data-state={edit.fill === fill ? 'on' : 'off'}
            onClick={() => change({ ...edit, fill }, true)}
          >
            {fill === 'transparent' ? (
              <TransparencyGridIcon />
            ) : (
              <span className="image-edit-swatch" style={{ backgroundColor: fill }} />
            )}
            {t(`imageEdit.${fill}`)}
          </Button>
        ))}
      </div>
      <div className="image-edit-color-tools">
        <label>
          {t('imageEdit.fill')}
          <Input
            type="color"
            value={
              edit.fill.startsWith('#')
                ? edit.fill.slice(0, 7)
                : edit.fill === 'white'
                  ? '#ffffff'
                  : '#000000'
            }
            onChange={(e) => change({ ...edit, fill: e.currentTarget.value }, true)}
          />
        </label>
        <Button size="small" variant="ghost" onClick={pick}>
          <Crosshair2Icon />
          {t('imageEdit.sample')}
        </Button>
      </div>
    </div>
  );
}

export function ToneOptions({
  edit,
  change,
  cancel,
}: {
  edit: ImageEdits;
  change: ChangeEdit;
  cancel: () => void;
}) {
  return (
    <div className="image-edit-options">
      {(['exposure', 'contrast', 'saturation', 'temperature'] as const).map((key) => {
        const exposure = key === 'exposure';
        const limit = exposure ? 3 : 100;
        return (
          <EditSlider
            key={key}
            label={t(`imageEdit.${key}`)}
            value={edit.tone[key]}
            min={-limit}
            max={limit}
            step={exposure ? 0.1 : 1}
            unit={exposure ? ' EV' : '%'}
            cancel={cancel}
            change={(n, end) => change({ ...edit, tone: { ...edit.tone, [key]: n } }, end)}
          />
        );
      })}
    </div>
  );
}

const markIcons = {
  arrow: ArrowTopRightIcon,
  rectangle: BoxIcon,
  text: FontSizeIcon,
  pen: Pencil2Icon,
  redact: ViewGridIcon,
};
export function MarkOptions({
  drawing,
  choose,
  close,
}: {
  drawing: DrawingTool;
  choose: (d: DrawingTool) => void;
  close: () => void;
}) {
  return (
    <div className="image-edit-options">
      <div className="image-edit-turns">
        {(Object.keys(markIcons) as (keyof typeof markIcons)[]).map((kind) => {
          const Icon = markIcons[kind];
          return (
            <Button
              key={kind}
              variant="ghost"
              size="small"
              aria-pressed={drawing.kind === kind}
              data-state={drawing.kind === kind ? 'on' : 'off'}
              onClick={() => {
                choose({ ...drawing, kind });
                close();
              }}
            >
              <Icon />
              {t(`imageEdit.${kind}`)}
            </Button>
          );
        })}
      </div>
      <div className="image-edit-color-tools">
        <label>
          {t('imageEdit.ink')}
          <Input
            type="color"
            value={drawing.color}
            onChange={(e) => choose({ ...drawing, color: e.currentTarget.value })}
          />
        </label>
        <div className="image-edit-presets">
          {[1, 2, 4].map((weight, i) => (
            <Button
              key={weight}
              size="small"
              variant="ghost"
              aria-label={t('imageEdit.weight', weight)}
              aria-pressed={weight === drawing.weight}
              data-state={weight === drawing.weight ? 'on' : 'off'}
              onClick={() => choose({ ...drawing, weight })}
            >
              <span className="image-edit-stroke" style={{ height: 1 + 2 * i }} />
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function GridOptions({ edit, change }: { edit: ImageEdits; change: ChangeEdit }) {
  const { rows, columns } = edit.grid;
  const total = rows * columns;
  const select = (excluded?: number[]) =>
    change({ ...edit, grid: { ...edit.grid, excluded } }, true);
  const chosen = total - (edit.grid.excluded?.length ?? 0);
  return (
    <div className="image-edit-options">
      <span className="image-edit-caption">{t('imageEdit.grid')}</span>
      <div className="image-edit-presets">
        {[1, ...gridPresets].map((n) => (
          <Button
            size="small"
            variant="ghost"
            key={n}
            aria-pressed={n === rows && n === columns}
            data-state={n === rows && n === columns ? 'on' : 'off'}
            onClick={() => change({ ...edit, grid: { rows: n, columns: n } }, true)}
          >
            {n}×{n}
          </Button>
        ))}
      </div>
      <div className="image-edit-grid-numbers">
        <PixelField
          label={t('imageEdit.rows')}
          value={rows}
          max={8}
          change={(n, end) =>
            change(
              {
                ...edit,
                grid:
                  n === rows
                    ? edit.grid
                    : { ...edit.grid, rows: n, rowCuts: undefined, excluded: undefined },
              },
              end,
            )
          }
        />
        <PixelField
          label={t('imageEdit.columns')}
          value={columns}
          max={8}
          change={(n, end) =>
            change(
              {
                ...edit,
                grid:
                  n === columns
                    ? edit.grid
                    : { ...edit.grid, columns: n, columnCuts: undefined, excluded: undefined },
              },
              end,
            )
          }
        />
      </div>
      {total > 1 && (
        <>
          <div className="image-edit-caption">
            <span>{t('imageEdit.chosenTiles', chosen, total)}</span>
            <Button
              size="small"
              onClick={() =>
                select(chosen === total ? Array.from({ length: total }, (_, i) => i) : undefined)
              }
            >
              {t(chosen === total ? 'imageEdit.clearTiles' : 'imageEdit.allTiles')}
            </Button>
          </div>
          <Disclosure label={t('imageEdit.pickTiles')}>
            <div className="image-edit-tile-list">
              {Array.from({ length: total }, (_, index) => (
                <GridTileButton key={index} grid={edit.grid} index={index} onExclude={select} />
              ))}
            </div>
          </Disclosure>
        </>
      )}
    </div>
  );
}
