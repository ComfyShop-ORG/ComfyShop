import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Workflow } from '@comfyshop/api-client';
import { useMachines, useWorkspace } from '../../app/use-workspace';
import { workspaceKey } from '../../app/workspace-scope';
import { machineOption } from '../../data/machine-option';

export function useRunMachines({ worker }: Workflow, selectedMachine?: string | null) {
  const { state, workspaceScope } = useWorkspace();
  const queries = useQueryClient();
  const platformManaged = worker.connection === 'platform';
  const machines = useMachines(!platformManaged);
  const available = (
    platformManaged
      ? []
      : (machines.data?.items.filter(
          (machine) =>
            !machine.revoked &&
            machine.worker.kind === worker.kind &&
            machine.worker.scope === worker.scope,
        ) ?? [])
  ).toSorted((a, b) => Number(b.online) - Number(a.online));
  const defaultMachine = available.find(({ id }) => id === machines.data?.defaultMachineId);
  // 记住当前空间的本次工作机选择，默认工作机设置独立保存。
  const recentKey = [
    'run-machine',
    state.userId,
    worker.kind,
    worker.scope,
    ...workspaceKey(workspaceScope),
  ];
  const recentMachine = useQuery({
    queryKey: recentKey,
    queryFn: () => null as string | null,
    enabled: false,
    staleTime: Infinity,
    gcTime: Infinity,
  }).data;
  const machine =
    available.find(({ id }) => id === (selectedMachine ?? recentMachine)) ??
    defaultMachine ??
    (worker.connection === 'account' && available.length === 1 ? available[0] : undefined);
  return {
    platformManaged,
    machines,
    available,
    machine,
    defaultMachine,
    machineOptions: available.map(machineOption),
    onlineAlternative:
      available.find((item) => item.online && !item.paused) ??
      available.find((item) => item.online),
    rememberMachine: (id: string) => queries.setQueryData(recentKey, id),
  };
}
