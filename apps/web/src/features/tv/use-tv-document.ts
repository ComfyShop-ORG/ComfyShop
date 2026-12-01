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
type Edit = { from: EditableGraph; to: EditableGraph };

export function useTvDocument(id: string) {
  const { api, state, workspaceScope } = useWorkspace();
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
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.tv(id, signal),
    retry: false,
    refetchInterval: ({ state }) =>
      Object.values(state.data?.tasks ?? {}).some((task) => isTaskActive(task.status))
        ? activePollMs
        : false,
  });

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

  function edit(update: (value: Document) => Document, record = true, viewportOnly = false) {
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
      const edit = { from: current.graph, to: graph };
      setHistory(({ undo }) => ({ undo: [...undo.slice(-49), edit], redo: [] }));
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

  return {
    query,
    data: query.data,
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
    updateCache,
    removeFromCache: () => {
      client.removeQueries({ queryKey: key, exact: true });
      void client.invalidateQueries({ queryKey: [...collectionKey, 'list'] });
    },
    changeGraph: (update: (graph: TvGraph) => TvGraph, record = true) =>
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
