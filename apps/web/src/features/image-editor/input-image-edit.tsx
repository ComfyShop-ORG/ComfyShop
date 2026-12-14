import { lazy, useEffect, useRef } from 'react';
import { Pencil2Icon } from '@radix-ui/react-icons';
import { Button } from '@comfyshop/ui';
import type { Asset, TvOutput, WorkflowInput } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { useNotify } from '../../components/notify';
import { assetEditSource } from '../media-editor/media-edit';
import { MediaEditAction, type EditorLauncher } from '../media-editor/media-edit-action';
import type { MaskEditor } from './mask-fields';
import { uploadInputImage } from './image-input';

const MaskSurface = lazy(() =>
  import('./mask-surface').then(({ MaskSurface }) => ({ default: MaskSurface })),
);

export type ImageEditInput = {
  source: Asset | TvOutput;
  field: Pick<WorkflowInput, 'label' | 'acceptedContentTypes'>;
  maxAssetBytes?: number | null;
  size?: 'small' | 'normal';
  disabled?: boolean;
  mask?: MaskEditor;
  onApply: (asset: Asset) => void;
};

export function InputImageEdit({
  source,
  field,
  maxAssetBytes,
  size = 'small',
  disabled,
  launcher,
  mask,
  onApply,
}: ImageEditInput & { launcher?: EditorLauncher }) {
  const { api } = useWorkspace();
  const notify = useNotify();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [source.id]);
  const label = t('imageEdit.title');
  return (
    <MediaEditAction
      key={source.id}
      source={assetEditSource(source)}
      launcher={launcher}
      trigger={
        <Button size={size} disabled={disabled}>
          <Pencil2Icon />
          {label}
        </Button>
      }
      sourceAction={
        mask
          ? {
              label: t('imageEdit.sourceMask'),
              render: ({ image, close }) => (
                <MaskSurface
                  image={image}
                  editor={mask}
                  close={close}
                  onSave={async (file, signal) => {
                    const asset = file ? await uploadInputImage(api, file, signal) : null;
                    signal.throwIfAborted();
                    mask.apply(asset);
                    return true;
                  }}
                />
              ),
            }
          : undefined
      }
      saveToInput
      onSave={async ([file]) => {
        const controller = new AbortController();
        request.current = controller;
        const asset = await uploadInputImage(
          api,
          file,
          controller.signal,
          field.acceptedContentTypes,
          maxAssetBytes,
        );
        controller.signal.throwIfAborted();
        onApply(asset);
        notify(t('imageEdit.replaced', field.label));
      }}
    />
  );
}
