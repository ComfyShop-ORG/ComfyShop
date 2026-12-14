import type { KeyboardEvent } from 'react';
import { Button } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import type { ImageSize } from './image-edits';
import { gridBoundaries, gridCells, type Grid, type GridAxis } from './image-edits';

export function GridTileButton({
  grid,
  index,
  onExclude,
}: {
  grid: Grid;
  index: number;
  onExclude: (excluded: number[]) => void;
}) {
  const excluded = grid.excluded ?? [];
  const checked = !excluded.includes(index);
  return (
    <Button
      size="small"
      aria-label={t(
        'imageEdit.tileAt',
        Math.floor(index / grid.columns) + 1,
        (index % grid.columns) + 1,
      )}
      aria-pressed={checked}
      data-state={checked ? 'on' : 'off'}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() =>
        onExclude(checked ? [...excluded, index] : excluded.filter((i) => i !== index))
      }
    >
      {index + 1}
    </Button>
  );
}

export default function GridGuides({
  grid,
  size,
  frame,
  onExclude,
  onMove,
}: {
  grid: Grid;
  onExclude?: (excluded: number[]) => void;
  size: ImageSize;
  frame: ImageSize & { left: number; top: number };
  onMove?: (axis: GridAxis, index: number, pixel: number) => void;
}) {
  function lines(axis: GridAxis) {
    const column = axis === 'columnCuts';
    const extent = column ? size.width : size.height;
    const scale = (column ? frame.width : frame.height) / extent;
    const bounds = gridBoundaries(grid, axis, extent);
    const interactive = !!onMove && extent >= bounds.length - 1;
    return bounds.slice(1, -1).map((pixel, i) => {
      const index = i + 1;
      const min = bounds[index - 1] + 1;
      const max = bounds[index + 1] - 1;
      // 支持选格时，给格子中心的编号留出一半宽度，避免热区挡住按钮。
      const hitSize =
        Math.min(pixel - bounds[index - 1], bounds[index + 1] - pixel) *
        scale *
        (onExclude ? 0.5 : 1);
      const position = (pixel / extent) * 100 + '%';
      function nudge(e: KeyboardEvent) {
        const step = e.shiftKey ? 10 : 1;
        const targets: Record<string, number> = {
          [column ? 'ArrowLeft' : 'ArrowUp']: pixel - step,
          [column ? 'ArrowRight' : 'ArrowDown']: pixel + step,
          Home: min,
          End: max,
        };
        const next = targets[e.key];
        if (next === undefined) return;
        e.preventDefault();
        e.stopPropagation();
        onMove?.(axis, index, next);
      }
      return (
        <div
          key={axis + index}
          data-grid-axis={axis}
          data-grid-index={index}
          className="image-edit-grid-line"
          style={
            column ? { left: position, maxWidth: hitSize } : { top: position, maxHeight: hitSize }
          }
          role={interactive ? 'slider' : undefined}
          tabIndex={interactive ? 0 : undefined}
          aria-hidden={!interactive || undefined}
          aria-label={
            interactive
              ? t(column ? 'imageEdit.columnDivider' : 'imageEdit.rowDivider', index)
              : undefined
          }
          aria-orientation={interactive ? (column ? 'horizontal' : 'vertical') : undefined}
          aria-valuemin={interactive ? min : undefined}
          aria-valuemax={interactive ? max : undefined}
          aria-valuenow={interactive ? pixel : undefined}
          aria-valuetext={interactive ? pixel + ' px' : undefined}
          onKeyDown={interactive ? nudge : undefined}
        />
      );
    });
  }
  const excluded = grid.excluded ?? [];
  return (
    <div className="image-edit-guides" style={frame}>
      {onExclude &&
        gridCells(size, grid).map((cell, index) => {
          const checked = !excluded.includes(index);
          return (
            <div
              key={index}
              className="image-edit-tile"
              data-excluded={!checked}
              style={{
                left: (cell.x / size.width) * 100 + '%',
                top: (cell.y / size.height) * 100 + '%',
                width: (cell.width / size.width) * 100 + '%',
                height: (cell.height / size.height) * 100 + '%',
              }}
            >
              <GridTileButton grid={grid} index={index} onExclude={onExclude} />
            </div>
          );
        })}
      {lines('columnCuts')}
      {lines('rowCuts')}
    </div>
  );
}
