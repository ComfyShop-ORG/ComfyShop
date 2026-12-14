import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Asset, ImageTool, Task } from '@comfyshop/api-client';
import { ApiError } from '@comfyshop/api-client';
import { ReloadIcon } from '@radix-ui/react-icons';
import { Button, Disclosure, IconButton } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { useTaskProgress, useWorkspace } from '../../app/use-workspace';
import { workspaceKey } from '../../app/workspace-scope';
import { createRequestId, runIntent, type RunIntent } from '../../data/request-id';
import {
  isTaskActive,
  taskHasExecutionProgress,
  taskProgressSnapshot,
  taskStatusLabel,
} from '../../domain/types';
import { applyInputPatch, type InputPatch } from '../workflows/form-values';
import { MaskSurface, type MaskExport, type MaskState } from './mask-surface';
import { OutpaintSurface } from './outpaint-surface';
import { maskEditorFor, maskInput } from './mask-fields';
import {
  alignOutpaintDraft,
  outpaintEditorFor,
  outpaintIssue,
  type ToolDraft,
} from './outpaint-fields';
import { decodeImage, imageSize } from './image-edits';
import { uploadInputImage, type ImageInput } from './image-input';
import { InputField } from '../workflows/input-field';
import type { ParameterRow } from '../workflows/parameter-layout';
import { runParameterState } from '../workflows/run-parameter-state';
import { RunMachineField } from '../workflows/run-machine-field';
import { useRunMachines } from '../workflows/use-run-machines';
import type { EditDestination } from '../media-editor/media-edit';
import { workflowFormKey, workflowFormQuery } from '../workflows/workflow-form-query';
import { promptOptions, type PromptReferences } from '../workflows/prompt-references';
import {
  runPromptIssues,
  useWorkflowPromptMaterials,
} from '../workflows/workflow-prompt-materials';

type Target = Pick<EditDestination, 'canvasTarget'> & {
  source: ImageInput;
  image: HTMLImageElement;
  initialPrompt?: string;
  onApply: (image: HTMLImageElement) => void;
};

export default function AiEditPanel({
  kind,
  snapshot,
  ...target
}: Omit<Target, 'source' | 'image'> & {
  snapshot: () => Promise<File>;
  kind: ImageTool['key'];
}) {
  const { api, state, workspaceScope } = useWorkspace();
  const tools = useQuery({
    queryKey: ['image-tools', state.userId],
    queryFn: ({ signal }) => api.imageTools(signal),
  });
  const tool = tools.data?.find((item) => item.key === kind);
  const [snapshotId] = useState(createRequestId);
  const output = useQuery({
    queryKey: ['image-tool-source', state.userId, ...workspaceKey(workspaceScope), snapshotId],
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const file = await snapshot();
      return { source: { file, id: snapshotId }, image: await decodeImage(file) };
    },
  });
  if (tool && output.data) return <ToolEditor tool={tool} {...output.data} {...target} />;
  return (
    <div className="image-ai-status">
      {tools.isPending || output.isPending ? (
        <p role="status">{t('common.loading')}</p>
      ) : (
        <div className="form-error" role="alert">
          {output.error
            ? t('imageEdit.failed')
            : (tools.error?.message ?? t('imageEdit.unavailable'))}
          <Button onClick={() => void (output.isError ? output : tools).refetch()}>
            {t('app.retry')}
          </Button>
        </div>
      )}
    </div>
  );
}

