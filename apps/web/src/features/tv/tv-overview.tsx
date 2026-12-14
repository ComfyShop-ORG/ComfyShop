import { useContext } from 'react';
import { useSearchParams } from 'react-router';
import { Tabs } from '@comfyshop/ui';
import { MediaMasonry } from '@comfyshop/media';
import type { MediaRendererProps } from '@comfyshop/media';
import type { Tv } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { ReadOnlyWorkspace } from '../../app/workspace-scope';
import { CardActions } from '../../components/card-actions';
import { EmptyState } from '../../components/collection-status';
import { WorkflowCard } from '../../components/media-cards';
import { TabbedToolbar } from '../../components/page-toolbar';
import { TaskList } from '../../components/task-list';
import { WorkCollection } from '../../components/work-collection';
import type { ReplayAction, Workflow } from '../../domain/types';
import { CollectionTabs, collectionTab } from '../../components/collection-tabs';
import AssetLibraryPage from '../assets/asset-library-page';
import { WorkspaceResults } from '../workspace/workspace-results';
import { TvDocumentHeader } from './tv-document-header';
import { TvPreviewDialog } from './tv-preview-dialog';
import type { useTvDocument } from './use-tv-document';

export type TvOverviewActions = {
  openWorkflow: (workflow: Workflow, source: HTMLElement, options?: { versionId?: string }) => void;
  onReplay: ReplayAction;
};

type WorkflowReference = { id: string; workflow: Workflow };

function WorkflowReferenceCard({ data, ...props }: MediaRendererProps<WorkflowReference>) {
  return <WorkflowCard {...props} data={data.workflow} showVersion />;
}

function TvWorkflows({ tv, openWorkflow }: Pick<TvOverviewActions, 'openWorkflow'> & { tv: Tv }) {
  const actions = useContext(CardActions);
  const items = Object.values(tv.workflows)
    .sort((a, b) => a.name.localeCompare(b.name) || b.version - a.version)
    .map((workflow) => ({ id: workflow.versionId, workflow }));
  if (!items.length) return <EmptyState label={t('workflowCollection.noWorkflowsYet')} />;
  return (
    <CardActions.Provider
      value={{
        ...actions,
        workflowAction: null,
        openWorkflow: (workflow, source) =>
          openWorkflow(workflow, source, { versionId: workflow.versionId }),
      }}
    >
      <MediaMasonry
        items={items}
        resetKey={tv.id}
        label={t('app.workflows')}
        render={WorkflowReferenceCard}
      />
    </CardActions.Provider>
  );
}

export function TvOverview({
  tv,
  document,
  openWorkflow,
  onReplay,
}: TvOverviewActions & { tv: Tv; document: ReturnType<typeof useTvDocument> }) {
  const [params, setParams] = useSearchParams();
  const tab = collectionTab(params.get('tab'));
  return (
    <main className="tv-overview">
      <div className="tv-overview-top">
        <TvDocumentHeader tv={tv} document={document} overview />
      </div>
      <div className="page">
        {tv.description && <p className="muted">{tv.description}</p>}
        <ReadOnlyWorkspace.Provider value>
          <Tabs.Root
            value={tab}
            onValueChange={(value) =>
              setParams(
                { view: 'overview', tab: value },
                { replace: true, preventScrollReset: true },
              )
            }
          >
            <TabbedToolbar
              navigation={
                <CollectionTabs tab={tab} label={t('tv.overview')} group="tv-overview-tabs" />
              }
            >
              <Tabs.Content value="results">
                {tab === 'results' && <WorkspaceResults onReplay={onReplay} tvId={tv.id} />}
              </Tabs.Content>
              <Tabs.Content value="works">
                {tab === 'works' && <WorkCollection scope="mine" tvId={tv.id} />}
              </Tabs.Content>
              <Tabs.Content value="tasks">
                {tab === 'tasks' && (
                  <TaskList openWorkflow={openWorkflow} onReplay={onReplay} tvId={tv.id} />
                )}
              </Tabs.Content>
              <Tabs.Content value="workflows">
                {tab === 'workflows' && <TvWorkflows tv={tv} openWorkflow={openWorkflow} />}
              </Tabs.Content>
              <Tabs.Content value="assets">
                {tab === 'assets' && (
                  <AssetLibraryPage tvId={tv.id} PreviewDialog={TvPreviewDialog} />
                )}
              </Tabs.Content>
            </TabbedToolbar>
          </Tabs.Root>
        </ReadOnlyWorkspace.Provider>
      </div>
    </main>
  );
}
