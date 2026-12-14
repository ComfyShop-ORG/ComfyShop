import { ApiError } from '@comfyshop/api-client';
import type {
  ApiClient,
  Tv,
  TvGraph,
  TvNode,
  TvWorkflow,
  Workflow,
  WorkflowFormData,
} from '@comfyshop/api-client';
import { runMachineSelection } from '../../workflows/use-run-machines';
import {
  assetMaximumIssues,
  assetMinimumIssues,
  countInput,
  runParameterState,
} from '../../workflows/run-parameter-state';
import {
  acceptsLinkedMaterial,
  draftSource,
  fieldLinks,
  kindLabel,
  materialFor,
  persistReferenceLinks,
  selectTvWorkflow,
  tvPromptContext,
} from '../tv-graph';
import {
  joinPrompt,
  promptOptions,
  resolvePromptText,
  promptLength,
} from '../../workflows/prompt-references';
import { machineProblem } from '../use-tv-submit';
import type { useTvEditor } from '../tv-context';
import {
  check,
  InvalidEdit,
  checkGraphLimits,
  matchesDelivery,
  newCanvasNode,
  resolve,
  sameGraph,
  type Effect,
  type Product,
  type References,
  type Preview,
} from './canvas';

export type ToolInput = NonNullable<
  Awaited<ReturnType<ApiClient['assistant']>>['calls'][number]['payload']
>;
type Tool<K extends ToolInput['tool']> = Extract<ToolInput, { tool: K }>;
type Editor = ReturnType<typeof useTvEditor>;
export type FormChoice = {
  workflow: Workflow;
  form: WorkflowFormData;
  machineId: string;
  machineName?: string;
  queueHint?: string;
};

// 固定文档入口。不给模型路径、命令执行器或本机 Skill 的会话信息。
const skillSections = {
  tv: () =>
    import('../../../../../../integrations/skills/comfyshop/skills/comfyshop-tv/SKILL.md?raw'),
  generation: () =>
    import('../../../../../../integrations/skills/comfyshop/skills/comfyshop-generation/SKILL.md?raw'),
  creation: () =>
    import('../../../../../../integrations/skills/comfyshop/skills/comfyshop-creation/SKILL.md?raw'),
  screenwriting: () =>
    import('../../../../../../integrations/skills/comfyshop/skills/comfyshop-screenwriting/SKILL.md?raw'),
  storyboard: () =>
    import('../../../../../../integrations/skills/comfyshop/skills/comfyshop-storyboard/SKILL.md?raw'),
  'shot-analysis': () =>
    import('../../../../../../integrations/skills/comfyshop/skills/comfyshop-shot-analysis/SKILL.md?raw'),
  'character-studio': () =>
    import('../../../../../../integrations/skills/comfyshop/skills/comfyshop-character-studio/SKILL.md?raw'),
  visual: () =>
    import('../../../../../../integrations/skills/comfyshop/skills/comfyshop-visual/SKILL.md?raw'),
  sound: () =>
    import('../../../../../../integrations/skills/comfyshop/skills/comfyshop-sound/SKILL.md?raw'),
  editing: () =>
    import('../../../../../../integrations/skills/comfyshop/skills/comfyshop-editing/SKILL.md?raw'),
} satisfies Record<Tool<'read_skill'>['section'], () => Promise<{ default: string }>>;
export function isSkillSection(value: string): value is keyof typeof skillSections {
  return Object.hasOwn(skillSections, value);
}
export async function readSkill(section: Tool<'read_skill'>['section']) {
  return (await skillSections[section]()).default;
}

export async function readForm(
  api: ApiClient,
  workflow: Workflow,
  signal: AbortSignal,
  preferred?: string | null,
  number?: number,
) {
  const list = workflow.worker.connection === 'platform' ? undefined : await api.machines(signal);
  const initial = runMachineSelection(workflow.worker, list, preferred);
  const machines = initial.available.map(({ name, online, paused, busy, comfyStatus }, i) => ({
    comfyStatus,
    busy,
    machine: i + 1,
    name,
    online,
    paused,
  }));
  const online = initial.available.filter((m) => m.online && !m.paused);
  const id = number
    ? initial.available[number - 1]?.id
    : (preferred ?? initial.machine?.id ?? (online.length === 1 ? online[0].id : undefined));
  if (number && !id) throw new InvalidEdit('invalid_machine');
  const current = runMachineSelection(workflow.worker, list, id);
  const problem = machineProblem(current);
  if (problem || (id && current.machine?.id !== id))
    return { machines, problem: problem || 'machine_changed' };
  const machineId = current.machine?.id ?? '';
  const form = current.platformManaged
    ? await api.serviceWorkflowForm(workflow.id, workflow.versionId, signal)
    : await api.workflowForm(workflow.id, workflow.versionId, machineId, signal);
  check(form.versionId === workflow.versionId, 'version_changed');
  return {
    machines,
    choice: {
      workflow,
      form,
      machineId,
      machineName: current.machine?.name,
      queueHint: current.comfyQueueHint || undefined,
    },
  };
}

