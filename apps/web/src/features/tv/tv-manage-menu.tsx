import { useNavigate } from 'react-router';
import { tvListPath } from '../../app/tv-route';
import { useWorkspace } from '../../app/use-workspace';
import { WorkspaceRecordMenu } from '../../components/workspace-record-menu';
import type { useTvDocument } from './use-tv-document';

export function TvManageMenu({ document }: { document: ReturnType<typeof useTvDocument> }) {
  const { api, workspaceScope, canEditWorkspace, canManageWorkspace } = useWorkspace();
  const navigate = useNavigate();
  const tv = document.data;
  if (!tv) return null;
  return (
    <WorkspaceRecordMenu
      kind="tv"
      record={{
        ...tv,
        name: document.document?.name ?? tv.name,
        description: document.document?.description ?? tv.description ?? '',
      }}
      canEdit={canEditWorkspace}
      canManage={canManageWorkspace}
      size="small"
      onSave={document.saveDetails}
      onArchive={async (archived) => {
        await document.flush();
        await document.updateCache(await api.setTvArchived(tv.id, archived));
      }}
      onDelete={async () => {
        await document.flush();
        await api.deleteTv(tv.id);
      }}
      onDeleted={() => {
        void navigate(tvListPath(workspaceScope, tv.archivedAt !== null), { replace: true });
        document.removeFromCache();
      }}
      onRestore={async () => {
        await document.updateCache(await api.restoreTv(tv.id));
      }}
    />
  );
}
