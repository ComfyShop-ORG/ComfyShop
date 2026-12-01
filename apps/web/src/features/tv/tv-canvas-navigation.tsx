import { useState } from 'react';
import {
  Crosshair2Icon,
  DotFilledIcon,
  GearIcon,
  GridIcon,
  QuestionMarkCircledIcon,
  ResetIcon,
  SquareIcon,
  StretchHorizontallyIcon,
} from '@radix-ui/react-icons';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  IconButton,
  Popover,
  ToggleGroup,
  TrackSlider,
} from '@comfyshop/ui';
import type { TvGraph } from '@comfyshop/api-client';
import { radius } from '@comfyshop/tokens';
import { MiniMap, useReactFlow, useStore } from '@xyflow/react';
import { useCustomRadius } from '../../app/display-preferences';
import { t } from '../../app/i18n';
import type { FlowNode } from './tv-graph';

type GridStyle = TvGraph['gridStyle'];
export const minTvZoom = 0.1;
export const maxTvZoom = 4;

const grids = [
  { value: 'dots', label: 'tv.gridDots', Icon: DotFilledIcon },
  { value: 'lines', label: 'tv.gridLines', Icon: GridIcon },
  { value: 'blank', label: 'tv.gridBlank', Icon: SquareIcon },
] as const;

