import { useQueryClient } from '@tanstack/react-query';
import { useWorkspace } from '../../app/use-workspace';
import { workspaceKey } from '../../app/workspace-scope';

export function usePromptLibrary() {
  const { api, state, canManageWorkspace, canEditWorkspace, workspaceScope, workspaceTeam } =
    useWorkspace();
  const queries = useQueryClient();
  const queryKey = ['prompts', state.userId, ...workspaceKey(workspaceScope)];
  function refresh() {
    void queries.invalidateQueries({ queryKey });
    if (workspaceTeam)
      void queries.invalidateQueries({ queryKey: ['team-events', state.userId, workspaceTeam.id] });
  }
  return { api, queryKey, refresh, canManageWorkspace, canEditWorkspace, workspaceTeam };
}
