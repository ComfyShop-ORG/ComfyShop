import { radius } from '@comfyshop/tokens';
import { IconButton, TrackSlider } from '@comfyshop/ui';
import { CornersIcon } from '@radix-ui/react-icons';
import { Background, BackgroundVariant, MiniMap, useReactFlow, useStore } from '@xyflow/react';
import type { MiniMapProps } from '@xyflow/react';
import type { ReactNode } from 'react';
import { useCustomRadius } from '../app/display-preferences';
import { t } from '../app/i18n';

export { Crosshair2Icon as LocateNodeIcon } from '@radix-ui/react-icons';

export const canvasProOptions = { hideAttribution: true };

const gridGap = 48;

/** 粗细网格共用画布原点，缩放只改变格距。 */
export function CanvasGrid({
  gridStyle = 'dots',
  gap = gridGap,
}: {
  gridStyle?: 'dots' | 'lines';
  gap?: number;
}) {
  const zoom = useStore((state) => state.transform[2]);
  const dots = gridStyle === 'dots';
  const variant = dots ? BackgroundVariant.Dots : BackgroundVariant.Lines;
  const majorGap = gridGap * 5;
  const minorSize = 1.2 / zoom;
  const majorSize = 2 / zoom;
  return (
    <>
      <Background
        className="tv-grid-minor"
        variant={variant}
        gap={gap}
        size={minorSize}
        offset={dots ? (minorSize - gap) / 2 : 0}
      />
      <Background
        id="tv-grid-major"
        className="tv-grid-major"
        variant={variant}
        gap={majorGap}
        size={majorSize}
        offset={dots ? (majorSize - majorGap) / 2 : 0}
      />
    </>
  );
}

export function CanvasMiniMap({ nodeColor }: Pick<MiniMapProps, 'nodeColor'>) {
  const flow = useReactFlow();
  const nodeRadius = Number.parseFloat(useCustomRadius() || radius.default);
  return (
    <div className="canvas-minimap-surface ui-glass ui-floating">
      <MiniMap
        className="tv-minimap"
        ariaLabel={t('tv.miniMap')}
        bgColor="var(--color-clear)"
        maskColor="var(--color-overlay)"
        maskStrokeColor="var(--color-muted)"
        maskStrokeWidth={1}
        nodeBorderRadius={nodeRadius}
        nodeColor={nodeColor}
        pannable
        zoomable
        onClick={(_, { x, y }) => void flow.setCenter(x, y, { zoom: flow.getZoom() })}
      />
    </div>
  );
}

export function CanvasMiniMapToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <IconButton label={t('tv.miniMap')} aria-expanded={open} onClick={onToggle}>
      <svg width="15" height="15" viewBox="0 0 15 15" fill="none" aria-hidden="true">
        <path
          d="m1.5 3.5 4-2 4 2 4-2v10l-4 2-4-2-4 2zM5.5 1.5v10M9.5 3.5v10"
          stroke="currentColor"
          strokeLinejoin="round"
        />
      </svg>
    </IconButton>
  );
}

export function FitCanvasButton({ onFit, disabled }: { onFit: () => void; disabled?: boolean }) {
  return (
    <IconButton label={t('canvasView.fit')} disabled={disabled} onClick={onFit}>
      <CornersIcon aria-hidden="true" />
    </IconButton>
  );
}

export function CanvasZoomControls({
  minZoom,
  maxZoom,
  children,
}: {
  minZoom: number;
  maxZoom: number;
  children?: (zoom: number) => ReactNode;
}) {
  const flow = useReactFlow();
  const zoom = useStore((state) => state.transform[2]);
  const percent = zoom * 100;
  const shown = percent < 2 ? Number(percent.toPrecision(2)) : Math.round(percent);
  return (
    <div className="tv-zoom-controls">
      <TrackSlider
        className="tv-zoom-slider"
        label={t('tv.zoomSlider')}
        min={Math.floor(minZoom * 100)}
        max={maxZoom * 100}
        value={Math.round(percent)}
        onValueChange={(value) => void flow.zoomTo(Math.max(minZoom, value / 100))}
        thumbProps={{ 'aria-valuetext': t('canvasView.zoom', shown) }}
      />
      {children ? (
        children(zoom)
      ) : (
        <output className="tv-zoom-value" aria-hidden="true">
          {shown}%
        </output>
      )}
    </div>
  );
}
