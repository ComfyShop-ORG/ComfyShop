import {
  ApiError,
  type ApiClient,
  type Task,
  type Tv,
  type TvNode,
  type WorkflowFormData,
} from '@comfyshop/api-client';
import { readTextMaterial } from '../../../data/read-text-material';
import { t } from '../../../app/i18n';
import { runIntent } from '../../../data/request-id';
import {
  isTaskActive,
  taskHasExecutionProgress,
  taskStatus,
  taskStatusLabel,
} from '../../../domain/types';
import type { useTvEditor } from '../tv-context';
import { kindLabel } from '../tv-graph';
import { generationFingerprint, type useTvSubmit } from '../use-tv-submit';
import { check, resolve, digest, type Effect, type References } from './canvas';
import { taskVersion } from './references';
import type { Generation } from './conversations';
import { readForm, verifyInputs, type ToolInput } from './workflows';

type GenerationInput = Extract<ToolInput, { tool: 'generate' | 'check_tasks' }>;
export type GenerationPort = {
  api: ApiClient;
  signal: AbortSignal;
  get: () => ReturnType<typeof useTvEditor>;
  submit: ReturnType<typeof useTvSubmit>;
  id: string;
  authorized: Set<string>;
  refs: References;
  approve: (effects: Effect[], layout?: boolean) => Promise<boolean>;
  stop: () => void;
  saveRuns: (runs: Generation[]) => Promise<boolean>;
};
type TaskState = Pick<Generation, 'status' | 'task' | 'outputs' | 'verified'>;
type Results = Pick<Tv, 'tasks' | 'resultVersions'>;

function receipt(
  run: Pick<Generation, 'node' | 'version' | 'task'>,
  doc: Results,
  task: Task,
  verified: boolean,
): TaskState {
  check(task.versionId === run.version && (!run.task || run.task === task.id), 'task_mismatch');
  const outputs =
    doc.resultVersions[run.node]?.find((v) => v.taskId === task.id)?.artifactIds ?? [];
  const status =
    task.status !== 'cancelled' && (!verified || (task.status === 'succeeded' && !outputs.length))
      ? 'unverified'
      : task.status;
  return { status, task: task.id, outputs, verified };
}
function matches(task: Task, node: TvNode, inputs: ReturnType<typeof verifyInputs>['inputs']) {
  const w = node.workflow!;
  if (
    task.workflowId !== w.workflowId ||
    task.versionId !== w.versionId ||
    task.machineId !== (w.machineId || null)
  )
    return false;
  return Object.entries(inputs).every(([key, value]) => {
    const actual = task.inputValues[key];
    if (value && typeof value === 'object')
      return !!actual && typeof actual === 'object' && actual.assetId === value.assetId;
    return actual === value;
  });
}
async function resolvedInputs(doc: Tv, node: TvNode, form: WorkflowFormData, signal: AbortSignal) {
  const current = verifyInputs(doc, node, form);
  if (!current.remoteText.size) return current;
  const text = new Map<string, string>();
  for (const [field, src] of current.remoteText)
    text.set(field, await readTextMaterial(src, signal));
  return verifyInputs(doc, node, form, text);
}

const label = (n: TvNode) => n.name ?? kindLabel(n.kind);
export function runLabel(record: Generation, doc: Results) {
  const task = doc.tasks[record.node];
  const run =
    task && task.id === record.task && task.versionId === record.version
      ? receipt(record, doc, task, record.verified)
      : record;
  return statusLabel(run.status);
}

export function statusLabel(status: Generation['status'] | 'not_submitted') {
  if (status === 'ready' || status === 'not_submitted') return t('tv.assistantNotSubmitted');
  return status === 'pending' || status === 'unverified'
    ? t('tv.assistantPendingCheck')
    : taskStatus[status];
}

function fingerprintFor(doc: Tv, target: string, form: WorkflowFormData, machine: string) {
  const node = resolve(doc.graph, target);
  check(node.workflow, 'input_changed');
  return generationFingerprint(doc, target, form, node.workflow, machine);
}

function inputDigest(node: TvNode, fingerprint: string) {
  return digest([node.kind, node.name, fingerprint]);
}

function result(target: number, run?: TaskState, submitted = false, version?: number) {
  const status =
    !run || run.status === 'ready'
      ? ('not_submitted' as const)
      : run.status === 'pending'
        ? ('unverified' as const)
        : run.status;
  return {
    target,
    status,
    version,
    outputs: run?.outputs.length ?? 0,
    submitted,
    inputsVerified: !!run?.verified,
  };
}