function ToolEditor({
  tool,
  source,
  image,
  initialPrompt,
  canvasTarget,
  onApply,
}: Target & { tool: ImageTool }) {
  const id = useId();
  const { api, workspace, state, workspaceScope } = useWorkspace();
  // 编辑工具沿用当前空间的初始选择，临时切换只影响这次编辑。
  const [chosenMachine, setChosenMachine] = useState<string>();
  const {
    machine,
    available: machineChoices,
    machines,
    catalogHint,
    comfyQueueHint,
  } = useRunMachines(tool, chosenMachine);
  const machineHint = !machine
    ? machineChoices.some((item) => item.online)
      ? t('runForm.selectTheWorkMachineForThis')
      : t('imageEdit.needMachine')
    : !machine.online
      ? t('runForm.isOffline', machine.name)
      : catalogHint ||
        comfyQueueHint ||
        (machine.paused && t('runForm.thisWorkMachineIsPausedSubmitted'));
  const form = useQuery(
    workflowFormQuery(
      api,
      workflowFormKey(state.userId, tool.workflowId, tool.versionId, workspaceScope),
      machine,
      { enabled: !!machine?.online },
    ),
  );
  const uploadedSource = useRef<Asset | undefined>(undefined);
  const [draft, setDraft] = useState<ToolDraft>({
    values: {},
  });
  const [promptReferences, setPromptReferences] = useState<PromptReferences>({});
  const [uploads, setUploads] = useState<ReadonlySet<string>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [task, setTask] = useState<Task>();
  const request = useRef<AbortController | null>(null);
  const intent = useRef<RunIntent | undefined>(undefined);
  useEffect(() => () => request.current?.abort(), []);
  const data = form.data;
  const inputs = alignOutpaintDraft(tool.outpaint, data, draft);
  // 表单可能在工作机上线后才到达。只预填当前版本公开的修改要求，手动清空后也不再覆盖。
  const instruction =
    initialPrompt && data?.fields.find((field) => field.id === tool.promptFieldId);
  const prefill =
    instruction && !(instruction.id in inputs) ? { [instruction.id]: initialPrompt } : {};
  const { groups, values, effectiveValues, visibleRows, issues, sharedAssets, inactive } =
    runParameterState(data, { ...prefill, ...inputs });
  const promptMaterials = useWorkflowPromptMaterials(
    data,
    values,
    visibleRows,
    sharedAssets,
    (fieldId) => document.getElementById(id + fieldId)?.scrollIntoView({ block: 'center' }),
  );
  const prompts = runPromptIssues(
    data,
    effectiveValues,
    promptReferences,
    promptMaterials,
    inactive,
  );
  for (const [fieldId, issue] of prompts.issues) issues.set(fieldId, issue);
  // 本地合成图在点击生成时才写入临时素材。
  issues.delete(tool.sourceFieldId);
  const sourceField = visibleRows.get(tool.sourceFieldId);
  const maskId = tool.maskFieldId;
  const mask =
    maskId && sourceField?.presentation?.mask?.fieldId === maskId
      ? maskEditorFor(sourceField, visibleRows, values, sharedAssets, change)
      : undefined;
  const maskSource = mask ?? {
    nativeAlpha: false,
    ...maskInput(maskId ? inputs[maskId] : undefined, sharedAssets),
  };
  const readMask = useRef<MaskExport>(null);
  const [maskState, setMaskState] = useState<MaskState>('pending');
  if (mask && maskId) {
    if (maskState === 'painted') issues.delete(maskId);
    if (maskState === 'empty')
      issues.set(maskId, { kind: 'asset', message: t('inpaint.paintFirst') });
  }
  const outpaint = outpaintEditorFor(
    tool.outpaint,
    visibleRows,
    data ? effectiveValues : inputs,
    change,
  );
  if (outpaint) {
    const issue = outpaintIssue(outpaint, imageSize(image));
    if (issue) issues.set(tool.sourceFieldId, { kind: 'asset', message: issue });
  }
  const available = outpaint ? outpaint.ready : !!mask;
  const busy =
    submitting ||
    uploads.size > 0 ||
    !!catalogHint ||
    !available ||
    (!!mask && maskState === 'pending');
  function change(patch: InputPatch) {
    setDraft((prior) => ({
      values: applyInputPatch(alignOutpaintDraft(tool.outpaint, data, prior), patch),
      schemaHash: data?.schemaHash,
    }));
    setError('');
  }
  function render(row: ParameterRow) {
    return (
      <InputField
        key={row.id}
        id={id + row.id}
        field={{ ...row, primary: true }}
        value={values[row.id]}
        disableImageEdit
        maxAssetBytes={data?.maxAssetBytes}
        issue={issues.get(row.id)?.message}
        prompt={
          row.positivePrompt ||
          data?.promptReferences?.some((rule) => rule.promptFieldId === row.id)
            ? {
                options: promptOptions(data, row.id, promptMaterials, effectiveValues),
                bindings: promptReferences[row.id],
                onChange: (text, bindings) => {
                  change({ [row.id]: text });
                  setPromptReferences((current) => ({ ...current, [row.id]: bindings }));
                },
              }
            : undefined
        }
        onChange={(value) => change({ [row.id]: value })}
        onBusy={(fieldId, uploading) =>
          setUploads((prior) => {
            const next = new Set(prior);
            if (uploading) next.add(fieldId);
            else next.delete(fieldId);
            return next;
          })
        }
      />
    );
  }
  async function submit() {
    if (
      request.current ||
      busy ||
      task ||
      !machine?.online ||
      !data ||
      !sourceField ||
      data.issues.length ||
      issues.size
    )
      return;
    const controller = new AbortController();
    request.current = controller;
    setSubmitting(true);
    setError('');
    try {
      const maskFile = maskId && maskState === 'painted' ? await readMask.current?.() : null;
      if (maskId && maskState === 'painted' && !maskFile) throw new Error(t('inpaint.paintFirst'));
      const tvEdit = await canvasTarget?.();
      controller.signal.throwIfAborted();
      uploadedSource.current ??= await uploadInputImage(
        api,
        source,
        controller.signal,
        sourceField.acceptedContentTypes,
        data.maxAssetBytes,
      );
      const inputValues = {
        ...values,
        [tool.sourceFieldId]: { assetId: uploadedSource.current.id },
      };
      if (maskId && maskFile) {
        const uploaded = await uploadInputImage(api, maskFile, controller.signal);
        inputValues[maskId] = { assetId: uploaded.id };
      }
      controller.signal.throwIfAborted();
      const body = {
        tvEdit,
        workflowId: tool.workflowId,
        versionId: tool.versionId,
        machineId: machine.id,
        executionCount: 1,
        inputSchemaHash: data.schemaHash,
        inputValues,
        promptReferences: Object.keys(prompts.references).length ? prompts.references : undefined,
      };
      intent.current = runIntent(JSON.stringify(body), intent.current);
      const created = await workspace.run({ ...body, idempotencyKey: intent.current.key });
      if (!controller.signal.aborted) {
        intent.current = undefined;
        setTask(created);
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : t('runForm.couldNotSubmit'));
        if (reason instanceof ApiError && reason.status === 409)
          await Promise.all([machines.refetch(), form.refetch()]);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }

  return (
    <form
      className="image-ai-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void submit();
      }}
    >
      <div className="image-ai-source" inert={submitting || !!task}>
        {outpaint ? (
          <OutpaintSurface image={image} editor={outpaint} />
        ) : maskId ? (
          <MaskSurface
            key={maskSource.assetId ?? ''}
            image={image}
            editor={maskSource}
            read={readMask}
            onState={setMaskState}
          />
        ) : (
          <p className="form-error" role="alert">
            {t('imageEdit.unavailable')}
          </p>
        )}
      </div>
      {task ? (
        <div className="image-ai-status">
          <ToolResult task={task} onApply={onApply} onEdit={() => setTask(undefined)} />
        </div>
      ) : (
        <div className="image-ai-parameters">
          <div className="run-fields" inert={submitting}>
            <RunMachineField
              id={id + '-machine'}
              machines={machineChoices}
              machine={machine}
              disabled={submitting || uploads.size > 0}
              onValueChange={setChosenMachine}
              action={
                !machine?.online &&
                !machines.error && (
                  <IconButton
                    label={t('runForm.refresh')}
                    disabled={machines.isFetching}
                    onClick={() => void machines.refetch()}
                  >
                    <ReloadIcon />
                  </IconButton>
                )
              }
            />
            {machines.isPending || (machine?.online && !catalogHint && form.isPending) ? (
              <p className="form-hint" role="status">
                {t('runForm.loadingInputs')}
              </p>
            ) : (
              machineHint && (
                <p className="form-hint" role="status">
                  {machineHint}
                </p>
              )
            )}
            {(form.error || machines.error) && (
              <div className="form-error" role="alert">
                {form.error?.message ?? machines.error?.message}
                <Button
                  onClick={() =>
                    void Promise.all([machines.refetch(), machine?.online && form.refetch()])
                  }
                >
                  {t('app.retry')}
                </Button>
              </div>
            )}
            {data && (
              <>
                {groups.default
                  .filter((row) => row.id !== tool.sourceFieldId && visibleRows.has(row.id))
                  .map(render)}
                {groups.advanced.length > 0 && (
                  <Disclosure label={t('runForm.advancedParameters')}>
                    <div className="run-fields">
                      {groups.advanced.filter((row) => visibleRows.has(row.id)).map(render)}
                    </div>
                  </Disclosure>
                )}
                {data.issues.map((issue) => (
                  <p role="alert" className="form-error" key={issue}>
                    {issue}
                  </p>
                ))}
                {!available && (
                  <p role="alert" className="form-error">
                    {t('imageEdit.unavailable')}
                  </p>
                )}
              </>
            )}
            {issues.get(tool.sourceFieldId) && (
              <p className="form-error" role="alert">
                {issues.get(tool.sourceFieldId)?.message}
              </p>
            )}
            {error && (
              <p role="alert" className="form-error">
                {error}
              </p>
            )}
          </div>
          <div className="compact-dialog-footer">
            <p className="form-hint">{t('imageEdit.target')}</p>
            <Button
              type="submit"
              variant="primary"
              disabled={
                busy || !machine?.online || !sourceField || !!data?.issues.length || !!issues.size
              }
            >
              {t(submitting ? 'accountDialog.submitting' : 'runForm.generate')}
            </Button>
          </div>
        </div>
      )}
    </form>
  );
}

