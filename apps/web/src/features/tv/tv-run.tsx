import { useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { PlayIcon } from '@radix-ui/react-icons';
import { Button } from '@comfyshop/ui';
import { ApiError } from '@comfyshop/api-client';
import type {
  Machine,
  TvNode,
  TvWorkflow,
  Workflow,
  WorkflowFormData,
} from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { useTvSubmit, machineProblem } from './use-tv-submit';
import { isTaskActive } from '../../domain/types';
import { MediaCardContent } from '../../components/media-cards';
import { useTextPreview } from '../../components/media-preview';
import { WorkflowPicker } from '../catalog/workflow-picker';
import { applyInputPatch } from '../workflows/form-values';
import { InputImageEdit, type ImageEditInput } from '../image-editor/input-image-edit';
import type { InputPatch } from '../workflows/form-values';
import RunParameterDialog from '../workflows/run-parameter-dialog';
import { PromptEditor } from '../workflows/prompt-editor';
import {
  joinPrompt,
  promptLength,
  promptOptions,
  resolvePromptText,
} from '../workflows/prompt-references';
import type { PromptBindings } from '../workflows/prompt-references';
import type { LinkedParameter, RunParameterDialogMode } from '../workflows/run-parameter-dialog';
import { groupReferenceRows, referenceFieldIds } from '../workflows/reference-fields';
import {
  assetMaximumIssues,
  assetMinimumIssues,
  countInput,
  runParameterState,
} from '../workflows/run-parameter-state';
import { useRunMachines } from '../workflows/use-run-machines';
import { workflowFormKey, workflowFormQuery } from '../workflows/workflow-form-query';
import { TvReferenceStrip } from './tv-reference-strip';
import { useTvEditor } from './tv-context';
import {
  acceptsLinkedMaterial,
  applyTvImageEdits,
  fieldLinks,
  isMaterialKind,
  kindLabel,
  linkedFields,
  materialFor,
  moveReferenceBinding,
  persistReferenceLinks,
  swapBinding,
  tvWorkflowChoice,
  tvPromptContext,
  unconnectedReferenceSources,
} from './tv-graph';
import type { NodeMaterial, TvImageEdit } from './tv-graph';

function runValues(prior: TvWorkflow['values'], patch: InputPatch) {
  return Object.fromEntries(
    Object.entries(applyInputPatch(prior, patch)).flatMap(([id, value]) =>
      value === null || typeof value !== 'object' ? [[id, value] as const] : [],
    ),
  );
}

function CombinedPromptPreview({
  src,
  manual,
  maxLength,
}: {
  src: string;
  manual: string;
  maxLength: number;
}) {
  const preview = useTextPreview(src, maxLength * 4 + 4);
  return (
    <>
      <pre className="tv-linked-text" tabIndex={0}>
        {joinPrompt(preview.data?.text, manual)}
      </pre>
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
  maxLength: number,
) {
  if (content && 'item' in content && content.item.media.kind === 'text') {
    const { item } = content;
    return (
      <CombinedPromptPreview src={item.media.src} manual={manual ?? ''} maxLength={maxLength} />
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

export function NodeGenerationPanel({ node }: { node: TvNode }) {
  const editor = useTvEditor();
  if (!editor.editable || !isMaterialKind(node.kind)) return null;
  if (!node.workflow && editor.loadingDefaultWorkflows) return null;
  const workflow = node.workflow
    ? editor.data.workflows[node.workflow.versionId]
    : editor.defaultWorkflows?.[node.kind];
  const settings = node.workflow ?? (workflow && tvWorkflowChoice(workflow));
  const active = isTaskActive(editor.data.tasks[node.id]?.status);
  const hasMaterial = !!materialFor(node, editor.data);
  const choices = (
    <div className="tv-generation-workflows" data-has-material={hasMaterial}>
      <WorkflowPicker
        size="small"
        label={settings ? t('tv.changeWorkflow') : t('tv.chooseWorkflow')}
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
      className="tv-node-generation ui-floating nodrag nopan nowheel"
      data-configured={Boolean(settings && workflow)}
      aria-label={t('tv.generationPanel')}
    >
      {settings && workflow ? (
        <TvRunControls
          key={workflow.versionId}
          node={node}
          settings={settings}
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
  settings,
  workflow,
  choices,
}: {
  node: TvNode;
  settings: TvWorkflow;
  workflow: Workflow;
  choices: ReactNode;
}) {
  const editor = useTvEditor();
  const { api, state, workspaceScope } = useWorkspace();
  const submit = useTvSubmit();
  const promptId = useId();
  const [panel, setPanel] = useState<RunParameterDialogMode>(null);
  const [imageEdits, setImageEdits] = useState<Record<string, TvImageEdit>>({});
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  function nodeSettings(current: TvNode) {
    const selected = current.workflow ?? (!node.workflow ? settings : undefined);
    return selected?.versionId === settings.versionId ? selected : undefined;
  }
  const {
    platformManaged,
    machine,
    catalogHint,
    comfyQueueHint,
    rememberMachine,
    machines,
    available,
  } = useRunMachines(workflow, settings.machineId);
  const machineId = machine?.id ?? '';
  const formKey = workflowFormKey(state.userId, workflow.id, workflow.versionId, workspaceScope);
  const readForm = (target?: Machine) =>
    workflowFormQuery(api, formKey, target, { platformManaged });
  const schema = useQuery(readForm(machine));
  const task = editor.data.tasks[node.id];
  const active = isTaskActive(task?.status);

  function linksFor(
    form: WorkflowFormData,
    bindings: TvWorkflow['bindings'],
    inactive: ReadonlySet<string>,
  ) {
    const candidates = form.referenceGroups?.length
      ? unconnectedReferenceSources(editor.graph, node.id, editor.data)
      : undefined;
    return fieldLinks(editor.graph, node.id, form, bindings, inactive, candidates);
  }

  function resolve(
    form: WorkflowFormData,
    bindings: TvWorkflow['bindings'],
    inactive: ReadonlySet<string>,
    inPanel = false,
  ) {
    const links = linksFor(form, bindings, inactive);
    const { materials, sourceValues } = tvPromptContext(
      form,
      links,
      inactive,
      settings,
      editor.data,
    );
    const repeated = referenceFieldIds(form.referenceGroups);
    const result = new Map<
      string,
      LinkedParameter & {
        label: string;
        source?: TvNode;
        material?: NodeMaterial;
        imageEdit?: ImageEditInput;
      }
    >();
    const inputCount = new Map<string, number>();
    const overrides = { ...settings.values, ...settings.hiddenValues };
    for (const field of form.fields) {
      if (inactive.has(field.id)) {
        inputCount.set(field.id, countInput(field.default));
        continue;
      }
      const link = links.get(field.id);
      const source = link?.selected?.source;
      const original = source && materialFor(source, editor.data);
      const sourceItem = original && 'item' in original ? original.item : undefined;
      const edit = inPanel ? imageEdits[field.id] : undefined;
      const content =
        edit && edit.sourceId === source?.id && edit.originalId === sourceItem?.id
          ? { item: edit.asset, output: false }
          : original;
      const fallback =
        !link && Object.hasOwn(overrides, field.id) ? overrides[field.id] : field.default;
      const fallbackPresent = typeof fallback === 'string' ? !!fallback.trim() : !!fallback;
      const draft = field.positivePrompt ? settings.values[field.id] : undefined;
      const manual = typeof draft === 'string' && draft.trim() ? draft : undefined;
      const compiled = manual
        ? resolvePromptText(
            manual,
            settings.promptReferences?.[field.id],
            promptOptions(form, field.id, materials, sourceValues),
          )
        : undefined;
      const unresolved = compiled && [...compiled.found].find(([, target]) => !target)?.[0];
      const inlineText = content && 'text' in content ? content.text : undefined;
      const remoteText = content && 'item' in content && content.item.media.kind === 'text';
      const actualText =
        joinPrompt(inlineText, compiled?.text ?? '') ||
        (!source && typeof fallback === 'string' ? fallback : undefined);
      const limit = field.maxLength ?? 65536;
      const length = actualText === undefined ? 0 : promptLength(actualText);
      inputCount.set(
        field.id,
        actualText === undefined
          ? Number(!!content || (!source && fallbackPresent))
          : countInput(actualText),
      );
      if (!link) continue;
      const label =
        form.parameterLayout.find((row) => row.fieldId === field.id)?.displayName || field.label;
      const edge = link.selected;
      const imageEdit: ImageEditInput | undefined =
        editor.editable &&
        edge &&
        sourceItem &&
        content &&
        'item' in content &&
        content.item.media.kind === 'image'
          ? {
              source: content.item,
              field: { ...field, label },
              maxAssetBytes: form.maxAssetBytes,
              disabled: busy || active,
              onApply: (asset) => {
                const change = {
                  fieldId: field.id,
                  linkId: edge.id,
                  sourceId: edge.source.id,
                  originalId: sourceItem.id,
                  asset,
                };
                editor.rememberAsset(asset);
                if (inPanel) setImageEdits((prior) => ({ ...prior, [field.id]: change }));
                else
                  editor.changeGraph((graph) => {
                    const current = graph.nodes.find((item) => item.id === node.id);
                    const target = current && nodeSettings(current);
                    return target
                      ? applyTvImageEdits(graph, node.id, target.bindings, [change], editor.data)
                      : graph;
                  });
              },
            }
          : undefined;
      const missing =
        (!field.optional || (source && repeated.has(field.id))) &&
        !manual &&
        (source ? !content : !fallbackPresent);
      const incompatible = !acceptsLinkedMaterial(field, content);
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
        imageEdit,
        preview: (
          <>
            {linkedPreview(source, content, actualText, compiled?.text, limit)}
            {inPanel && imageEdit && <InputImageEdit key={edge?.id} {...imageEdit} />}
          </>
        ),
        issue: unresolved
          ? t('promptEditor.rebind', unresolved)
          : length > limit
            ? t('promptEditor.tooLong', length, limit)
            : missing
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
    for (const [id, issue] of assetMaximumIssues(form, (id) => inputCount.get(id ?? '') ?? 0)) {
      const link = result.get(id);
      if (link && !link.issue) link.issue = issue;
    }
    return { linked: result, inputLinks: links, materials, sourceValues };
  }

  async function generate() {
    if (submitting.current || active || !editor.editable) return;
    editor.setError(node.id, '');
    submitting.current = true;
    setBusy(true);
    try {
      const problem = machineProblem({ platformManaged, machine, catalogHint });
      if (problem) throw new Error(problem);
      if (schema.error) throw schema.error;
      if (!schema.data) throw new Error(t('recordedInputs.loadingParameters'));
      await submit(node, workflow, settings, schema.data, machineId);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) await schema.refetch();
      editor.setError(
        node.id,
        error instanceof Error ? error.message : t('runForm.couldNotSubmit'),
      );
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function setPrompt(fieldId: string, text: string, bindings: PromptBindings) {
    if (!node.workflow) editor.rememberWorkflow(workflow);
    editor.setNode(node.id, (current) => {
      const selected = nodeSettings(current);
      if (!selected) return current;
      const values = { ...selected.values };
      if (text) values[fieldId] = text;
      else delete values[fieldId];
      const promptReferences = { ...selected.promptReferences };
      if (Object.keys(bindings).length) promptReferences[fieldId] = bindings;
      else delete promptReferences[fieldId];
      return { ...current, workflow: { ...selected, values, promptReferences } };
    });
  }

  const form = schema.data;
  const { inactive } = runParameterState(form, settings.values, {
    hiddenValues: settings.hiddenValues,
  });
  const { linked, inputLinks, materials, sourceValues } = form
    ? resolve(form, settings.bindings, inactive)
    : { linked: undefined, inputLinks: undefined, materials: [], sourceValues: {} };
  const fields = form ? linkedFields(form, inactive) : [];
  const prompts = fields.filter((field) => field.positivePrompt);
  const slots = groupReferenceRows(fields, form?.referenceGroups).flatMap((row) =>
    'slots' in row
      ? row.slots.map((field) => ({ field, group: row.group.fieldIds }))
      : [{ field: row, group: [] }],
  );
  const references = slots.flatMap(({ field: { id } }) => {
    const link = linked?.get(id);
    return link?.source && link.linkId
      ? [
          {
            id,
            linkId: link.linkId,
            label: link.label,
            source: link.source,
            material: link.material,
            imageEdit: link.imageEdit,
          },
        ]
      : [];
  });
  function bindingsForMove(from: string, to: string) {
    if (inputLinks && !busy && !active && editor.editable) {
      return moveReferenceBinding(slots, inputLinks, settings.bindings, editor.data, from, to);
    }
  }
  const strip = references.length > 0 && (
    <TvReferenceStrip
      entries={references}
      reorder={{
        canMove: (from, to) => !!bindingsForMove(from, to),
        move: (from, to) => {
          const bindings = bindingsForMove(from, to);
          if (!bindings) return;
          if (!node.workflow) editor.rememberWorkflow(workflow);
          editor.setNode(node.id, (current) => {
            const selected = nodeSettings(current);
            return selected && selected.bindings === settings.bindings
              ? { ...current, workflow: { ...selected, bindings } }
              : current;
          });
        },
      }}
    />
  );
  return (
    <>
      {(strip || prompts.length > 0) && (
        <div className="tv-generation-inputs">
          {!prompts.length && strip}
          {prompts.map((field, index) => {
            const id = `${promptId}-${field.id}`;
            const value = settings.values[field.id];
            const label = field.displayName || field.label;
            const reference = linked?.get(field.id);
            const content = reference?.material;
            return (
              <PromptEditor
                key={field.id}
                canvas={{ materials: index === 0 ? strip : null, showLabel: prompts.length > 1 }}
                id={id}
                label={label}
                maxLength={field.maxLength ?? 65536}
                value={typeof value === 'string' ? value : ''}
                placeholder={t('tv.promptPlaceholder')}
                disabled={busy}
                bindings={settings.promptReferences?.[field.id]}
                options={promptOptions(form, field.id, materials, sourceValues)}
                source={{
                  linked: content && 'text' in content ? content.text : undefined,
                  src:
                    content && 'item' in content && content.item.media.kind === 'text'
                      ? content.item.media.src
                      : undefined,
                  fallback:
                    !reference?.source && typeof field.default === 'string'
                      ? field.default
                      : undefined,
                }}
                onChange={(text, bindings) => setPrompt(field.id, text, bindings)}
              />
            );
          })}
        </div>
      )}
      <div className="tv-generation-footer">
        {choices}
        {machine?.online && (catalogHint || comfyQueueHint) && (
          <p className="form-hint" role="status">
            {catalogHint || comfyQueueHint}
          </p>
        )}
        <div className="tv-generation-actions">
          <RunParameterDialog
            mode={panel}
            platformManaged={platformManaged}
            issueCount={[...(linked?.values() ?? [])].filter((link) => link.issue).length}
            disabled={busy}
            size="small"
            initialMachineId={machineId}
            machines={available}
            initialDraft={settings.values}
            initialHiddenDraft={settings.hiddenValues}
            readForm={readForm}
            linkedInputs={{
              bindings: settings.bindings,
              hasImageEdits: Object.keys(imageEdits).length > 0,
              resolve: (form, bindings, inactive) => resolve(form, bindings, inactive, true).linked,
              change: (form, bindings, inactive, fieldId, nextId) =>
                swapBinding(
                  linksFor(form, bindings, inactive),
                  bindings,
                  fieldId,
                  nextId,
                  form.referenceGroups?.find((group) => group.fieldIds.includes(fieldId))
                    ?.fieldIds ?? [],
                ),
            }}
            onApply={(nextMachine, patch, hiddenPatch, bindings) => {
              if (nextMachine && nextMachine !== machineId) rememberMachine(nextMachine);
              if (!node.workflow) editor.rememberWorkflow(workflow);
              editor.changeGraph((graph) => {
                const current = graph.nodes.find((item) => item.id === node.id);
                if (!current) return graph;
                const selected = nodeSettings(current);
                if (!selected) return graph;
                const saved = persistReferenceLinks(graph, node.id, bindings ?? selected.bindings);
                const workflow = {
                  ...selected,
                  machineId: nextMachine || null,
                  bindings: saved.bindings,
                  values: runValues(selected.values, patch),
                  hiddenValues: runValues(selected.hiddenValues, hiddenPatch),
                };
                return applyTvImageEdits(
                  {
                    ...graph,
                    edges: saved.edges,
                    nodes: graph.nodes.map((item) =>
                      item === current ? { ...current, workflow } : item,
                    ),
                  },
                  node.id,
                  saved.bindings,
                  Object.values(imageEdits),
                  editor.data,
                );
              });
              editor.setError(node.id, '');
            }}
            onOpenChange={(mode) => {
              setImageEdits({});
              setPanel(mode);
            }}
          />
          {!platformManaged && machines.isSuccess && available.length === 0 ? (
            <Button asChild size="small">
              <Link to="/machines">{t('app.machinesNav')}</Link>
            </Button>
          ) : (
            <Button
              size="small"
              variant="primary"
              disabled={busy || active || (!!machine?.online && !!catalogHint)}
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
