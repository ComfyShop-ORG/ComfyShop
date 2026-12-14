import { ApiError } from '@comfyshop/api-client';
import { readTextMaterial } from '../../../data/read-text-material';
import type { AssistantInput, Media, Tv, TvNode } from '@comfyshop/api-client';
import { runParameterState } from '../../workflows/run-parameter-state';
import { activeOutput, materialFor, materialLabel } from '../tv-graph';
import { check, resolve, type References } from './canvas';
import type { Conversation, Generation } from './conversations';
import type { GenerationPort } from './generation';
import { captureSources, taskVersion, type PreviewSource } from './references';
import { describeBinding, readForm, type ToolInput } from './workflows';

type Inspect = Extract<ToolInput, { tool: 'inspect_sources' }>;
type Visuals = NonNullable<AssistantInput['visuals']>;

// 本轮引用、对话内用户曾引用的目标和本对话创建的成果可按需复查。普通编辑权限不代替读取许可。
export function referenceScope(chat: Conversation) {
  return new Set([
    ...chat.lines.flatMap((line) => (line.role === 'user' ? (line.refs ?? []) : [])),
    // 绑定工作流创建的空输出还没有任务或成品。跨轮只按本会话的真实新增回执恢复范围。
    ...chat.lines.flatMap(
      (line) =>
        line.effects?.flatMap((e) => (e.op === 'add' ? e.objects.map((n) => n.id) : [])) ?? [],
    ),
    ...chat.products.map((p) => p.id),
    ...chat.generations.filter((g) => g.task).map((g) => g.node),
  ]);
}

// 只继承本会话实际生成且仍显示同一成品的节点。手动移入组的其他素材不随组授权。
export function resultScope(doc: Tv, runs: Generation[]) {
  const owned = new Map<string, string>();
  for (const run of runs) {
    if (!run.verified || !run.task) continue;
    // 上一轮可能只收到受理回执。后台完成后按同一目标和任务补齐成品。
    const outputs = run.outputs.length
      ? run.outputs
      : doc.resultVersions[run.node]?.find((v) => v.taskId === run.task)?.artifactIds;
    for (const id of outputs ?? []) owned.set(id, run.task);
  }
  const ids = new Set<string>();
  for (const node of doc.graph.nodes) {
    const pinned = node.resultArtifactId;
    if (!pinned || !owned.has(pinned)) continue;
    const output = activeOutput(node, doc.outputs[node.id] ?? []);
    if (output?.id === pinned && output.taskId === owned.get(pinned)) ids.add(node.id);
  }
  return ids;
}

function upstream(doc: Tv, node: TvNode, refs: References, linked: number[], depth: number) {
  const sources = new Set(node.workflow ? linked.map((ref) => refs.ids[ref - 1]) : [node.id]);
  let parents = new Set(sources);
  // 每层仅沿输入方向，遇到工作流节点只认实际绑定，避免把候选稿和整个连通图带入。
  for (let level = 0; level < depth && parents.size; level++) {
    const next = new Set<string>();
    for (const e of doc.graph.edges) {
      if (!parents.has(e.target) || sources.has(e.source)) continue;
      const target = resolve(doc.graph, e.target);
      if (target.workflow && !Object.values(target.workflow.bindings).includes(e.id)) continue;
      sources.add(e.source);
      next.add(e.source);
      check(sources.size <= 16, 'narrow_sources');
    }
    parents = next;
  }
  check(sources.size <= 16, 'narrow_sources');
  return Array.from(sources).flatMap((id) => {
    const source = resolve(doc.graph, id);
    if (source.kind !== 'text') return [];
    const material = materialFor(source, doc);
    return [
      {
        ref: refs.ref(id),
        name: source.name,
        text: material && 'text' in material ? material.text : refs.text.get(refs.ref(id)),
      },
    ];
  });
}

function mediaFacts({ kind, durationMs, hasAudio, width, height }: Media, visual: boolean) {
  return { kind, durationMs, hasAudio, width, height, visual };
}

