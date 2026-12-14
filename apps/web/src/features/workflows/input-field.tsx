import { ReferencePreview } from './reference-fields';
import { t } from '../../app/i18n.ts';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardIcon, Cross2Icon, UploadIcon } from '@radix-ui/react-icons';
import { Button, Disclosure, Field, FileInput, IconButton } from '@comfyshop/ui';
import type { Asset, InputValue, WorkflowInput } from '@comfyshop/api-client';
import { useWorkspace } from '../../app/use-workspace';
import { createRequestId } from '../../data/request-id';
import { fileSizeLabel } from '../../data/download';
import { MediaPreview } from '../../components/media-preview';
import { MediaCardContent } from '../../components/media-cards';
import { useNotify } from '../../components/notify';
import { useAction } from '../../components/use-action';
import { AssetLibraryPicker } from '../assets/asset-library-picker';
import { assetQuery, useAssetLibraryActions } from '../assets/asset-queries';
import { ParameterValueField, type ParameterPromptOptions } from './parameter-value-field';
import { assetInputLabels, isAssetInput } from './parameter-layout';
import type { ParameterRow } from './parameter-layout';
import type { MaskEditor } from '../image-editor/mask-fields';

import { InputImageEdit } from '../image-editor/input-image-edit';
import { workspaceKey } from '../../app/workspace-scope';

const assetExtensions: Record<string, string[]> = {
  'image/bmp': ['.bmp'],
  'image/avif': ['.avif'],
  'image/tiff': ['.tif', '.tiff'],
  'video/quicktime': ['.mov'],
  'video/x-matroska': ['.mkv'],
  'video/x-m4v': ['.m4v'],
  'audio/aac': ['.aac'],
  'audio/flac': ['.flac'],
  'audio/mp4': ['.m4a'],
  'audio/mpeg': ['.mp3'],
  'audio/wav': ['.wav'],
  'audio/ogg': ['.ogg', '.opus'],
  'audio/x-matroska': ['.mka'],
  'audio/x-pcm': ['.raw', '.pcm'],
  'audio/x-mulaw': ['.mulaw', '.ulaw'],
  'audio/x-alaw': ['.alaw'],
  'model/gltf-binary': ['.glb'],
};

