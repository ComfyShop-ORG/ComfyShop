import { useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Link2Icon, PlayIcon } from '@radix-ui/react-icons';
import { Button, Field, TextArea } from '@comfyshop/ui';
import { ApiError } from '@comfyshop/api-client';
import type { Tv, TvNode, TvWorkflow, Workflow, WorkflowFormData } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { workspaceKey } from '../../app/workspace-scope';
import { createRequestId } from '../../data/request-id';
import { isTaskActive } from '../../domain/types';
import { MediaCardContent } from '../../components/media-cards';
import { MediaPreview, TextPreviewExcerpt, useTextPreview } from '../../components/media-preview';
import { WorkflowPicker } from '../catalog/workflow-picker';
import { applyInputPatch } from '../workflows/form-values';
import type { InputPatch } from '../workflows/form-values';
import type { RunIntent } from '../workflows/run-form';
import RunParameterDialog from '../workflows/run-parameter-dialog';
import type { LinkedParameter, RunParameterDialogMode } from '../workflows/run-parameter-dialog';
import { referenceFieldIds } from '../workflows/reference-fields';
import { assetMinimumIssues, countInput } from '../workflows/run-parameter-state';
import { useRunMachines } from '../workflows/use-run-machines';
import { workflowFormQuery } from '../workflows/workflow-form-query';
import { useTvEditor } from './tv-context';
import {
  fieldLinks,
  kindIcons,
  kindLabel,
  linkedFields,
  materialFor,
  persistReferenceLinks,
  swapBinding,
  unconnectedReferenceSources,
} from './tv-graph';
import type { NodeMaterial } from './tv-graph';

function runValues(prior: TvWorkflow['values'], patch: InputPatch) {
  return Object.fromEntries(
    Object.entries(applyInputPatch(prior, patch)).flatMap(([id, value]) =>
      value === null || typeof value !== 'object' ? [[id, value] as const] : [],
    ),
  );
}

function generationFingerprint(
  document: Tv,
  nodeId: string,
  form: WorkflowFormData,
  settings: TvWorkflow,
  machineId: string,
) {
  const references = Array.from(
    fieldLinks(document.graph, nodeId, form, settings.bindings),
    ([fieldId, { selected }]) => {
      if (!selected) return [fieldId];
      const material = materialFor(selected.source, document);
      const input = material && ('item' in material ? { id: material.item.id } : material);
      return [fieldId, selected.source.kind, input];
    },
  );
  const values = form.fields.map(({ id }) => ({
    value: settings.values[id],
    hiddenValue: settings.hiddenValues[id],
  }));
  // 保存可能只增加修订号，工作机收到的输入可以保持一致。
  return JSON.stringify([
    document.id,
    nodeId,
    settings.workflowId,
    settings.versionId,
    form.schemaHash,
    machineId,
    values,
    references,
  ]);
}

function joinPrompt(upstream: string | undefined, manual: string | undefined) {
  if (!manual) return upstream;
  const linked = upstream?.trim();
  return linked ? linked + '\n' + manual.trim() : manual;
}

function CombinedPromptPreview({ src, manual }: { src: string; manual: string }) {
  const preview = useTextPreview(src);
  return (
    <>
      <pre className="tv-linked-text">{joinPrompt(preview.data?.text, manual)}</pre>
      {!preview.data && (
        <p className="form-hint" role="status">
          {t(preview.isPending ? 'mediaPreview.loadingText' : 'mediaPreview.textUnavailable')}
        </p>
      )}
      {preview.data?.clipped && <p className="form-hint">{t('mediaPreview.downloadFullText')}</p>}
    </>
  );
}

function linkedPreview(
  source: TvNode | undefined,
  content: NodeMaterial | undefined,
  text: string | undefined,
  manual: string | undefined,
) {
  if (content && 'item' in content && content.item.media.kind === 'text') {
    const { item } = content;
    return manual ? (
      <CombinedPromptPreview src={item.media.src} manual={manual} />
    ) : (
      <MediaPreview media={item.media} name={item.filename} />
    );
  }
  if (text?.trim()) return <pre className="tv-linked-text">{text}</pre>;
  if (!source) return <span className="form-hint">{t('tv.noSource')}</span>;
  if (!content || 'text' in content) return <span className="form-hint">{t('tv.noMaterial')}</span>;
  const { item } = content;
  return (
    <div className="tv-linked-media">
      {(item.media.kind === 'image' || item.media.kind === 'video') && (
        <MediaCardContent media={item.media} width={96} />
      )}
      <span>{source.name ?? item.filename}</span>
    </div>
  );
}