export async function inspectSources(
  input: Inspect,
  doc: Tv,
  port: GenerationPort,
  scope: Set<string>,
  prior: Visuals,
) {
  const { refs, api, signal, approve } = port;
  check(
    new Set(input.targets).size === input.targets.length &&
      new Set(input.versions).size === input.versions.length &&
      input.targets.length * input.versions.length <= 12,
    'narrow_sources',
  );
  const nodes = input.targets.map((n) => resolve(doc.graph, refs.ids[n - 1]));
  const requested = nodes.filter((n) => !scope.has(n.id));
  if (requested.length) {
    const objects = requested.map((n) => ({
      id: n.id,
      name: materialLabel(n, materialFor(n, doc)),
    }));
    check(await approve([{ op: 'inspect_sources', objects }]), 'cancelled');
    signal.throwIfAborted();
    for (const n of requested) scope.add(n.id);
  }
  const fresh = await api.tv(doc.id, signal);
  check(port.get().editable, 'read_only');
  // 已展开的原图在各自节点上。按成品 ID 精确读取，手动删掉的图片不以其他成员替代。
  const byArtifact = new Map<string, { member: string; output: Tv['outputs'][string][number] }>();
  for (const [member, items] of Object.entries(fresh.outputs))
    for (const output of items) byArtifact.set(output.id, { member, output });
  const previews: PreviewSource[] = [];
  const reports = [];
  const times = { atMs: input.atMs, interval: input.interval };
  const needsFrames =
    input.visuals ||
    (!!input.interval && !(input.lipMotion || input.transcribe)) ||
    !!input.atMs.length;
  async function evidence(media: Media) {
    const visual = needsFrames && ['image', 'video'].includes(media.kind);
    const sound =
      (input.audio || input.transcribe || input.lipMotion) &&
      (media.kind === 'audio' || media.kind === 'video')
        ? await (await import('./sound')).soundEvidence(media, signal, input)
        : undefined;
    const text = media.kind === 'text' ? await readTextMaterial(media.src, signal) : undefined;
    return { ...mediaFacts(media, visual), sound, text };
  }
  const forms = new Map<string, ReturnType<typeof readForm>>();
  for (const original of nodes) {
    const node = resolve(fresh.graph, original.id);
    if (original.resultArtifactId) {
      check(
        node.resultArtifactId === original.resultArtifactId &&
          node.activeOutput === original.activeOutput,
        'input_changed',
      );
    }
    const ref = refs.ref(node.id);
    const bound = node.workflow;
    const workflow = bound && fresh.workflows[bound.versionId];
    const key = JSON.stringify([bound?.versionId, bound?.machineId]);
    if (workflow && bound && !forms.has(key))
      forms.set(key, readForm(api, workflow, signal, bound.machineId));
    const form = (await forms.get(key))?.choice?.form;
    const binding = form && describeBinding(fresh.graph, node, form, refs);
    const linked = binding?.bindings.flatMap((b) => (b.source ? [b.source] : [])) ?? [];
    const outputs = fresh.outputs[node.id] ?? [];
    const tasks = fresh.resultVersions[node.id] ?? [];
    const latest = fresh.tasks[node.id];
    const selected = activeOutput(node, outputs);
    const selectedVersion = selected?.taskId
      ? taskVersion(fresh, node.id, selected.taskId)
      : undefined;
    const versions = input.versions.length
      ? input.versions
      : selectedVersion
        ? [selectedVersion]
        : [];
    const history = [];
    for (const version of versions) {
      const record = tasks[version - 1];
      const number =
        input.output ??
        (record && selected?.taskId === record.taskId
          ? record.artifactIds.indexOf(selected.id) + 1
          : 1);
      const entry = record && byArtifact.get(record.artifactIds[number - 1]);
      if (!entry || entry.output.taskId !== record.taskId) {
        history.push({ version, unavailable: true });
        continue;
      }
      const { output, member } = entry;
      const { taskId, artifactIds } = record;
      const task = await api.task(taskId, signal, doc.id);
      check(task.id === taskId && task.status === 'succeeded', 'unverified_output');
      const fields = await api.taskInputs(task.id, signal);
      refs.outputs.set(JSON.stringify([ref, version, number]), output.id);
      // 历史回放表单沿用任务的工作流版本、执行来源和空间权限，不套用当前绑定。
      const origin = output.executionId ? { executionId: output.executionId } : undefined;
      const original = await (
        task.machineId
          ? api.workflowForm(task.workflowId, task.versionId, task.machineId, signal, origin)
          : api.serviceWorkflowForm(task.workflowId, task.versionId, signal, origin)
      ).catch((error: unknown) => {
        if (error instanceof ApiError && [403, 404, 409, 422].includes(error.status))
          return undefined;
        throw error;
      });
      const { inactive, locked } = runParameterState(original, task.inputValues);
      const parameters = fields.fields.flatMap((f) => {
        const value = task.inputValues[f.id];
        const live = original?.fields.find((row) => row.id === f.id);
        if (!live || inactive.has(f.id) || locked.has(f.id) || value == null) return [];
        const asset =
          typeof value === 'object' ? fields.assets.find((a) => a.id === value.assetId) : undefined;
        if (typeof value === 'object' && !asset) return [];
        return [
          { field: f.id, label: f.label, value: asset ? mediaFacts(asset.media, false) : value },
        ];
      });
      const facts = await evidence(output.media);
      if (facts.visual)
        previews.push({
          ref,
          version,
          output: artifactIds.length > 1 ? number : undefined,
          media: output.media,
          name: node.name ?? String(ref),
          ...times,
        });
      history.push({
        version,
        latestTask: task.id === latest?.id,
        workflow: task.workflowName,
        workflowVersion: fields.version,
        sourceRefs: (output.sourceNodeIds ?? []).map((id) => refs.ref(id)),
        parameters,
        inputsAvailable: !!parameters.length,
        output: number,
        outputCount: artifactIds.length,
        member: member !== node.id ? refs.ref(member) : undefined,
        ...facts,
      });
    }
    // 直接放上画布的素材没有任务版本。只查尺寸、时长和音轨不需要下载媒体。
    const material = !selected && !input.versions.length ? materialFor(node, fresh) : undefined;
    const item = material && 'item' in material ? material.item : undefined;
    const media = item?.media;
    const facts = media ? await evidence(media) : undefined;
    if (item && facts?.visual)
      previews.push({ ref, asset: item.id, media, name: materialLabel(node, material), ...times });
    reports.push({
      target: ref,
      name: node.name,
      status: latest?.status,
      media: facts ? [facts] : [],
      latestTaskVersion: latest ? (taskVersion(fresh, node.id, latest.id) ?? null) : null,
      versions: tasks.length,
      selectedVersion,
      binding,
      sources: upstream(fresh, node, refs, linked, input.depth),
      history,
    });
  }
  check(JSON.stringify(reports).length <= 120000, 'narrow_sources');
  return { reports, ...(await captureSources(previews, refs, signal, prior)) };
}

export function recallDialogue(
  chat: Conversation,
  input: Extract<ToolInput, { tool: 'recall_dialogue' }>,
  refs: References,
) {
  const lines = chat.lines.slice(0, -1);
  check(input.start <= lines.length, 'message_not_found');
  return lines.slice(input.start - 1, input.start - 1 + input.count).map((line, i) => ({
    number: input.start + i,
    role: line.role,
    text: line.text.slice(input.offset, input.offset + 8000),
    tasks: line.taskRows?.map(({ name, status }) => ({ name, status })),
    length: line.text.length,
    refs: line.refs?.map((id) => refs.ref(id)),
    interrupted: line.interrupted,
  }));
}