function fieldLabel(
  field: WorkflowFormData['fields'][number],
  rows: ReturnType<typeof runParameterState>['rows'],
) {
  return rows.find((row) => row.id === field.id)?.displayName || field.label;
}

// 运行时选项由工作机最终预检。这里只报告完整目录未列出的数量，不暴露隐藏参数。
function unlistedChoices(form: WorkflowFormData, state: ReturnType<typeof runParameterState>) {
  if (form.catalogLimited) return 0;
  return form.fields.filter((f) => {
    const current = state.effectiveValues[f.id];
    return (
      f.runtimeChoice &&
      !state.inactive.has(f.id) &&
      typeof current === 'string' &&
      current.length > 0 &&
      f.choices.length &&
      !f.choices.some((value) => value === current)
    );
  }).length;
}

function describe(choice: FormChoice, fieldId?: string | null, bound?: TvNode['workflow']) {
  const { form, workflow, machineName } = choice;
  const state = runParameterState(form, bound?.values ?? {}, {
    hiddenValues: bound?.hiddenValues,
  });
  const { rows, locked, inactive } = state;
  return {
    unlistedChoices: unlistedChoices(form, state),
    name: workflow.name,
    version: workflow.version,
    machineName,
    queueHint: choice.queueHint,
    output: workflow.outputKinds,
    issues: form.issues,
    referenceGroups: form.referenceGroups,
    promptReferences: form.promptReferences,
    minimums: form.assetMinimums,
    maximums: form.assetMaximums,
    fields: form.fields
      .filter((f) => (fieldId ? f.id === fieldId : !locked.has(f.id)))
      .map((f) => ({
        id: f.id,
        label: fieldLabel(f, rows),
        help: rows.find((row) => row.id === f.id)?.help || undefined,
        maxLength: f.maxLength ?? undefined,
        kind: f.kind,
        integerAsString: f.integerAsString || undefined,
        optional: f.optional,
        positive: f.positivePrompt,
        inactive: inactive.has(f.id) || undefined,
        choices: f.choices.length ? f.choices.slice(0, fieldId ? 512 : 12) : undefined,
        total: f.choices.length || undefined,
        default:
          typeof f.default === 'object' || (f.kind === 'string' && !f.choices.length)
            ? undefined
            : f.default,
        min: f.minimum ?? undefined,
        max: f.maximum ?? undefined,
        step: f.step ?? undefined,
      })),
  };
}

export class Catalog {
  private readonly items: Workflow[] = [];
  private readonly pages = new Map<string, (string | null)[]>();
  readonly forms = new Map<number, FormChoice>();
  private remember(item: Workflow) {
    const i = this.items.findIndex((w) => w.versionId === item.versionId);
    return i < 0 ? this.items.push(item) : i + 1;
  }