function TvReferenceItem({
  label,
  source,
  material,
  prompt,
}: {
  label: string;
  source: TvNode;
  material?: NodeMaterial;
  prompt?: boolean;
}) {
  const item = material && 'item' in material ? material.item : undefined;
  const Icon = prompt ? Link2Icon : kindIcons[source.kind];
  let detail: ReactNode;
  if (!material) detail = t('tv.noMaterial');
  else if ('text' in material) detail = material.text;
  else if (item?.media.kind === 'text') detail = <TextPreviewExcerpt src={item.media.src} />;

  return (
    <li title={item ? `${label} · ${item.filename}` : label}>
      <span className="tv-reference-thumbnail" aria-hidden="true">
        {item && (item.media.kind === 'image' || item.media.kind === 'video') ? (
          <MediaCardContent media={item.media} width={96} />
        ) : (
          <Icon />
        )}
      </span>
      <div className="tv-reference-description">
        {!prompt && <span>{label}</span>}
        {detail && <span className="tv-reference-excerpt">{detail}</span>}
      </div>
    </li>
  );
}

export function NodeGenerationPanel({ node }: { node: TvNode }) {
  const editor = useTvEditor();
  if (!editor.editable || node.kind === 'group') return null;
  const workflow = node.workflow && editor.data.workflows[node.workflow.versionId];
  const active = isTaskActive(editor.data.tasks[node.id]?.status);
  const hasMaterial = !!materialFor(node, editor.data);
  const choices = (
    <div className="tv-generation-workflows" data-has-material={hasMaterial}>
      <WorkflowPicker
        size="small"
        label={node.workflow ? t('tv.changeWorkflow') : t('tv.chooseWorkflow')}
        description={t('tv.workflowOutputFilter', kindLabel(node.kind))}
        selection={workflow ? `${workflow.name} · v${workflow.version}` : undefined}
        disabled={active}
        outputKind={node.kind}
        onSelect={(picked) => editor.selectWorkflow(node.id, picked, false)}
      />
      {hasMaterial && (
        <WorkflowPicker
          size="small"
          label={t('tv.useWorkflow')}
          description={t('tv.useWorkflowHint')}
          outputKind="any"
          onSelect={(picked) => editor.selectWorkflow(node.id, picked, true)}
        />
      )}
    </div>
  );

  return (
    <section
      className={
        node.workflow && workflow
          ? 'tv-node-generation nodrag nopan nowheel'
          : 'tv-node-generation ui-floating nodrag nopan nowheel'
      }
      aria-label={t('tv.generationPanel')}
    >
      {node.workflow && workflow ? (
        <TvRunControls
          key={workflow.versionId}
          node={{ ...node, workflow: node.workflow }}
          workflow={workflow}
          choices={choices}
        />
      ) : (
        choices
      )}
    </section>
  );
}

