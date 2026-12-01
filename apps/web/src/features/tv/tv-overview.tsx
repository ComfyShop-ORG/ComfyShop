import { useContext } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ArrowLeftIcon } from '@radix-ui/react-icons';
import { Button, Tabs, TabsList } from '@comfyshop/ui';
import { MediaMasonry } from '@comfyshop/media';
import type { MediaRendererProps } from '@comfyshop/media';
import type { Tv } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { tvListPath } from '../../app/tv-route';
import { ReadOnlyWorkspace, ScopedWorkspace } from '../../app/workspace-scope';
import { CardActions } from '../../components/card-actions';
import { EmptyState } from '../../components/collection-status';
import { WorkflowCard } from '../../components/media-cards';
import { TabbedToolbar } from '../../components/page-toolbar';
import { TaskList } from '../../components/task-list';
import { WorkCollection } from '../../components/work-collection';
import type { ReplayAction, Workflow } from '../../domain/types';
import { ActiveMark } from '../../motion';
import AssetLibraryPage from '../assets/asset-library-page';
import { WorkspaceResults } from '../workspace/workspace-results';
import { TvViews } from './tv-editor-toolbar';
import { TvManageMenu } from './tv-manage-menu';
import { TvPreviewDialog } from './tv-preview-dialog';
import { TvSwitchMenu } from './tv-switch-menu';
import type { useTvDocument } from './use-tv-document';

export type TvOverviewActions = {
  openWorkflow: (workflow: Workflow, source: HTMLElement, options?: { versionId?: string }) => void;
  onReplay: ReplayAction;
};

const tabs = [
  { id: 'results', label: t('taskDetails.results') },
  { id: 'works', label: t('workCollection.works') },
  { id: 'tasks', label: t('workspacePage.tasks') },
  { id: 'workflows', label: t('app.workflows') },
  { id: 'assets', label: t('projects.referenceAssets') },
] as const;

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
  const target = useContext(ScopedWorkspace)?.target;
  const [params, setParams] = useSearchParams();
  const tab = tabs.find(({ id }) => id === params.get('tab'))?.id ?? 'results';
  return (
    <main className="page tv-overview">
      <header className="tv-overview-header">
        <Button variant="ghost" size="small" className="tv-back" asChild>
          <Link to={tvListPath(target, tv.archivedAt !== null)} aria-label={t('tv.back')}>
            <ArrowLeftIcon aria-hidden="true" />
            <span className="tv-back-label">{t('tv.back')}</span>
          </Link>
        </Button>
        <TvSwitchMenu document={document} />
        <h1 title={tv.name}>{tv.name}</h1>
        <TvManageMenu document={document} />
        {tv.archivedAt !== null && <span className="form-hint">{t('projects.archived')}</span>}
        <TvViews tvId={tv.id} overview />
      </header>
      {tv.description && <p className="muted">{tv.description}</p>}
      <ReadOnlyWorkspace.Provider value>
        <Tabs.Root
          value={tab}
          onValueChange={(value) =>
            setParams({ view: 'overview', tab: value }, { replace: true, preventScrollReset: true })
          }
        >
          <TabbedToolbar
            navigation={
              <TabsList className="filter-group" aria-label={t('tv.overview')}>
                {tabs.map((item) => (
                  <Tabs.Trigger key={item.id} value={item.id} asChild>
                    <Button variant="ghost">
                      {tab === item.id && <ActiveMark group="tv-overview-tabs" />}
                      {item.label}
                    </Button>
                  </Tabs.Trigger>
                ))}
              </TabsList>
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
    </main>
  );
}