function ToolResult({
  task,
  onApply,
  onEdit,
}: Pick<Target, 'onApply'> & { task: Task; onEdit: () => void }) {
  const { api, state, workspaceScope } = useWorkspace();
  const progress = useTaskProgress(task.id);
  const current = taskProgressSnapshot(task, progress.data);
  const result = useQuery({
    queryKey: ['image-tool-result', state.userId, ...workspaceKey(workspaceScope), task.id],
    enabled: current.status === 'succeeded',
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const outputs = await api.artifacts({ task_id: task.id }, signal);
      const image = outputs.items.find((item) => item.media.kind === 'image');
      if (!image) throw new Error(t('imageEdit.noResult'));
      return decodeImage(image.media.src);
    },
  });
  const apply = useEffectEvent(onApply);
  useEffect(() => {
    if (result.data) apply(result.data);
  }, [result.data]);
  const failed = current.status === 'failed' || current.status === 'cancelled';
  const error = current.error || result.error?.message || progress.error?.message;
  return (
    <>
      <p role="status">
        {current.status === 'succeeded' && !result.isError
          ? t('imageEdit.filling')
          : taskStatusLabel(current.status, current.stage)}
        {taskHasExecutionProgress(current.status, current.stage) && ' · ' + current.progress + '%'}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {isTaskActive(current.status) && <p className="form-hint">{t('imageEdit.closePending')}</p>}
      <div className="compact-dialog-footer">
        {failed ? (
          <Button onClick={onEdit}>{t('app.retry')}</Button>
        ) : (
          (result.isError || progress.isError) && (
            <Button onClick={() => void (result.isError ? result : progress).refetch()}>
              {t('app.retry')}
            </Button>
          )
        )}
      </div>
    </>
  );
}
