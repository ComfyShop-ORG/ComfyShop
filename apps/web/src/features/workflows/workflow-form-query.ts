import { queryOptions } from '@tanstack/react-query';
import type { ApiClient, Machine, ReplaySource } from '@comfyshop/api-client';
import { workspaceKey, type WorkspaceTarget } from '../../app/workspace-scope';
import { missingComfyCatalog } from '../../data/machine-option';

export function workflowFormKey(
  userId: string | null,
  workflowId: string,
  versionId: string,
  target?: WorkspaceTarget,
) {
  return ['workflow-form', userId, workflowId, versionId, ...workspaceKey(target)] as const;
}

export function workflowFormQuery(
  api: ApiClient,
  key: ReturnType<typeof workflowFormKey>,
  machine: Machine | undefined,
  {
    enabled = true,
    replaySource,
    platformManaged = false,
  }: { enabled?: boolean; replaySource?: ReplaySource; platformManaged?: boolean } = {},
) {
  const [, , workflowId, versionId] = key;
  const machineId = machine?.id ?? '';
  const waitingForCatalog = missingComfyCatalog(machine);
  return queryOptions({
    // 已同步的离线工作机仍可读取参数，首次同步前请求输入会返回 409。
    enabled: enabled && (platformManaged || (!!machine && !waitingForCatalog)),
    queryKey: [...key, machineId, replaySource, waitingForCatalog],
    queryFn: ({ signal }) =>
      platformManaged
        ? api.serviceWorkflowForm(workflowId, versionId, signal, replaySource)
        : api.workflowForm(workflowId, versionId, machineId, signal, replaySource),
    retry: false,
  });
}
