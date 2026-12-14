import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QueryClient } from '@tanstack/react-query';
import { createApiClient } from '@comfyshop/api-client';
import type { Task } from '@comfyshop/api-client';
import type { WorkspaceTarget } from './workspace-scope.ts';
import {
  refreshTaskState,
  taskKeys,
  taskQueries,
  taskActivityOptions,
  taskHistoryOptions,
  taskWithProgress,
} from './task-queries.ts';

const active: Task = {
  id: 'old-active',
  owner: 'owner',
  workflowId: 'workflow',
  versionId: 'version',
  workflowName: '工作流',
  executionCount: 2,
  status: 'running',
  progress: 10,
  machineId: 'machine',
  machineName: '工作机',
  cloudCancel: null,
  worker: {
    kind: 'comfyui',
    label: 'ComfyUI',
    connection: 'machine',
    scope: null,
    tracksTakeover: false,
    importsReference: false,
  },
  stage: 'executing',
  error: null,
  promptId: null,
  started: 1,
  updated: 10,
  inputValues: {},
  sourceExecutionId: null,
  sourceWorkId: null,
  projectId: null,
  media: null,
};

await test('activity polls keep cursor pages, refresh results on completion, and reconcile terminal tasks once', async () => {
  let progress = 10;
  let completedExecutions = 0;
  let activeVisible = true;
  let deleted = false;
  const calls: string[] = [];
  const api = createApiClient('http://local.test', (url) => {
    const request = new URL(url instanceof Request ? url.url : url);
    calls.push(request.pathname);
    if (request.pathname.endsWith('/activity')) {
      assert.equal(request.searchParams.get('workflow_id'), 'workflow');
      return Promise.resolve(
        Response.json({
          activeTasks: activeVisible
            ? [{ id: active.id, status: active.status, progress, stage: active.stage, updated: 11 }]
            : [],
          completedExecutions,
        }),
      );
    }
    assert.equal(request.pathname, '/api/v1/tasks/old-active');
    if (deleted) return Promise.resolve(Response.json({ detail: '任务不存在' }, { status: 404 }));
    return Promise.resolve(
      Response.json({
        ...active,
        machineName: '渲染工作机',
        status: 'failed',
        error: '工作机连接中断',
        updated: 12,
      }),
    );
  });
  const queries = new QueryClient();
  const history = taskHistoryOptions(api, 'owner', { workflowId: 'workflow' });
  const activity = taskActivityOptions(api, queries, 'owner', { workflowId: 'workflow' });
  const results = taskQueries('owner', { workflowId: 'workflow' }).results;
  const earlierVersion = taskQueries('owner', { workflowId: 'workflow', versionId: 'v2' }).results;
  const currentVersion = taskQueries('owner', { workflowId: 'workflow', versionId: 'v3' }).results;
  const unrelated = taskQueries('owner', { workflowId: 'different' }).results;
  const pages = {
    pages: [
      { items: [{ ...active, id: 'newest', status: 'succeeded' as const }], nextCursor: 'second' },
      { items: [{ ...active, id: 'middle', status: 'succeeded' as const }], nextCursor: 'third' },
      { items: [active], nextCursor: null },
    ],
    pageParams: [null, 'second', 'third'],
  };
  queries.setQueryData(history.queryKey, pages);
  await queries.fetchQuery(activity);
  queries.setQueryData(results, { pages: [], pageParams: [] });
  queries.setQueryData(earlierVersion, { pages: [{ items: [] }], pageParams: [null] });
  queries.setQueryData(currentVersion, { pages: [], pageParams: [] });
  queries.setQueryData(unrelated, { pages: [], pageParams: [] });
  assert.notDeepEqual(queries.getQueryData(earlierVersion), queries.getQueryData(currentVersion));

  progress = 45;
  let snapshot = await queries.fetchQuery(activity);
  assert.equal(taskWithProgress(active, snapshot.updates[active.id]).progress, 45);
  assert.equal(history.refetchInterval, undefined);
  assert.equal(queries.getQueryState(results)?.isInvalidated, false);
  assert.strictEqual(queries.getQueryData(history.queryKey), pages);

  completedExecutions = 1;
  await queries.fetchQuery(activity);
  assert.equal(queries.getQueryState(results)?.isInvalidated, true);
  assert.equal(queries.getQueryState(earlierVersion)?.isInvalidated, true);
  assert.equal(queries.getQueryState(currentVersion)?.isInvalidated, true);
  assert.equal(queries.getQueryState(unrelated)?.isInvalidated, false);

  activeVisible = false;
  snapshot = await queries.fetchQuery(activity);
  const finished = taskWithProgress(active, snapshot.updates[active.id]);
  assert.equal(finished.error, '工作机连接中断');
  assert.equal(finished.machineName, '渲染工作机');
  snapshot = await queries.fetchQuery(activity);
  assert.equal(taskWithProgress(active, snapshot.updates[active.id]).status, 'failed');
  assert.strictEqual(queries.getQueryData(history.queryKey), pages);
  assert.equal(calls.filter((path) => path === '/api/v1/tasks/activity').length, 5);
  assert.deepEqual(
    calls.filter((path) => !path.endsWith('/activity')),
    ['/api/v1/tasks/old-active'],
  );

  // 其他会话可能删除已结束的任务，而当前标签页仍持有其活动快照。
  deleted = true;
  queries.removeQueries({ queryKey: activity.queryKey });
  snapshot = await queries.fetchQuery(activity);
  assert.equal(snapshot.updates[active.id], undefined);
  assert.equal(queries.getQueryState(history.queryKey)?.isInvalidated, true);
});

