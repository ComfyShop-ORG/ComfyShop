import { t } from '../app/i18n.ts';
import { useState } from 'react';
import type { CoverUpdate, Execution } from '@comfyshop/api-client';
import { DismissibleDialog, Button, Dialog, DialogClose, DialogContent } from '@comfyshop/ui';
import type { useArtifactPages } from './artifact-collection';
import { CoverPicker } from './cover-picker';
import type { CoverDraft } from './cover-picker';
import { useAction } from './use-action';
import { collectionFeed } from './use-collection-navigation';
import { useDialogFocus } from './use-dialog-focus';

export function CoverDialog({
  title,
  note,
  record,
  artifacts,
  restoreFocus,
  onSave,
  onClose,
}: {
  title: string;
  note?: string;
  record: Pick<Execution, 'id' | 'media' | 'coverImage' | 'coverArtifactId' | 'coverFrameMs'>;
  artifacts: ReturnType<typeof useArtifactPages>;
  restoreFocus: () => void;
  onSave: (body: CoverUpdate) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<CoverDraft>();
  const upload = useAction(t('coverDialog.coverUploadFailed'));
  const save = useAction(t('coverDialog.couldNotSaveTheCover'));
  const busy = upload.busy || save.busy;
  const { titleRef, focusProps } = useDialogFocus(restoreFocus);
  const feed = collectionFeed(artifacts);
  function apply(body: CoverUpdate) {
    void save.run(async () => {
      await onSave(body);
      onClose();
    });
  }
  return (
    <DismissibleDialog onClose={onClose} busy={busy}>
      <DialogContent size="form" {...focusProps}>
        <div className="compact-dialog-heading">
          <Dialog.Title ref={titleRef} tabIndex={-1}>
            {title}
          </Dialog.Title>
          <DialogClose label={t('common.close')} disabled={busy} />
        </div>
        <div className="publish-form">
          <CoverPicker
            {...feed}
            resetKey={`cover:${record.id}`}
            previous={record}
            selected={
              draft ? draft.source.artifactId : record.coverImage ? null : record.coverArtifactId
            }
            media={draft?.media ?? record.coverImage ?? record.media}
            disabled={save.busy}
            upload={upload}
            onChoose={setDraft}
          />
          {artifacts.isError && (
            <div className="inline-status" role="alert">
              {artifacts.error.message}
              <Button size="small" onClick={() => void artifacts.refetch()}>
                {t('app.retry')}
              </Button>
            </div>
          )}
          {note && <p className="form-hint">{note}</p>}
          {save.error && (
            <p className="form-error" role="alert">
              {save.error}
            </p>
          )}
          <div className="compact-dialog-footer">
            <Button
              disabled={busy || !(record.coverImage || record.media?.thumbnail)}
              onClick={() => apply({})}
            >
              {t('coverDialog.restoreDefault')}
            </Button>
            <Button
              variant="primary"
              disabled={busy || !draft}
              onClick={() => draft && apply(draft.source)}
            >
              {save.busy ? t('coverDialog.saving') : t('coverDialog.saveCover')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </DismissibleDialog>
  );
}
