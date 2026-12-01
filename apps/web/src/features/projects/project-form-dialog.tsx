import type { Project } from '@comfyshop/api-client';
import { useWorkspace } from '../../app/use-workspace';
import { WorkspaceRecordForm } from '../../components/workspace-record-form';
import { useProjectCache } from './project-queries';

export function ProjectFormDialog({
  project,
  onClose,
  onSaved,
  restoreFocus,
}: {
  project?: Project;
  onClose: () => void;
  onSaved: (project: Project) => void;
  restoreFocus: () => void;
}) {
  const { api } = useWorkspace();
  const cache = useProjectCache();
  return (
    <WorkspaceRecordForm
      kind="projects"
      details={project}
      onClose={onClose}
      restoreFocus={restoreFocus}
      onSave={async (body) => {
        const saved = project
          ? await api.updateProject(project.id, body)
          : await api.createProject(body);
        void cache.save(saved);
        onSaved(saved);
      }}
    />
  );
}