await test('terminal transitions refresh status filters even when their history is empty', async (t) => {
  for (const status of ['succeeded', 'failed', 'cancelled'] as const)
    await t.test(status, async () => {
      let ended = false;
      const api = createApiClient('http://local.test', (url) => {
        const request = new URL(url instanceof Request ? url.url : url);
        if (request.pathname.endsWith('/activity'))
          return Promise.resolve(
            Response.json({
              activeTasks: ended ? [] : [active],
              completedExecutions: ended && status === 'succeeded' ? 1 : 0,
            }),
          );
        assert.equal(request.pathname, '/api/v1/tasks');
        const filter = request.searchParams.get('state');
        return Promise.resolve(
          Response.json({
            items: ended && filter === status ? [{ ...active, status, updated: 20 }] : [],
            nextCursor: null,
          }),
        );
      });
      const queries = new QueryClient();
      const all = taskHistoryOptions(api, 'owner', { workflowId: 'workflow' });
      const history = { pages: [{ items: [active], nextCursor: null }], pageParams: [null] };
      queries.setQueryData(all.queryKey, history);
      const filters = ['active', 'succeeded', 'failed', 'cancelled'] as const;
      for (const filter of filters)
        queries.setQueryData(
          taskHistoryOptions(api, 'owner', { workflowId: 'workflow', state: filter }).queryKey,
          {
            pages: [{ items: filter === 'active' ? [active] : [], nextCursor: null }],
            pageParams: [null],
          },
        );
      const unrelated = taskHistoryOptions(api, 'owner', {
        workflowId: 'different',
        state: 'active',
      });
      const otherOwner = taskHistoryOptions(api, 'other-owner', {
        workflowId: 'workflow',
        state: 'active',
      });
      queries.setQueryData(unrelated.queryKey, history);
      queries.setQueryData(otherOwner.queryKey, history);

      // 当前筛选没有历史条目，仍能根据活动集合的变化发现任务结束。
      const activity = taskActivityOptions(api, queries, 'owner', {
        workflowId: 'workflow',
        state: status,
      });
      await queries.fetchQuery(activity);
      ended = true;
      await queries.fetchQuery(activity);
      for (const filter of filters)
        assert.equal(
          queries.getQueryState(
            taskHistoryOptions(api, 'owner', { workflowId: 'workflow', state: filter }).queryKey,
          )?.isInvalidated,
          true,
        );
      assert.strictEqual(queries.getQueryData(all.queryKey), history);
      assert.equal(queries.getQueryState(unrelated.queryKey)?.isInvalidated, false);
      assert.equal(queries.getQueryState(otherOwner.queryKey)?.isInvalidated, false);

      const completed = await queries.fetchInfiniteQuery(
        taskHistoryOptions(api, 'owner', { workflowId: 'workflow', state: status }),
      );
      assert.equal(completed.pages[0].items[0].status, status);
      const remaining = await queries.fetchInfiniteQuery(
        taskHistoryOptions(api, 'owner', { workflowId: 'workflow', state: 'active' }),
      );
      assert.deepEqual(remaining.pages[0].items, []);
      await queries.fetchQuery(activity);
      assert.equal(
        queries.getQueryState(
          taskHistoryOptions(api, 'owner', { workflowId: 'workflow', state: status }).queryKey,
        )?.isInvalidated,
        false,
      );
      queries.clear();
    });
});