  async find(
    api: ApiClient,
    identityApi: ApiClient,
    { search, kind, page, scope }: Tool<'find_workflows'>,
    signal: AbortSignal,
    tv: string,
  ) {
    const scopes = scope === 'catalog' ? (['mine', 'public'] as const) : [scope];
    const results = await Promise.all(
      scopes.map(async (section) => {
        const key = JSON.stringify([section, search, kind]);
        const cursors = this.pages.get(key) ?? [null];
        if (page > cursors.length) return { items: [], more: false };
        const cursor = cursors[page - 1] ?? undefined;
        const local = (w: Workflow | null): w is Workflow =>
          !!w &&
          (kind === 'any' || !!w.outputKinds?.includes(kind)) &&
          w.name.toLocaleLowerCase().includes(search.toLocaleLowerCase());
        if (section === 'defaults') {
          const defaults = await api.tvDefaultWorkflows(signal);
          return { items: Object.values(defaults.defaults).filter(local), more: false };
        }
        const remember = (next: string | null | undefined) => {
          this.pages.set(key, [...cursors.slice(0, page), ...(next ? [next] : [])]);
          return !!next;
        };
        if (section === 'history') {
          const result = await api.tasks({ tv_id: tv, cursor, limit: 20 }, signal);
          const versions = new Map(result.items.map((t) => [t.versionId, t.workflowId]));
          const history = await Promise.all(
            [...versions].map(async ([v, id]) => {
              try {
                return await api.workflow(id, signal, v);
              } catch (error) {
                if (error instanceof ApiError && [403, 404].includes(error.status)) return null;
                throw error;
              }
            }),
          );
          return { items: history.filter(local), more: remember(result.nextCursor) };
        }
        const result = await (section === 'public' ? identityApi : api).workflows(
          { scope: section, search, output_kind: kind, cursor, limit: 20 },
          signal,
        );
        return { items: result.items, more: remember(result.nextCursor) };
      }),
    );
    const seen = new Set<number>();
    const items = results
      .flatMap((page) => page.items)
      .flatMap((w) => {
        const option = this.remember(w);
        if (seen.has(option)) return [];
        seen.add(option);
        return [
          {
            option,
            name: w.name,
            version: w.version,
            output: w.outputKinds,
            format: w.format,
            worker: w.worker.label,
            connection: w.worker.connection,
          },
        ];
      });
    return { items, more: results.some((r) => r.more) };
  }

  async inspect(
    api: ApiClient,
    input: Tool<'inspect_workflow'>,
    refs: References,
    doc: Tv,
    signal: AbortSignal,
  ) {
    const target = input.target ? resolve(doc.graph, refs.ids[input.target - 1]) : undefined;
    const bound = target?.workflow;
    const workflow = input.option
      ? this.items[input.option - 1]
      : bound && doc.workflows[bound.versionId];
    check(workflow && workflow.format !== 'ui', 'find_workflows_first');
    const option = this.remember(workflow);
    const { choice, problem, machines } = await readForm(
      api,
      workflow,
      signal,
      bound?.machineId,
      input.machine ?? undefined,
    );
    this.forms.delete(option);
    if (!choice) return { option, machines, problem };
    this.forms.set(option, choice);
    const current = bound?.versionId === workflow.versionId ? target : undefined;
    return {
      option,
      machines,
      ...describe(choice, input.choicesFor, current?.workflow),
      ...(current && describeBinding(doc.graph, current, choice.form, refs)),
    };
  }
}

export function describeBinding(
  graph: TvGraph,
  target: TvNode,
  form: WorkflowFormData,
  refs: References,
) {
  const settings = target.workflow!;
  const { inactive, locked, effectiveValues } = runParameterState(form, settings.values, {
    hiddenValues: settings.hiddenValues,
  });
  const bindings = Array.from(
    fieldLinks(graph, target.id, form, settings.bindings, inactive),
    ([field, link]) => ({
      field,
      source: link.selected ? refs.ref(link.selected.source.id) : null,
    }),
  );
  // 只回读可见且生效的显式参数，不在回执中带出自由文本、素材和隐藏值。
  const values = Object.fromEntries(
    form.fields
      .filter(
        ({ id, kind }) =>
          Object.hasOwn(settings.values, id) &&
          !inactive.has(id) &&
          !locked.has(id) &&
          ['integer', 'number', 'boolean', 'choice'].includes(kind),
      )
      .map(({ id }) => [id, effectiveValues[id]]),
  );
  const prompts = bindings.flatMap(({ field, source }) => {
    if (!form.fields.some((f) => f.id === field && f.positivePrompt) || locked.has(field))
      return [];
    const value = settings.values[field];
    return [{ field, source, inlineChars: typeof value === 'string' ? promptLength(value) : 0 }];
  });
  return { bindings, values, prompts };
}