function TvRunControls({
  node,
  workflow,
  choices,
}: {
  node: TvNode & { workflow: TvWorkflow };
  workflow: Workflow;
  choices: ReactNode;
}) {
  const editor = useTvEditor();
  const { api, state, workspaceScope } = useWorkspace();
  const queries = useQueryClient();
  const promptId = useId();
  const [panel, setPanel] = useState<RunParameterDialogMode>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const intent = useRef<RunIntent | undefined>(undefined);
  const settings = node.workflow;
  const { platformManaged, machine, machineOptions, rememberMachine, machines, available } =
    useRunMachines(workflow, settings.machineId);
  const machineId = machine?.id ?? '';
  const formKey = [
    'workflow-form',
    state.userId,
    workflow.id,
    workflow.versionId,
    ...workspaceKey(workspaceScope),
  ] as const;
  const readForm = (id: string) => workflowFormQuery(api, formKey, id, undefined, platformManaged);
  const schema = useQuery({ ...readForm(machineId), enabled: platformManaged || !!machineId });
  const task = editor.data.tasks[node.id];
  const active = isTaskActive(task?.status);

  function linksFor(form: WorkflowFormData, bindings: TvWorkflow['bindings']) {
    const candidates = form.referenceGroups?.length
      ? unconnectedReferenceSources(editor.graph, node.id, editor.data)
      : undefined;
    return fieldLinks(editor.graph, node.id, form, bindings, candidates);
  }

  function resolve(form: WorkflowFormData, bindings: TvWorkflow['bindings']) {
    const links = linksFor(form, bindings);
    const repeated = referenceFieldIds(form.referenceGroups);
    const result = new Map<
      string,
      LinkedParameter & { label: string; source?: TvNode; material?: NodeMaterial }
    >();
    const inputCount = new Map<string, number>();
    const overrides = { ...settings.values, ...settings.hiddenValues };
    for (const field of form.fields) {
      const link = links.get(field.id);
      const source = link?.selected?.source;
      const content = source && materialFor(source, editor.data);
      const fallback =
        !link && Object.hasOwn(overrides, field.id) ? overrides[field.id] : field.default;
      const fallbackPresent = typeof fallback === 'string' ? !!fallback.trim() : !!fallback;
      const draft = field.positivePrompt ? settings.values[field.id] : undefined;
      const manual = typeof draft === 'string' && draft.trim() ? draft : undefined;
      const inlineText = content && 'text' in content ? content.text : undefined;
      const remoteText = content && 'item' in content && content.item.media.kind === 'text';
      const actualText =
        joinPrompt(inlineText, manual) ??
        (!source && typeof fallback === 'string' ? fallback : undefined);
      inputCount.set(
        field.id,
        actualText === undefined
          ? Number(!!content || (!source && fallbackPresent))
          : countInput(actualText),
      );
      if (!link) continue;
      const label =
        form.parameterLayout.find((row) => row.fieldId === field.id)?.displayName || field.label;
      const missing =
        (!field.optional || (source && repeated.has(field.id))) &&
        !manual &&
        (source ? !content : !fallbackPresent);
      const incompatible =
        content &&
        'item' in content &&
        field.kind !== 'string' &&
        !field.acceptedContentTypes.includes(content.item.contentType);
      result.set(field.id, {
        label,
        source,
        material: content,
        options: link.options.map(({ id, source }) => {
          const material = materialFor(source, editor.data);
          const title =
            material && ('text' in material ? material.text.slice(0, 60) : material.item.filename);
          const number =
            editor.graph.nodes
              .filter((item) => item.kind === source.kind)
              .findIndex((item) => item.id === source.id) + 1;
          const name = source.name ?? `${kindLabel(source.kind)} ${number}`;
          return {
            value: id,
            label: title && title !== name ? `${name} · ${title}` : name,
          };
        }),
        linkId: link.selected?.id,
        detail: manual
          ? t(content ? 'tv.combinedPrompt' : 'tv.manualPrompt')
          : source || !field.positivePrompt
            ? t('tv.upstream')
            : undefined,
        preview: linkedPreview(source, content, actualText, manual),
        issue: missing
          ? t('tv.missingInputs', label)
          : incompatible
            ? t('tv.incompatibleInput', label)
            : undefined,
        value:
          field.positivePrompt && !remoteText
            ? (actualText ?? (typeof field.default === 'string' ? '' : null))
            : inlineText,
      });
    }
    for (const [id, issue] of assetMinimumIssues(form, (id) => inputCount.get(id ?? '') ?? 0)) {
      const link = result.get(id);
      if (link && !link.issue) {
        link.issue = repeated.has(id) ? issue : t('tv.missingInputs', link.label);
      }
    }
    return result;
  }

  async function generate() {
    if (submitting.current || active || !editor.editable) return;
    editor.setError(node.id, '');
    if (!platformManaged && !machine?.online) {
      editor.setError(node.id, t('runForm.selectAnOnlineWorkMachineBefore'));
      return;
    }
    const inputForm = schema.data;
    if (!inputForm || schema.error || inputForm.issues.length) {
      editor.setError(
        node.id,
        schema.error?.message ?? inputForm?.issues[0] ?? t('recordedInputs.loadingParameters'),
      );
      return;
    }
    submitting.current = true;
    setBusy(true);
    try {
      const document = await editor.flush();
      const saved = document.graph.nodes.find(({ id }) => id === node.id)?.workflow;
      if (!saved) throw new Error(t('tv.chooseWorkflow'));
      const fingerprint = generationFingerprint(document, node.id, inputForm, saved, machineId);
      const previous = intent.current;
      const attempt =
        previous?.fingerprint === fingerprint ? previous : { fingerprint, key: createRequestId() };
      intent.current = attempt;
      const submitted = await api.generateTvNode(document.id, node.id, {
        revision: document.revision,
        requestKey: attempt.key,
        inputSchemaHash: inputForm.schemaHash,
        machineId: machineId || undefined,
      });
      intent.current = undefined;
      editor.setNode(
        node.id,
        (current) => (current.activeOutput ? { ...current, activeOutput: null } : current),
        false,
      );
      await Promise.all([
        editor.refresh(),
        queries.invalidateQueries({ queryKey: ['tasks'] }),
        queries.invalidateQueries({ queryKey: ['task-activity'] }),
      ]);
      if (submitted.status === 'failed' && submitted.error)
        editor.setError(node.id, submitted.error);
    } catch (error) {
      if (error instanceof ApiError && error.status >= 400 && error.status < 500)
        intent.current = undefined;
      if (error instanceof ApiError && error.status === 409)
        await Promise.all([editor.refresh(), schema.refetch()]);
      editor.setError(
        node.id,
        error instanceof Error ? error.message : t('runForm.couldNotSubmit'),
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function setPrompt(fieldId: string, text: string) {
    editor.setNode(node.id, (current) => {
      const selected = current.workflow;
      if (selected?.versionId !== settings.versionId) return current;
      const values = { ...selected.values };
      if (text) values[fieldId] = text;
      else delete values[fieldId];
      return { ...current, workflow: { ...selected, values } };
    });
  }

  const form = schema.data;
  const linked = form ? resolve(form, settings.bindings) : undefined;
  const fields = form ? linkedFields(form) : [];
  const prompts = fields.filter((field) => field.positivePrompt);
  const references = fields.flatMap((field) => {
    const reference = linked?.get(field.id);
    return reference?.source
      ? [
          {
            id: field.id,
            label: reference.label,
            source: reference.source,
            material: reference.material,
            prompt: field.positivePrompt,
          },
        ]
      : [];
  });
  return (
    <>
      {(references.length > 0 || prompts.length > 0) && (
        <div className="tv-generation-inputs">
          {references.length > 0 && (
            <ul className="tv-generation-references" aria-label={t('tv.references')}>
              {references.map(({ id, ...reference }) => (
                <TvReferenceItem key={id} {...reference} />
              ))}
            </ul>
          )}
          {prompts.map((field) => {
            const id = `${promptId}-${field.id}`;
            const value = settings.values[field.id];
            const label = field.displayName || field.label;
            const control = (
              <TextArea
                id={id}
                aria-label={label}
                rows={3}
                maxLength={field.maxLength ?? 65536}
                value={typeof value === 'string' ? value : ''}
                placeholder={t('tv.promptPlaceholder')}
                disabled={busy}
                onChange={(event) => setPrompt(field.id, event.currentTarget.value)}
              />
            );
            return (
              <div key={field.id} className="tv-generation-prompt">
                {prompts.length > 1 || field.displayName ? (
                  <Field label={label} htmlFor={id}>
                    {control}
                  </Field>
                ) : (
                  control
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className="tv-generation-footer">
        {choices}
        <div className="tv-generation-actions">
          <RunParameterDialog
            mode={panel}
            platformManaged={platformManaged}
            issueCount={[...(linked?.values() ?? [])].filter((link) => link.issue).length}
            disabled={busy}
            size="small"
            initialMachineId={machineId}
            machines={machineOptions}
            initialDraft={settings.values}
            initialHiddenDraft={settings.hiddenValues}
            readForm={readForm}
            linkedInputs={{
              bindings: settings.bindings,
              resolve,
              change: (form, bindings, fieldId, nextId) =>
                swapBinding(
                  linksFor(form, bindings),
                  bindings,
                  fieldId,
                  nextId,
                  form.referenceGroups?.find((group) => group.fieldIds.includes(fieldId))
                    ?.fieldIds ?? [],
                ),
            }}
            onApply={(nextMachine, patch, hiddenPatch, bindings) => {
              if (nextMachine && nextMachine !== machineId) rememberMachine(nextMachine);
              editor.changeGraph((graph) => {
                const current = graph.nodes.find((item) => item.id === node.id);
                const selected = current?.workflow;
                if (!current || selected?.versionId !== settings.versionId) return graph;
                const saved = persistReferenceLinks(graph, node.id, bindings ?? selected.bindings);
                const workflow = {
                  ...selected,
                  machineId: nextMachine || null,
                  bindings: saved.bindings,
                  values: runValues(selected.values, patch),
                  hiddenValues: runValues(selected.hiddenValues, hiddenPatch),
                };
                return {
                  ...graph,
                  edges: saved.edges,
                  nodes: graph.nodes.map((item) =>
                    item === current ? { ...current, workflow } : item,
                  ),
                };
              });
              editor.setError(node.id, '');
            }}
            onOpenChange={setPanel}
          />
          {!platformManaged && machines.isSuccess && available.length === 0 ? (
            <Button asChild size="small">
              <Link to="/machines">{t('app.machinesNav')}</Link>
            </Button>
          ) : (
            <Button
              size="small"
              variant="primary"
              disabled={busy || active}
              onClick={() => void generate()}
            >
              <PlayIcon />
              {busy ? t('accountDialog.submitting') : t('runForm.generate')}
            </Button>
          )}
        </div>
      </div>
    </>
  );
}