export type TaskResult = ReturnType<typeof result> & {
  previousVersion?: number;
  requiresMode?: 'variant';
};

// 非确定响应只能按当前操作者和原请求键查证。请求无响应与已确认没有记录是两种状态。
async function lookup(port: GenerationPort, tv: string, run: Generation) {
  try {
    return await port.api.tvRun(tv, run.node, run.key, port.signal);
  } catch (error) {
    port.signal.throwIfAborted();
    if (error instanceof ApiError && error.status >= 400 && error.status < 500) throw error;
    return undefined;
  }
}

async function verifiedBinding(port: GenerationPort, doc: Tv, node: TvNode, run?: Generation) {
  if (
    !node.workflow ||
    (run && (node.workflow.versionId !== run.version || node.kind !== run.kind))
  )
    return;
  const workflow = doc.workflows[node.workflow.versionId];
  if (!workflow) return;
  const { choice } = await readForm(port.api, workflow, port.signal, node.workflow.machineId);
  // 工作机离线、表单暂不可用不能作为输入改变的证据。
  if (!choice || choice.form.issues.length) return null;
  if (run) {
    const fingerprint = fingerprintFor(doc, node.id, choice.form, choice.machineId);
    if (run.approval.input !== inputDigest(node, fingerprint)) return;
  }
  return resolvedInputs(doc, node, choice.form, port.signal);
}

async function verifyTask(
  port: GenerationPort,
  doc: Tv,
  node: TvNode,
  task: Task,
  run?: Generation,
) {
  const values = await verifiedBinding(port, doc, node, run);
  if (!values) return;
  for (const { field, output, asset } of run?.materials ?? []) {
    if (values.artifacts.get(field) === output) values.inputs[field] = { assetId: asset };
  }
  if (values.files.some((field) => !values.inputs[field])) return;
  return matches(task, node, values.inputs);
}