export function verifyInputs(
  doc: Tv,
  node: TvNode,
  form: WorkflowFormData,
  textResults = new Map<string, string>(),
  waiting?: Set<string>,
) {
  const settings = node.workflow!;
  const state = runParameterState(form, settings.values, { hiddenValues: settings.hiddenValues });
  const links = fieldLinks(doc.graph, node.id, form, settings.bindings, state.inactive);
  const counts = new Map<string, number>();
  const inputs = { ...settings.values, ...settings.hiddenValues } as Record<
    string,
    import('@comfyshop/api-client').InputValue
  >;
  const files: string[] = [];
  let missingPrompt: string | undefined;
  const artifacts = new Map<string, string>();
  const remoteText = new Map<string, string>();
  const outputs: Record<string, string> = {};
  const { materials, sourceValues } = tvPromptContext(form, links, state.inactive, settings, doc);
  for (const [field, text] of textResults) sourceValues[field] = text;
  for (const f of form.fields) {
    if (state.inactive.has(f.id)) {
      delete inputs[f.id];
      counts.set(f.id, countInput(f.default));
      continue;
    }
    const link = links.get(f.id);
    const source = link?.selected?.source;
    const material = source && materialFor(source, doc);
    if (source?.workflow && !material && f.kind !== 'string') {
      // 只在连线预演时允许上游尚未交付。提交和原键核验均必须读取真实成品。
      check(
        waiting,
        'source_without_output ' +
          fieldLabel(f, state.rows) +
          ' ' +
          (doc.tasks[source.id]?.status ?? 'not_submitted'),
      );
      waiting.add(source.id);
      counts.set(f.id, 1);
      continue;
    }
    check(!source || (material && acceptsLinkedMaterial(f, material)), 'invalid_source ' + f.id);
    if (material && 'item' in material && material.output) outputs[f.id] = material.item.id;
    const override = inputs[f.id];
    if (f.kind === 'string' && link) {
      const upstream = material && 'text' in material ? material.text : textResults.get(f.id);
      if (material && 'item' in material && upstream === undefined)
        remoteText.set(f.id, material.item.media.src);
      const draft = f.positivePrompt && typeof override === 'string' ? override : '';
      const compiled = resolvePromptText(
        draft,
        settings.promptReferences?.[f.id],
        promptOptions(form, f.id, materials, sourceValues),
      );
      check([...compiled.found.values()].every(Boolean), 'unresolved_prompt_reference ' + f.id);
      const value = joinPrompt(upstream, compiled.text);
      if (value) {
        check(promptLength(value) <= (f.maxLength ?? 65536), 'prompt_too_long ' + f.id);
        inputs[f.id] = value;
      } else if (f.positivePrompt) {
        delete inputs[f.id];
        // 工作流的示例正文不能默认成为本次创意。历史任务仍允许只读核验。
        if (!remoteText.has(f.id) && !state.locked.has(f.id) && (!f.optional || f.default))
          missingPrompt = fieldLabel(f, state.rows);
      }
    } else if (material && 'item' in material) {
      files.push(f.id);
      if (material.output) artifacts.set(f.id, material.item.id);
      else inputs[f.id] = { assetId: material.item.id };
    }
    const count =
      remoteText.has(f.id) || artifacts.has(f.id)
        ? 1
        : countInput(inputs[f.id] ?? state.effectiveValues[f.id]);
    counts.set(f.id, count);
    check(
      !link || f.optional || count > 0 || (f.positivePrompt && missingPrompt),
      'required_field ' + f.id,
    );
    check(state.issues.get(f.id)?.kind !== 'choice', 'invalid_choice ' + f.id);
  }
  const count = (field?: string | null) => counts.get(field ?? '') ?? 0;
  const issues = [...assetMinimumIssues(form, count), ...assetMaximumIssues(form, count)];
  check(!issues.length, issues[0]?.[1]);
  return {
    inputs,
    files,
    artifacts,
    remoteText,
    outputs,
    missingPrompt,
    unlisted: unlistedChoices(form, state),
  };
}

