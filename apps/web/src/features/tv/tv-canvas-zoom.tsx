import { useRef, useState } from 'react';
import { CheckIcon } from '@radix-ui/react-icons';
import { Button, IconButton, Input, Popover } from '@comfyshop/ui';
import { useReactFlow } from '@xyflow/react';
import { t } from '../../app/i18n';
import { focusOverlayOnOpen } from '../../components/use-dialog-focus';

export const minTvZoom = 0.1;
export const maxTvZoom = 4;

export const tvPrimaryModifier = /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? '⌘' : 'Ctrl';
export const tvZoomCommands = [
  { action: 'zoomIn', label: 'canvasView.zoomIn', modifier: tvPrimaryModifier, key: '+' },
  { action: 'zoomOut', label: 'canvasView.zoomOut', modifier: tvPrimaryModifier, key: '-' },
  { action: 'fit', label: 'canvasView.fit', modifier: tvPrimaryModifier, key: '0' },
  { action: 'focusSelection', label: 'tv.focusSelection', modifier: 'Shift', key: '2' },
] as const;
export type TvZoomAction = (typeof tvZoomCommands)[number]['action'];

export function tvZoomShortcut(event: KeyboardEvent) {
  const primary = event.ctrlKey || event.metaKey;
  if (event.altKey || (!primary && !event.shiftKey)) return;
  const modifier = primary ? tvPrimaryModifier : 'Shift';
  // 数字行的 Shift + 2 在不同键盘上可能产生 @、引号或数字。
  const key = event.code === 'Digit2' ? '2' : event.key === '=' ? '+' : event.key;
  return tvZoomCommands.find((command) => command.modifier === modifier && command.key === key)
    ?.action;
}

export function TvCanvasZoomMenu({
  zoom,
  hasNodes,
  canFocusSelection,
  onCommand,
  onReset,
}: {
  zoom: number;
  hasNodes: boolean;
  canFocusSelection: boolean;
  onCommand: (action: TvZoomAction) => void;
  onReset: () => void;
}) {
  const flow = useReactFlow();
  const [open, setOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const percent = Math.round(zoom * 100);
  const disabled = {
    zoomIn: zoom >= maxTvZoom,
    zoomOut: zoom <= minTvZoom,
    fit: !hasNodes,
    focusSelection: !canFocusSelection,
  };

  function zoomTo(value: number) {
    void flow.zoomTo(value / 100);
    setOpen(false);
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton
          className="tv-zoom-value"
          label={t('canvasView.zoom', percent)}
          tooltip={t('tv.zoomOptions')}
        >
          {percent}%
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="ui-menu tv-zoom-options"
          aria-label={t('tv.zoomOptions')}
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          onOpenAutoFocus={focusOverlayOnOpen}
          onCloseAutoFocus={(event) => {
            // 如果用户已经转向画布或另一个浮层，把焦点留在新位置。
            const active = document.activeElement;
            if (
              active &&
              active !== document.body &&
              event.target instanceof Element &&
              !event.target.contains(active)
            )
              event.preventDefault();
          }}
        >
          <form
            className="tv-zoom-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (input.current) zoomTo(input.current.valueAsNumber);
            }}
          >
            <label>
              <Input
                ref={input}
                type="number"
                inputMode="numeric"
                enterKeyHint="done"
                aria-label={t('tv.zoomPercent')}
                min={minTvZoom * 100}
                max={maxTvZoom * 100}
                required
                defaultValue={percent}
              />
              <span aria-hidden="true">%</span>
            </label>
            <IconButton type="submit" label={t('tv.applyZoom')}>
              <CheckIcon aria-hidden="true" />
            </IconButton>
          </form>
          {tvZoomCommands.map(({ action, label, modifier, key }) => (
            <Popover.Close asChild key={action}>
              <Button
                size="small"
                variant="ghost"
                disabled={disabled[action]}
                onClick={() => onCommand(action)}
              >
                {t(label)}
                <kbd aria-hidden="true">
                  {modifier}
                  {modifier === '⌘' ? ' ' : ' + '}
                  {key}
                </kbd>
              </Button>
            </Popover.Close>
          ))}
          <div className="tv-zoom-presets">
            {[50, 100, 200].map((value) => (
              <Button
                size="small"
                variant="ghost"
                key={value}
                aria-current={zoom === value / 100 ? 'true' : undefined}
                onClick={() => zoomTo(value)}
              >
                {t('tv.zoomTo', value)}
                {zoom === value / 100 && <CheckIcon aria-hidden="true" />}
              </Button>
            ))}
          </div>
          <Popover.Close asChild>
            <Button size="small" variant="ghost" title={t('tv.resetViewHint')} onClick={onReset}>
              {t('tv.resetView')}
            </Button>
          </Popover.Close>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
