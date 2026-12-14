import { ApiError, type ApiClient, type AssistantInput, type TvGraph } from '@comfyshop/api-client';
import { t } from '../../../app/i18n';
import { taskResultGroup } from '../tv-graph';
import {
  commitEdit,
  digest,
  check,
  resolve,
  InvalidEdit,
  previewEdit,
  sameGraph,
  type Effect,
  type Product,
  verifyProduct,
  matchesDelivery,
  storyboardEdit,
} from './canvas';
import { conversationInput, type Transcript } from './transcript';
import { cutSequence, renderSequence } from './sequence';
import { capture, captureSources, MediaInputError } from './references';
import { inspectSources, recallDialogue, referenceScope, resultScope } from './sources';
import type {
  Conversation,
  Metrics,
  Generation,
  Checkpoint,
  Plan,
  Suggestion,
} from './conversations';
import { Catalog, describeBinding, prepareBinding, readSkill, type ToolInput } from './workflows';
import {
  generation,
  waitForOutputs,
  statusLabel,
  type TaskResult,
  type GenerationPort,
} from './generation';

type Reply = Awaited<ReturnType<ApiClient['assistant']>>;
type Call = Reply['calls'][number];
export type Decision = Extract<ToolInput, { tool: 'ask_user' }>;
export type TurnOptions = GenerationPort & {
  identityApi: ApiClient;
  saveEdited: ReturnType<
    typeof import('../../assets/asset-queries').useAssetLibraryActions
  >['saveEdited'];
  chat: Conversation;
  saved: (products: Product[], effects: Effect[]) => Promise<boolean>;
  ask: (choice: Decision) => Promise<string>;
  changed: (plan: Plan) => void;
  resume?: Checkpoint;
  skill?: Checkpoint['skill'];
  reference?: string;
  confirmChanged: boolean;
};

// 只读批次交给 SDK 并发执行。媒体读取会更新本轮视觉输入，任务核验会保存回执。
export function independentRead(name: string) {
  return (
    name === 'read_skill' ||
    name === 'recall_dialogue' ||
    name === 'inspect_canvas' ||
    name === 'find_workflows' ||
    name === 'inspect_workflow'
  );
}

export class TurnError extends Error {}

// 单轮的受控模型与工具端口。只有选中的 SDK 请求下一步，工具回执不触发推理。
export class Turn {
  private readonly options: TurnOptions;
  readonly signal: AbortSignal;
  readonly input: ReturnType<typeof conversationInput>;
  readonly id: string;
  private skill?: string;
  private visuals: NonNullable<AssistantInput['visuals']> = [];
  private readonly scope: Set<string>;
  private readonly viewed = new Set<string>();
  private readonly filmInputs = new Set<string>();
  private readonly reviews = new Set<string>();
  private readonly batch = Symbol();
  private readonly started = performance.now();
  // 仅保留本次推理获准执行的一次性调用。历史和工具消息由 SDK 提供。
  private pending = new Map<string, Call>();
  private serial = Promise.resolve();
  private parallel = false;
  private blocked = false;
  private failure?: Error;
  private lastRead?: string;
  private repeated = false;
  private readonly catalog = new Catalog();
  private readonly runs: Generation[];
  private readonly reported = new Set<number>();
  private readonly tasks = new Map<number, TaskResult>();
  private readonly resultGroups = new Map<number, string>();
  get hasActiveTasks() {
    const { tasks } = this.options.get().data;
    return this.runs.some((r) => {
      const task = tasks[r.node];
      return (
        this.reported.has(this.options.refs.ref(r.node)) &&
        task?.id === r.task &&
        (task?.status === 'queued' || task?.status === 'running')
      );
    });
  }
  get unfinishedBatch() {
    return this.runs.some(
      (r) =>
        this.options.authorized.has(r.key) &&
        (r.status === 'ready' || r.status === 'pending' || r.status === 'unverified'),
    );
  }
  private lastGraph: TvGraph;
  private evidence = false;
  // 密文只跟随本轮 SDK 仍在使用的工具组，不写入历史或检查点。
  private readonly continuations = new Map<string, string>();
  private readonly layoutScope = new Set<string>();
  get preferences() {
    return this.options.chat.preferences;
  }
  private correctedReply = false;
  private readonly questions = new Set<string>();
  goals: Checkpoint['goals'];
  plan?: Plan;
  drafts?: Suggestion[];
  get missing() {
    return this.goals.filter(
      (g) => !this.products.some((p) => matchesDelivery(p, g) && verifyProduct(this.lastGraph, p)),
    );
  }
  private products: Product[];
  readonly effects: Effect[] = [];
  readonly metrics: Metrics;
  progress: (message: string) => void = () => {};
  constructor(options: TurnOptions) {
    this.options = options;
    this.scope = referenceScope(options.chat);
    this.input = conversationInput(options.chat);
    this.id = options.id;
    this.signal = options.signal;
    this.products = options.chat.products;
    for (const { render } of this.products)
      if (render?.cuts) options.refs.filmCuts.set(render.asset, render.cuts);
    this.runs = [...options.chat.generations];
    this.goals = options.resume?.goals ?? [];
    this.plan = options.resume?.plan;
    this.lastGraph = options.get().graph;
    this.metrics = {
      engine: options.chat.engine,
      preferences: this.preferences,
      requests: 0,
      interventions: 0,
      tools: 0,
      writes: 0,
      skips: 0,
      corrections: 0,
      input: null,
      output: null,
      firstWrite: null,
      duration: 0,
    };
  }

