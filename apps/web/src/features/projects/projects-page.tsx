import { useContext, useDeferredValue, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { PlusIcon } from '@radix-ui/react-icons';
import { Button, Tabs, TabsList, VisuallyHidden } from '@comfyshop/ui';
import type { Project } from '@comfyshop/api-client';
import { MediaMasonry } from '@comfyshop/media';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { projectsPath, ScopedWorkspace, workspaceTargetFromPath } from '../../app/workspace-scope';
import { CollectionStatus } from '../../components/collection-status';
import { TabbedToolbar } from '../../components/page-toolbar';
import { ProjectCard, WorkspaceRecordToolbar } from '../../components/workspace-record-list';
import { TaskList } from '../../components/task-list';
import { collectionFeed } from '../../components/use-collection-navigation';
import { WorkCollection } from '../../components/work-collection';
import type { ReplayAction } from '../../domain/types';
import { ActiveMark } from '../../motion';
import { WorkspaceBoundary, WorkspaceAccessStatus } from '../workspace/workspace-boundary';
import { WorkspaceResults } from '../workspace/workspace-results';
import { ProjectBatches } from './project-batches';
import { ProjectFormDialog } from './project-form-dialog';
import { ProjectManageMenu } from './project-manage-menu';
import { ProjectMaterials } from './project-materials';
import { ProjectMenu } from './project-menu';
import { projectKey, useProject, useProjectPages } from './project-queries';
import { WorkflowPicker } from '../catalog/workflow-picker';
import type { OpenWorkflow } from '../catalog/workflow-picker';

const tabs = [
  { id: 'results', label: t('taskDetails.results') },
  { id: 'works', label: t('workCollection.works') },
  { id: 'tasks', label: t('workspacePage.tasks') },
  { id: 'workflows', label: t('app.workflows') },
  { id: 'assets', label: t('projects.referenceAssets') },
] as const;

type ProjectActions = { openWorkflow: OpenWorkflow; onReplay: ReplayAction };

export default function ProjectsPage(props: ProjectActions) {
  const { pathname } = useLocation();
  const { projectId } = useParams();
  const target = workspaceTargetFromPath(pathname);
  const page = projectId ? (
    <ProjectPage key={projectId} id={projectId} {...props} />
  ) : (
    <ProjectList />
  );
  return target?.kind === 'shared' ? (
    <WorkspaceBoundary target={target}>{page}</WorkspaceBoundary>
  ) : (
    page
  );
}

function ProjectList() {
  const { workspaceScope, state, canEditWorkspace } = useWorkspace();
  const scoped = useContext(ScopedWorkspace);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const archived = params.get('archived') === '1';
  const create = useRef<HTMLButtonElement>(null);
  const [creating, setCreating] = useState(false);
  const [text, setText] = useState('');
  const search = useDeferredValue(text.trim());
  const query = useProjectPages({ search, archived });
  const feed = collectionFeed(query);
  const empty = archived ? 'projects.emptyArchived' : 'projects.empty';
  return (
    <main className="page">
      {scoped?.target.kind === 'shared' ? (
        <h1 className="workspace-shared-title">{t('workspaceSharing.ownerTitle', scoped.label)}</h1>
      ) : (
        <VisuallyHidden.Root asChild>
          <h1>{t('projects.title')}</h1>
        </VisuallyHidden.Root>
      )}
      <WorkspaceRecordToolbar
        kind="projects"
        text={text}
        archived={archived}
        setText={setText}
        setArchived={(value) => setParams(value ? { archived: '1' } : {})}
      >
        {canEditWorkspace && (
          <Button ref={create} variant="primary" onClick={() => setCreating(true)}>
            <PlusIcon aria-hidden="true" />
            {t('projects.create')}
          </Button>
        )}
      </WorkspaceRecordToolbar>
      <MediaMasonry
        {...feed}
        label={t('projects.title')}
        loadingLabel={t('common.loading')}
        render={ProjectCard}
        resetKey={JSON.stringify([...projectKey(state.userId, workspaceScope), search, archived])}
      />
      <CollectionStatus
        pending={query.isPending}
        error={query.error}
        empty={!feed.items.length}
        label={t(search ? 'projects.noMatches' : empty)}
        retry={query.refetch}
      />
      {creating && (
        <ProjectFormDialog
          onClose={() => setCreating(false)}
          onSaved={(project) => {
            setCreating(false);
            void navigate(projectsPath(workspaceScope, project.id));
          }}
          restoreFocus={() => create.current?.focus({ preventScroll: true })}
        />
      )}
    </main>
  );
}

function ProjectPage({ id, ...actions }: ProjectActions & { id: string }) {
  const { workspaceScope } = useWorkspace();
  const query = useProject(id);
  if (query.isError || !query.data)
    return (
      <WorkspaceAccessStatus error={query.error}>
        <Button asChild size="small">
          <Link to={projectsPath(workspaceScope)}>{t('projects.title')}</Link>
        </Button>
      </WorkspaceAccessStatus>
    );
  return <ProjectDetail project={query.data} {...actions} />;
}

function ProjectDetail({ project, openWorkflow, onReplay }: ProjectActions & { project: Project }) {
  const { canEditWorkspace, canManageWorkspace } = useWorkspace();
  const archived = project.archivedAt !== null;
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab =
    requested === 'materials'
      ? 'workflows'
      : (tabs.find(({ id }) => id === requested)?.id ?? 'results');
  return (
    <main className="page">
      <div className="project-detail-heading">
        <div className="project-detail-title">
          <ProjectMenu project={project} tab={tab} />
          <h1>{project.name}</h1>
          <ProjectManageMenu project={project} />
        </div>
        {archived && <span className="form-hint">{t('projects.archived')}</span>}
        {project.description && <p className="muted">{project.description}</p>}
      </div>
      <Tabs.Root
        value={tab}
        onValueChange={(value) =>
          setParams({ tab: value }, { replace: true, preventScrollReset: true })
        }
      >
        <TabbedToolbar
          className="project-toolbar"
          actions={
            <>
              <ProjectBatches projectId={project.id} archived={archived} onReplay={onReplay} />
              {canEditWorkspace && !archived && (
                <WorkflowPicker label={t('projects.generate')} primary onSelect={openWorkflow} />
              )}
            </>
          }
          navigation={
            <TabsList className="filter-group" aria-label={t('projects.content')}>
              {tabs.map((item) => (
                <Tabs.Trigger key={item.id} value={item.id} asChild>
                  <Button variant="ghost">
                    {tab === item.id && <ActiveMark group="project-tabs" />}
                    {item.label}
                  </Button>
                </Tabs.Trigger>
              ))}
            </TabsList>
          }
        >
          <Tabs.Content value="results">
            {tab === 'results' && (
              <WorkspaceResults
                projectId={project.id}
                projectArchived={archived}
                onReplay={onReplay}
              />
            )}
          </Tabs.Content>
          <Tabs.Content value="works">
            {tab === 'works' && (
              <WorkCollection
                projectId={project.id}
                scope="mine"
                onReplay={onReplay}
                emptyAction={
                  canManageWorkspace ? (
                    <Button
                      size="small"
                      onClick={() => setParams({ tab: 'results' }, { replace: true })}
                    >
                      {t('workCollection.publishAWorkFromResults')}
                    </Button>
                  ) : null
                }
              />
            )}
          </Tabs.Content>
          <Tabs.Content value="tasks">
            {tab === 'tasks' && (
              <TaskList projectId={project.id} openWorkflow={openWorkflow} onReplay={onReplay} />
            )}
          </Tabs.Content>
          {(['workflows', 'assets'] as const).map((kind) => (
            <Tabs.Content key={kind} value={kind}>
              {tab === kind && <ProjectMaterials project={project} kind={kind} />}
            </Tabs.Content>
          ))}
        </TabbedToolbar>
      </Tabs.Root>
    </main>
  );
}
