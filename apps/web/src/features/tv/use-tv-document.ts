import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@comfyshop/api-client';
import type { Tv, TvGraph } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { activePollMs } from '../../app/task-queries';
import { useWorkspace } from '../../app/use-workspace';
import { workspaceKey } from '../../app/workspace-scope';
import { isTaskActive } from '../../domain/types';
import type { WorkspaceRecordDetails } from '../../components/workspace-record-form';
import { replayEdit } from './tv-graph';
import type { EditableGraph } from './tv-graph';

type Document = Pick<Tv, 'revision' | 'name' | 'graph' | 'description'>;
type Pending = Document & { contentVersion: number };
type Edit = { from: EditableGraph; to: EditableGraph; batch?: symbol };

export function useTvDocument(id: string) {
  const { api, state, workspaceScope, canEditWorkspace } = useWorkspace();
  const scopeId = workspaceScope?.id;
  const scopeKind = workspaceScope?.kind;
  const collectionKey = useMemo(
    () => [
      'tvs',
      state.userId,
      ...workspaceKey(scopeId && scopeKind ? { id: scopeId, kind: scopeKind } : undefined),
    ],
    [state.userId, scopeId, scopeKind],
  );
  const key = useMemo(() => [...collectionKey, id], [collectionKey, id]);
  const client = useQueryClient();
  const [watching, setWatching] = useState(false);
  const query = useQuery({
    refetchIntervalInBackground: watching,
    queryKey: key,
    queryFn: ({ signal }) => api.tv(id, signal),
    // 仅在等成品时重试临时不可用的读取。权限、目标冲突和所有写请求都不重试。
    retry: (failures, error) =>
      watching &&
      failures < 5 &&
      error instanceof ApiError &&
      [0, 408, 502, 503, 504].includes(error.status),
    retryDelay: activePollMs,
    refetchInterval: ({ state }) =>
      Object.values(state.data?.tasks ?? {}).some((task) => isTaskActive(task.status))
        ? activePollMs
        : false,
  });

  // 订阅编辑器已有的查询。等待时即使换到别的标签页也保留同一条进度查询。
  async function waitForTasks(
    targets: { node: string; task: string }[],
    cancellation: AbortSignal,
    progress: (active: Tv['tasks'][string][]) => void,
  ) {
    const signal = AbortSignal.any([cancellation, AbortSignal.timeout(2 * 60 * 60 * 1000)]);
    const cache = client.getQueryCache();
    const current = cache.find({ queryKey: key, exact: true });
    if (!current) throw new Error(t('tv.notFound'));
    setWatching(true);
    try {
      return await new Promise<Tv>((resolve, reject) => {
        const unsubscribe = cache.subscribe((event) => {
          if (event.query === current) inspect();
        });
        function finish() {
          unsubscribe();
          signal.removeEventListener('abort', abort);
        }
        function abort() {
          finish();
          reject(
            signal.reason instanceof Error ? signal.reason : new Error(t('tv.assistantStopped')),
          );
        }
        function inspect() {
          const state = client.getQueryState<Tv>(key);
          if (!state?.data || state.error) {
            finish();
            reject(state?.error ?? new Error(t('tv.notFound')));
            return;
          }
          const data = state.data;
          // 同一节点的后续任务不属于本轮。交回调用方核验，不能跟随新任务继续等待。
          const changed = targets.some(
            ({ node, task }) =>
              data.tasks[node]?.id !== task || data.tasks[node].status === 'cancelled',
          );
          const active = targets
            .map(({ node }) => data.tasks[node])
            .filter((task) => isTaskActive(task?.status));
          if (!changed) progress(active);
          if (changed || !active.length) {
            finish();
            resolve(data);
          }
        }
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        else inspect();
      });
    } finally {
      setWatching(false);
    }
  }

  const [draft, setDraft] = useState<Document>();
  const pending = useRef<Pending | undefined>(undefined);
  const savedContentVersion = useRef(0);
  const inFlight = useRef<Promise<Tv> | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ message: string; conflict: boolean }>();
  const [history, setHistory] = useState<{ undo: Edit[]; redo: Edit[] }>({ undo: [], redo: [] });

  const flush = useCallback(() => {
    if (inFlight.current) return inFlight.current;
    const cached = client.getQueryData<Tv>(key);
    if (!cached) return Promise.reject(new Error(t('tv.notFound')));
    if (!pending.current) return Promise.resolve(cached);
    setSaving(true);
    setFailure(undefined);

    async function save(last: Tv) {
      let current = last;
      while (pending.current) {
        const snapshot = pending.current;
        const { contentVersion, ...body } = snapshot;
        const response = await (contentVersion === savedContentVersion.current
          ? api.saveTvViewport(id, { revision: body.revision, viewport: body.graph.viewport })
          : api.saveTv(id, body));
        await client.cancelQueries({ queryKey: key, exact: true });
        if ('graph' in response) current = response;
        else {
          const cached = client.getQueryData<Tv>(key) ?? current;
          current = {
            ...cached,
            revision: response.revision,
            updated: response.updated,
            graph: { ...cached.graph, viewport: response.viewport },
          };
        }
        savedContentVersion.current = contentVersion;
        client.setQueryData(key, current);
        const following = pending.current;
        pending.current =
          following !== snapshot && following
            ? { ...following, revision: current.revision }
            : undefined;
        setDraft(pending.current);
      }
      void client.invalidateQueries({ queryKey: [...collectionKey, 'list'] });
      return current;
    }

    const request = save(cached)
      .catch((error: unknown) => {
        setFailure({
          message: error instanceof Error ? error.message : t('tv.saveFailed'),
          conflict: error instanceof ApiError && error.status === 409,
        });
        throw error;
      })
      .finally(() => {
        inFlight.current = undefined;
        setSaving(false);
      });
    inFlight.current = request;
    return request;
  }, [api, client, collectionKey, id, key]);

  useEffect(() => {
    if (!draft || failure) return;
    const timer = window.setTimeout(() => void flush().catch(() => undefined), 350);
    return () => window.clearTimeout(timer);
  }, [draft, failure, flush]);

  useEffect(() => {
    function warn(event: BeforeUnloadEvent) {
      if (pending.current) event.preventDefault();
    }
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      if (pending.current) void flush().catch(() => undefined);
    };
  }, [flush]);

  function edit(
    update: (value: Document) => Document,
    record: boolean | symbol = true,
    viewportOnly = false,
  ) {
    const current = pending.current ?? client.getQueryData<Tv>(key);
    if (!current) return;
    const next = update(current);
    if (next === current) return;
    const { graph, name, description, revision } = next;
    const contentVersion = pending.current?.contentVersion ?? savedContentVersion.current;
    pending.current = {
      graph,
      name,
      description,
      revision,
      contentVersion: viewportOnly ? contentVersion : contentVersion + 1,
    };
    setDraft(pending.current);
    if (record && graph !== current.graph) {
      // 相邻的助手写入共用一次撤销，用户在中间手动编辑时自动断开。
      const batch = typeof record === 'symbol' ? record : undefined;
      setHistory(({ undo }) => {
        const previous = undo.at(-1);
        if (batch && previous?.batch === batch)
          return { undo: [...undo.slice(0, -1), { ...previous, to: graph }], redo: [] };
        return { undo: [...undo.slice(-49), { from: current.graph, to: graph, batch }], redo: [] };
      });
    }
    if (failure && !failure.conflict) setFailure(undefined);
  }

  function undo() {
    const step = history.undo.at(-1);
    if (!step) return;
    edit(
      (current) => ({ ...current, graph: replayEdit(current.graph, step.to, step.from) }),
      false,
    );
    setHistory({ undo: history.undo.slice(0, -1), redo: [...history.redo, step] });
  }

  function redo() {
    const step = history.redo.at(-1);
    if (!step) return;
    edit(
      (current) => ({ ...current, graph: replayEdit(current.graph, step.from, step.to) }),
      false,
    );
    setHistory({ undo: [...history.undo, step], redo: history.redo.slice(0, -1) });
  }

  async function reload() {
    const result = await query.refetch();
    if (!result.isSuccess) return;
    pending.current = undefined;
    setDraft(undefined);
    setFailure(undefined);
    setHistory({ undo: [], redo: [] });
  }

  async function saveDetails(details: WorkspaceRecordDetails) {
    edit((current) => ({ ...current, ...details }), false);
    await flush();
  }

  async function updateCache(tv: Tv) {
    await client.cancelQueries({ queryKey: key, exact: true });
    client.setQueryData(key, tv);
    await client.invalidateQueries({ queryKey: [...collectionKey, 'list'] });
  }

  async function expandResults(nodeId: string, artifactId: string) {
    const before = await flush();
    setSaving(true);
    const request = api
      .expandTvResults(id, nodeId, { artifactId, revision: before.revision })
      .then(async (after) => {
        await updateCache(after);
        // 展开时仍可移动视口。把在途编辑放到服务端新版本上继续保存。
        const following = pending.current;
        if (following) {
          pending.current = {
            ...following,
            revision: after.revision,
            graph: {
              ...replayEdit(after.graph, before.graph, following.graph),
              viewport: following.graph.viewport,
              savedViews: following.graph.savedViews,
            },
          };
          setDraft(pending.current);
        }
        if (after.revision !== before.revision) {
          const step = { from: before.graph, to: after.graph };
          setHistory(({ undo }) => ({ undo: [...undo.slice(-49), step], redo: [] }));
        }
        return after;
      })
      .finally(() => {
        inFlight.current = undefined;
        setSaving(false);
      });
    inFlight.current = request;
    return request;
  }

  return {
    query,
    waitForTasks,
    data: query.data,
    editable: canEditWorkspace && query.data?.archivedAt === null,
    document: draft ?? query.data,
    dirty: !!draft,
    saving,
    failure,
    canUndo: !!history.undo.length,
    canRedo: !!history.redo.length,
    undo,
    redo,
    flush,
    reload,
    saveDetails,
    expandResults,
    updateCache,
    removeFromCache: () => {
      client.removeQueries({ queryKey: key, exact: true });
      void client.invalidateQueries({ queryKey: [...collectionKey, 'list'] });
    },
    changeGraph: (update: (graph: TvGraph) => TvGraph, record: boolean | symbol = true) =>
      edit((current) => {
        const graph = update(current.graph);
        return graph === current.graph ? current : { ...current, graph };
      }, record),
    changeViewport: (update: (viewport: TvGraph['viewport']) => TvGraph['viewport']) =>
      edit(
        (current) => {
          const viewport = update(current.graph.viewport);
          return viewport === current.graph.viewport
            ? current
            : { ...current, graph: { ...current.graph, viewport } };
        },
        false,
        true,
      ),
    rename: (name: string) =>
      edit((current) => (current.name === name ? current : { ...current, name }), false),
  };
}
