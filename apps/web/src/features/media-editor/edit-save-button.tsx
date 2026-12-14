import { Button, DropdownMenu } from '@comfyshop/ui';
import { CheckIcon, ChevronDownIcon, PlusIcon } from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import type { EditSaveMode } from './media-edit';

export function EditSaveButton({
  canvas,
  label,
  short,
  count,
  disabled,
  canCreate = true,
  replaceLabel,
  save,
}: {
  canvas?: boolean;
  label: string;
  short: string;
  count: number;
  disabled: boolean;
  canCreate?: boolean;
  replaceLabel?: string;
  save: (mode: EditSaveMode) => void;
}) {
  const menu = canvas && !!replaceLabel;
  const createLabel = count > 1 ? t('imageEdit.createNodes', count) : t('imageEdit.createNode');
  const title = canvas && !menu ? createLabel : label;
  const button = (
    <Button
      variant="primary"
      disabled={disabled}
      aria-label={title}
      onClick={menu ? undefined : () => save('create')}
    >
      {!menu && <CheckIcon />}
      <span className="media-edit-save-long">{title}</span>
      <span className="media-edit-save-short">{short}</span>
      {menu && <ChevronDownIcon />}
    </Button>
  );
  if (!menu) return button;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{button}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="ui-menu" align="end" sideOffset={4} aria-label={label}>
          <DropdownMenu.Item
            className="ui-menu-item"
            disabled={!canCreate}
            onSelect={() => save('create')}
          >
            <PlusIcon />
            {createLabel}
          </DropdownMenu.Item>
          <DropdownMenu.Item className="ui-menu-item" onSelect={() => save('replace')}>
            <CheckIcon />
            {replaceLabel}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