export async function generation(
  input: GenerationInput,
  doc: Tv,
  runs: Generation[],
  port: GenerationPort,
  record: (e: Effect) => void,
) {
  const { api, signal, refs, get, id } = port;
  const targets = input.targets.length
    ? input.targets.map((ref) => resolve(doc.graph, refs.ids[ref - 1]).id)
    : runs.length
      ? Array.from(
          new Set(
            runs
              .filter(
                (r) => r.run === runs.at(-1)?.run && doc.graph.nodes.some((n) => n.id === r.node),
              )
              .map((r) => r.node),
          ),
        )
      : refs.selected.filter((n) => doc.tasks[n]);
  check(targets.length && new Set(targets).size === targets.length, 'invalid_targets');
  async function save(...items: Generation[]) {
    for (const run of items) {
      const at = runs.findIndex((r) => r.key === run.key);
      if (at < 0) runs.push(run);
      else runs[at] = run;
    }
    check(await port.saveRuns([...runs]), 'storage_failed');
  }
  const fresh = await api.tv(doc.id, signal);
  const plans = [];
  // 只在本次报价或提交已获准后登记临时素材。原键回查仅核对已登记的对应关系。
  const reused = new Map<string, string>();
  async function prepareOutputAssets(values: Awaited<ReturnType<typeof resolvedInputs>>) {
    const files = [];
    for (const [field, output] of values.artifacts) {
      signal.throwIfAborted();
      const asset = reused.get(output) ?? (await api.useArtifactInput(output, signal)).id;
      reused.set(output, asset);
      values.inputs[field] = { assetId: asset };
      files.push({ field, output, asset });
    }
    return files;
  }
  const results: TaskResult[] = [];
  const nonTaskTargets: number[] = [];
  for (const nodeId of targets) {
    const node = fresh.graph.nodes.find((n) => n.id === nodeId);
    check(node, 'input_changed');
    const latest = fresh.tasks[node.id];
    const target = refs.ref(node.id);
    let existing = runs.findLast((r) => r.node === node.id);
    // 导入素材、时间轴及本地导出的文件没有生成任务。保留已授权但尚未受理的真实目标。
    if (input.tool === 'check_tasks' && !existing && !latest && !node.workflow) {
      nonTaskTargets.push(target);
      continue;
    }
    if (existing) {
      const restoring = port.authorized.has(existing.key) && existing.run !== id;
      const task =
        !restoring && existing.task && latest?.id === existing.task
          ? latest
          : await lookup(port, doc.id, existing);
      if (task) {
        const verified =
          (!restoring && existing.verified) ||
          (await verifyTask(port, fresh, node, task, existing)) === true;
        const recovered = !existing.task;
        existing = { ...existing, ...receipt(existing, fresh, task, verified) };
        if (recovered && verified) {
          // 补记之前已受理的回执，不将原键查询计作本轮写入。
          record({ op: 'check_tasks', objects: [{ id: node.id, name: label(node) }] });
        }
        await save(existing);
      } else if (task === undefined || existing.task) {
        const uncertain: Generation = { ...existing, status: 'unverified', verified: false };
        await save(uncertain);
        results.push(result(target, uncertain));
        continue;
      } else {
        // 原键明确无记录。若同时出现了另一项任务，不能把它当作本轮受理，也不能重复生成。
        check((latest?.id ?? null) === existing.approval.previousTaskId, 'task_changed');
        existing = { ...existing, status: 'ready' };
        await save(existing);
      }
    }
    let state: TaskState | undefined = existing;
    const previousVersion =
      latest?.status === 'succeeded' ? taskVersion(fresh, node.id, latest.id) : undefined;
    const priorOutput = previousVersion !== undefined;
    const variant = input.tool === 'generate' && input.mode === 'variant';
    // 既有成品与当前输入不同，不能推断为回执丢失。保留旧版事实，由引擎决定是否申请另出新版。
    // 原键待核实、正在恢复或本轮已受理的项始终走上面的查证路径。
    const settled =
      existing &&
      existing.verified &&
      existing.task === latest?.id &&
      existing.run !== id &&
      !port.authorized.has(existing.key);
    if (latest && !(variant && priorOutput) && (!existing || (settled && priorOutput))) {
      const verified = await verifyTask(port, fresh, node, latest);
      if (priorOutput && verified === false) {
        // 查任务返回已核实的原版事实。生成检查针对新输入，不能冒认旧版或直接重投。
        const history = input.tool === 'check_tasks' && settled;
        results.push({
          ...(history ? result(target, existing, false, previousVersion) : result(target)),
          inputsVerified: false,
          previousVersion,
          requiresMode: 'variant',
        });
        continue;
      }
      state ??= receipt(
        { node: node.id, version: latest.versionId },
        fresh,
        latest,
        verified === true,
      );
    }
    const ready = existing?.status === 'ready' ? existing : undefined;
    if (input.tool === 'check_tasks' && ready && port.authorized.has(ready.key)) {
      // 未提交项也须核对已绑定的表单和上游。输入已核实不等于已收到任务回执。
      const binding = await verifiedBinding(port, fresh, node, ready);
      check(binding !== undefined, 'input_changed');
      if (binding === null) {
        const uncertain: Generation = { ...ready, status: 'unverified', verified: false };
        await save(uncertain);
        results.push(result(target, uncertain));
      } else results.push({ ...result(target, ready), inputsVerified: true });
      continue;
    }
    // 已取消是服务端终态，换绑会改变输入核验，但不会把已取消的任务变成受理未知。
    // 新一轮可以申请新的提交，不能复用旧批次的授权、请求键或报价。
    const cancelled =
      state?.status === 'cancelled' &&
      state.task === latest?.id &&
      (!existing || !port.authorized.has(existing.key));
    if (
      input.tool === 'check_tasks' ||
      (!ready && existing?.run === id) ||
      isTaskActive(latest?.status) ||
      state?.status === 'unverified' ||
      (input.mode === 'retry_failed'
        ? state?.status !== 'failed' || state.task !== latest?.id
        : input.mode === 'submit' && !!state && !ready && !cancelled)
    ) {
      const version =
        state?.task && state.outputs.length ? taskVersion(fresh, node.id, state.task) : undefined;
      results.push(result(target, state, false, version));
      continue;
    }
    check(node.workflow, 'input_changed');
    const settings = node.workflow;
    const workflow = fresh.workflows[settings.versionId];
    check(workflow, 'missing_workflow');
    const { choice, problem } = await readForm(api, workflow, signal, settings.machineId);
    check(choice && !choice.form.issues.length, problem || 'unavailable_form');
    const { form, machineId, machineName } = choice;
    const values = await resolvedInputs(fresh, node, form, signal);
    check(!values.missingPrompt, 'bind_prompt_or_set_value ' + values.missingPrompt);
    const { inputs, files } = values;
    const fingerprint = generationFingerprint(fresh, node.id, form, settings, machineId);
    const digestAtApproval = inputDigest(node, fingerprint);
    const local = resolve(doc.graph, node.id);
    check(
      inputDigest(local, fingerprintFor(doc, node.id, form, machineId)) === digestAtApproval,
      'input_changed',
    );
    const resuming = !!ready && port.authorized.has(ready.key) && input.mode === 'submit';
    if (resuming) check(ready.approval.input === digestAtApproval, 'input_changed');
    check(
      !values.unlisted || resuming || (input.tool === 'generate' && input.allowUnlisted),
      'unlisted_runtime_choices ' + values.unlisted + ' inspect_another_workflow_or_machine',
    );
    let charge: string = workflow.worker.connection;
    let cost =
      workflow.worker.connection === 'machine'
        ? t('tv.assistantMachineCost')
        : t('tv.assistantExternalCost');
    if (form.costEstimate) {
      if (files.length) {
        if (!resuming)
          check(
            await port.approve([{ op: 'quote', objects: [{ id: node.id, name: label(node) }] }]),
            'cancelled',
          );
        signal.throwIfAborted();
        check(get().editable, 'read_only');
        check(
          fingerprintFor(await get().flush(), node.id, form, machineId) === fingerprint,
          'input_changed',
        );
        await prepareOutputAssets(values);
      }
      const quote = await api.taskCostEstimate(
        {
          workflowId: workflow.id,
          versionId: workflow.versionId,
          inputSchemaHash: form.schemaHash,
          inputValues: inputs,
        },
        signal,
      );
      charge = JSON.stringify([quote.unitPrice, quote.currency, quote.estimated]);
      cost =
        t('runForm.costTotal', quote.unitPrice + ' ' + quote.currency, 1) +
        (quote.estimated ? ' ' + t('runForm.costActualUsage') : '');
    }
    const detail = [
      label(node),
      workflow.name + ' v' + workflow.version,
      machineName,
      cost,
      choice.queueHint,
      values.unlisted ? t('tv.assistantUnlisted', values.unlisted) : undefined,
    ]
      .filter(Boolean)
      .join(' · ');
    const run: Generation = {
      node: node.id,
      key: ready?.approval.input === digestAtApproval ? ready.key : runIntent(fingerprint).key,
      version: workflow.versionId,
      kind: node.kind,
      run: id,
      status: 'ready',
      approval: { input: digestAtApproval, cost: charge, previousTaskId: latest?.id ?? null },
      materials: [],
      outputs: [],
      verified: false,
    };
    const confirmed = resuming && ready.approval.cost === charge;
    plans.push({
      node,
      workflow,
      form,
      settings,
      machineId,
      values,
      detail,
      fingerprint,
      run,
      confirmed,
    });
  }
  if (
    plans.length &&
    runs.some(
      (r) =>
        port.authorized.has(r.key) &&
        (r.status === 'pending' || (r.status === 'unverified' && !r.verified)),
    )
  ) {
    // 不能借同批中其他已确认的目标绕过一次失败的原键核验。
    for (const plan of plans) results.push(result(refs.ref(plan.node.id), plan.run));
    return { results, issue: 'check_tasks_first' };
  }
  const review = plans.filter((p) => !p.confirmed);
  if (review.length) {
    check(
      await port.approve([
        {
          op: 'submit',
          objects: review.map(({ node, detail }) => ({ id: node.id, name: detail })),
        },
      ]),
      'cancelled',
    );
  }
  if (plans.length) {
    signal.throwIfAborted();
    // 一次事务先登记整批授权；即使在第一项等待响应时刷新，后面的目标也不会丢失。
    for (const { run } of plans) {
      const prior = runs.findLast((item) => item.node === run.node);
      if (prior) port.authorized.delete(prior.key);
      port.authorized.add(run.key);
    }
    await save(...plans.map((p) => p.run));
  }
  for (const [position, plan] of plans.entries()) {
    const { node, workflow, form, settings, machineId, values, fingerprint, run } = plan;
    signal.throwIfAborted();
    check(get().editable, 'read_only');
    await get().flush();
    const before = await get().refresh();
    signal.throwIfAborted();
    check(before, 'task_mismatch');
    // 同批前项已被外部取消，旧授权不能再提交剩余项。
    if (
      runs.some(
        (r) =>
          port.authorized.has(r.key) &&
          r.task &&
          r.task === before.tasks[r.node]?.id &&
          before.tasks[r.node].status === 'cancelled',
      )
    ) {
      port.stop();
      signal.throwIfAborted();
    }
    const current = resolve(before.graph, node.id);
    check(
      inputDigest(current, fingerprintFor(before, node.id, form, machineId)) === run.approval.input,
      'input_changed',
    );
    const previousTaskId = run.approval.previousTaskId;
    check((before.tasks[node.id]?.id ?? null) === previousTaskId, 'task_changed');
    const materials = await prepareOutputAssets(values);
    const pending: Generation = { ...run, status: 'pending', materials };
    await save(pending);
    signal.throwIfAborted();
    check(get().editable, 'read_only');
    let task: Task | null | undefined;
    try {
      task = await port.submit(current, workflow, settings, form, machineId, signal, {
        key: run.key,
        fingerprint,
        guard: { previousTaskId, outputs: values.outputs },
      });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof ApiError && [401, 403, 404].includes(error.status)) throw error;
      task = await lookup(port, doc.id, pending);
      if (!task) {
        if (
          task === null &&
          error instanceof ApiError &&
          error.status >= 400 &&
          error.status < 500
        ) {
          await save(run);
          if (error.status !== 409) throw error;
          const latest = await api.tv(doc.id, signal);
          check((latest.tasks[node.id]?.id ?? null) === previousTaskId, 'task_changed');
          check(fingerprintFor(latest, node.id, form, machineId) === fingerprint, 'input_changed');
          results.push(result(refs.ref(node.id), run));
        } else results.push(result(refs.ref(node.id), pending));
        // 由原生引擎根据逐项回执决定是否继续。绝不在网络异常处理里循环投单。
        for (const next of plans.slice(position + 1))
          results.push(result(refs.ref(next.node.id), next.run));
        return { results };
      }
    }
    const accepted = {
      ...pending,
      ...receipt(pending, before, task, matches(task, node, values.inputs)),
    };
    record({ op: 'submit', objects: [{ id: node.id, name: label(node) }] });
    await save(accepted);
    check(accepted.verified, 'task_mismatch');
    results.push(result(refs.ref(node.id), accepted, true));
  }
  return { results, nonTaskTargets: nonTaskTargets.length ? nonTaskTargets : undefined };
}

