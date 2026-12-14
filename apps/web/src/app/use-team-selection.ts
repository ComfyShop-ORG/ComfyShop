import { useEffect, useState } from 'react';
import { matchPath, useNavigate } from 'react-router';
import type { Location } from 'react-router';
import { useSession } from './use-workspace';
import { matchTvPath, tvPath } from './tv-route';
import {
  matchProjectsPath,
  projectsPath,
  workspacePath,
  workspaceRoutes,
  workspaceTargetFromPath,
} from './workspace-scope';

const storageKey = 'comfyshop.selectedTeam';
type Selection = { userId: string; teamId: string };

function readSelection(): Selection | null {
  try {
    const value = JSON.parse(
      sessionStorage.getItem(storageKey) ?? 'null',
    ) as Partial<Selection> | null;
    if (typeof value?.userId === 'string' && typeof value.teamId === 'string')
      return { userId: value.userId, teamId: value.teamId };
  } catch {
    // 浏览器可能封锁会话存储。当前页面仍可切换空间。
  }
  return null;
}

export function useTeamSelection({ pathname, search, key }: Location) {
  const navigate = useNavigate();
  const session = useSession();
  const userId = session.data?.user?.id;
  const [selection, setSelection] = useState(readSelection);
  const [handledScopeLink, setHandledScopeLink] = useState<string>();
  const target = workspaceTargetFromPath(pathname);
  const params = new URLSearchParams(search);
  const recordsLink =
    matchProjectsPath(pathname)?.params.projectId || matchTvPath(pathname)?.params.tvId;
  const workspaceLink =
    (pathname === workspacePath(undefined, 'tasks') && params.has('task')) ||
    (pathname === workspacePath(undefined, 'assets') && params.has('asset'));
  const linkedSpace =
    target?.kind !== 'shared' && (recordsLink || workspaceLink) ? params.get('space') : null;
  const scopeLink = userId && linkedSpace ? `${userId}:${key}` : undefined;
  const teamId = selection?.userId === userId ? selection?.teamId : undefined;

  // 带空间的链接只在进入时选择一次，之后由当前空间决定内容。
  if (scopeLink !== handledScopeLink) {
    setHandledScopeLink(scopeLink);
    if (userId && linkedSpace)
      setSelection(linkedSpace === 'personal' ? null : { userId, teamId: linkedSpace });
  } else if (!session.isPending && selection && selection.userId !== userId) {
    setSelection(null);
  }

  useEffect(() => {
    if (session.isPending) return;
    try {
      if (userId && teamId) sessionStorage.setItem(storageKey, JSON.stringify({ userId, teamId }));
      else sessionStorage.removeItem(storageKey);
    } catch {
      // 会话存储可选，团队权限每次由 API 校验。
    }
  }, [session.isPending, userId, teamId]);

  function selectTeam(id?: string) {
    if (!userId) return;
    setSelection(id ? { userId, teamId: id } : null);
    const projects = matchProjectsPath(pathname);
    if (projects || matchTvPath(pathname)) {
      if (target?.kind === 'shared' || id !== teamId)
        void navigate(projects ? projectsPath() : tvPath(), { replace: true });
      return;
    }
    if (linkedSpace && linkedSpace !== (id ?? 'personal')) {
      void navigate(pathname, { replace: true });
      return;
    }
    if (target?.kind !== 'shared') return;
    const linked = matchPath(`${workspaceRoutes.shared}/*`, pathname);
    const tab = linked?.params['*']?.split('/')[0] || undefined;
    void navigate(workspacePath(undefined, tab));
  }

  return { teamId, selectTeam };
}
