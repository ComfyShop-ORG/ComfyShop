import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useWorkspace } from '../../app/use-workspace';
import { workspaceKey } from '../../app/workspace-scope';
import type { WorkspaceTarget } from '../../app/workspace-scope';

export const tvKey = (userId: string | null, target?: WorkspaceTarget) =>
  ['tvs', userId, ...workspaceKey(target)] as const;

export const tvDefaultWorkflowsKey = (userId: string | null, target?: WorkspaceTarget) =>
  [...tvKey(userId, target), 'default-workflows'] as const;

export function useTvDefaultWorkflows(enabled: boolean) {
  const { api, state, workspaceScope } = useWorkspace();
  return useQuery({
    queryKey: tvDefaultWorkflowsKey(state.userId, workspaceScope),
    queryFn: ({ signal }) => api.tvDefaultWorkflows(signal),
    enabled: enabled && !!state.userId,
    staleTime: 0,
    retry: false,
  });
}

export function useTvPages(search: string, archived: boolean, enabled = true) {
  const { api, state, workspaceScope } = useWorkspace();
  return useInfiniteQuery({
    queryKey: [...tvKey(state.userId, workspaceScope), 'list', search, archived],
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => api.tvs({ search, archived, cursor: pageParam }, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}
