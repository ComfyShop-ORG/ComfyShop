import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Workflow } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { useMachines, useWorkspace } from '../../app/use-workspace';
import { workspaceKey, type WorkspaceTarget } from '../../app/workspace-scope';
import { comfyCatalogHint, missingComfyCatalog } from '../../data/machine-option';

export function useRunMachines(
  { worker }: Pick<Workflow, 'worker'>,
  selectedMachine?: string | null,
) {
  const { state, workspaceScope } = useWorkspace();
  const queries = useQueryClient();
  const platformManaged = worker.connection === 'platform';
  const machines = useMachines(!platformManaged);
  // 记住当前空间的本次工作机选择，默认工作机设置独立保存。
  const recentKey = runMachineKey(state.userId, worker, workspaceScope);
  const recentMachine = useQuery({
    queryKey: recentKey,
    queryFn: () => null as string | null,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  }).data;
  return {
    ...runMachineSelection(worker, machines.data, selectedMachine ?? recentMachine),
    machines,
    rememberMachine: (id: string) => queries.setQueryData(recentKey, id),
  };
}

export function runMachineKey(
  userId: string | null,
  worker: Workflow['worker'],
  workspaceScope?: WorkspaceTarget,
) {
  return ['run-machine', userId, worker.kind, worker.scope, ...workspaceKey(workspaceScope)];
}

export function runMachineSelection(
  worker: Workflow['worker'],
  machines: ReturnType<typeof useMachines>['data'],
  selectedMachine?: string | null,
) {
  const platformManaged = worker.connection === 'platform';
  const available = (
    platformManaged
      ? []
      : (machines?.items.filter(
          (machine) =>
            !machine.revoked &&
            machine.worker.kind === worker.kind &&
            machine.worker.scope === worker.scope,
        ) ?? [])
  ).toSorted((a, b) => Number(b.online) - Number(a.online));
  const defaultMachine = available.find(({ id }) => id === machines?.defaultMachineId);
  // 用户已指定工作机时，离线、撤销或移除都不能把这次提交转给其他工作机。
  const machine = selectedMachine
    ? available.find(({ id }) => id === selectedMachine)
    : (defaultMachine ??
      (worker.connection === 'account' && available.length === 1 ? available[0] : undefined));
  const alternatives = available.filter(
    (item) =>
      item.id !== machine?.id &&
      item.online &&
      item.comfyStatus !== 'unreachable' &&
      !missingComfyCatalog(item),
  );
  const catalogHint = comfyCatalogHint(machine);
  const comfyQueueHint =
    machine?.online && machine.comfyStatus === 'unreachable' && !catalogHint
      ? t('runForm.comfyUnreachableQueue')
      : '';
  return {
    platformManaged,
    available,
    machine,
    defaultMachine,
    alternativeMachine: alternatives.find((item) => !item.paused) ?? alternatives[0],
    catalogHint,
    comfyQueueHint,
  };
}
