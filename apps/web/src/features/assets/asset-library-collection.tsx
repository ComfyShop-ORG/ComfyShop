import { useDeferredValue, useState } from 'react';
import type { ReactNode } from 'react';
import { UploadIcon } from '@radix-ui/react-icons';
import type { Asset } from '@comfyshop/api-client';
import { FileInput, SearchField, Select } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { useMediaQuery } from '../../app/use-media-query';
import { EmptyState } from '../../components/collection-status';
import { MediaCollection } from '../../components/media-grid';
import { useNotify } from '../../components/notify';
import { PageToolbar } from '../../components/page-toolbar';
import { useAction } from '../../components/use-action';
import type { CollectionPages } from '../../components/use-collection-navigation';
import { fileSizeLabel } from '../../data/download';
import { useLibraryAssets } from './asset-queries';

const types = [
  { value: 'all', label: t('assetLibrary.allTypes') },
  { value: 'image', label: t('parameterEditor.image') },
  { value: 'video', label: t('mediaCards.video') },
  { value: 'audio', label: t('mediaCards.audio') },
  { value: 'text', label: t('mediaCards.text') },
  { value: '3d', label: t('mediaCards.dModel') },
] as const;
type Filter = (typeof types)[number]['value'];

export function assetCardView(asset: Asset, picking = false) {
  return {
    label: t(picking ? 'assetLibrary.pick' : 'assetLibrary.preview', asset.filename),
    title: asset.filename,
    media: asset.media,
    detail: fileSizeLabel(asset.size),
  };
}

export function AssetLibraryCollection({
  contentTypes,
  fixedKind,
  scrollRoot,
  onUpload,
  projectId,
  tvId,
  picking,
  onOpen,
  children,
}: {
  contentTypes?: string[];
  fixedKind?: Exclude<Filter, 'all'>;
  scrollRoot?: HTMLElement;
  onUpload?: (file: File) => Promise<void>;
  projectId?: string;
  tvId?: string;
  picking?: boolean;
  onOpen: (asset: Asset, source: HTMLElement) => void;
  children?: (pages: CollectionPages<Asset>) => ReactNode;
}) {
  const [text, setText] = useState('');
  const compact = useMediaQuery('(max-width: 375px)');
  const [kind, setKind] = useState<Filter>('all');
  const [emptyWhenUploadFocused, setEmptyWhenUploadFocused] = useState<boolean | null>(null);
  const upload = useAction();
  const notify = useNotify();
  const search = useDeferredValue(text.trim());
  const { query, resetKey } = useLibraryAssets({
    search,
    kind: fixedKind ?? (kind === 'all' ? undefined : kind),
    content_types: contentTypes,
    project_id: projectId,
    tv_id: tvId,
  });
  const empty =
    search || kind !== 'all'
      ? t('assetLibrary.noMatches')
      : contentTypes || fixedKind
        ? t('assetLibrary.noCompatible')
        : t(tvId ? 'tv.noMaterial' : projectId ? 'projects.noAssets' : 'assetLibrary.empty');
  const uploadError = upload.error && (
    <p className="form-error" role="alert">
      {upload.error}
    </p>
  );
  // 清空搜索时，上一轮筛选的空结果仍可能可见。
  const unfilteredEmpty =
    !contentTypes &&
    !fixedKind &&
    !text &&
    !search &&
    kind === 'all' &&
    query.isSuccess &&
    query.data.pages.every((page) => !page.items.length);
  // 保留有焦点的上传入口，避免列表刷新时替换系统文件选择器关联的 input。
  const showEmpty = emptyWhenUploadFocused ?? unfilteredEmpty;
  const action = onUpload && (
    <FileInput
      variant="inline"
      className={upload.busy ? undefined : 'ui-toolbar-action'}
      aria-label={t('assetLibrary.upload')}
      accept="image/*,video/*,audio/*,.txt,.glb,.raw,.pcm,.mulaw,.ulaw,.alaw"
      disabled={upload.busy}
      onFocus={() => setEmptyWhenUploadFocused(showEmpty)}
      onBlur={() => setEmptyWhenUploadFocused(null)}
      onClick={(event) => event.currentTarget.focus({ preventScroll: true })}
      onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        setEmptyWhenUploadFocused(null);
        if (!file) return;
        void upload.run(async () => {
          await onUpload(file);
          notify(t('assetLibrary.saved'));
        });
      }}
    >
      <UploadIcon aria-hidden="true" />
      <span className="ui-toolbar-label">
        {upload.busy ? t('inputField.uploading') : t('assetLibrary.upload')}
      </span>
    </FileInput>
  );

  return (
    <>
      {!showEmpty && (
        <PageToolbar className="asset-library-tools" standalone={!!scrollRoot}>
          <SearchField
            aria-label={t('assetLibrary.search')}
            placeholder={t(compact ? 'workspaceSearch.title' : 'assetLibrary.search')}
            clearLabel={t('app.clearSearch')}
            value={text}
            maxLength={200}
            onValueChange={setText}
          />
          {!contentTypes && !fixedKind && (
            <Select
              label={t('assetLibrary.kind')}
              compactFilter={kind === 'all'}
              value={kind}
              options={types}
              onValueChange={(value) => setKind(value as Filter)}
            />
          )}
          {action}
        </PageToolbar>
      )}
      {showEmpty ? (
        <EmptyState
          label={empty}
          action={
            <>
              {action}
              {uploadError}
            </>
          }
        />
      ) : (
        <>
          {uploadError}
          <MediaCollection
            query={query}
            resetKey={resetKey}
            scrollRoot={scrollRoot}
            label={t(tvId ? 'projects.referenceAssets' : 'assetLibrary.title')}
            emptyLabel={empty}
            view={(asset) => assetCardView(asset, picking)}
            onOpen={onOpen}
          />
        </>
      )}
      {children?.(query)}
    </>
  );
}