// 沿用选择工作流、编辑器自动分配和素材草稿转连线的规则。整批通过才交给普通画布保存。
export function prepareBinding(
  doc: Tv,
  input: Tool<'bind_workflow'>,
  choice: FormChoice,
  refs: References,
  products: Product[],
  editor: Editor,
  run: string,
) {
  const { workflow, form, machineId } = choice;
  check(!form.issues.length, 'form_issues');
  const effects: Effect[] = [];
  let graph = doc.graph;
  const targets = new Set<string>();
  const waiting = new Set<string>();
  for (const item of input.targets) {
    const find = (ref: number) => resolve(graph, refs.ids[ref - 1]);
    const source = item.source ? find(item.source) : undefined;
    let target = item.target ? find(item.target) : undefined;
    const kind =
      item.kind ??
      target?.kind ??
      (workflow.outputKinds?.length === 1 ? workflow.outputKinds[0] : undefined);
    check(
      kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'text',
      'specify_output_kind',
    );
    check(
      workflow.outputKinds?.includes(kind) ?? !workflow.published,
      'unsupported_output ' + kind,
    );
    if (!target) {
      const { newIndex } = item;
      check(source || newIndex, 'specify_source_target_or_new_index');
      const delivery = {
        source: source?.id ?? null,
        slot: (newIndex ? 'output:' : 'bound:') + kind,
        index: newIndex ?? 1,
        run,
      };
      const linked = graph.nodes.filter((n) =>
        newIndex
          ? products.some((p) => p.id === n.id && matchesDelivery(p, delivery))
          : n.kind === kind &&
            (n.workflow?.versionId === workflow.versionId || !materialFor(n, doc)) &&
            graph.edges.some((e) => e.source === source?.id && e.target === n.id),
      );
      check(linked.length <= 1, 'choose_existing_target');
      target = linked[0];
      if (target?.workflow && target.workflow.versionId !== workflow.versionId)
        throw new InvalidEdit('use_existing_target ' + refs.ref(target.id));
      if (!target) {
        const name = item.name ?? workflow.name;
        const anchor = source ?? (item.bindings[0] ? find(item.bindings[0].source) : null);
        target = newCanvasNode(graph, editor, anchor, kind, name, null);
        graph = { ...graph, nodes: [...graph.nodes, target] };
        effects.push({ op: 'add', objects: [{ id: target.id, name }] });
        products = [...products, { id: target.id, ...delivery }];
      }
    }
    check(target.kind === kind && !targets.has(target.id), 'invalid_output_target');
    targets.add(target.id);
    const selected = selectTvWorkflow(target, workflow);
    const state = runParameterState(form, selected.values, { hiddenValues: selected.hiddenValues });
    // 只在本次实际表单的可见字段中精确解析。重名不猜测，最终绑定和回执仍使用原 ID。
    function fieldId(key: string) {
      if (form.fields.some((f) => f.id === key)) return key;
      const matches = form.fields.filter(
        (f) => !state.locked.has(f.id) && fieldLabel(f, state.rows) === key,
      );
      check(
        matches.length === 1,
        matches.length ? 'ambiguous_field_use_id ' + key : 'unknown_field_check_form ' + key,
      );
      return matches[0].id;
    }
    const values = { ...selected.values };
    const explicit = new Set<string>();
    for (const [label, value] of Object.entries(item.values)) {
      const key = fieldId(label);
      check(!explicit.has(key), 'duplicate_field');
      explicit.add(key);
      const field = form.fields.find((f) => f.id === key);
      check(field && !state.locked.has(key), 'invalid_parameter ' + key);
      const expected = [key, fieldLabel(field, state.rows), field.kind].join(' ');
      check(!['image', 'video', 'audio', '3d'].includes(field.kind), 'use_bindings ' + expected);
      check(
        !field.choices.length || field.runtimeChoice || field.choices.some((c) => c === value),
        'invalid_choice ' + expected,
      );
      let numeric: number | bigint | undefined = typeof value === 'number' ? value : undefined;
      if (field.integerAsString && value != null) {
        check(
          (typeof value === 'number' && Number.isSafeInteger(value)) ||
            (typeof value === 'string' && /^(?:0|-?[1-9]\d*)$/.test(value)),
          'expected_decimal_string ' + expected,
        );
        numeric = BigInt(value);
      }
      if (numeric !== undefined) {
        const bound = (s: string) =>
          typeof numeric === 'bigint' && /^-?\d+$/.test(s) ? BigInt(s) : Number(s);
        check(
          (field.minimum == null || numeric >= bound(field.minimum)) &&
            (field.maximum == null || numeric <= bound(field.maximum)),
          'invalid_range ' + expected,
        );
      }
      values[key] = typeof numeric === 'bigint' ? String(numeric) : value;
    }
    const { inactive } = runParameterState(form, values, { hiddenValues: selected.hiddenValues });
    const available = fieldLinks(graph, target.id, form, selected.bindings, inactive);
    const requested = item.bindings.map((b) => ({ ...b, field: fieldId(b.field) }));
    if (source && !requested.some((b) => b.source === item.source)) {
      const fields = form.fields.filter(
        (f) =>
          available.has(f.id) &&
          (source.kind === 'text' ? f.kind === 'string' : f.kind === source.kind),
      );
      const preferred = fields.filter((f) => f.positivePrompt);
      const choices = preferred.length ? preferred : fields;
      check(
        choices.length === 1,
        choices.length
          ? 'specify_binding_field'
          : 'source_has_no_matching_field: source is the input, target is the output',
      );
      requested.push({ field: choices[0].id, source: item.source! });
    }
    check(new Set(requested.map((b) => b.field)).size === requested.length, 'duplicate_field');
    const draft = { ...selected.bindings };
    for (const b of requested) {
      const node = find(b.source);
      check(available.has(b.field) && node.id !== target.id, 'invalid_binding ' + b.field);
      const field = form.fields.find((f) => f.id === b.field)!;
      const wanted = field.kind === 'string' ? 'text' : field.kind;
      check(
        node.kind === wanted || field.additionalAssetKinds?.some((k) => k === node.kind),
        'binding_kind ' +
          fieldLabel(field, state.rows) +
          ' expects ' +
          wanted +
          ', source ' +
          b.source +
          ' is ' +
          node.kind,
      );
      draft[b.field] = draftSource(node.id);
    }
    const { edges, bindings } = persistReferenceLinks(graph, target.id, draft);
    const promptReferences = { ...selected.promptReferences };
    const mapped = new Set<string>();
    for (const [key, mapping] of Object.entries(item.references)) {
      const field = fieldId(key);
      check(!mapped.has(field), 'duplicate_field');
      mapped.add(field);
      check(
        form.promptReferences?.some((p) => p.promptFieldId === field),
        'invalid_prompt_field',
      );
      promptReferences[field] = Object.fromEntries(
        Object.entries(mapping).map(([name, ref]) => {
          const edge = edges.find((e) => e.target === target.id && e.source === find(ref).id);
          check(edge, 'invalid_reference');
          return [name, edge.id];
        }),
      );
    }
    const settings: TvWorkflow = {
      ...selected,
      values,
      machineId: machineId || null,
      bindings,
      ...(Object.keys(promptReferences).length ? { promptReferences } : {}),
    };
    const next = { ...target, workflow: settings };
    for (const edge of edges.slice(graph.edges.length)) {
      const from = resolve(graph, edge.source);
      effects.push({
        op: 'connect',
        objects: [from, next].map((n) => ({ id: n.id, name: n.name ?? kindLabel(n.kind) })),
      });
    }
    graph = { ...graph, edges, nodes: graph.nodes.map((n) => (n.id === next.id ? next : n)) };
    const { bindings: actual, prompts } = describeBinding(graph, next, form, refs);
    // 以表单最终选中的来源为准，包括复用原节点时自动沿用的连线。
    for (const { field, source, inlineChars } of prompts) {
      if (!source || !inlineChars || !explicit.has(field)) continue;
      const material = materialFor(find(source), doc);
      if (material && 'text' in material && values[field] === material.text) delete values[field];
      else check(item.appendPrompt, 'linked_prompt_conflict ' + field + ' source ' + source);
    }
    for (const b of requested)
      check(
        actual.some((a) => a.field === b.field && a.source === b.source),
        'binding_conflict ' + b.field,
      );
    const { missingPrompt } = verifyInputs({ ...doc, graph }, next, form, undefined, waiting);
    check(!missingPrompt, 'bind_prompt_or_set_value ' + missingPrompt);
    effects.push({
      op: 'bind',
      objects: [
        {
          id: next.id,
          name:
            (next.name ?? kindLabel(next.kind)) + ' · ' + workflow.name + ' v' + workflow.version,
        },
      ],
    });
  }
  checkGraphLimits(graph);
  const changed = !sameGraph(doc.graph, graph);
  const preview: Preview = {
    graph: changed ? graph : doc.graph,
    products,
    effects: changed ? effects : [],
    expected: [],
    missing: [],
  };
  return {
    preview,
    targets: [...targets],
    waitingFor: waiting.size
      ? [...waiting].map((id) => ({
          source: refs.ref(id),
          status: doc.tasks[id]?.status ?? 'not_submitted',
        }))
      : undefined,
  };
}
