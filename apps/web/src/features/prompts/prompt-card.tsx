import { createContext, useContext, useRef } from 'react';
import type { ComponentProps, DragEvent } from 'react';
import { MediaMasonry, type MediaRendererProps } from '@comfyshop/media';
import { CheckIcon, DotsHorizontalIcon, PlusIcon, StarFilledIcon } from '@radix-ui/react-icons';
import type { PromptPreset } from '@comfyshop/api-client';
import { Button, DropdownMenu, IconButton } from '@comfyshop/ui';
import { t } from '../../app/i18n';

type MenuAction = 'duplicate' | 'edit' | 'delete' | 'copy';
type CardActions = {
  canvas?: boolean;
  selected: PromptPreset[];
  busy: boolean;
  canEdit: boolean;
  canManage: boolean;
  onPreview: (item: PromptPreset, trigger: HTMLElement) => void;
  onApply: (item: PromptPreset, trigger: HTMLElement) => void;
  onDrag?: (event: DragEvent<HTMLButtonElement>, item: PromptPreset) => void;
  onSelect: (item: PromptPreset) => void;
  onFavorite: (item: PromptPreset) => void;
  onAction: (item: PromptPreset, action: MenuAction, trigger: HTMLElement) => void;
};
const CardContext = createContext<CardActions | null>(null);

export function PromptGrid({
  feed,
  ...actions
}: CardActions & {
  feed: Omit<ComponentProps<typeof MediaMasonry<PromptPreset>>, 'render'>;
}) {
  return (
    <CardContext.Provider value={actions}>
      <MediaMasonry {...feed} render={PromptCard} />
    </CardContext.Provider>
  );
}

function PromptCard({ data: item }: MediaRendererProps<PromptPreset>) {
  const {
    canvas,
    busy,
    canEdit,
    canManage,
    selected: selection,
    onPreview,
    onApply,
    onDrag,
    onSelect,
    onFavorite,
    onAction,
  } = useContext(CardContext)!;
  const selected = selection.some((entry) => entry.id === item.id);
  const full = selection.length >= 24;
  const trigger = useRef<HTMLButtonElement>(null);
  const requested = useRef<MenuAction>(null);
  const label = t('assetLibrary.preview', item.name);
  const actions: MenuAction[] = ['copy'];
  if (canEdit) actions.push('duplicate');
  if (!item.official && canEdit) actions.push('edit');
  if (!item.official && canManage) actions.push('delete');
  return (
    <article
      className="prompt-card"
      data-prompt-id={item.id}
      aria-label={item.name}
      data-selected={selected || undefined}
    >
      <Button
        variant="ghost"
        className="prompt-card-preview"
        aria-label={label}
        draggable={!!onDrag && !busy}
        onDragStart={onDrag && ((event) => onDrag(event, item))}
        onClick={(event) => onPreview(item, event.currentTarget)}
      >
        <strong title={item.name}>
          {selected && <CheckIcon aria-hidden="true" />}
          {item.favorite && <StarFilledIcon aria-hidden="true" />}
          <span>{item.name}</span>
        </strong>
        <span>{item.content}</span>
      </Button>
      <div className="prompt-card-tools">
        <IconButton
          label={t(canvas ? 'tv.placeResource' : 'prompts.insert')}
          disabled={busy}
          onClick={(event) => onApply(item, event.currentTarget)}
        >
          <PlusIcon />
        </IconButton>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <IconButton ref={trigger} label={t('workflowDialog.moreActions')}>
              <DotsHorizontalIcon />
            </IconButton>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              className="ui-menu"
              align="end"
              sideOffset={4}
              onCloseAutoFocus={(event) => {
                const action = requested.current;
                requested.current = null;
                if (!action || !trigger.current) return;
                if (action !== 'copy') event.preventDefault();
                onAction(item, action, trigger.current);
              }}
            >
              <DropdownMenu.Item
                className="ui-menu-item"
                disabled={busy}
                onSelect={() => onFavorite(item)}
              >
                {t(item.favorite ? 'prompts.unfavorite' : 'prompts.favorite')}
              </DropdownMenu.Item>
              <DropdownMenu.Item
                className="ui-menu-item"
                disabled={full && !selected}
                onSelect={() => onSelect(item)}
              >
                {t(selected ? 'prompts.unselect' : 'prompts.select')}
              </DropdownMenu.Item>
              {actions.map((action) => (
                <DropdownMenu.Item
                  key={action}
                  className="ui-menu-item"
                  onSelect={() => {
                    requested.current = action;
                  }}
                >
                  {action === 'copy' ? t('promptEditor.copy') : t(`prompts.${action}`)}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    </article>
  );
}
