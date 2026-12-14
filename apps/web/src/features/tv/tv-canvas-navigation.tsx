import { useState } from 'react';
import {
  DotFilledIcon,
  GearIcon,
  GridIcon,
  QuestionMarkCircledIcon,
  SquareIcon,
} from '@radix-ui/react-icons';
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  IconButton,
  Popover,
  Switch,
  ToggleGroup,
} from '@comfyshop/ui';
import { useReactFlow } from '@xyflow/react';
import {
  CanvasMiniMap,
  CanvasMiniMapToggle,
  CanvasZoomControls,
  FitCanvasButton,
  LocateNodeIcon,
} from '../../components/canvas-navigation';
import { t } from '../../app/i18n';
import { TvCanvasViews } from './tv-canvas-views';
import {
  maxTvZoom,
  minTvZoom,
  TvCanvasZoomMenu,
  tvPrimaryModifier,
  tvZoomCommands,
  type TvZoomAction,
} from './tv-canvas-zoom';
import type { FlowNode } from './tv-graph';
import type { TvCanvasPreferences } from './use-tv-canvas-preferences';
import type { useTvDocument } from './use-tv-document';

const grids = [
  { value: 'dots', label: 'tv.gridDots', Icon: DotFilledIcon },
  { value: 'lines', label: 'tv.gridLines', Icon: GridIcon },
  { value: 'blank', label: 'tv.gridBlank', Icon: SquareIcon },
] as const;

type CanvasSetting = Exclude<keyof TvCanvasPreferences, 'assistantOpen'>;
type CanvasSettings = Pick<TvCanvasPreferences, CanvasSetting> & {
  onChange: <Key extends CanvasSetting>(key: Key, value: TvCanvasPreferences[Key]) => void;
};

