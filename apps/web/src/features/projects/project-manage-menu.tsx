import { useNavigate } from 'react-router';
import type { Project } from '@comfyshop/api-client';
import { useWorkspace } from '../../app/use-workspace';
import { projectsPath } from '../../app/workspace-scope';
import { WorkspaceRecordMenu } from '../../components/workspace-record-menu';
import { useProjectCache } from './project-queries';

export function ProjectManageMenu({ project }: { project: Project }) {
  const { api, workspaceScope, canEditWorkspace, canManageWorkspace } = useWorkspace();
  const navigate = useNavigate();
  const cache = useProjectCache();
  return (
    <WorkspaceRecordMenu
      kind="projects"
      record={project}
      canEdit={canEditWorkspace}
      canManage={canManageWorkspace}
      onSave={async (body) => {
        void cache.save(await api.updateProject(project.id, body));
      }}
      onArchive={async (archived) => {
        await cache.save(await api.setProjectArchived(project.id, archived));
      }}
      onDelete={() => api.deleteProject(project.id)}
      onDeleted={() => {
        void navigate(
          {
            pathname: projectsPath(workspaceScope),
            search: project.archivedAt ? '?archived=1' : '',
          },
          { replace: true },
        );
        void cache.remove(project.id);
      }}
      onRestore={async () => {
        await cache.save(await api.restoreProject(project.id));
      }}
    />
  );
}