function AssetInput({
  field,
  id,
  kind,
  value,
  sharedAsset,
  issueId,
  mask,
  maxAssetBytes,
  disabled,
  compact,
  disableImageEdit,
  assetActions,
  onChange,
  onBusy,
}: {
  field: WorkflowInput;
  id: string;
  kind: keyof typeof assetInputLabels;
  value: InputValue;
  sharedAsset?: Asset;
  issueId?: string;
  mask?: MaskEditor;
  maxAssetBytes?: number | null;
  disabled?: boolean;
  compact?: boolean;
  disableImageEdit?: boolean;
  assetActions?: ReactNode;
  onChange: (value: InputValue) => void;
  onBusy: (id: string, busy: boolean) => void;
}) {
  const { api, state, workspaceScope, canEditWorkspace } = useWorkspace();
  const queries = useQueryClient();
  const library = useAssetLibraryActions();
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const assetId = value && typeof value === 'object' ? value.assetId : null;
  const save = useAction(undefined, assetId ?? '');
  const asset = useQuery({
    ...assetQuery(api, state.userId, assetId, workspaceScope),
    enabled: !!assetId && !sharedAsset,
  });
  const selected = sharedAsset ?? asset.data;
  const compactPreview = compact && selected && !mask;
  const message = error || save.error || (sharedAsset || issueId ? null : asset.error?.message);
  const contentTypes = field.acceptedContentTypes;
  const accept = contentTypes.flatMap((mime) => [mime, ...(assetExtensions[mime] ?? [])]).join(',');
  const imageFormats = contentTypes
    .filter((mime) => mime.startsWith('image/'))
    .map((mime) => (mime === 'image/webp' ? 'WebP' : mime.slice('image/'.length).toUpperCase()))
    .join(', ');
  const formatsId =
    (kind === 'image' && imageFormats) || !contentTypes.length ? `${id}-formats` : undefined;
  const inputDisabled = disabled || busy || save.busy || !contentTypes.length;
  const acceptsImages = !!imageFormats;

  function changeAsset(next: { assetId: string } | null) {
    if (mask?.assetId && assetId && next?.assetId !== assetId) mask.replaceImage(next);
    else onChange(next);
  }

  function select(next: Asset, processed = false) {
    queries.setQueryData(assetQuery(api, state.userId, next.id, workspaceScope).queryKey, next);
    setError('');
    if (
      processed &&
      mask?.assetId &&
      selected?.media.width &&
      selected.media.height &&
      selected.media.width === next.media.width &&
      selected.media.height === next.media.height
    )
      onChange({ assetId: next.id });
    else {
      changeAsset({ assetId: next.id });
      if (processed && mask?.assetId && next.id !== assetId) notify(t('imageEdit.maskReset'));
    }
  }

  async function upload(file: File) {
    if (inputDisabled || controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    onBusy(field.id, true);
    setError('');
    try {
      if (maxAssetBytes != null && file.size > maxAssetBytes)
        throw new Error(t('inputField.assetSizeLimit', fileSizeLabel(maxAssetBytes)));
      const uploaded = await api.uploadAsset(file, createRequestId(), request.signal);
      if (request.signal.aborted) return;
      if (!contentTypes.includes(uploaded.contentType))
        throw new Error(t('inputField.theFileTypeDoesNotMatch', field.label));
      select(uploaded);
    } catch (error) {
      if (request.signal.aborted) return;
      const reason = error instanceof Error ? error.message : t('inputField.selectTheAssetAgain');
      setError(t('inputField.couldNotUpload', file.name, reason));
    } finally {
      controller.current = null;
      setBusy(false);
      onBusy(field.id, false);
    }
  }

  async function pasteImage() {
    try {
      for (const item of await navigator.clipboard.read()) {
        const mime = item.types.find(
          (type) => contentTypes.includes(type) && type.startsWith('image/'),
        );
        if (!mime) continue;
        const blob = await item.getType(mime);
        if (fileInput.current?.isConnected)
          await upload(
            new File([blob], `clipboard.${mime.slice('image/'.length)}`, { type: mime }),
          );
        return;
      }
      setError(t('inputField.noClipboardImage'));
    } catch {
      setError(t('inputField.pasteImageHelp'));
      fileInput.current?.focus();
    }
  }

  const imageEdit = !disableImageEdit &&
    acceptsImages &&
    selected?.media.kind === 'image' &&
    canEditWorkspace && (
      <InputImageEdit
        key={JSON.stringify([state.userId, ...workspaceKey(workspaceScope), id])}
        source={selected}
        size={compactPreview ? 'normal' : 'small'}
        field={field}
        maxAssetBytes={maxAssetBytes}
        disabled={inputDisabled}
        mask={mask}
        onApply={(next) => select(next, true)}
      />
    );

  const controls = (
    <>
      {formatsId && (
        <p className="form-hint" id={formatsId}>
          {contentTypes.length
            ? t('inputField.supportedImageFormats', imageFormats)
            : t('inputField.noSupportedFormats')}
        </p>
      )}
      <FileInput
        ref={fileInput}
        id={id}
        aria-label={field.label}
        aria-keyshortcuts={acceptsImages ? 'Control+V Meta+V' : undefined}
        aria-invalid={issueId ? true : undefined}
        aria-describedby={[issueId, formatsId].filter(Boolean).join(' ') || undefined}
        accept={accept}
        disabled={inputDisabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void upload(file);
        }}
      >
        <UploadIcon />
        {busy
          ? t('inputField.uploading')
          : assetId
            ? t('inputField.replaceAsset')
            : assetInputLabels[kind]}
      </FileInput>
      <div className="ui-action-row">
        {acceptsImages && typeof navigator.clipboard?.read === 'function' && (
          <Button
            size="small"
            variant="ghost"
            disabled={inputDisabled}
            onClick={() => void pasteImage()}
          >
            <ClipboardIcon />
            {t('inputField.pasteImage')}
          </Button>
        )}
        <AssetLibraryPicker
          field={field.label}
          contentTypes={contentTypes}
          disabled={inputDisabled}
          onSelect={select}
        />
        {!sharedAsset && selected && (
          <Button
            size="small"
            variant="ghost"
            aria-disabled={busy || save.busy || !!selected.savedAt}
            onClick={() => {
              if (busy || selected.savedAt) return;
              void save.run(async () => {
                const saved = await library.save(selected.id);
                if (saved && saved.id !== selected.id) select(saved, true);
                notify(t('assetLibrary.saved'));
              });
            }}
          >
            {t(selected.savedAt ? 'assetLibrary.saved' : 'assetLibrary.save')}
          </Button>
        )}
      </div>
    </>
  );

  return (
    <div
      className="asset-input"
      onPaste={(event) => {
        if (inputDisabled || !acceptsImages || !event.currentTarget.contains(event.target as Node))
          return;
        const file =
          Array.from(event.clipboardData.files).find(({ type }) => type.startsWith('image/')) ??
          Array.from(event.clipboardData.items)
            .find(({ kind, type }) => kind === 'file' && type.startsWith('image/'))
            ?.getAsFile();
        if (!file) return;
        event.preventDefault();
        void upload(file);
      }}
    >
      {selected && (
        <div className={compactPreview ? 'asset-preview reference-asset' : 'asset-preview'}>
          <ReferencePreview>
            {compactPreview ? (
              <MediaCardContent media={selected.media} width={96} />
            ) : (
              <MediaPreview media={selected.media} name={selected.filename} />
            )}
          </ReferencePreview>
          <div className="asset-caption">
            <span title={selected.filename}>
              {error ? t('inputField.currentAsset', selected.filename) : selected.filename}
            </span>
            {assetActions}
            {!compactPreview && imageEdit}
            <IconButton
              label={t('inputField.remove', field.label)}
              disabled={disabled || busy || save.busy}
              onClick={() => {
                setError('');
                changeAsset(null);
              }}
            >
              <Cross2Icon />
            </IconButton>
          </div>
        </div>
      )}
      {compactPreview ? (
        <div className={imageEdit ? 'reference-asset-controls' : undefined}>
          {imageEdit}
          <Disclosure
            className="reference-asset-options"
            label={t('inputField.assetOptions')}
            disabled={busy || disabled}
          >
            <div className="asset-input reference-asset-settings">
              <div className="asset-preview">
                <MediaPreview media={selected.media} name={selected.filename} />
              </div>
              {controls}
            </div>
          </Disclosure>
        </div>
      ) : (
        controls
      )}
      {message && (
        <p className="form-error" role="alert">
          {message}
        </p>
      )}
    </div>
  );
}

