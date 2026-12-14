import { MediaEditAction } from '../media-editor/media-edit-action';
import { assetEditSource } from '../media-editor/media-edit';
import type { ItemDirection } from '../../data/collection-position';
import type { ComponentType, ReactNode } from 'react';
import { useState } from 'react';
import { flushSync } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { Button } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { BrowseDialog } from '../../components/browse-dialog-content';
import { CollectionStatus } from '../../components/collection-status';
import { DeleteButton } from '../../components/delete-button';
import { DownloadOriginal } from '../../components/download-original';
import { MediaPreview } from '../../components/media-preview';
import {
  useCollectionNavigation,
  useCollectionSelection,
} from '../../components/use-collection-navigation';
import type { CollectionPages } from '../../components/use-collection-navigation';
import { CopyToTeam } from '../workspace/team-switcher';
import { useChangeProjectMaterial } from '../projects/project-queries';
import { AssetLibraryCollection } from './asset-library-collection';
import { assetQuery, useAssetLibraryActions } from './asset-queries';
import type { Asset } from '@comfyshop/api-client';

type AssetPreviewProps = {
  item: Asset;
  pages: CollectionPages<Asset>;
  select: (item: Asset) => void;
  title: string;
  actions: ReactNode;
  onClose: () => void;
  restoreFocus: () => void;
};

function AssetPreviewDialog({ item, pages, select, ...props }: AssetPreviewProps) {
  const [fullscreen, setFullscreen] = useState(false);
  const [arrival, setArrival] = useState<{ id: string; direction: ItemDirection }>();
  const navigation = useCollectionNavigation(pages, item.id, async (next, isCurrent, direction) => {
    if (next.media.kind === 'image') {
      // 等新图可以绘制再切换，翻到分页边界或关闭弹框时也沿用同一次导航检查。
      const image = new Image();
      image.src = next.media.src;
      try {
        await image.decode();
      } catch (cause) {
        throw new Error(t('useCollectionNavigation.couldNotSwitchItemsTryAgain'), { cause });
      }
    }
    if (isCurrent()) {
      setArrival({ id: next.id, direction });
      select(next);
    }
  });
  return (
    <BrowseDialog
      className="result-dialog"
      itemId={item.id}
      navigation={navigation}
      fullscreen={fullscreen}
      onToggleFullscreen={() => setFullscreen(!fullscreen)}
      onEscape={() => {
        if (!fullscreen) return false;
        setFullscreen(false);
        return true;
      }}
      {...props}
    >
      <div className="collection-scroll asset-library-preview">
        <MediaPreview
          key={item.id}
          imageMotion={arrival?.id === item.id ? { direction: arrival.direction } : undefined}
          media={item.media}
          name={item.filename}
          keyboardScope="dialog"
        />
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
  const { selected, select, open, close, fallbackRef, restoreFocus } =
    useCollectionSelection<Asset>();
  const { api, state, workspaceScope, canEditWorkspace } = useWorkspace();
  const [params, setParams] = useSearchParams();
  const linkedId = projectId || tvId ? null : params.get('asset');
  const linked = useQuery(assetQuery(api, state.userId, linkedId, workspaceScope));
  const preview = selected ?? (linked.data?.savedAt != null ? linked.data : null);
  const library = useAssetLibraryActions();
  const changeMaterial = useChangeProjectMaterial();

  function openAsset(asset: Asset, source: HTMLElement) {
    if (tvId && asset.media.video) {
      // TV 视频在点击打开的同一个事件内挂载，供播放器直接启动有声播放。
      flushSync(() => open(asset, source));
    } else open(asset, source);
  }

  function closePreview() {
    close();
    if (linkedId) {
      const next = new URLSearchParams(params);
      next.delete('asset');
      next.delete('space');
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
          projectId={projectId}
          tvId={tvId}
          onUpload={canEditWorkspace && !projectId ? library.upload : undefined}
        >
          {(pages) =>
            preview && (
              <PreviewDialog
                item={preview}
                pages={pages}
                select={select}
                title={preview.filename}
                onClose={closePreview}
                restoreFocus={restoreFocus}
                actions={
                  <>
                    {canEditWorkspace && !projectArchived && (
                      <MediaEditAction
                        key={preview.id}
                        source={assetEditSource(preview)}
                        onSave={async (files) => {
                          const [saved] = await library.saveEdited(files);
                          if (saved && !projectId && !tvId) select(saved);
                        }}
                      />
                    )}
                    <DownloadOriginal media={preview.media} />
                    {!workspaceScope && !projectId && !tvId && (
                      <CopyToTeam source={{ assetId: preview.id }} />
                    )}
                    {canEditWorkspace && !projectArchived && (
                      <DeleteButton
                        label={t(projectId ? 'projects.unlink' : 'assetLibrary.remove')}
                        description={t(
                          projectId
                            ? 'projects.unlinkDescription'
                            : 'assetLibrary.removeConfirmation',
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
            )
          }
        </AssetLibraryCollection>
      </div>
    </>
  );
}
