/** 保留已加载的任务历史分页，另由轻量查询更新排队和执行中的任务。 */
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { ApiError } from '@comfyshop/api-client';
import type { ApiClient, Task } from '@comfyshop/api-client';
import { isTaskActive } from '../domain/types.ts';
import { assetLibraryKey, assetKey } from './asset-queries.ts';
import { workspaceKey } from './workspace-scope.ts';
import type { WorkspaceTarget } from './workspace-scope.ts';

type TaskPage = Awaited<ReturnType<ApiClient['tasks']>>;
type TaskUpdate = Pick<Task, 'id' | 'status' | 'progress' | 'stage' | 'updated'> &
  Partial<Pick<Task, 'error' | 'promptId' | 'media' | 'machineId' | 'machineName'>>;
type Activity = Awaited<ReturnType<ApiClient['taskActivity']>> & {
  updates: Record<string, TaskUpdate | undefined>;
};

/** 有排队或执行中的任务时刷新状态的间隔。 */
export const activePollMs = 2000;

/** 空间始终占一位，个人空间的查询前缀不能匹配到团队和共享空间。 */
export function taskKeys(userId?: string | null, target?: WorkspaceTarget) {
  const space = [userId, workspaceKey(target)[0] ?? null] as const;
  return {
    tasks: ['tasks', ...space],
    activity: ['task-activity', ...space],
    results: ['executions', ...space],
    progress: ['task-progress', ...space],
    machines: ['machines', ...space],
  } as const;
}

/** 单个任务变更只刷新它的进度。工作机变动会影响当前空间内多个任务。 */
export function refreshTaskState(
  queries: QueryClient,
  keys: ReturnType<typeof taskKeys>,
  { taskId, machines }: { taskId?: string; machines?: boolean } = {},
) {
  const progress = taskId ? [...keys.progress, taskId] : keys.progress;
  const affected = [keys.tasks, keys.activity, progress, ...(machines ? [keys.machines] : [])];
  return Promise.all(affected.map((queryKey) => queries.invalidateQueries({ queryKey })));
}

/** 入队后同时刷新任务和已绑定的文件，让资产选择器及当前表单显示最新保存状态。 */
export function refreshSubmittedTask(queries: QueryClient, task: Task, target?: WorkspaceTarget) {
  const { tasks, activity } = taskKeys(task.owner, target);
  const keys: (readonly unknown[])[] = [tasks, activity];
  const ids = new Set(
    Object.values(task.inputValues).flatMap((v) => (v && typeof v === 'object' ? [v.assetId] : [])),
  );
  if (ids.size) {
    keys.push(assetLibraryKey(task.owner, target));
    for (const id of ids) keys.push(assetKey(task.owner, id, target));
  }
  return Promise.all(keys.map((queryKey) => queries.invalidateQueries({ queryKey })));
}

/** 任务列表的筛选：active 为排队或执行中，其余为同名的结束状态。 */
export type TaskFilter = NonNullable<NonNullable<Parameters<ApiClient['tasks']>[0]>['state']>;

type TaskScope = {
  workflowId?: string;
  versionId?: string;
  workspaceScope?: WorkspaceTarget;
  projectId?: string;
  tvId?: string;
  state?: TaskFilter;
  taskId?: string;
};

/** 任务列表、活动和执行结果使用相同的筛选条件，版本留空时覆盖全部版本。 */
export function taskQueries(userId: string | undefined, scope: TaskScope) {
  const { workflowId, versionId, workspaceScope, projectId, tvId, state, taskId } = scope;
  const keys = taskKeys(userId, workspaceScope);
  const filters = {
    workflow_id: workflowId,
    ...(versionId ? { version_id: versionId } : {}),
    ...(projectId ? { project_id: projectId } : {}),
    ...(tvId ? { tv_id: tvId } : {}),
  };
  const params = { ...filters, task_id: taskId };
  return {
    keys,
    filters,
    params,
    history: [...keys.tasks, 'list', state, filters] as const,
    results: [...keys.results, params] as const,
    activity: [...keys.activity, state, params] as const,
  };
}

