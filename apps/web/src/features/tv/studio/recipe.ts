import type {
  Asset,
  Execution,
  TvGraph,
  TvNode,
  TvWorkflow,
  Workflow,
  WorkflowFormData,
  WorkflowParameterDisplay,
} from '@comfyshop/api-client';
import { t } from '../../../app/i18n';
import {
  arrangeGeometry,
  draftSource,
  makeNode,
  materialNodeSize,
  nodeSize,
  openTvPosition,
  persistReferenceLinks,
  wrapTvGroup,
} from '../tv-graph';
import { arrangeTvGraph } from '../tv-layout';

export const recipeName = '角色造型室 · Qwen Image 2.1 × SeedVR2';

export function isStudioWorkflow(workflow: Pick<Workflow, 'name' | 'format'>) {
  return workflow.name === recipeName && workflow.format === 'api';
}

// 表单、助手与节点重新生成共用同一次提交的实际选择，不能用节点标题或提示词猜测。
export function studioResultGroup(
  workflow: Workflow,
  form: WorkflowFormData,
  settings: TvWorkflow,
) {
  if (!isStudioWorkflow(workflow)) return;
  const bundle = form.fields.find((f) => f.nodeId === 'bundle' && f.inputName === 'choice');
  if (!bundle) return;
  const selected = settings.hiddenValues[bundle.id] ?? settings.values[bundle.id] ?? bundle.default;
  if (selected === '整套角色') return t('tv.studio');
}

export function canReusePortrait(
  workflow: Pick<Workflow, 'id' | 'versionId'> | undefined,
  run: Pick<Execution, 'workflowId' | 'versionId' | 'status'>,
) {
  return (
    run.status === 'succeeded' &&
    workflow?.id === run.workflowId &&
    workflow.versionId === run.versionId
  );
}

// 只沿用定妆所需的参数。补拍可以重新选表情和力度，不带回上次的输出开关。
export function portraitInputs(form: WorkflowFormData, inputs: Execution['inputValues']) {
  const values: TvWorkflow['values'] = {};
  let idea = '';
  for (const [node, name] of [
    ['idea', 'value'],
    ['detail', 'value'],
    ['quality', 'choice'],
    ['look', 'choice'],
    ['sample-hero', 'seed'],
  ]) {
    const field = form.fields.find((f) => f.nodeId === node && f.inputName === name);
    const value = field && inputs[field.id];
    if (
      !field ||
      value == null ||
      typeof value === 'object' ||
      (name === 'choice' && !field.choices.includes(String(value)))
    ) {
      throw new Error(t('tv.studioMismatch'));
    }
    if (node === 'idea') idea = String(value);
    else values[field.id] = value;
  }
  const refs = form.referenceGroups?.[0]?.fieldIds ?? [];
  const assets = refs.flatMap((id) => {
    const value = inputs[id];
    return value && typeof value === 'object' ? [value.assetId] : [];
  });
  if (assets.length !== Object.values(inputs).filter((v) => v && typeof v === 'object').length)
    throw new Error(t('tv.studioMismatch'));
  return { idea, values, assets };
}

export function roleGroup(
  graph: TvGraph,
  name: string,
  items: { title: string; asset: Asset }[],
  area: { x: number; y: number; width: number; height: number },
  measure: (node: TvNode) => typeof materialNodeSize,
) {
  if (!items.length) throw new Error(t('tv.studioMismatch'));
  const group = makeNode('group', { x: 0, y: 0 });
  group.name = name;
  const nodes = items.map(({ title, asset }, i) => {
    const node = makeNode('image', { x: i, y: 0 });
    return {
      ...node,
      name: Array.from(title).slice(0, 70).join(''),
      assetId: asset.id,
      ...nodeSize(node, { item: asset, output: false }),
    };
  });
  const size = (n: TvNode) => ({ width: n.width!, height: n.height! });
  const local = arrangeTvGraph(
    { ...graph, nodes, edges: [] },
    {
      mode: 'grid',
      columns: Math.ceil(Math.sqrt(nodes.length)),
      scope: 'all',
      spacing: 'standard',
    },
    size,
    arrangeGeometry,
  );
  if (!local) throw new Error(t('tv.arrangeLimit'));
  const wrapped = wrapTvGroup(local, group, local.nodes, size);
  const frame = wrapped.nodes.find((n) => n.id === group.id)!;
  const origin = openTvPosition(
    graph,
    { x: area.x + (area.width - frame.width!) / 2, y: area.y + (area.height - frame.height!) / 2 },
    size(frame),
    measure,
  );
  return {
    id: group.id,
    graph: {
      ...graph,
      nodes: [
        ...graph.nodes,
        { ...frame, ...origin },
        ...wrapped.nodes.filter((n) => n.id !== group.id),
      ],
    },
  };
}

// 图和显示配置随模板一起交付。只在用户主动导入时应用，保留空间内已有版本的作者配置。
export function templateLayout(form: WorkflowFormData, visible: WorkflowParameterDisplay[]) {
  const fields = new Set(form.fields.map((field) => field.id));
  if (visible.some(({ fieldId }) => !fields.has(fieldId))) throw new Error(t('tv.studioMismatch'));
  const assigned = new Set([
    ...visible.map((r) => r.fieldId),
    ...(form.referenceGroups?.flatMap((g) => g.fieldIds) ?? []),
  ]);
  return [
    ...visible,
    ...form.fields
      .filter((field) => !assigned.has(field.id))
      .map(({ id }) => ({
        fieldId: id,
        section: 'hidden' as const,
        control: null,
        help: null,
        displayName: null,
        defaultValue: null,
      })),
  ];
}

export function roleTarget(
  graph: TvGraph,
  settings: TvWorkflow,
  form: WorkflowFormData,
  sources: string[],
  title: string,
  area: { x: number; y: number; width: number; height: number },
  measure: (node: TvNode) => typeof materialNodeSize,
) {
  const group = form.referenceGroups?.[0];
  if (
    !group ||
    group.minimum ||
    group.fieldIds.length < sources.length ||
    new Set(sources).size !== sources.length ||
    sources.some((id) => !graph.nodes.some((n) => n.id === id && n.kind === 'image'))
  )
    throw new Error(t('tv.studioMismatch'));
  const size = {
    width: materialNodeSize.width,
    height: Math.max(materialNodeSize.height, materialNodeSize.width * 1.5),
  };
  const start = {
    x: area.x + (area.width - size.width) / 2,
    y: area.y + (area.height - size.height) / 2,
  };
  const target = makeNode('image', openTvPosition(graph, start, size, measure));
  target.name = Array.from(title.trim() || t('tv.studio'))
    .slice(0, 70)
    .join('');
  const draft = Object.fromEntries(sources.map((id, i) => [group.fieldIds[i], draftSource(id)]));
  const { bindings, edges } = persistReferenceLinks(graph, target.id, draft);
  target.workflow = { ...settings, bindings };
  return { target, graph: { ...graph, nodes: [...graph.nodes, target], edges } };
}