await test('a version-scoped activity poll refreshes that version of the results', async () => {
  let completedExecutions = 0;
  const api = createApiClient('http://local.test', (url) => {
    const request = new URL(url instanceof Request ? url.url : url);
    assert.equal(request.searchParams.get('workflow_id'), 'workflow');
    assert.equal(request.searchParams.get('version_id'), 'v3');
    return Promise.resolve(Response.json({ activeTasks: [], completedExecutions }));
  });
  const queries = new QueryClient();
  const activity = taskActivityOptions(api, queries, 'owner', {
    workflowId: 'workflow',
    versionId: 'v3',
  });
  await queries.fetchQuery(activity);
  const earlier = taskQueries('owner', { workflowId: 'workflow', versionId: 'v2' }).results;
  const current = taskQueries('owner', { workflowId: 'workflow', versionId: 'v3' }).results;
  for (const key of [earlier, current]) queries.setQueryData(key, { pages: [], pageParams: [] });

  completedExecutions = 1;
  await queries.fetchQuery(activity);
  assert.equal(queries.getQueryState(earlier)?.isInvalidated, false);
  assert.equal(queries.getQueryState(current)?.isInvalidated, true);
  queries.clear();
});

await test('activity only refreshes lists in the same workspace and matching project or TV', async () => {
  const queries = new QueryClient();
  let ended = false;
  const api = createApiClient('http://local.test', () =>
    Promise.resolve(
      Response.json({ activeTasks: ended ? [] : [active], completedExecutions: Number(ended) }),
    ),
  );
  const team = { kind: 'team', id: 'one' } as const;
  const other = { kind: 'team', id: 'two' } as const;
  const shared = { kind: 'shared', id: 'one' } as const;
  const poll = taskActivityOptions(api, queries, 'owner', {
    workflowId: 'workflow',
    state: 'succeeded',
    workspaceScope: team,
    projectId: 'p',
    tvId: 'canvas',
  });
  await queries.fetchQuery(poll);
  const history = (workspaceScope?: WorkspaceTarget, projectId?: string, tvId?: string) =>
    taskHistoryOptions(api, 'owner', {
      workflowId: 'workflow',
      state: 'active',
      workspaceScope,
      projectId,
      tvId,
    }).queryKey;
  const affected = [history(team), history(team, 'p'), history(team, 'p', 'canvas')];
  const separate = [
    history(),
    history(other),
    history(shared),
    history(team, 'other'),
    history(team, 'p', 'other'),
  ];
  for (const key of [...affected, ...separate])
    queries.setQueryData(key, { pages: [], pageParams: [] });
  ended = true;
  await queries.fetchQuery(poll);
  for (const key of affected) assert.equal(queries.getQueryState(key)?.isInvalidated, true);
  for (const key of separate)
    assert.equal(queries.getQueryState(key)?.isInvalidated, false, JSON.stringify(key));

  // 个人空间的执行结果也不能通过较短的查询键误匹配到同一用户的团队。
  const personal = taskActivityOptions(api, queries, 'owner', { workflowId: 'workflow' });
  const teamResults = taskQueries('owner', {
    workflowId: 'workflow',
    workspaceScope: team,
  }).results;
  queries.setQueryData(teamResults, { pages: [], pageParams: [] });
  await queries.fetchQuery(personal);
  assert.equal(queries.getQueryState(teamResults)?.isInvalidated, false);
  queries.clear();
});

await test('moving a task refreshes that task and the current workspace machines only', async () => {
  const queries = new QueryClient();
  const team = taskKeys('owner', { kind: 'team', id: 'team' });
  const personal = taskKeys('owner');
  const current = [...team.progress, active.id, false];
  const other = [...team.progress, 'other', false];
  const refresh = [team.activity, team.tasks, team.machines, current];
  const keep = [other, personal.tasks, personal.machines, [...personal.progress, active.id]];
  for (const key of [...refresh, ...keep]) queries.setQueryData(key, {});
  await refreshTaskState(queries, team, { taskId: active.id, machines: true });
  for (const key of refresh) assert.equal(queries.getQueryState(key)?.isInvalidated, true);
  for (const key of keep) assert.equal(queries.getQueryState(key)?.isInvalidated, false);
  await refreshTaskState(queries, team);
  assert.equal(queries.getQueryState(other)?.isInvalidated, true);
  queries.clear();
});
