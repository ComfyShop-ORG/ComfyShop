import type { ComponentType, ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { UploadIcon } from '@radix-ui/react-icons';
import { Button, FileInput } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { BrowseDialog } from '../../components/browse-dialog-content';
import { CollectionStatus } from '../../components/collection-status';
import { DeleteButton } from '../../components/delete-button';
import { DownloadOriginal } from '../../components/download-original';
import { MediaPreview } from '../../components/media-preview';
import { useNotify } from '../../components/notify';
import { useAction } from '../../components/use-action';
import { useCollectionSelection } from '../../components/use-collection-navigation';
import { CopyToTeam } from '../workspace/team-switcher';
import { useChangeProjectMaterial } from '../projects/project-queries';
import { AssetLibraryCollection } from './asset-library-collection';
import { assetQuery, useAssetLibraryActions } from './asset-queries';
import type { Asset } from '@comfyshop/api-client';

type AssetPreviewProps = {
  item: Asset;
  title: string;
  actions: ReactNode;
  onClose: () => void;
  restoreFocus: () => void;
};

function AssetPreviewDialog({ item, ...props }: AssetPreviewProps) {
  return (
    <BrowseDialog className="result-dialog" itemId={item.id} {...props}>
      <div className="collection-scroll asset-library-preview">
        <MediaPreview media={item.media} name={item.filename} keyboardScope="dialog" />
      </div>
    </BrowseDialog>
  );
}

export default function AssetLibraryPage({
  projectId,
  projectArchived = false,
  tvId,
  PreviewDialog = AssetPreviewDialog,
}: {
  projectId?: string;
  projectArchived?: boolean;
  tvId?: string;
  PreviewDialog?: ComponentType<AssetPreviewProps>;
}) {
  const { selected, open, close, fallbackRef, restoreFocus } = useCollectionSelection<Asset>();
  const { api, state, workspaceScope, canEditWorkspace } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const linkedId = projectId || tvId ? null : params.get('asset');
  const linked = useQuery(assetQuery(api, state.userId, linkedId, workspaceScope));
  const preview = selected ?? (linked.data?.savedAt != null ? linked.data : null);
  const library = useAssetLibraryActions();
  const changeMaterial = useChangeProjectMaterial();
  const upload = useAction();
  const notify = useNotify();

  function openAsset(asset: Asset, source: HTMLElement) {
    if (tvId && asset.media.video) {
      // TV 视频在点击打开的同一个事件内挂载，供播放器直接启动有声播放。
      flushSync(() => open(asset, source));
    } else open(asset, source);
  }

  function closePreview() {
    if (selected) close();
    else if (linkedId) {
      const next = new URLSearchParams(params);
      next.delete('asset');
      setParams(next, { replace: true, preventScrollReset: true });
    }
  }

  return (
    <>
      <div ref={fallbackRef} tabIndex={-1}>
        {linkedId && !preview && (
          <CollectionStatus
            pending={linked.isPending}
            error={linked.error}
            empty
            retry={linked.refetch}
            label={t('workspaceSearch.assetUnavailable')}
            action={
              <Button size="small" onClick={closePreview}>
                {t('common.close')}
              </Button>
            }
          />
        )}
        <AssetLibraryCollection
          onOpen={openAsset}
          error={upload.error}
          projectId={projectId}
          tvId={tvId}
          action={
            canEditWorkspace &&
            !projectId && (
              <FileInput
                variant="inline"
                aria-label={t('assetLibrary.upload')}
                accept="image/*,video/*,audio/*,.glb,.raw,.pcm,.mulaw,.ulaw,.alaw"
                disabled={upload.busy}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  if (!file) return;
                  void upload.run(async () => {
                    await library.upload(file);
                    notify(t('assetLibrary.saved'));
                  });
                }}
              >
                <UploadIcon />
                {upload.busy ? t('inputField.uploading') : t('assetLibrary.upload')}
              </FileInput>
            )
          }
        />
      </div>
      {preview && (
        <PreviewDialog
          item={preview}
          title={preview.filename}
          onClose={closePreview}
          restoreFocus={restoreFocus}
          actions={
            <>
              <DownloadOriginal media={preview.media} />
              {!workspaceScope && !projectId && !tvId && (
                <CopyToTeam source={{ assetId: preview.id }} />
              )}
              {canEditWorkspace && !projectArchived && (
                <DeleteButton
                  label={t(projectId ? 'projects.unlink' : 'assetLibrary.remove')}
                  description={t(
                    projectId ? 'projects.unlinkDescription' : 'assetLibrary.removeConfirmation',
                    preview.filename,
                  )}
                  done={t(projectId ? 'projects.materialRemoved' : 'assetLibrary.removed')}
                  onDelete={() =>
                    projectId
                      ? changeMaterial(projectId, 'assets', preview.id, false)
                      : library.remove(preview.id)
                  }
                  onDeleted={closePreview}
                />
              )}
            </>
          }
        />
      )}
    </>
  );
}