export function InputField({
  field: row,
  id = `input-${row.id}`,
  value,
  sharedAsset,
  issue,
  mask,
  maxAssetBytes,
  disabled,
  compact,
  disableImageEdit,
  assetActions,
  prompt,
  onChange,
  onBusy,
}: {
  field: ParameterRow;
  id?: string;
  value: InputValue;
  sharedAsset?: Asset;
  issue?: string;
  mask?: MaskEditor;
  maxAssetBytes?: number | null;
  disabled?: boolean;
  compact?: boolean;
  disableImageEdit?: boolean;
  assetActions?: ReactNode;
  prompt?: ParameterPromptOptions;
  onChange: (value: InputValue) => void;
  onBusy: (id: string, busy: boolean) => void;
}) {
  const field = { ...row, label: row.displayName || row.label };
  const issueId = issue ? `${id}-issue` : undefined;
  const help = row.help ?? undefined;
  return (
    <>
      {isAssetInput(field.kind) ? (
        <Field
          label={field.label}
          htmlFor={compact && value ? undefined : id}
          detail={!field.primary ? field.nodeTitle : undefined}
          help={help}
          helpLabel={t('common.fieldHelp', field.label)}
        >
          <AssetInput
            field={field}
            id={id}
            kind={field.kind}
            value={value}
            sharedAsset={sharedAsset}
            issueId={issueId}
            mask={mask}
            maxAssetBytes={maxAssetBytes}
            disabled={disabled}
            compact={compact}
            disableImageEdit={disableImageEdit}
            assetActions={assetActions}
            onChange={onChange}
            onBusy={onBusy}
          />
        </Field>
      ) : (
        <ParameterValueField
          field={field}
          id={id}
          help={help}
          value={value}
          issueId={issueId}
          prompt={prompt}
          disabled={disabled}
          onChange={onChange}
        />
      )}
      {issue && (
        <p className="form-error" role="alert" id={issueId}>
          {issue}
        </p>
      )}
    </>
  );
}
