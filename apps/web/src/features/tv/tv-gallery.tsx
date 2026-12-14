import { useContext, useDeferredValue, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { PlusIcon } from '@radix-ui/react-icons';
import { IconButton, VisuallyHidden } from '@comfyshop/ui';
import { MediaMasonry } from '@comfyshop/media';
import { t } from '../../app/i18n';
import { tvPath } from '../../app/tv-route';
import { useWorkspace } from '../../app/use-workspace';
import { ScopedWorkspace } from '../../app/workspace-scope';
import { CollectionStatus } from '../../components/collection-status';
import { collectionFeed } from '../../components/use-collection-navigation';
import { WorkspaceRecordForm } from '../../components/workspace-record-form';
import { TvCard, WorkspaceRecordToolbar } from '../../components/workspace-record-list';
import { TvDefaultWorkflowsSettings } from './tv-default-workflows';
import { tvKey, useTvPages } from './tv-queries';

export default function TvGallery() {
  const { api, state, workspaceScope, canEditWorkspace, canManageWorkspace } = useWorkspace();
  const scoped = useContext(ScopedWorkspace);
  const navigate = useNavigate();
  const queries = useQueryClient();
  const key = tvKey(state.userId, workspaceScope);
  const create = useRef<HTMLButtonElement>(null);
  const [creating, setCreating] = useState(false);
  const [params, setParams] = useSearchParams();
  const archived = params.get('archived') === '1';
  const [text, setText] = useState('');
  const search = useDeferredValue(text.trim());
  const query = useTvPages(search, archived);
  const feed = collectionFeed(query);
  return (
    <main className="page">
      {scoped?.target.kind === 'shared' ? (
        <h1 className="workspace-shared-title">{t('workspaceSharing.ownerTitle', scoped.label)}</h1>
      ) : (
        <VisuallyHidden.Root asChild>
          <h1>TV</h1>
        </VisuallyHidden.Root>
      )}
      <WorkspaceRecordToolbar
        kind="tv"
        text={text}
        archived={archived}
        setText={setText}
        setArchived={(value) => setParams(value ? { archived: '1' } : {})}
      >
        {canEditWorkspace && (
          <>
            {canManageWorkspace && <TvDefaultWorkflowsSettings />}
            <IconButton
              responsiveLabel
              ref={create}
              label={t('tv.create')}
              variant="primary"
              onClick={() => setCreating(true)}
            >
              <PlusIcon aria-hidden="true" />
            </IconButton>
          </>
        )}
      </WorkspaceRecordToolbar>
      <MediaMasonry
        {...feed}
        label="TV"
        loadingLabel={t('common.loading')}
        render={TvCard}
        resetKey={JSON.stringify([...key, search, archived])}
      />
      <CollectionStatus
        pending={query.isPending}
        error={query.error}
        empty={!feed.items.length}
        retry={query.refetch}
        label={t(search ? 'tv.noMatches' : archived ? 'tv.emptyArchived' : 'tv.empty')}
      />
      {creating && (
        <WorkspaceRecordForm
          kind="tv"
          onClose={() => setCreating(false)}
          restoreFocus={() => create.current?.focus({ preventScroll: true })}
          onSave={async (body) => {
            const tv = await api.createTv(body);
            queries.setQueryData([...key, tv.id], tv);
            void queries.invalidateQueries({ queryKey: [...key, 'list'] });
            setCreating(false);
            void navigate(tvPath(workspaceScope, tv.id));
          }}
        />
      )}
    </main>
  );
}