function GridSettings({
  value,
  onChange,
  onEscape,
}: {
  value: GridStyle;
  onChange: (style: GridStyle) => void;
  onEscape: () => void;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <IconButton label={t('tv.canvasSettings')}>
          <GearIcon />
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="ui-menu tv-grid-settings"
          aria-label={t('tv.canvasSettings')}
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          onEscapeKeyDown={onEscape}
        >
          <h2>{t('tv.gridStyle')}</h2>
          <ToggleGroup.Root
            type="single"
            value={value}
            aria-label={t('tv.gridStyle')}
            className="tv-grid-choices"
            onValueChange={(value) => {
              const choice = grids.find((grid) => grid.value === value);
              if (choice) onChange(choice.value);
            }}
          >
            {grids.map(({ value, label, Icon }) => (
              <ToggleGroup.Item value={value} key={value} asChild>
                <Button variant="ghost" size="small">
                  <Icon aria-hidden="true" />
                  {t(label)}
                </Button>
              </ToggleGroup.Item>
            ))}
          </ToggleGroup.Root>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ShortcutHelp({ editable, onEscape }: { editable: boolean; onEscape: () => void }) {
  const modifier = 'Ctrl / Cmd';
  const drag = t('tv.shortcutDrag');
  const shortcuts = [
    { keys: ['Ctrl / Space', drag], label: t('tv.shortcutSwitchMode') },
    { keys: [t('tv.shortcutWheel')], label: t('tv.shortcutWheelZoom') },
    { keys: [t('tv.zoomSlider')], label: t('tv.shortcutPreciseZoom') },
    { keys: [drag], label: t('tv.shortcutMarquee') },
    { keys: ['Shift / Cmd', t('tv.shortcutClick')], label: t('tv.shortcutAddSelection') },
    { keys: [modifier, 'A'], label: t('tv.shortcutSelectAll') },
  ];
  if (editable)
    shortcuts.push(
      { keys: [modifier, 'C / V'], label: t('tv.shortcutClipboard') },
      { keys: [modifier, 'G'], label: t('tv.groupSelection') },
      { keys: [modifier, 'Shift', 'G'], label: t('tv.ungroupSelection') },
      { keys: [modifier, 'Z'], label: t('tv.undo') },
      { keys: [modifier, 'Shift', 'Z'], label: t('tv.redo') },
      { keys: [modifier, 'Y'], label: t('tv.redo') },
      { keys: ['Delete / Backspace'], label: t('tv.shortcutDeleteSelection') },
    );
  shortcuts.push({ keys: ['Esc'], label: t('tv.shortcutClearSelection') });
  if (editable) shortcuts.push({ keys: [t('tv.shortcutMedia')], label: t('tv.shortcutDrop') });

  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <IconButton label={t('tv.shortcuts')}>
          <QuestionMarkCircledIcon />
        </IconButton>
      </Dialog.Trigger>
      <DialogContent
        size="form"
        className="tv-shortcut-dialog"
        aria-describedby={undefined}
        onEscapeKeyDown={onEscape}
      >
        <div className="compact-dialog-heading">
          <Dialog.Title>{t('tv.shortcuts')}</Dialog.Title>
          <DialogClose label={t('common.close')} />
        </div>
        <dl className="tv-shortcuts">
          {shortcuts.map(({ keys, label }) => (
            <div key={keys.join('+')}>
              <dt>
                {keys.map((key, index) => (
                  <span key={key}>
                    {index > 0 && <span className="tv-shortcut-plus">+</span>}
                    <kbd>{key}</kbd>
                  </span>
                ))}
              </dt>
              <dd>{label}</dd>
            </div>
          ))}
        </dl>
      </DialogContent>
    </Dialog.Root>
  );
}

export function TvCanvasNavigation({
  hasNodes,
  editable,
  gridStyle,
  viewportDuration,
  onFit,
  onGridStyle,
  onEscape,
}: {
  hasNodes: boolean;
  editable: boolean;
  gridStyle: GridStyle;
  viewportDuration: number;
  onFit: () => void;
  onGridStyle: (style: GridStyle) => void;
  onEscape: () => void;
}) {
  const [mapOpen, setMapOpen] = useState(false);
  const flow = useReactFlow<FlowNode>();
  const zoom = Math.round(useStore((state) => state.transform[2]) * 100);
  const nodeRadius = Number.parseFloat(useCustomRadius() || radius.default);

  const reset = () => void flow.setCenter(0, 0, { zoom: 1, duration: viewportDuration });

  return (
    <nav className="tv-canvas-navigation" aria-label={t('tv.canvasNavigation')}>
      {mapOpen && (
        <MiniMap<FlowNode>
          ariaLabel={t('tv.miniMap')}
          className="tv-minimap"
          bgColor="var(--color-surface)"
          maskColor="var(--color-overlay)"
          maskStrokeColor="var(--color-muted)"
          maskStrokeWidth={1}
          nodeColor={(node) =>
            node.type === 'group' ? 'var(--color-raised)' : 'var(--color-muted)'
          }
          nodeBorderRadius={nodeRadius}
          onClick={(_, { x, y }) => void flow.setCenter(x, y, { zoom: flow.getZoom() })}
          pannable
          zoomable
        />
      )}
      <div className="tv-navigation-controls ui-glass ui-floating">
        <IconButton
          label={t('tv.miniMap')}
          aria-expanded={mapOpen}
          onClick={() => setMapOpen((open) => !open)}
        >
          <Crosshair2Icon />
        </IconButton>
        <IconButton label={t('tv.resetView')} onClick={reset}>
          <ResetIcon />
        </IconButton>
        <IconButton label={t('canvasView.fit')} disabled={!hasNodes} onClick={onFit}>
          <StretchHorizontallyIcon />
        </IconButton>
        <TrackSlider
          className="tv-zoom-slider"
          label={t('tv.zoomSlider')}
          min={minTvZoom * 100}
          max={maxTvZoom * 100}
          value={zoom}
          onValueChange={(value) => void flow.zoomTo(value / 100)}
          thumbProps={{ 'aria-valuetext': t('canvasView.zoom', zoom) }}
        />
        <output className="tv-zoom-value" aria-hidden="true">
          {zoom}%
        </output>
        {editable && <GridSettings value={gridStyle} onChange={onGridStyle} onEscape={onEscape} />}
        <ShortcutHelp editable={editable} onEscape={onEscape} />
      </div>
    </nav>
  );
}