/** 合并较新的活动更新，保留终态，并避免执行状态从运行退回排队。 */
export function taskWithProgress(task: Task, update?: TaskUpdate): Task {
  if (!update || !isTaskActive(task.status) || update.updated < task.updated) return task;
  if (task.status === 'running' && update.status === 'queued') return task;
  return { ...task, ...update };
}

export function taskHistoryOptions(api: ApiClient, userId: string | undefined, scope: TaskScope) {
  const { history, filters } = taskQueries(userId, scope);
  return infiniteQueryOptions({
    queryKey: history,
    enabled: !!userId,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      api.tasks({ ...filters, state: scope.state, cursor: pageParam }, signal),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/**
 * 按用户、工作流、版本或单个任务创建活动查询。任务移出活动列表时单独读取最终状态。
 * 返回轮询配置。完成执行数变化时刷新对应结果，已加载的任务历史页继续保留。
 */
export function taskActivityOptions(
  api: ApiClient,
  queries: QueryClient,
  userId: string | undefined,
  scope: TaskScope,
) {
  const { taskId, projectId, tvId } = scope;
  const {
    keys,
    history: historyKey,
    results: resultsKey,
    activity: queryKey,
    params,
    filters,
  } = taskQueries(userId, scope);
  const history = () =>
    taskId
      ? []
      : (queries
          .getQueryData<InfiniteData<TaskPage>>(historyKey)
          ?.pages.flatMap((page) => page.items) ?? []);
  return queryOptions({
    queryKey,
    enabled: !!userId,
    queryFn: async ({ signal }): Promise<Activity> => {
      const activity = await api.taskActivity(params, signal);
      const previous = queries.getQueryData<Activity>(queryKey);
      const updates = new Map<string, TaskUpdate>(
        activity.activeTasks.map((task) => [task.id, task]),
      );
      const missing: string[] = [];
      for (const task of history()) {
        if (!isTaskActive(task.status) || updates.has(task.id)) continue;
        // 任务可能在两次轮询之间结束，此时只读取一次最终状态。
        const last = previous?.updates[task.id];
        if (last && !isTaskActive(last.status) && last.updated >= task.updated)
          updates.set(task.id, last);
        else missing.push(task.id);
      }
      const details = await Promise.all(
        missing.map(async (id) => {
          try {
            const task = await api.task(id, signal, tvId);
            return !projectId || task.projectId === projectId ? task : null;
          } catch (error) {
            if (error instanceof ApiError && error.status === 404) return null;
            throw error;
          }
        }),
      );
      signal.throwIfAborted();
      if (details.includes(null))
        void queries.invalidateQueries({
          queryKey: historyKey,
          exact: true,
        });
      for (const detail of details) {
        if (!detail) continue;
        // 结束的任务带上代表成品，未筛选的历史列表不重新分页也能显示结果。
        updates.set(detail.id, {
          id: detail.id,
          status: detail.status,
          progress: detail.progress,
          stage: detail.stage,
          updated: detail.updated,
          error: detail.error,
          promptId: detail.promptId,
          media: detail.media,
          machineId: detail.machineId,
          machineName: detail.machineName,
        });
      }

      const ended =
        previous?.activeTasks.some((task) => !updates.has(task.id)) ||
        details.some((task) => task && !isTaskActive(task.status));
      if (ended)
        void queries.invalidateQueries({
          queryKey: [...keys.tasks, 'list'],
          predicate: ({ queryKey }) => {
            const [, , , , state, scope] = queryKey as typeof historyKey;
            if (state === undefined) return false;
            // 更新当前范围及包含它的列表，不触发其他项目或画布的请求。
            return (Object.keys(filters) as (keyof typeof filters)[]).every(
              (key) => !filters[key] || !scope[key] || filters[key] === scope[key],
            );
          },
        });
      if (previous?.completedExecutions !== activity.completedExecutions)
        void queries.invalidateQueries({ queryKey: resultsKey });
      return { ...activity, updates: Object.fromEntries(updates) };
    },
    refetchInterval: ({ state }) => {
      if (state.data?.activeTasks.length) return activePollMs;
      const pending = history().some((task) =>
        isTaskActive(taskWithProgress(task, state.data?.updates[task.id]).status),
      );
      return pending ? activePollMs : false;
    },
  });
}
