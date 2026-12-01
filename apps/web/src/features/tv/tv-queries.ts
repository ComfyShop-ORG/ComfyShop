import { useInfiniteQuery } from '@tanstack/react-query';
import { useWorkspace } from '../../app/use-workspace';
import { workspaceKey } from '../../app/workspace-scope';
import type { WorkspaceTarget } from '../../app/workspace-scope';

export const tvKey = (userId: string | null, target?: WorkspaceTarget) =>
  ['tvs', userId, ...workspaceKey(target)] as const;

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