function CanvasSettingsContent({
  gridStyle,
  snapToGrid,
  showSelectedWiresOnly,
  showNodeCaptions,
  onChange,
  onEscape,
}: CanvasSettings & {
  onEscape?: () => void;
}) {
  return (
    <Popover.Portal>
      <Popover.Content
        className="ui-menu tv-canvas-settings"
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
          value={gridStyle}
          aria-label={t('tv.gridStyle')}
          className="tv-grid-choices"
          onValueChange={(value) => {
            const choice = grids.find((grid) => grid.value === value);
            if (choice) onChange('gridStyle', choice.value);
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
        <label className="tv-canvas-setting">
          <span>{t('tv.snapToGrid')}</span>
          <Switch checked={snapToGrid} onCheckedChange={(value) => onChange('snapToGrid', value)} />
        </label>
        <label className="tv-canvas-setting">
          <span>{t('tv.showSelectedWiresOnly')}</span>
          <Switch
            checked={showSelectedWiresOnly}
            onCheckedChange={(value) => onChange('showSelectedWiresOnly', value)}
          />
        </label>
        <label className="tv-canvas-setting">
          <span>{t('tv.alwaysShowNodeNamesAndIcons')}</span>
          <Switch
            checked={showNodeCaptions}
            onCheckedChange={(value) => onChange('showNodeCaptions', value)}
          />
        </label>
      </Popover.Content>
    </Popover.Portal>
  );
}

function ShortcutHelp({ editable, onEscape }: { editable: boolean; onEscape?: () => void }) {
  const modifier = tvPrimaryModifier;
  const drag = t('tv.shortcutDrag');
  const view = [
    ...tvZoomCommands.map(({ modifier, key, label }) => ({
      keys: [modifier, key],
      label: t(label),
    })),
    { keys: [t('tv.shortcutMiddle'), drag], label: t('tv.pan') },
    { keys: [t('tv.shortcutWheel')], label: t('tv.shortcutWheelZoom') },
    { keys: [t('tv.zoomSlider')], label: t('tv.shortcutPreciseZoom') },
  ];
  const shortcuts = [
    { keys: ['Ctrl / Space', drag], label: t('tv.shortcutSwitchMode') },
    { keys: [drag], label: t('tv.shortcutMarquee') },
    {
      keys: [modifier === '⌘' ? 'Shift / ⌘' : 'Shift', t('tv.shortcutClick')],
      label: t('tv.shortcutAddSelection'),
    },
    { keys: [modifier, 'A'], label: t('tv.shortcutSelectAll') },
  ];
  if (editable)
    shortcuts.push(
      { keys: ['Alt', drag], label: t('tv.shortcutFreePlacement') },
      { keys: [modifier, 'C / V'], label: t('tv.shortcutClipboard') },
      { keys: [modifier, 'G'], label: t('tv.groupSelection') },
      { keys: [modifier, 'Shift', 'G'], label: t('tv.ungroupSelection') },
      { keys: [modifier, 'Z'], label: t('tv.shortcutUndo') },
      { keys: [modifier, 'Shift', 'Z'], label: t('tv.shortcutRedo') },
      { keys: [modifier, 'Y'], label: t('tv.shortcutRedo') },
      { keys: ['Delete / Backspace'], label: t('tv.shortcutDeleteSelection') },
    );
  shortcuts.push({ keys: ['Esc'], label: t('tv.shortcutClearSelection') });
  if (editable) shortcuts.push({ keys: [t('tv.shortcutMedia')], label: t('tv.shortcutDrop') });

  const doubleClick = t('tv.shortcutDoubleClick');
  const nodes = [{ keys: [doubleClick], label: t('tv.shortcutPreviewMaterial') }];
  if (editable)
    nodes.push(
      { keys: [doubleClick], label: t('tv.shortcutCreateAtPointer') },
      { keys: [doubleClick], label: t('tv.shortcutEditNode') },
      { keys: [modifier, 'Enter'], label: t('tv.shortcutSaveText') },
      { keys: ['Enter / Esc'], label: t('tv.shortcutPinReference') },
      { keys: [drag], label: t('tv.shortcutSortReferences') },
    );
  const timeline = [
    { keys: ['← / →'], label: t('tv.shortcutSeek') },
    { keys: ['Home / End'], label: t('tv.shortcutSeekEnds') },
  ];
  if (editable)
    timeline.push(
      { keys: [modifier, 'B'], label: t('tv.sequence.split') },
      { keys: ['Alt', '← / →'], label: t('tv.shortcutMoveClip') },
      { keys: ['← ↑ ↓ →'], label: t('tv.shortcutTrim') },
      { keys: ['Home / End'], label: t('tv.shortcutTrimEnds') },
    );
  const sections = [
    { title: t('tv.shortcutView'), rows: view },
    { title: t('tv.canvas'), rows: shortcuts },
    { title: t('tv.shortcutNodes'), rows: nodes },
    { title: t('tv.sequence.timeline'), rows: timeline },
  ];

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
        {sections.map(({ title, rows }) => (
          <section key={title} className="tv-shortcut-section">
            <h3>{title}</h3>
            <dl className="tv-shortcuts">
              {rows.map(({ keys, label }) => (
                <div key={keys.join('+') + label}>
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
          </section>
        ))}
      </DialogContent>
    </Dialog.Root>
  );
}

export function TvCanvasNavigation({
  document,
  hasNodes,
  canFocusSelection,
  editable,
  compact,
  settings,
  viewportDuration,
  onZoomCommand,
  onRevealMap,
  onEscape,
}: {
  document: ReturnType<typeof useTvDocument>;
  hasNodes: boolean;
  canFocusSelection: boolean;
  editable: boolean;
  compact: boolean;
  settings?: CanvasSettings;
  viewportDuration: number;
  onZoomCommand: (action: TvZoomAction) => void;
  onRevealMap?: () => void;
  onEscape?: () => void;
}) {
  const [mapOpen, setMapOpen] = useState(false);
  const flow = useReactFlow<FlowNode>();
  const mapVisible = mapOpen && !compact && !onRevealMap;

  const reset = () => void flow.setCenter(0, 0, { zoom: 1, duration: viewportDuration });

  return (
    <nav className="tv-canvas-navigation" aria-label={t('tv.canvasNavigation')}>
      {mapVisible && (
        <CanvasMiniMap
          nodeColor={(node) =>
            node.type === 'group' ? 'var(--color-raised)' : 'var(--color-muted)'
          }
        />
      )}
      <Popover.Root>
        <Popover.Anchor asChild>
          <div className="tv-navigation-controls ui-glass ui-floating" data-compact={compact}>
            <div className="tv-navigation-start">
              {!compact && (
                <>
                  <CanvasMiniMapToggle
                    open={mapVisible}
                    onToggle={() => {
                      onRevealMap?.();
                      setMapOpen(!mapVisible);
                    }}
                  />
                  <TvCanvasViews
                    document={document}
                    editable={editable}
                    duration={viewportDuration}
                  />
                </>
              )}
              <FitCanvasButton disabled={!hasNodes} onFit={() => onZoomCommand('fit')} />
              {canFocusSelection && !compact && (
                <IconButton
                  label={t('tv.focusSelection')}
                  tooltip={t('tv.focusSelection') + ' (Shift + 2)'}
                  aria-keyshortcuts="Shift+2"
                  onClick={() => onZoomCommand('focusSelection')}
                >
                  <LocateNodeIcon aria-hidden="true" />
                </IconButton>
              )}
            </div>
            <div className="tv-navigation-end">
              <CanvasZoomControls minZoom={minTvZoom} maxZoom={maxTvZoom}>
                {(zoom) => (
                  <TvCanvasZoomMenu
                    zoom={zoom}
                    hasNodes={hasNodes}
                    canFocusSelection={canFocusSelection}
                    onCommand={onZoomCommand}
                    onReset={reset}
                  />
                )}
              </CanvasZoomControls>
              {settings && (
                <Popover.Trigger asChild>
                  <IconButton label={t('tv.canvasSettings')}>
                    <GearIcon />
                  </IconButton>
                </Popover.Trigger>
              )}
              <ShortcutHelp editable={editable} onEscape={onEscape} />
            </div>
          </div>
        </Popover.Anchor>
        {settings && <CanvasSettingsContent {...settings} onEscape={onEscape} />}
      </Popover.Root>
    </nav>
  );
}
