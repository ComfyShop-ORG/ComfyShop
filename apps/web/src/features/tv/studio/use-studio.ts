import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Asset,
  Execution,
  TvNode,
  TvWorkflow,
  Workflow,
  WorkflowParameterDisplay,
} from '@comfyshop/api-client';
import { t } from '../../../app/i18n';
import { useWorkflowPages, useWorkspace } from '../../../app/use-workspace';
import { useAction } from '../../../components/use-action';
import { createRequestId } from '../../../data/request-id';
import { assetQuery } from '../../assets/asset-queries';
import { useRunMachines } from '../../workflows/use-run-machines';
import { workflowFormKey, workflowFormQuery } from '../../workflows/workflow-form-query';
import { runParameterState } from '../../workflows/run-parameter-state';
import { useTvEditor } from '../tv-context';
import {
  makeNode,
  materialFor,
  nodeGap,
  nodeSize,
  openTvPosition,
  tvWorkflowChoice,
} from '../tv-graph';
import { machineProblem, useTvSubmit } from '../use-tv-submit';
import {
  canReusePortrait,
  isStudioWorkflow,
  portraitInputs,
  recipeName,
  roleGroup,
  roleTarget,
  templateLayout,
} from './recipe';

export type Reference = { id: string; label: string; src: string } & (
  | { source: string; original: string }
  | { asset: Asset }
  | { file: File }
  | { artifact: string }
  | { official: true }
);
export type Close = (id?: string) => void;
export function useStudio(selection: TvNode[], close: Close) {
  const editor = useTvEditor();
  const { api, workspace, canEditWorkspace, state, workspaceScope } = useWorkspace();
  const queries = useQueryClient();
  const [portrait, setPortrait] = useState<{
    key: string;
    versionId: string;
    machineId: string;
    values: TvWorkflow['values'];
    preview?: string;
  }>();
  const { pages } = useWorkflowPages({
    scope: 'mine',
    category: 'all',
    sort: 'updated',
    search: recipeName,
  });
  const candidates = pages.data?.pages.flatMap((p) => p.items).filter(isStudioWorkflow) ?? [];
  const [created, setCreated] = useState<Workflow>();
  const workflow = created ?? candidates[0];
  const action = useAction();
  const [sources, setSources] = useState<Reference[]>(() =>
    selection.flatMap<Reference>((n) => {
      const m = materialFor(n, editor.data);
      if (n.kind !== 'image' || !m || !('item' in m)) return [];
      return [
        {
          id: n.id,
          source: n.id,
          original: m.item.id,
          label: n.name || m.item.filename,
          src: m.item.media.src,
        },
      ];
    }),
  );
  const [idea, setIdea] = useState(() =>
    selection
      .flatMap((n) => {
        const m = materialFor(n, editor.data);
        return m && 'text' in m ? [m.text] : [];
      })
      .join('\n'),
  );
  const files = useRef(new Set<string>());
  useEffect(() => {
    const urls = files.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, []);
  function add(ref: Reference) {
    setSources((list) => (list.some((x) => x.id === ref.id) ? list : [...list, ref]));
  }
  function addFiles(list: FileList) {
    for (const file of list) {
      const src = URL.createObjectURL(file);
      files.current.add(src);
      add({ id: createRequestId(), file, label: file.name, src });
    }
  }
  async function install() {
    const { default: graph } = await import('./character.json?raw');
    const w = await workspace.importWorkflow({ name: recipeName, category: 'image', graph });
    setCreated(w);
  }
  async function reuse(run: Execution, preview?: string) {
    if (!workflow || !canReusePortrait(workflow, run)) throw new Error(t('tv.studioMismatch'));
    const { machineId } = await api.task(run.taskId);
    if (!machineId) throw new Error(t('tv.studioMismatch'));
    const form = await api.workflowForm(workflow.id, workflow.versionId, machineId);
    const saved = portraitInputs(form, run.inputValues);
    const refs = await Promise.all(
      saved.assets.map(async (id) => {
        const asset = await queries.fetchQuery(assetQuery(api, state.userId, id, workspaceScope));
        return { id, label: asset.filename, src: asset.media.src, asset };
      }),
    );
    setIdea(saved.idea);
    setSources(refs);
    setPortrait({
      key: createRequestId(),
      versionId: run.versionId,
      values: saved.values,
      machineId,
      preview,
    });
  }
  async function load(ref: Reference): Promise<Asset> {
    if ('asset' in ref) return ref.asset;
    if ('artifact' in ref) return api.useArtifactInput(ref.artifact);
    if ('file' in ref) return api.uploadAsset(ref.file, ref.id);
    if (!('official' in ref)) throw new Error(t('tv.assistantCanvasChanged'));
    const response = await fetch(ref.src);
    if (!response.ok) throw new Error(t('imageEdit.unreadable'));
    const blob = await response.blob();
    return api.uploadAsset(
      new File([blob], ref.label + '.webp', { type: blob.type }),
      createRequestId(),
    );
  }
  async function addGroup(name: string, shots: { title: string; ref: Reference }[]) {
    const items: { title: string; asset: Asset }[] = [];
    for (const { title, ref } of shots) items.push({ title, asset: await load(ref) });
    for (const { asset } of items) editor.rememberAsset(asset);
    const area = editor.visibleArea();
    let id: string | undefined;
    editor.changeGraph((graph) => {
      const next = roleGroup(graph, name, items, area, editor.displayedSize);
      id = next.id;
      return next.graph;
    });
    if (id) close(id);
  }
  return {
    workflow,
    reuse,
    portrait,
    addGroup,
    pages,
    install,
    canEditWorkspace,
    action,
    load,
    close,
    idea,
    setIdea,
    sources,
    add,
    addFiles,
    setSources,
  };
}
export type Studio = ReturnType<typeof useStudio>;
export function useDesign(studio: Studio, workflow: Workflow) {
  const { api, workspaceScope, state } = useWorkspace();
  const editor = useTvEditor();
  const submit = useTvSubmit();
  const queries = useQueryClient();
  const [selected, choose] = useState(studio.portrait?.machineId);
  const runs = useRunMachines(workflow, selected);
  const machine =
    (!selected && !runs.machine?.online ? runs.alternativeMachine : undefined) ?? runs.machine;
  const key = workflowFormKey(state.userId, workflow.id, workflow.versionId, workspaceScope);
  const result = useQuery(workflowFormQuery(api, key, machine));
  const form = result.data;
  const [draft, setDraft] = useState<TvWorkflow['values']>(studio.portrait?.values ?? {});
  const values = runParameterState(form, draft);
  const idea = form?.fields.find((f) => f.nodeId === 'idea' && f.inputName === 'value');
  const max = form?.referenceGroups?.[0]?.fieldIds.length ?? 0;
  const issue =
    result.error?.message ||
    runs.machines.error?.message ||
    machineProblem({
      platformManaged: false,
      machine,
      catalogHint: runs.machine?.id === machine?.id ? runs.catalogHint : '',
    }) ||
    form?.issues[0] ||
    (form &&
    (!idea ||
      !max ||
      form.referenceGroups?.[0]?.minimum ||
      !form.fields.some((f) => f.nodeId === 'bundle'))
      ? t('tv.studioMismatch')
      : '') ||
    (form && studio.sources.length > max ? t('tv.studioLimit', max) : '');
  async function configure() {
    if (!form || !machine || form.parameterLayout.length) return;
    const { default: visible } = await import('./controls.json');
    const layout = templateLayout(form, visible as WorkflowParameterDisplay[]);
    await api.saveWorkflowParameterLayout(workflow.id, workflow.versionId, machine.id, layout);
    await queries.invalidateQueries({ queryKey: key });
  }
  const [pending, setPending] = useState<TvNode>();
  async function generate() {
    if (!machine || !form || issue || !idea || !editor.editable) return;
    // 复用后若模板在另一个窗口更新，不能把旧定妆参数静默套给新版。
    if (
      studio.portrait &&
      (studio.portrait.versionId !== workflow.versionId ||
        (await api.workflow(workflow.id)).versionId !== workflow.versionId)
    ) {
      throw new Error(t('tv.studioMismatch'));
    }
    // TV 对外露的文字端口校验非空。只给参考图也能创作，不要求用户编写填充词。
    const detail = form.fields.find((f) => f.nodeId === 'detail' && f.inputName === 'value');
    const inputs: TvWorkflow['values'] = {
      ...draft,
      [idea.id]: studio.idea.trim() || t('tv.studioFromImage'),
    };
    if (detail && !String(inputs[detail.id] ?? '').trim()) inputs[detail.id] = t('tv.studioKeep');
    const settings = {
      ...tvWorkflowChoice(workflow),
      machineId: machine.id,
      values: inputs,
    };
    let node = pending;
    if (!node) {
      const sources = await Promise.all(
        studio.sources.map(async (r) => ('source' in r ? r : await studio.load(r))),
      );
      if (!editor.editable) throw new Error(t('tv.assistantCanvasChanged'));
      const area = editor.visibleArea();
      editor.rememberWorkflow(workflow);
      for (const item of sources) if (!('source' in item)) editor.rememberAsset(item);
      // 引用和输出一起落到画布，撤销一次即可恢复。已有节点直接连线。
      editor.changeGraph((current) => {
        let graph = current;
        const ids = sources.map((item) => {
          if ('source' in item) {
            const n = graph.nodes.find((n) => n.id === item.source);
            const m = n && materialFor(n, editor.data);
            if (!m || !('item' in m) || m.item.id !== item.original)
              throw new Error(t('tv.assistantCanvasChanged'));
            return item.source;
          }
          const image = makeNode('image', { x: 0, y: 0 });
          image.assetId = item.id;
          const size = nodeSize(image, { item, output: false });
          Object.assign(
            image,
            openTvPosition(
              graph,
              {
                x: area.x + area.width / 2 - size.width * 1.5 - nodeGap * 3,
                y: area.y + (area.height - size.height) / 2,
              },
              size,
              editor.displayedSize,
            ),
            size,
          );
          graph = { ...graph, nodes: [...graph.nodes, image] };
          return image.id;
        });
        const result = roleTarget(
          graph,
          settings,
          form,
          ids,
          studio.idea,
          area,
          editor.displayedSize,
        );
        node = result.target;
        return result.graph;
      });
      if (!node) throw new Error(t('tv.assistantCanvasChanged'));
      setPending(node);
    }
    if (!node.workflow) throw new Error(t('tv.studioMismatch'));
    await submit(node, workflow, node.workflow, form, machine.id);
    runs.rememberMachine(machine.id);
    studio.close(node.id);
  }
  return {
    form,
    machine,
    available: runs.available,
    choose,
    values,
    setDraft,
    generate,
    configure,
    pending,
    issue,
    max,
  };
}
