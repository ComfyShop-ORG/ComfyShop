import { useState } from 'react';
import type { TvOutput } from '@comfyshop/api-client';
import { Button } from '@comfyshop/ui';
import { StackIcon } from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import { MediaGrid } from '../../components/media-grid';
import { PickerDialog } from '../../components/picker-dialog';
import { TvPreviewDialog } from './tv-preview-dialog';

export function TvOutputPicker({
  outputs,
  current,
  counter,
  onChoose,
}: {
  outputs: TvOutput[];
  current?: TvOutput;
  counter: string;
  onChoose?: (id: string) => void;
}) {
  const [preview, setPreview] = useState<{ item: TvOutput; trigger: HTMLElement }>();
  const title = t('tv.browseOutputs');
  const primary = (item: TvOutput) =>
    item.media.kind === 'image' ? t('tv.primaryOutput') : t('tv.primaryMaterial');
  return (
    <PickerDialog
      title={title}
      trigger={
        <Button variant="ghost" className="ui-toolbar-action" size="small" aria-label={title}>
          <StackIcon className="ui-toolbar-label" />
          <span aria-live="polite">{counter}</span>
        </Button>
      }
    >
      {(scrollRoot, close) => (
        <>
          <MediaGrid
            label={title}
            resetKey={outputs.map((item) => item.id).join(',')}
            items={outputs}
            scrollRoot={scrollRoot}
            view={(item) => ({
              label: item.filename,
              title: item.filename,
              media: item.media,
              pressed: current?.id === item.id,
              detail: current?.id === item.id ? primary(item) : undefined,
            })}
            onOpen={(item, trigger) => setPreview({ item, trigger })}
          />
          {preview && (
            <TvPreviewDialog
              download
              item={preview.item}
              title={preview.item.filename}
              onClose={() => setPreview(undefined)}
              restoreFocus={() => preview.trigger.focus({ preventScroll: true })}
              actions={
                onChoose && (
                  <Button
                    size="small"
                    variant="primary"
                    disabled={preview.item.id === current?.id}
                    onClick={() => {
                      onChoose(preview.item.id);
                      setPreview(undefined);
                      close();
                    }}
                  >
                    {preview.item.id === current?.id
                      ? primary(preview.item)
                      : preview.item.media.kind === 'image'
                        ? t('tv.setPrimary')
                        : t('tv.useOutput')}
                  </Button>
                )
              }
            />
          )}
        </>
      )}
    </PickerDialog>
  );
}
