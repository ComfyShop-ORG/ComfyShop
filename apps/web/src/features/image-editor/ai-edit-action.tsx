import { MagicWandIcon, Pencil2Icon, SizeIcon } from '@radix-ui/react-icons';
import { IconButton, DropdownMenu } from '@comfyshop/ui';
import { t } from '../../app/i18n';

export const inpaintAction = {
  key: 'qwen-inpaint',
  label: 'inpaint.edit',
  Icon: Pencil2Icon,
} as const;
export const outpaintAction = {
  key: 'qwen-outpaint',
  label: 'imageEdit.outpaint',
  Icon: SizeIcon,
} as const;
const actions = [inpaintAction, outpaintAction] as const;

export type AiAction = (typeof actions)[number];

export function AiEditAction({
  disabled,
  choose,
}: {
  disabled: boolean;
  choose: (action: AiAction) => void;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <IconButton size="large" label={t('imageEdit.ai')} disabled={disabled}>
          <MagicWandIcon aria-hidden="true" />
        </IconButton>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="ui-menu" align="end" sideOffset={10}>
          {actions.map((action) => (
            <DropdownMenu.Item
              key={action.key}
              className="ui-menu-item"
              onSelect={() => choose(action)}
            >
              <action.Icon aria-hidden="true" />
              <span>{t(action.label)}</span>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
