import { useRef, useState } from 'react';
import { DotsHorizontalIcon } from '@radix-ui/react-icons';
import { DropdownMenu, IconButton } from '@comfyshop/ui';
import { t } from '../app/i18n';
import { ActionConfirmation } from './action-confirmation';
import type { ConfirmationAction } from './action-confirmation';
import { DeleteButton } from './delete-button';
import { useNotify } from './notify';
import { useAction } from './use-action';
import { editRecordLabel, WorkspaceRecordForm } from './workspace-record-form';
import type { WorkspaceRecordDetails, WorkspaceRecordKind } from './workspace-record-form';

type Action = 'edit' | 'archive' | 'unarchive' | 'delete';

export function WorkspaceRecordMenu({
  kind,
  record,
  canEdit,
  canManage,
  onSave,
  onArchive,
  onDelete,
  onDeleted,
  onRestore,
  size = 'normal',
}: {
  kind: WorkspaceRecordKind;
  record: WorkspaceRecordDetails & { archivedAt: number | null };
  canEdit: boolean;
  canManage: boolean;
  onSave: (value: WorkspaceRecordDetails) => Promise<void>;
  onArchive: (archived: boolean) => Promise<void>;
  onDelete: () => Promise<void>;
  onDeleted: () => void;
  onRestore: () => Promise<void>;
  size?: 'small' | 'normal';
}) {
  const notify = useNotify();
  const trigger = useRef<HTMLButtonElement>(null);
  const requested = useRef<Action | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const { busy, error, run, clearError } = useAction();
  const archived = record.archivedAt !== null;
  const editable = canEdit && !archived;
  if (!editable && !canManage) return null;

  const close = () => setAction(null);
  const restoreFocus = () => trigger.current?.focus({ preventScroll: true });
  let confirmation: ConfirmationAction | undefined;
  if (action === 'archive' || action === 'unarchive') {
    const archive = action === 'archive';
    confirmation = {
      label: t(`${kind}.${action}`),
      prompt: t(archive ? 'projects.archivePrompt' : 'projects.unarchivePrompt', record.name),
      description: t(`${kind}.${action}Description`),
      source: null,
      execute: async () => {
        await onArchive(archive);
        notify(t(archive ? `${kind}.archivedNotice` : `${kind}.unarchivedNotice`));
      },
    };
  }

  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <IconButton ref={trigger} label={t(`${kind}.actions`)} size={size}>
            <DotsHorizontalIcon aria-hidden="true" />
          </IconButton>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="ui-menu"
            align="end"
            sideOffset={8}
            onCloseAutoFocus={(event) => {
              if (!requested.current) return;
              event.preventDefault();
              clearError();
              setAction(requested.current);
              requested.current = null;
            }}
          >
            {editable && (
              <DropdownMenu.Item
                className="ui-menu-item"
                onSelect={() => (requested.current = 'edit')}
              >
                {editRecordLabel(kind)}
              </DropdownMenu.Item>
            )}
            {canManage && (
              <>
                <DropdownMenu.Item
                  className="ui-menu-item"
                  onSelect={() => (requested.current = archived ? 'unarchive' : 'archive')}
                >
                  {t(archived ? `${kind}.unarchive` : `${kind}.archive`)}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  className="ui-menu-item"
                  onSelect={() => (requested.current = 'delete')}
                >
                  {t(`${kind}.delete`)}
                </DropdownMenu.Item>
              </>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {action === 'edit' && (
        <WorkspaceRecordForm
          kind={kind}
          details={record}
          onClose={close}
          restoreFocus={restoreFocus}
          onSave={async (details) => {
            await onSave(details);
            close();
          }}
        />
      )}
      <ActionConfirmation
        action={confirmation}
        busy={busy}
        error={error}
        run={run}
        onClose={close}
        restoreFocus={restoreFocus}
      />
      {action === 'delete' && (
        <DeleteButton
          standalone={{ onClose: close, restoreFocus }}
          label={t(`${kind}.delete`)}
          description={t(`${kind}.deleteDescription`, record.name)}
          done={t(`${kind}.deletedNotice`)}
          undo={() => ({ label: t('executionDialog.undo'), run: onRestore })}
          onDelete={onDelete}
          onDeleted={onDeleted}
        />
      )}
    </>
  );
}
