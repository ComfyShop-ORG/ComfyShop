import { useId, useState } from 'react';
import {
  DismissibleDialog,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  Input,
  TextArea,
} from '@comfyshop/ui';
import { restoreFocusOnClose } from './use-dialog-focus';
import { t } from '../app/i18n';
import { DialogActions } from './dialog-actions';
import { useAction } from './use-action';

export type WorkspaceRecordDetails = { name: string; description: string };
export type WorkspaceRecordKind = 'projects' | 'tv';

export function editRecordLabel(kind: WorkspaceRecordKind) {
  return t(kind === 'tv' ? 'tv.editDetails' : 'projects.edit');
}

export function WorkspaceRecordForm({
  kind,
  details,
  onSave,
  onClose,
  restoreFocus,
}: {
  kind: WorkspaceRecordKind;
  details?: WorkspaceRecordDetails;
  onSave: (value: WorkspaceRecordDetails) => Promise<void>;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const { busy, error, run } = useAction();
  const [name, setName] = useState(details?.name ?? '');
  const [description, setDescription] = useState(details?.description ?? '');
  const id = useId();
  const body = { name: name.trim(), description: description.trim() };
  const unchanged =
    details && body.name === details.name && body.description === details.description;
  const disabled = !body.name || unchanged || busy;
  return (
    <DismissibleDialog onClose={onClose} busy={busy}>
      <DialogContent
        size="form"
        aria-describedby={undefined}
        onCloseAutoFocus={restoreFocusOnClose(restoreFocus)}
        onInteractOutside={(event) => {
          if (busy) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <form
          className="project-form"
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!disabled) void run(() => onSave(body));
          }}
        >
          <div className="compact-dialog-heading">
            <Dialog.Title>{details ? editRecordLabel(kind) : t(`${kind}.create`)}</Dialog.Title>
            <DialogClose label={t('common.close')} disabled={busy} />
          </div>
          <Field label={t(`${kind}.name`)} htmlFor={id}>
            <Input
              id={id}
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={busy}
            />
          </Field>
          <Field label={t('projects.description')} htmlFor={id + '-description'}>
            <TextArea
              id={id + '-description'}
              rows={3}
              maxLength={480}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              disabled={busy}
            />
          </Field>
          <DialogActions busy={busy} error={error}>
            <Button type="submit" variant="primary" disabled={disabled}>
              {details ? t('machinesPage.save') : t(`${kind}.create`)}
            </Button>
          </DialogActions>
        </form>
      </DialogContent>
    </DismissibleDialog>
  );
}
