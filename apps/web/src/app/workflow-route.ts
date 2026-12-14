import type { Location } from 'react-router';
import type { InputValue, Replay } from '@comfyshop/api-client';
import type { WorkflowFilters } from '../domain/types';
import type { WorkspaceTarget } from './workspace-scope';

const workflowSearchLimit = 120;

export function workflowCatalogSearch(params: URLSearchParams) {
  return [...(params.get('q') ?? '')].slice(0, workflowSearchLimit).join('');
}

export type InpaintDraft = {
  key: string;
  userId: string;
  teamId?: string;
  workflowId: string;
  versionId: string;
  machineId: string;
  inputValues: Record<string, InputValue>;
};

export type WorkflowRouteState = {
  background: Location;
  filters?: WorkflowFilters;
  workspace?: WorkspaceTarget;
  projectId?: string;
  replaySource?: { executionId: string } | { workId: string };
  backSteps?: number;
  inpaintDraft?: InpaintDraft;
};

export function workflowPath(id: string, versionId?: string, view?: 'fullscreen' | 'dialog') {
  const path = '/workflows/' + encodeURIComponent(id);
  const params = new URLSearchParams();
  if (versionId) params.set('version', versionId);
  if (view) params.set('view', view);
  return params.size ? `${path}?${params}` : path;
}

export function workflowLinkWorkspace(search: string): WorkspaceTarget | undefined {
  const params = new URLSearchParams(search);
  const team = params.get('workspace_team');
  const owner = params.get('workspace_owner');
  if (team) return { kind: 'team', id: team };
  if (owner) return { kind: 'shared', id: owner };
}

export function scopedWorkflowPath(path: string, target?: WorkspaceTarget) {
  if (!target) return path;
  const [pathname, query] = path.split('?');
  const params = new URLSearchParams(query);
  params.set(target.kind === 'team' ? 'workspace_team' : 'workspace_owner', target.id);
  return pathname + '?' + params.toString();
}

export const workflowGraphRoute = '/workflows/:workflowId/graph';

export function workflowGraphPath(id: string, versionId: string, target?: WorkspaceTarget) {
  return scopedWorkflowPath(
    `${workflowPath(id)}/graph?${new URLSearchParams({ version: versionId })}`,
    target,
  );
}

/** 作品的分享地址。没有来源版本读取权限时直接展示公开的成品。 */
export function workPath(work: { id: string; workflowId: string }) {
  return `${workflowPath(work.workflowId)}?${new URLSearchParams({ work: work.id })}`;
}

export function workLink(work: { id: string; workflowId: string }) {
  return new URL(workPath(work), window.location.origin).href;
}

export function authorPath(name: string) {
  return '/authors/' + encodeURIComponent(name);
}

export function publicTeamPath(id: string, tab?: 'works') {
  const path = '/teams/' + encodeURIComponent(id);
  return tab ? `${path}?${new URLSearchParams({ tab })}` : path;
}

export function workflowRouteState(location: Location) {
  const state = location.state as WorkflowRouteState | null;
  return location.pathname.startsWith('/workflows/') && state?.background ? state : null;
}

export function workflowReplaySource(replay?: Replay): WorkflowRouteState['replaySource'] {
  if (replay?.sourceExecutionId) return { executionId: replay.sourceExecutionId };
  if (replay?.sourceWorkId) return { workId: replay.sourceWorkId };
}

export function workflowOverlayState(
  background: Location,
  replay?: Replay,
  filters?: WorkflowFilters,
): WorkflowRouteState {
  return {
    background: { ...background, state: null },
    filters,
    replaySource: workflowReplaySource(replay),
  };
}
