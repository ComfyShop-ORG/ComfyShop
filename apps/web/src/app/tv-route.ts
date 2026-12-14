import { matchPath } from 'react-router';
import type { collectionTab } from '../components/collection-tabs';
import { workspacePath, workspaceRoutes } from './workspace-scope';
import type { WorkspaceTarget } from './workspace-scope';

export const tvRoute = '/tv';
export const sharedTvRoute = `${workspaceRoutes.shared}/tv`;

export function tvPath(target?: WorkspaceTarget, tvId?: string) {
  const base = target?.kind === 'shared' ? workspacePath(target, 'tv') : tvRoute;
  return tvId ? `${base}/${encodeURIComponent(tvId)}` : base;
}

export function matchTvPath(pathname: string) {
  return matchPath(`${tvRoute}/:tvId?`, pathname) ?? matchPath(`${sharedTvRoute}/:tvId?`, pathname);
}

export function tvListPath(target?: WorkspaceTarget, archived = false) {
  return tvPath(target) + (archived ? '?archived=1' : '');
}

export function tvOverviewPath(
  tvId: string,
  target?: WorkspaceTarget,
  tab?: ReturnType<typeof collectionTab>,
  task?: string,
) {
  const search = new URLSearchParams({ view: 'overview' });
  if (tab) search.set('tab', tab);
  if (task) search.set('task', task);
  return `${tvPath(target, tvId)}?${search}`;
}
