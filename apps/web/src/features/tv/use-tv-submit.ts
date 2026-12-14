import { useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ApiError,
  type Machine,
  type Tv,
  type TvNode,
  type TvRunCreate,
  type TvWorkflow,
  type Workflow,
  type WorkflowFormData,
} from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { refreshSubmittedTask } from '../../app/task-queries';
import { runIntent, type RunIntent } from '../../data/request-id';
import { isTaskActive } from '../../domain/types';
import { runParameterState } from '../workflows/run-parameter-state';
import { studioResultGroup } from './studio/recipe';
import { fieldLinks, materialFor } from './tv-graph';
import { useTvEditor } from './tv-context';

export function generationFingerprint(
  document: Tv,
  nodeId: string,
  form: WorkflowFormData,
  settings: TvWorkflow,
  machineId: string,
) {
  const { inactive } = runParameterState(form, settings.values, {
    hiddenValues: settings.hiddenValues,
  });
  const references = Array.from(
    fieldLinks(document.graph, nodeId, form, settings.bindings, inactive),
    ([fieldId, { selected }]) => {
      if (!selected) return [fieldId];
      const material = materialFor(selected.source, document);
      const input = material && ('item' in material ? { id: material.item.id } : material);
      return [fieldId, selected.id, selected.source.id, selected.source.kind, input];
    },
  );
  const values = form.fields.map(({ id }) => ({
    value: settings.values[id],
    hiddenValue: settings.hiddenValues[id],
    promptReferences: settings.promptReferences?.[id],
  }));
  // 保存可能只增加修订号，工作机收到的输入可以保持一致。
  return JSON.stringify([
    document.id,
    nodeId,
    settings.workflowId,
    settings.versionId,
    settings.machineId,
    form.schemaHash,
    machineId,
    values,
    references,
  ]);
}

export function machineProblem({
  platformManaged,
  machine,
  catalogHint,
}: {
  platformManaged: boolean;
  machine?: Machine;
  catalogHint: string;
}) {
  if (!platformManaged && !machine?.online) return t('runForm.selectAnOnlineWorkMachineBefore');
  return catalogHint;
}

// 画布修订号可能随前一份任务回填而变化，每次提交都重新确认已保存的节点和引用。
export function useTvSubmit() {
  const editor = useTvEditor();
  const { api, workspaceScope } = useWorkspace();
  const queries = useQueryClient();
  const intents = useRef(new Map<string, RunIntent>());
  return async function submit(
    node: TvNode,
    workflow: Workflow,
    settings: TvWorkflow,
    inputForm: WorkflowFormData,
    machineId: string,
    signal?: AbortSignal,
    authorized?: RunIntent & { guard: NonNullable<TvRunCreate['guard']> },
  ) {
    if (!editor.editable) throw new Error(t('runForm.couldNotSubmit'));
    if (inputForm.issues.length) throw new Error(inputForm.issues[0]);
    signal?.throwIfAborted();
    try {
      if (!node.workflow) {
        editor.rememberWorkflow(workflow);
        editor.setNode(node.id, (current) =>
          current.workflow ? current : { ...current, workflow: settings },
        );
      }
      const document = await editor.flush();
      signal?.throwIfAborted();
      if (isTaskActive(document.tasks[node.id]?.status)) throw new Error(t('tv.taskAlreadyActive'));
      const saved = document.graph.nodes.find(({ id }) => id === node.id)?.workflow;
      if (saved?.versionId !== settings.versionId) throw new Error(t('tv.chooseWorkflow'));
      const fingerprint = generationFingerprint(document, node.id, inputForm, saved, machineId);
      if (
        authorized &&
        (authorized.fingerprint !== fingerprint ||
          authorized.guard.previousTaskId !== (document.tasks[node.id]?.id ?? null))
      )
        throw new Error(t('tv.assistantChanged'));
      const attempt = authorized ?? runIntent(fingerprint, intents.current.get(node.id));
      intents.current.set(node.id, attempt);
      const submitted = await api.generateTvNode(
        document.id,
        node.id,
        {
          revision: document.revision,
          resultGroup: studioResultGroup(workflow, inputForm, saved),
          guard: authorized?.guard,
          requestKey: attempt.key,
          inputSchemaHash: inputForm.schemaHash,
          machineId: machineId || undefined,
        },
        signal,
      );
      intents.current.delete(node.id);
      editor.setNode(
        node.id,
        (current) =>
          current.activeOutput && !current.resultArtifactId
            ? { ...current, activeOutput: null }
            : current,
        false,
      );
      await Promise.all([
        editor.refresh(),
        refreshSubmittedTask(queries, submitted, workspaceScope),
      ]);
      if (!authorized && submitted.status === 'failed' && submitted.error)
        throw new Error(submitted.error);
      return submitted;
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500)
        intents.current.delete(node.id);
      if (error instanceof ApiError && error.status === 409) await editor.refresh();
      throw error;
    }
  };
}