  // 同一成品可从原任务的第 N 张或展开后的成员读到。无版本的素材仍按本轮引用记录。
  private observation(ref: number, version?: number | null, output = 1) {
    const { refs, get } = this.options;
    const key = JSON.stringify([ref, version, output]);
    if (!version) return key;
    return (
      refs.outputs.get(key) ??
      get().data.resultVersions[refs.ids[ref - 1]]?.[version - 1]?.artifactIds[output - 1] ??
      key
    );
  }

  async predict({ dialogue, rounds }: Transcript): Promise<Reply> {
    if (dialogue.at(-1)?.role !== 'user') throw new TurnError(t('tv.assistantIncomplete'));
    this.signal.throwIfAborted();
    await this.serial;
    if (this.failure) throw this.failure;
    if (this.pending.size) throw new TurnError(t('tv.assistantIncomplete'));
    const { api, get, refs, chat } = this.options;
    const editor = get();
    if (!editor.editable) throw new TurnError(t('tv.assistantReadOnly'));
    // 只拦截连续原样重放。比较 SDK 实际送来的请求和回执，换参数、出现新事实均可继续。
    const last = rounds.at(-1);
    if (last) {
      const signature = digest(
        last.map(({ name, arguments: args, result }) => [name, args, result]),
      );
      const duplicate = signature === this.lastRead;
      if (duplicate && (this.blocked || this.repeated)) throw new TurnError(t('tv.assistantLimit'));
      this.repeated = duplicate;
      this.lastRead = signature;
    }
    const prior = chat.checkpoint;
    const context = {
      ...refs.scene(editor, this.products),
      skill: this.skill,
      history: this.input.history,
      previous: chat.lines
        .filter((line) => line.effects?.length)
        .slice(-3)
        .map((line) => ({
          targets: line.refs?.map((id) => refs.ref(id)),
          operations: line.effects?.slice(-24).map((e) => ({
            op: e.op,
            refs: e.objects.map((n) => refs.ref(n.id)),
            group: e.group && refs.ref(e.group),
          })),
        })),
      interrupted: prior && {
        resuming: !!this.options.resume,
        selection: prior.selected.map((id) => refs.ref(id)),
        goals: prior.goals.map(({ slot, index, source }) => ({
          slot,
          index,
          source: source && refs.ref(source),
        })),
        changed: this.options.confirmChanged,
        tasks: [...this.tasks.values()].map((r) => ({
          ...r,
          authorized: this.runs.some(
            (item) => item.node === refs.ids[r.target - 1] && this.options.authorized.has(item.key),
          ),
        })),
      },
      plan: this.plan,
      readOnly: this.preferences.approval === 'read',
    };
    const scene = JSON.stringify(context);
    if (scene.length > 192000) throw new TurnError(t('tv.assistantLong'));
    this.progress(rounds.length ? t('tv.assistantChecking') : t('tv.assistantWait'));
    for (const frame of this.visuals)
      if (frame.ref !== null)
        this.viewed.add(this.observation(frame.ref, frame.version, frame.output ?? 1));
    for (const [first] of rounds) first.continuation = this.continuations.get(first.id);
    const request = () => {
      this.signal.throwIfAborted();
      this.metrics.requests++;
      return api.assistant(
        editor.data.id,
        {
          dialogue,
          scene,
          enableTools: true,
          readOnly: context.readOnly,
          turnId: this.id,
          thinking: this.preferences.thinking,
          rounds,
          visuals: this.visuals,
        },
        this.signal,
      );
    };
    // 无效的上游回复只允许一次纠正，仅重试本次推理，禁止重放工具。
    let result: Reply;
    try {
      result = await request();
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 502 || this.correctedReply) throw error;
      this.correctedReply = true;
      this.metrics.corrections++;
      result = await request();
    }
    this.signal.throwIfAborted();
    if (result.inputTokens != null)
      this.metrics.input = (this.metrics.input ?? 0) + result.inputTokens;
    if (result.outputTokens != null)
      this.metrics.output = (this.metrics.output ?? 0) + result.outputTokens;
    if (result.reasoningTokens != null)
      this.metrics.reasoning = (this.metrics.reasoning ?? 0) + result.reasoningTokens;
    if (result.cachedTokens != null)
      this.metrics.cached = (this.metrics.cached ?? 0) + result.cachedTokens;
    if (result.calls.length) {
      if (result.continuation) this.continuations.set(result.calls[0].id, result.continuation);
      if (
        result.calls.some((call) =>
          rounds.some((round) => round.some((previous) => previous.id === call.id)),
        )
      )
        throw new TurnError(t('tv.assistantCallConflict'));
      this.pending = new Map(result.calls.map((call) => [call.id, call]));
      // 同一表单的不同工作机选择会写入同一个绑定候选，必须按次序处理。
      const forms = result.calls.flatMap(({ payload: p }) =>
        p?.tool === 'inspect_workflow' ? [p.option ?? 'bound'] : [],
      );
      this.parallel =
        result.calls.every((c) => independentRead(c.name)) && new Set(forms).size === forms.length;
    }
    this.blocked = result.calls.slice(0, -1).some((c) => c.name === 'ask_user');
    return result;
  }

  // SDK 决定何时调用工具。按 ID 只领取一次，串行保护共享画布和审批。
  async execute(name: string, id: string): Promise<string> {
    this.signal.throwIfAborted();
    const call = this.pending.get(id);
    if (!call || call.name !== name) {
      this.failure = new TurnError(t('tv.assistantIncomplete'));
      throw this.failure;
    }
    this.pending.delete(id);
    const execute = async () => {
      this.signal.throwIfAborted();
      if (this.failure) throw this.failure;
      this.metrics.tools++;
      let result;
      if (this.blocked && !independentRead(name)) {
        this.metrics.skips++;
        result = { ok: false, error: name === 'ask_user' ? 'ask_separately' : 'dependency_failed' };
      } else {
        try {
          result = await this.apply(call);
        } catch (cause) {
          const error =
            cause instanceof MediaInputError && name === 'inspect_sources'
              ? new InvalidEdit('visual_unavailable ' + cause.message)
              : cause;
          if (!(error instanceof InvalidEdit)) throw error;
          const message = {
            task_mismatch: 'tv.assistantUnverified',
            input_changed: 'tv.assistantInputChanged',
            task_changed: 'tv.assistantTaskChanged',
            cancelled: 'tv.assistantStopped',
            canvas_changed: 'tv.assistantCanvasChanged',
            save_mismatch: 'tv.assistantSaveMismatch',
            storage_failed: 'tv.assistantStorage',
            export_unavailable: 'tv.assistantExportUnavailable',
            read_only: 'tv.assistantReadOnly',
          } as const;
          if (Object.hasOwn(message, error.message)) {
            if (['input_changed', 'task_changed', 'read_only', 'cancelled'].includes(error.message))
              this.options.authorized.clear();
            throw new TurnError(t(message[error.message as keyof typeof message]));
          }
          this.metrics.corrections++;
          if (!this.parallel) this.blocked = true;
          result = { ok: false, error: error.message };
        }
      }
      // 计划由引擎维护。一次核验可以覆盖多个步骤，计划本身不能作为完成依据。
      if (
        name !== 'update_plan' &&
        result.ok &&
        (!('written' in result) ||
          result.written ||
          ('film' in result && result.film) ||
          name === 'show_drafts')
      )
        this.evidence = true;
      return JSON.stringify(result);
    };
    if (this.parallel || name === 'read_skill' || name === 'recall_dialogue')
      return execute().catch((error: unknown) => {
        this.failure = error instanceof Error ? error : new TurnError(t('tv.assistantFailed'));
        throw this.failure;
      });
    const operation = this.serial.then(execute);
    this.serial = operation.then(
      () => {},
      (reason: unknown) => {
        this.failure = reason instanceof Error ? reason : new TurnError(t('tv.assistantFailed'));
      },
    );
    return operation;
  }

  private recordTask = (effect: Effect) => {
    this.effects.push(effect);
    for (const item of effect.objects) this.reported.add(this.options.refs.ref(item.id));
    if (effect.op === 'submit') {
      this.metrics.writes++;
      this.metrics.firstWrite ??= Math.round(performance.now() - this.started);
    }
  };

  private async apply(call: Call) {
    const { get, refs, chat, id, approve, saved } = this.options;
    if (!call.payload) throw new InvalidEdit(call.issue ?? 'invalid_arguments');
    const editor = get();
    const { api } = this.options;
    const input =
      call.payload.tool === 'write_storyboard' ? storyboardEdit(call.payload) : call.payload;
    if (!editor.editable) throw new InvalidEdit('read_only');
    if (input.tool === 'recall_dialogue')
      return { ok: true, messages: recallDialogue(chat, input, refs) };
    if (input.tool === 'read_skill') return { ok: true, document: await readSkill(input.section) };
    if (input.tool === 'find_workflows')
      return {
        ok: true,
        ...(await this.catalog.find(
          api,
          this.options.identityApi,
          input,
          this.signal,
          editor.data.id,
        )),
      };
    const doc = await editor.flush();
    const before = doc.graph;
    this.signal.throwIfAborted();
    if (!sameGraph(before, this.lastGraph)) {
      this.lastGraph = before;
      this.layoutScope.clear();
      // 费用工具按目标与上游指纹独立核验。普通编辑遇到新现场先给 SDK 最新关系，不能套用旧预演。
      if (
        input.tool === 'edit_canvas' ||
        input.tool === 'edit_sequence' ||
        input.tool === 'export_sequence' ||
        input.tool === 'bind_workflow'
      )
        throw new InvalidEdit('canvas_refreshed');
    }
    if (input.tool === 'update_plan') {
      const { done, remaining } = input;
      const steps = [...done, ...remaining];
      check(steps.every((s) => s.trim()) && new Set(steps).size === steps.length, 'invalid_plan');
      check(
        this.evidence || done.every((s) => this.plan?.done.includes(s)),
        'plan_requires_receipts',
      );
      this.plan = { done, remaining };
      this.evidence = false;
      this.options.changed(this.plan);
      if (!(await saved([...this.products], [...this.effects])))
        throw new TurnError(t('tv.assistantStorage'));
      return { ok: true, plan: this.plan };
    }
    if (input.tool === 'ask_user') {
      check(!this.questions.has(input.question.trim()), 'check_context_before_asking_again');
      this.questions.add(input.question.trim());
      const answer = await this.options.ask(input);
      this.signal.throwIfAborted();
      return { ok: true, answer };
    }
    if (input.tool === 'show_drafts') {
      const drafts = this.drafts ?? [];
      this.drafts = drafts.concat(
        input.drafts.map((d, i) => ({
          index: drafts.length + i + 1,
          source: d.source ? resolve(before, refs.ids[d.source - 1]).id : null,
          name: d.name,
          text: d.text,
        })),
      );
      return { ok: true, displayed: input.drafts.length, written: false };
    }
    if (input.tool === 'record_review') {
      const key = this.observation(input.target, input.version, input.output ?? 1);
      if (input.version != null) check(this.viewed.has(key), 'observe_version_first');
      else check(this.viewed.has(key) || this.tasks.has(input.target), 'check_task_first');
      const node = resolve(before, refs.ids[input.target - 1]);
      check(input.note.trim().length > 0, 'empty_review');
      this.reviews.add(
        [
          node.name,
          input.version && 'v' + input.version,
          input.output && '#' + input.output,
          input.note.trim(),
        ]
          .filter(Boolean)
          .join(' · '),
      );
      return { ok: true, target: input.target, version: input.version };
    }
    if (input.tool === 'inspect_sources') {
      const allowed = new Set([...this.scope, ...resultScope(doc, this.runs)]);
      const outside = input.targets.filter((target) => !allowed.has(refs.ids[target - 1]));
      if (outside.length && !input.requestAccess) {
        return {
          ok: false,
          error: 'outside_reference_scope',
          outside,
          available: before.nodes.filter((n) => allowed.has(n.id)).map((n) => refs.ref(n.id)),
          guidance:
            '可按编号直接引用，无需正文。获准的输出含绑定正文与来源。额外读取可用 requestAccess 申请。',
        };
      }
      const result = await inspectSources(
        input,
        doc,
        this.options,
        allowed,
        input.replaceVisuals && input.visuals ? [] : this.visuals,
      );
      for (const ref of outside) this.scope.add(refs.ids[ref - 1]);
      this.visuals = result.visuals;
      for (const row of result.reports) {
        if (row.media.some((m) => m.sound && 'rmsDb' in m.sound))
          this.viewed.add(this.observation(row.target));
        for (const item of row.history)
          if (
            'output' in item &&
            (item.text || (item.kind === 'audio' && item.sound && 'rmsDb' in item.sound))
          )
            this.viewed.add(this.observation(row.target, item.version, item.output));
      }
      const objects = result.reports.map((row) => ({
        id: refs.ids[row.target - 1],
        name: row.name ?? String(row.target),
      }));
      this.effects.push({ op: 'inspect_sources', objects });
      return { ok: true, targets: result.reports, replacedVisuals: result.replacedVisuals };
    }
    if (input.tool === 'inspect_workflow')
      return { ok: true, ...(await this.catalog.inspect(api, input, refs, doc, this.signal)) };
    const writes =
      input.tool === 'edit_canvas' ||
      input.tool === 'edit_sequence' ||
      input.tool === 'generate' ||
      input.tool === 'export_sequence' ||
      input.tool === 'bind_workflow';
    if (writes && this.preferences.approval === 'read') throw new InvalidEdit('read_only');
    if (input.tool === 'generate' || input.tool === 'check_tasks') {
      const outcome = await generation(input, doc, this.runs, this.options, this.recordTask);
      for (const item of outcome.results) {
        this.reported.add(item.target);
        this.tasks.set(item.target, item);
      }
      let refreshed = await get().refresh();
      if (input.waitForOutputs && refreshed && !outcome.issue) {
        refreshed = await waitForOutputs(
          outcome.results,
          this.runs,
          refreshed,
          this.options,
          this.progress,
        );
      }
      if (refreshed) this.lastGraph = refreshed.graph;
      if (input.tool === 'generate' && !outcome.results.some((r) => r.submitted))
        this.metrics.skips++;
      for (const r of this.runs) if (r.task) this.scope.add(r.node);
      if (this.effects.length && !(await saved([...this.products], [...this.effects])))
        throw new TurnError(t('tv.assistantStorage'));
      const results = outcome.results.map((r) => {
        const node = refs.ids[r.target - 1];
        // 重查和刷新不会增加任务数，且不向模型暴露任务 ID 或请求键。
        const sessionTaskCount = new Set(
          this.runs.filter((run) => run.node === node && run.task).map((run) => run.task),
        ).size;
        const output = refreshed?.outputs[node]?.find(
          (o) => o.taskId === refreshed.tasks[node]?.id,
        );
        const task =
          this.runs.findLast((run) => run.node === node)?.task ?? refreshed?.tasks[node]?.id;
        this.resultGroups.delete(r.target);
        if (refreshed && task && r.inputsVerified && r.status === 'succeeded') {
          const grouped = taskResultGroup(refreshed, node, task);
          if (grouped) {
            const { group, tiles } = grouped;
            const name = group.name ?? t('tv.group');
            this.resultGroups.set(
              r.target,
              name + ' · ' + t('executionDialog.images', tiles.length),
            );
            const members = tiles.map((tile) => ({ target: refs.ref(tile.id), name: tile.name }));
            return {
              ...r,
              sessionTaskCount,
              resultGroup: { target: refs.ref(group.id), name, members },
            };
          }
          if (r.outputs > 1 && refreshed.graph.nodes.find((n) => n.id === node)?.kind === 'image')
            this.resultGroups.set(r.target, t('executionDialog.images', r.outputs));
        }
        return r.status === 'succeeded' && output?.media.kind === 'video'
          ? {
              ...r,
              sessionTaskCount,
              durationMs: output.media.durationMs,
              hasAudio: output.media.hasAudio,
              width: output.media.width,
              height: output.media.height,
            }
          : { ...r, sessionTaskCount };
      });
      return { ok: !outcome.issue, ...outcome, results };
    }
    if (input.tool === 'inspect_canvas') {
      if (!input.preview)
        return { ok: true, ...refs.scene({ ...editor, graph: before }, this.products, input) };
      // 沿用写入前的纯预演，不保存画布、计划、排版归属或授权。
      const { graph } = previewEdit(
        before,
        { tool: 'edit_canvas', relation: 'correct', commands: input.preview, expected: [] },
        refs,
        this.products,
        id,
        editor,
      );
      const draft = refs.scene({ ...editor, graph }, this.products, input);
      const changed = draft.nodes
        .filter(({ ref }) => {
          const key = refs.ids[ref - 1];
          const a = resolve(before, key),
            b = resolve(graph, key);
          return a.x !== b.x || a.y !== b.y || a.width !== b.width || a.height !== b.height;
        })
        .map(({ ref, x, y, width, height }) => ({ ref, x, y, width, height }));
      return {
        ok: true,
        written: false,
        preview: { changed, space: draft.space, nextOffset: draft.nextOffset },
      };
    }
    const bind = (option: Extract<ToolInput, { tool: 'bind_workflow' }>) => {
      const choice = this.catalog.forms.get(option.option);
      check(choice, 'inspect_workflow_first');
      return {
        choice,
        ...prepareBinding(
          doc,
          option,
          choice,
          refs,
          this.products,
          editor,
          this.options.resume?.user ?? id,
        ),
      };
    };
    const binding = input.tool === 'bind_workflow' ? bind(input) : undefined;
    const choice = binding?.choice;
    const cut =
      input.tool === 'edit_sequence'
        ? cutSequence(input, doc, refs, this.products, id, editor)
        : undefined;
    const film =
      input.tool === 'export_sequence' || input.tool === 'deliver_video'
        ? await renderSequence(input, doc, this.products, this.options, this.scope, this.progress)
        : undefined;
    const preview =
      input.tool === 'edit_canvas'
        ? previewEdit(
            before,
            input,
            refs,
            this.products,
            this.options.resume?.user ??
              (input.relation === 'resume' ? chat.checkpoint?.user : undefined) ??
              id,
            editor,
            [...chat.lines.flatMap((line) => line.effects ?? []), ...this.effects],
          )
        : (cut?.preview ?? film?.preview ?? binding!.preview);
    if (call.payload.tool === 'write_storyboard')
      check(!preview.missing.length, 'incomplete_storyboard');
    if (
      input.tool === 'edit_canvas' &&
      input.relation === 'resume' &&
      !this.goals.length &&
      chat.checkpoint
    )
      this.goals = chat.checkpoint.goals;
    const written = await commitEdit(
      get,
      before,
      preview,
      this.batch,
      this.signal,
      async (changes) => {
        const conflict =
          this.options.confirmChanged &&
          input.tool === 'edit_canvas' &&
          (input.relation === 'resume' || input.relation === 'correct');
        if (film) return true; // 编码和上传前已确认。
        const mode = this.preferences.approval;
        if (!this.drafts && !conflict && mode === 'auto' && !changes.some((e) => e.op === 'remove'))
          return true;
        // 授权模式只复用本轮明确列过的节点排版范围。改文、改绑、删除、导出和费用另审。
        const scoped = mode === 'scope' && !conflict && !changes.some((e) => e.op === 'remove');
        const ids = changes.flatMap((e) => e.objects.map((o) => o.id));
        if (
          scoped &&
          changes.every((e) => e.op === 'arrange') &&
          ids.every((key) => this.layoutScope.has(key))
        )
          return true;
        if (!(await approve(changes, scoped))) return false;
        if (scoped) for (const key of ids) this.layoutScope.add(key);
        return true;
      },
    );
    for (const goal of preview.expected) {
      if (
        !this.goals.some(
          (g) =>
            g.run === goal.run &&
            g.slot === goal.slot &&
            g.index === goal.index &&
            g.source === goal.source,
        )
      )
        this.goals = [...this.goals, goal];
    }
    if (binding && choice) get().rememberWorkflow(choice.workflow);
    this.lastGraph = preview.graph;
    this.products = preview.products;
    if (film) this.scope.add(refs.ids[film.receipt.target - 1]);
    if (written) {
      this.metrics.writes++;
      this.metrics.firstWrite ??= Math.round(performance.now() - this.started);
    } else this.metrics.skips++;
    if (written || film) {
      this.effects.push(...preview.effects);
      for (const e of preview.effects)
        if (e.op === 'add') for (const node of e.objects) this.scope.add(node.id);
      if (!(await saved([...this.products], [...this.effects])))
        throw new TurnError(t('tv.assistantStorage'));
    }
    // 保存成功后再回看成片。取帧失败只影响评价，不重放已经完成的导出。
    let frameTimesMs: number[] | undefined;
    if (film?.cuts) {
      refs.filmCuts.set(film.asset.id, film.cuts);
      const ref = film.receipt.target;
      this.visuals = [];
      try {
        this.visuals = (
          await captureSources(
            [
              {
                ref,
                name: 'MP4',
                media: film.asset.media,
                asset: film.asset.id,
                ...('original' in film.receipt
                  ? { version: film.receipt.version, output: film.receipt.output }
                  : {}),
              },
            ],
            refs,
            this.signal,
            [],
          )
        ).visuals;
      } catch (error) {
        if (!(error instanceof MediaInputError)) throw error;
        this.signal.throwIfAborted();
      }
      frameTimesMs = this.visuals.flatMap((v) => (v.atMs == null ? [] : [v.atMs]));
      if (frameTimesMs.length) {
        // 只沿实际剪入的成品和提交时签收的素材回溯，不能替无关任务或新版本作证。
        for (const output of film.inputs) this.filmInputs.add(output);
        for (const run of [...this.runs].reverse())
          if (run.verified && run.outputs.some((id) => this.filmInputs.has(id)))
            for (const material of run.materials) this.filmInputs.add(material.output);
      }
    }
    const missing = this.missing;
    return {
      ok: true,
      written,
      timeline: cut?.timeline,
      waitingFor: binding?.waitingFor,
      film: film && { ...film.receipt, frameTimesMs },
      bound:
        binding && choice
          ? binding.targets.map((target) => ({
              target: refs.ref(target),
              workflow: choice.workflow.name,
              version: choice.workflow.version,
              ...describeBinding(preview.graph, resolve(preview.graph, target), choice.form, refs),
            }))
          : undefined,
      missing: missing.length
        ? missing.map(({ slot, index, source }) => ({
            slot,
            index,
            source: source && refs.ref(source),
          }))
        : undefined,
      effects: preview.effects.map((e) => ({
        op: e.op,
        objects: e.objects.map((n) => refs.ref(n.id)),
        group: e.group && refs.ref(e.group),
      })),
    };
  }

  // 预检只恢复现场。只展示本轮实际请求或补记的任务，旧批次不能淹没新的审片和剪辑。
  get taskRows() {
    return [...this.reported].flatMap((target) => {
      const item = this.tasks.get(target);
      const id = this.options.refs.ids[target - 1];
      const run = this.runs.findLast((r) => r.node === id);
      const status = item?.status ?? run?.status;
      if (!status) return [];
      const node = this.lastGraph.nodes.find((n) => n.id === id);
      const name = [node?.name ?? t('tv.assistantSubmit'), this.resultGroups.get(target)]
        .filter(Boolean)
        .join(' · ');
      return [{ name, status: statusLabel(status) }];
    });
  }

  // 最终交付物有独立的审片依据，不要求把每张中间图也当作交付物逐一审看。
  verifiedReply(text: string) {
    const reviewed = [...this.reported].every((target) => {
      const item = this.tasks.get(target);
      if (item?.status !== 'succeeded' || !item.outputs) return false;
      if (item.version == null) return false;
      const node = this.options.refs.ids[target - 1];
      const run = this.runs.findLast((r) => r.node === node);
      const outputs =
        run?.verified && run.outputs.length
          ? run.outputs
          : this.options.get().data.resultVersions[node]?.[item.version - 1]?.artifactIds;
      if (outputs?.length === item.outputs && outputs.every((id) => this.viewed.has(id)))
        return true;
      return run?.verified && run.outputs.some((id) => this.filmInputs.has(id));
    });
    return reviewed ? text : [...this.reviews].join('\n\n');
  }

  async run(progress: (message: string) => void) {
    this.progress = progress;
    try {
      const { engine } = this.options.chat;
      const engines = {
        ai: () => import('./ai'),
        pi: () => import('./pi'),
        deep: () => import('./deep'),
      };
      const harness = await engines[engine]().catch(() => {
        throw new TurnError(t('tv.assistantLoad'));
      });
      const { authorized, refs, get } = this.options;
      if (authorized.size) {
        // 只读核对中断批次，供引擎区分问进度、续做及新的目标；这里不调度后续写入。
        const targets = this.runs.filter((r) => authorized.has(r.key)).map((r) => refs.ref(r.node));
        const { results } = await generation(
          { tool: 'check_tasks', targets, waitForOutputs: false },
          await get().flush(),
          this.runs,
          this.options,
          this.recordTask,
        );
        for (const item of results) {
          this.tasks.set(item.target, item);
          if (this.options.resume && item.status !== 'succeeded') this.reported.add(item.target);
        }
        if (results.some((item) => item.status === 'cancelled')) {
          authorized.clear();
          if (this.options.resume) {
            this.options.stop();
            this.signal.throwIfAborted();
          }
        }
      }
      const { skill, reference } = this.options;
      if (skill) this.skill = await readSkill(skill);
      this.visuals = reference
        ? [{ ref: null, jpeg: reference }]
        : await capture(refs, get(), this.signal);
      const result = await harness.run(this);
      await this.serial;
      if (this.failure) throw this.failure;
      this.signal.throwIfAborted();
      if (this.missing.length || this.blocked || this.pending.size || !result.trim())
        throw new TurnError(t('tv.assistantIncomplete'));
      return result;
    } catch (error) {
      const cause = this.failure ?? error;
      if (cause instanceof InvalidEdit) {
        if (cause.message === 'task_changed' || cause.message === 'input_changed')
          this.options.authorized.clear();
        if (cause.message === 'task_changed') throw new TurnError(t('tv.assistantTaskChanged'));
        if (cause.message === 'storage_failed') throw new TurnError(t('tv.assistantStorage'));
        throw new TurnError(t('tv.assistantInputChanged'));
      }
      if (cause instanceof MediaInputError) throw new TurnError(cause.message);
      if (cause instanceof ApiError || cause instanceof TurnError) throw cause;
      throw new TurnError(t('tv.assistantFailed'));
    } finally {
      this.metrics.duration = Math.round(performance.now() - this.started);
    }
  }
}