// 只观察已经受理的任务。等待期间不请求模型，不以任务变化触发提交或重试。
export async function waitForOutputs(
  results: TaskResult[],
  runs: Generation[],
  initial: Tv,
  port: GenerationPort,
  progress: (message: string) => void,
) {
  const pending = results.filter((r) => r.status === 'queued' || r.status === 'running');
  if (!pending.length) return initial;
  const rows = pending.map((r) => {
    const node = port.refs.ids[r.target - 1];
    const run = runs.findLast((item) => item.node === node);
    const task = run?.task ?? initial.tasks[node]?.id;
    check(task, 'task_mismatch');
    return { node, task, run, r };
  });
  const complete = await port.get().waitForTasks(rows, port.signal, (active) => {
    const stages = new Map<string, Task[]>();
    for (const task of active) {
      const label = taskStatusLabel(task.status, task.stage);
      const group = stages.get(label);
      if (group) group.push(task);
      else stages.set(label, [task]);
    }
    const parts = [t('tv.assistantCheckTasks'), rows.length - active.length + ' / ' + rows.length];
    for (const [stage, jobs] of stages) {
      const task = jobs[0];
      if (jobs.length > 1) parts.push(stage + ' × ' + jobs.length);
      else if (taskHasExecutionProgress(task.status, task.stage))
        parts.push(stage + ' ' + task.progress + '%');
      else parts.push(stage);
    }
    progress(parts.join(' · '));
  });
  port.signal.throwIfAborted();
  check(port.get().editable, 'read_only');
  for (const { node, task, run, r } of rows) {
    const target = resolve(complete.graph, node);
    const current = complete.tasks[node];
    check(current?.id === task, 'task_changed');
    const verified = await verifyTask(port, complete, target, current, run);
    check(verified !== false, 'input_changed');
    const state = receipt(
      run ?? { node, version: current.versionId },
      complete,
      current,
      verified === true,
    );
    const version = state.outputs.length ? taskVersion(complete, node, task) : undefined;
    Object.assign(r, result(r.target, state, r.submitted, version));
    if (run) Object.assign(run, state);
  }
  // 用户从任务页取消也结束本轮。先保存真实状态，其他已受理任务不受影响。
  if (rows.some(({ r }) => r.status === 'cancelled')) port.stop();
  check(await port.saveRuns([...runs]), 'storage_failed');
  port.signal.throwIfAborted();
  return complete;
}
