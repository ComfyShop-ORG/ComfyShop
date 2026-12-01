import { useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@comfyshop/ui';
import type { ApiClient, ProjectResult } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { workspaceKey } from '../../app/workspace-scope';
import { artifactCard, ArtifactDisplay } from '../../components/artifact-collection';
import { BrowseDialog } from '../../components/browse-dialog-content';
import { MediaCollection } from '../../components/media-grid';
import { PageToolbar } from '../../components/page-toolbar';
import { useAction } from '../../components/use-action';
import { useCollectionSelection } from '../../components/use-collection-navigation';

type DeliveryFilters = Pick<
  NonNullable<Parameters<ApiClient['projectDelivery']>[1]>,
  'batch_id' | 'workflow_name' | 'created_from' | 'created_before'
>;

export function ProjectDelivery({
  projectId,
  archived,
  filters,
  picked,
  onPicked,
  onClearBatch,
}: {
  projectId: string;
  archived: boolean;
  filters: DeliveryFilters;
  picked: boolean;
  onPicked: (value: boolean) => void;
  onClearBatch: () => void;
}) {
  const { api, state, workspaceScope, canEditWorkspace } = useWorkspace();
  const queries = useQueryClient();
  const canPick = canEditWorkspace && !archived;
  const [checked, setChecked] = useState<Set<string> | null>(null);
  const { selected, open, close, restoreFocus, fallbackRef } =
    useCollectionSelection<ProjectResult>();
  const action = useAction();
  const baseKey = ['project-delivery', state.userId, ...workspaceKey(workspaceScope), projectId];
  const queryKey = [...baseKey, filters, picked];
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      api.projectDelivery(projectId, { ...filters, picked, cursor: pageParam }, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: filters.batch_id ? 5000 : false,
  });
  const havePicks = picked && query.data?.pages.some((page) => page.items.length > 0);

  function pick(mark: boolean) {
    if (!checked?.size) return;
    void action.run(async () => {
      await api.setProjectPicks(projectId, { artifactIds: [...checked], picked: mark });
      setChecked(null);
      await queries.invalidateQueries({ queryKey: baseKey });
    });
  }

  return (
    <>
      <PageToolbar className="filter-toolbar">
        {filters.batch_id && (
          <Button onClick={onClearBatch}>{t('projectDelivery.clearBatch')}</Button>
        )}
        <Button
          variant={picked ? 'primary' : 'secondary'}
          aria-pressed={picked}
          onClick={() => onPicked(!picked)}
        >
          {t('projectDelivery.filterPicked')}
        </Button>
        {canPick && (
          <Button
            aria-pressed={checked !== null}
            disabled={action.busy}
            onClick={() => {
              action.clearError();
              setChecked(checked ? null : new Set());
            }}
          >
            {t(checked ? 'projectDelivery.stopSelecting' : 'projectDelivery.select')}
          </Button>
        )}
        {checked && (
          <>
            <Button
              variant="primary"
              disabled={!checked.size || action.busy}
              onClick={() => pick(true)}
            >
              {t('projectDelivery.mark', checked.size)}
            </Button>
            <Button disabled={!checked.size || action.busy} onClick={() => pick(false)}>
              {t('projectDelivery.unmark')}
            </Button>
          </>
        )}
        {havePicks && (
          <Button asChild>
            <a download href={api.projectDeliveryArchive(projectId, filters)}>
              {t('projectDelivery.download')}
            </a>
          </Button>
        )}
      </PageToolbar>
      {action.error && (
        <p className="form-error" role="alert">
          {action.error}
        </p>
      )}
      <div ref={fallbackRef} tabIndex={-1}>
        <MediaCollection
          query={query}
          resetKey={JSON.stringify(queryKey)}
          label={t('artifactCollection.outputs')}
          emptyLabel={t(
            picked ? 'projectDelivery.emptyPicked' : 'executionCollection.noResultsYet',
          )}
          view={(artifact) => {
            const card = artifactCard(artifact, checked?.has(artifact.id));
            return {
              ...card,
              disabled: action.busy,
              detail: (
                <>
                  {(artifact.batchRow || artifact.picked) && (
                    <span className="media-card-output">
                      {[artifact.batchRow, artifact.picked && t('projectDelivery.picked')]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  )}
                  {card.detail}
                </>
              ),
            };
          }}
          onOpen={(artifact, source) => {
            if (!checked) {
              open(artifact, source);
              return;
            }
            const next = new Set(checked);
            if (next.has(artifact.id)) next.delete(artifact.id);
            else next.add(artifact.id);
            setChecked(next);
          }}
        />
      </div>
      {selected && (
        <BrowseDialog
          className="result-dialog"
          itemId={selected.id}
          title={selected.filename}
          onClose={close}
          restoreFocus={restoreFocus}
        >
          <div className="collection-scroll">
            <ArtifactDisplay artifact={selected} compare />
          </div>
        </BrowseDialog>
      )}
    </>
  );
}
