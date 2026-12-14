import { fieldMotion, ListPresence, m } from '../../motion';
import { t } from '../../app/i18n.ts';
import { useId, useRef, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronDownIcon,
  ExclamationTriangleIcon,
  MixerHorizontalIcon,
  ReloadIcon,
} from '@radix-ui/react-icons';
import {
  DialogPresence,
  Button,
  Checkbox,
  Collapsible,
  Dialog,
  DialogClose,
  DialogContent,
  Disclosure,
  Field,
  IconButton,
  SearchField,
  Select,
  Switch,
} from '@comfyshop/ui';
import type { InputValue, Machine, TvWorkflow, WorkflowFormData } from '@comfyshop/api-client';
import { comfyCatalogHint } from '../../data/machine-option';
import { RunMachineField } from './run-machine-field';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { InputField } from './input-field';
import { maskEditorFor } from '../image-editor/mask-fields';
import { applyInputPatch } from './form-values';
import type { InputPatch } from './form-values';
import { isAssetInput } from './parameter-layout';
import type { ParameterRow } from './parameter-layout';
import {
  countInput,
  reachedAssetLimit,
  runParameterState,
  sameInputValue,
} from './run-parameter-state';
import {
  changeReference,
  groupReferenceRows,
  referenceAssetId,
  ReferencePreview,
  ReferenceFields,
} from './reference-fields';
import type { workflowFormQuery } from './workflow-form-query';
import { promptOptions, type PromptReferences } from './prompt-references';
import { runPromptIssues, useWorkflowPromptMaterials } from './workflow-prompt-materials';

const sections = [
  { id: 'assets', title: t('runParameterDialog.assets') },
  { id: 'prompts', title: t('common.prompt') },
  { id: 'common', title: t('runParameterDialog.commonParameters') },
  { id: 'advanced', title: t('runForm.advancedParameters') },
  { id: 'hidden', title: t('runParameterDialog.hiddenParameters') },
] as const;

type Section = (typeof sections)[number]['id'];
type Values = Record<string, InputValue>;
export type RunParameterDialogMode = 'all' | 'issues' | 'hidden-changed' | null;
export type LinkedParameter = {
  options: ComponentProps<typeof Select>['options'];
  linkId?: string;
  detail?: string;
  preview: ReactNode;
  issue?: string;
  value?: InputValue;
};

type LinkedInputs = {
  hasImageEdits?: boolean;
  bindings: TvWorkflow['bindings'];
  resolve: (
    form: WorkflowFormData,
    bindings: TvWorkflow['bindings'],
    inactive: ReadonlySet<string>,
  ) => Map<string, LinkedParameter>;
  change: (
    form: WorkflowFormData,
    bindings: TvWorkflow['bindings'],
    inactive: ReadonlySet<string>,
    fieldId: string,
    linkId: string | null,
  ) => TvWorkflow['bindings'];
};

type PanelProps = {
  mode: RunParameterDialogMode;
  platformManaged: boolean;
  issueCount: number;
  size?: ComponentProps<typeof Button>['size'];
  linkedInputs?: LinkedInputs;
  disabled: boolean;
  initialMachineId: string;
  machines: readonly Machine[];
  initialDraft: Values | null;
  initialHiddenDraft: Values;
  initialPromptReferences?: PromptReferences;
  readForm: (machine?: Machine) => ReturnType<typeof workflowFormQuery>;
  onApply: (
    machineId: string,
    patch: InputPatch,
    hiddenPatch: InputPatch,
    bindings?: TvWorkflow['bindings'],
    promptReferences?: PromptReferences,
  ) => void;
  onOpenChange: (mode: RunParameterDialogMode) => void;
};

function readonlyValue(row: ParameterRow, value: InputValue) {
  if (value === null) return t('runParameterDialog.empty');
  if (typeof value === 'boolean') return value ? t('recordedInputs.on') : t('recordedInputs.off');
  if (typeof value === 'object') return value.assetId;
  const text = String(value);
  const labels = row.presentation?.choiceLabels;
  return labels && Object.hasOwn(labels, text) ? labels[text] : text;
}

export default function RunParameterDialog({
  mode,
  issueCount,
  size = 'large',
  disabled,
  onOpenChange,
  ...props
}: PanelProps) {
  return (
    <Dialog.Root open={mode !== null} onOpenChange={(open) => onOpenChange(open ? 'all' : null)}>
      <Dialog.Trigger asChild>
        <Button size={size} disabled={disabled}>
          <MixerHorizontalIcon />
          {t('runParameterDialog.runParameters')}
          {issueCount > 0 && (
            <span className="run-parameter-issue-count">
              {t('runParameterDialog.issues', issueCount)}
            </span>
          )}
        </Button>
      </Dialog.Trigger>
      <DialogPresence>
        {mode && (
          <RunParameterContent
            {...props}
            mode={mode}
            onApply={(machineId, patch, hiddenPatch, bindings, promptReferences) => {
              props.onApply(machineId, patch, hiddenPatch, bindings, promptReferences);
              onOpenChange(null);
            }}
          />
        )}
      </DialogPresence>
    </Dialog.Root>
  );
}

function RunParameterContent({
  initialMachineId,
  platformManaged,
  machines,
  initialDraft,
  initialHiddenDraft,
  initialPromptReferences,
  linkedInputs,
  readForm,
  onApply,
  mode,
}: Pick<
  PanelProps,
  | 'platformManaged'
  | 'initialMachineId'
  | 'machines'
  | 'initialDraft'
  | 'initialHiddenDraft'
  | 'initialPromptReferences'
  | 'readForm'
  | 'linkedInputs'
  | 'onApply'
> & {
  mode: NonNullable<RunParameterDialogMode>;
}) {
  const id = useId();
  const { titleRef, focusProps } = useDialogFocus();
  const editHiddenRef = useRef<HTMLButtonElement>(null);
  const [bindings, setBindings] = useState(linkedInputs?.bindings ?? {});
  const [machineId, setMachineId] = useState(initialMachineId);
  const [patch, setPatch] = useState<InputPatch>({});
  const [hiddenPatch, setHiddenPatch] = useState<InputPatch>({});
  const [promptReferences, setPromptReferences] = useState(initialPromptReferences ?? {});
  const [editHidden, setEditHidden] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<Section>>(() => new Set());
  const [query, setQuery] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(mode === 'hidden-changed');
  const [onlyIssues, setOnlyIssues] = useState(mode === 'issues');
  const [focusField, setFocusField] = useState<string | null>(null);
  const [uploading, setUploading] = useState<ReadonlySet<string>>(() => new Set());
  const machine = machines.find(({ id }) => id === machineId);
  const machineAvailable = platformManaged || !!machine?.online;
  const catalogHint = comfyCatalogHint(machine);
  const schema = useQuery({ ...readForm(machine), staleTime: 0 });
  const form = schema.isEnabled && !schema.isError ? schema.data : undefined;
  const hiddenValues = applyInputPatch(initialHiddenDraft, hiddenPatch);
  const {
    groups,
    rows,
    values,
    effectiveValues,
    locked,
    issues,
    changedHidden,
    sharedAssets,
    visibleRows,
    inactive,
  } = runParameterState(form, applyInputPatch(initialDraft, patch), { hiddenValues, editHidden });
  // 条件字段来自本次标量输入，先判定启用状态，再解析画布上的文本和素材连线。
  const linked = form && linkedInputs?.resolve(form, bindings, inactive);
  if (linked) {
    for (const [id, link] of linked) {
      if (link.value !== undefined) {
        values[id] = link.value;
        effectiveValues[id] = link.value;
      }
      issues.delete(id);
      if (link.issue) issues.set(id, { kind: 'asset', message: link.issue });
    }
  }
  const promptMaterials = useWorkflowPromptMaterials(
    linkedInputs ? undefined : form,
    values,
    visibleRows,
    sharedAssets,
    (fieldId) =>
      document.getElementById(`${id}-input-${fieldId}`)?.scrollIntoView({ block: 'center' }),
  );
  if (!linkedInputs) {
    const prompts = runPromptIssues(
      form,
      effectiveValues,
      promptReferences,
      promptMaterials,
      inactive,
    );
    for (const [fieldId, issue] of prompts.issues) issues.set(fieldId, issue);
  }
  const hasHiddenChanges = changedHidden.size > 0;
  const hiddenNote = editHidden
    ? t('runParameterDialog.changesMayCauseGenerationErrorsLow')
    : hasHiddenChanges
      ? t('runParameterDialog.changesRetained')
      : t('runParameterDialog.theseParametersAreReadOnlyBy');
  const initial = runParameterState(form, initialDraft);
  const terms = query.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
  const filtering = terms.length > 0 || onlyChanged || onlyIssues;
  const hidden = new Set(groups.hidden.map((row) => row.id));
  const advanced = new Set(groups.advanced.map((row) => row.id));
  const changedReferences = rows.filter(
    ({ id }) =>
      JSON.stringify(promptReferences[id] ?? {}) !==
      JSON.stringify(initialPromptReferences?.[id] ?? {}),
  );
  const changed = new Set(
    [
      ...changedReferences,
      ...rows.filter((row) => !sameInputValue(effectiveValues[row.id], row.default)),
    ].map(({ id }) => id),
  );
  const updates: InputPatch = {};
  const hiddenUpdates: InputPatch = {};
  for (const row of rows) {
    const fieldId = row.id;
    if (Object.hasOwn(patch, fieldId)) {
      const value = patch[fieldId];
      if (
        value === undefined
          ? Object.hasOwn(initialDraft ?? {}, fieldId)
          : !initial.locked.has(fieldId) && !sameInputValue(value, initial.values[fieldId])
      ) {
        updates[fieldId] = value;
      }
    }
    if (
      hidden.has(fieldId) &&
      Object.hasOwn(hiddenPatch, fieldId) &&
      !sameInputValue(hiddenPatch[fieldId], initialHiddenDraft[fieldId])
    ) {
      hiddenUpdates[fieldId] = hiddenPatch[fieldId];
    }
  }
  const matches = new Set(
    rows
      .filter((row) => {
        if (inactive.has(row.id) && !issues.has(row.id)) return false;
        if ((onlyChanged && !changed.has(row.id)) || (onlyIssues && !issues.has(row.id)))
          return false;
        if (!terms.length) return true;
        const text = [row.displayName, row.label, row.inputName, row.nodeTitle, row.help]
          .filter(Boolean)
          .join(' ')
          .normalize('NFKC')
          .toLowerCase();
        return terms.every((term) => text.includes(term));
      })
      .map(({ id }) => id),
  );
  const fieldLayout = JSON.stringify([...matches]);
  const matchedCount = (form?.referenceGroups ?? []).reduce((count, group) => {
    const slots = group.fieldIds.filter((id) => matches.has(id)).length;
    return count - Math.max(0, slots - 1);
  }, matches.size);

  const grouped: Record<Section, ParameterRow[]> = {
    assets: [],
    prompts: [],
    common: [],
    advanced: [],
    hidden: [],
  };
  for (const row of rows) {
    if (hidden.has(row.id)) grouped.hidden.push(row);
    else if (isAssetInput(row.kind)) grouped.assets.push(row);
    else if (
      row.kind === 'string' &&
      (row.primary || (row.control === 'textarea' && !advanced.has(row.id)))
    )
      grouped.prompts.push(row);
    else if (advanced.has(row.id)) grouped.advanced.push(row);
    else grouped.common.push(row);
  }

  function changeSection(section: Section, open: boolean) {
    setCollapsed((prior) => {
      const next = new Set(prior);
      if (open) next.delete(section);
      else next.add(section);
      return next;
    });
  }
  function changeInputs(changes: InputPatch) {
    setPatch((prior) => ({ ...prior, ...changes }));
  }

  function changeBinding(fieldId: string, linkId: string | null) {
    if (linkedInputs && form)
      setBindings((prior) => linkedInputs.change(form, prior, inactive, fieldId, linkId));
  }

  function changeValue(row: ParameterRow, value: InputValue) {
    if (!hidden.has(row.id) || (!editHidden && !Object.hasOwn(hiddenValues, row.id))) {
      changeInputs({ [row.id]: value });
      return;
    }
    const restored = sameInputValue(value, row.default);
    setHiddenPatch((prior) => ({ ...prior, [row.id]: restored ? undefined : value }));
    if (restored) changeInputs({ [row.id]: undefined });
  }
  function resetHidden() {
    const reset = Object.fromEntries(groups.hidden.map(({ id }) => [id, undefined]));
    changeInputs(reset);
    setHiddenPatch((prior) => ({ ...prior, ...reset }));
    setFocusField(null);
    (onlyChanged || onlyIssues ? titleRef : editHiddenRef).current?.focus({ preventScroll: true });
  }
  function uploadState(fieldId: string, busy: boolean) {
    setUploading((prior) => {
      const next = new Set(prior);
      if (busy) next.add(fieldId);
      else next.delete(fieldId);
      return next;
    });
  }
  const canApply =
    !!form &&
    (machineAvailable || machineId === initialMachineId) &&
    !schema.isFetching &&
    uploading.size === 0 &&
    (machineId !== initialMachineId ||
      (linkedInputs && (bindings !== linkedInputs.bindings || linkedInputs.hasImageEdits)) ||
      changedReferences.length > 0 ||
      Object.keys(updates).length > 0 ||
      Object.keys(hiddenUpdates).length > 0);
  const visibleSections =
    mode === 'hidden-changed'
      ? [sections[sections.length - 1], ...sections.slice(0, -1)]
      : sections;
  function visible(fieldId: string) {
    return matches.has(fieldId) || uploading.has(fieldId) || focusField === fieldId;
  }

  function renderRow(
    row: ParameterRow,
    grouped = false,
    actions?: ReactNode,
    update?: (value: InputValue) => void,
  ) {
    const value = effectiveValues[row.id];
    const issue = issues.get(row.id)?.message;
    const link = linked?.get(row.id);
    const Container = grouped ? m.div : m.li;
    return (
      <Container
        key={row.id}
        {...fieldMotion}
        initial={grouped ? false : fieldMotion.initial}
        layoutDependency={fieldLayout}
        className="run-parameter-row"
        hidden={!matches.has(row.id) && focusField !== row.id}
        onFocusCapture={() => setFocusField(row.id)}
        onBlurCapture={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
            setFocusField(null);
        }}
      >
        {link && linkedInputs && form ? (
          <Field
            label={row.displayName || row.label}
            detail={link.detail}
            help={row.help ?? undefined}
            helpLabel={t('common.fieldHelp', row.label)}
          >
            {(link.options.length > 1 || (grouped && !link.linkId && link.options.length > 0)) && (
              <Select
                label={t('tv.chooseSource', row.displayName || row.label)}
                value={link.linkId ?? ''}
                placeholder={t('tv.noSource')}
                options={link.options}
                onValueChange={(value) => changeBinding(row.id, value)}
              />
            )}
            <ReferencePreview>{link.preview}</ReferencePreview>
            {actions}
            {issue && (
              <p className="form-error" role="alert">
                {issue}
              </p>
            )}
          </Field>
        ) : locked.has(row.id) || inactive.has(row.id) ? (
          <Field
            label={row.displayName || row.label}
            detail={t('runParameterDialog.readOnly')}
            help={row.help ?? undefined}
            helpLabel={t('common.fieldHelp', row.label)}
          >
            <Disclosure
              className="run-parameter-readonly"
              label={t('runParameterDialog.currentValue')}
              defaultOpen
            >
              <pre>{readonlyValue(row, value)}</pre>
            </Disclosure>
            {issue && (
              <p className="form-error" role="alert">
                {issue}
              </p>
            )}
          </Field>
        ) : (
          <InputField
            field={{ ...row, primary: true }}
            id={`${id}-input-${row.id}`}
            value={value}
            issue={issue}
            prompt={
              !linkedInputs &&
              (row.positivePrompt ||
                form?.promptReferences?.some((rule) => rule.promptFieldId === row.id))
                ? {
                    options: promptOptions(form, row.id, promptMaterials, effectiveValues),
                    bindings: promptReferences[row.id],
                    onChange: (text, references) => {
                      changeValue(row, text);
                      setPromptReferences((current) => ({ ...current, [row.id]: references }));
                    },
                  }
                : undefined
            }
            sharedAsset={
              value && typeof value === 'object' ? sharedAssets.get(value.assetId) : undefined
            }
            mask={maskEditorFor(row, visibleRows, values, sharedAssets, changeInputs)}
            maxAssetBytes={form?.maxAssetBytes}
            disabled={grouped && uploading.size > 0}
            compact={grouped}
            assetActions={actions}
            onChange={update ?? ((value) => changeValue(row, value))}
            onBusy={uploadState}
          />
        )}
        {changed.has(row.id) && (
          <span className="form-hint">{t('runParameterDialog.modified')}</span>
        )}
      </Container>
    );
  }

  return (
    <DialogContent className="run-parameter-dialog" {...focusProps}>
      <div className="compact-dialog-heading">
        <Dialog.Title ref={titleRef} tabIndex={-1}>
          {t('runParameterDialog.runParameters')}
        </Dialog.Title>
        <DialogClose label={t('common.close')} />
      </div>
      <div className="run-parameter-toolbar">
        <Field label={t('runParameterDialog.searchParameters')} htmlFor={`${id}-search`}>
          <SearchField
            id={`${id}-search`}
            value={query}
            placeholder={t('runParameterDialog.labelFieldNameOrHelpText')}
            clearLabel={t('app.clearSearch')}
            onValueChange={(value) => {
              setQuery(value);
              setFocusField(null);
            }}
          />
        </Field>
        {!platformManaged && (
          <RunMachineField
            id={id + '-machine'}
            machines={machines}
            machine={machine}
            disabled={uploading.size > 0}
            onValueChange={(next) => {
              setMachineId(next);
              setFocusField(null);
            }}
          />
        )}
        <div className="run-parameter-filters">
          <label htmlFor={`${id}-changed`}>
            <Checkbox
              id={`${id}-changed`}
              checked={onlyChanged}
              onCheckedChange={(checked) => {
                setOnlyChanged(checked === true);
                setFocusField(null);
              }}
            />
            {t('runParameterDialog.modifiedOnly')}
          </label>
          <label htmlFor={`${id}-issues`}>
            <Checkbox
              id={`${id}-issues`}
              checked={onlyIssues}
              onCheckedChange={(checked) => {
                setOnlyIssues(checked === true);
                setFocusField(null);
              }}
            />
            {t('runParameterDialog.issuesOnly')}
          </label>
          {form && (
            <span role="status">
              {matchedCount}
              {t('runParameterDialog.parameters')}
              {issues.size > 0 ? t('runParameterDialog.issues2', issues.size) : ''}
            </span>
          )}
        </div>
      </div>
      <m.div className="run-parameter-results" layoutScroll>
        {(!machineAvailable || catalogHint) && (
          <p className="form-hint" role="status">
            {machineAvailable ? catalogHint : t('runParameterDialog.selectAnOnlineWorkMachine')}
          </p>
        )}
        {schema.isEnabled && schema.error && (
          <div className="form-error ui-toolbar" role="alert">
            {schema.error.message}
            <IconButton
              responsiveLabel
              label={t('runForm.refresh')}
              size="small"
              variant="ghost"
              onClick={() => void schema.refetch()}
            >
              <ReloadIcon className="ui-compact-icon" aria-hidden="true" />
            </IconButton>
          </div>
        )}
        {!form && schema.isFetching && (
          <p className="form-hint" role="status">
            {t('recordedInputs.loadingParameters')}
          </p>
        )}
        {form?.issues.map((issue) => (
          <p className="form-error" role="alert" key={issue}>
            {issue}
          </p>
        ))}
        {form?.referenceWarnings?.map((warning) => (
          <p className="form-hint" key={warning}>
            {warning}
          </p>
        ))}
        {form && matches.size === 0 && !focusField && (
          <p className="form-hint">{t('runParameterDialog.noParametersMatch')}</p>
        )}
        {visibleSections.map(({ id: section, title }) => {
          if (!grouped[section].some((row) => visible(row.id))) return null;
          return (
            <RunParameterSection
              key={section}
              title={title}
              expandable={section === 'advanced' || section === 'hidden'}
              forceOpen={filtering}
              expanded={!collapsed.has(section)}
              onExpandedChange={(open) => changeSection(section, open)}
              actions={
                section === 'hidden' && (
                  <label className="run-parameter-hidden-switch" htmlFor={`${id}-edit-hidden`}>
                    <Switch
                      ref={editHiddenRef}
                      id={`${id}-edit-hidden`}
                      checked={editHidden}
                      aria-describedby={`${id}-hidden-note`}
                      onCheckedChange={(checked) => {
                        setEditHidden(checked);
                        if (checked) changeSection('hidden', true);
                      }}
                    />
                    {t('runParameterDialog.allowEditing')}
                  </label>
                )
              }
              notice={
                section === 'hidden' && (
                  <div className="run-parameter-hidden-meta">
                    <p id={`${id}-hidden-note`} className="run-parameter-hidden-note" role="status">
                      {editHidden && <ExclamationTriangleIcon aria-hidden="true" />}
                      <span>
                        {hiddenNote}
                        {(editHidden || hasHiddenChanges) && (
                          <span className="run-parameter-hidden-note-scope">
                            {editHidden
                              ? t('runParameterDialog.appliesToThisRun')
                              : t('runParameterDialog.applyTheChangesToUseThem')}
                          </span>
                        )}
                      </span>
                    </p>
                    {hasHiddenChanges && (
                      <Button size="small" variant="ghost" onClick={resetHidden}>
                        {t('runParameterDialog.restoreInitialValues')}
                      </Button>
                    )}
                  </div>
                )
              }
            >
              {groupReferenceRows(grouped[section], form?.referenceGroups).map((row) => {
                if (!('group' in row)) return visible(row.id) ? renderRow(row) : null;
                const { group, slots } = row;
                if (!slots.some((slot) => visible(slot.id))) return null;
                const selected = new Set(slots.map((slot) => linked?.get(slot.id)?.linkId));
                const unused = slots.find((slot) => !linked?.get(slot.id)?.linkId);
                const hasSource =
                  unused &&
                  linked?.get(unused.id)?.options.some(({ value }) => !selected.has(value));
                const maximum = reachedAssetLimit(form, group.fieldIds[0], (id) => {
                  const link = linked?.get(id ?? '');
                  return link?.linkId && link.value === undefined
                    ? 1
                    : countInput(effectiveValues[id ?? '']);
                });
                return (
                  <m.li
                    key={group.fieldIds[0]}
                    className="run-parameter-row"
                    {...fieldMotion}
                    layoutDependency={fieldLayout}
                  >
                    <ReferenceFields
                      group={group}
                      slots={slots}
                      canAdd={maximum == null && (!linkedInputs || !!hasSource)}
                      maxReached={maximum}
                      disabled={uploading.size > 0}
                      contentId={(id) =>
                        linked ? linked.get(id)?.linkId : referenceAssetId(values[id])
                      }
                      show={(id) => issues.has(id) || uploading.has(id) || focusField === id}
                      visible={filtering ? visible : undefined}
                      onMove={(id, move) => {
                        if (linkedInputs && form) {
                          const other = group.fieldIds[group.fieldIds.indexOf(id) + move];
                          const edge = linked?.get(other)?.linkId;
                          if (edge) changeBinding(id, edge);
                        } else {
                          changeInputs(changeReference(group, values, id, move));
                        }
                      }}
                      onRemove={linkedInputs && form ? (id) => changeBinding(id, null) : undefined}
                      renderSlot={(slot, actions) =>
                        renderRow(slot, true, actions, (value) =>
                          changeInputs(
                            value === null
                              ? changeReference(group, values, slot.id)
                              : { [slot.id]: value },
                          ),
                        )
                      }
                    />
                  </m.li>
                );
              })}
            </RunParameterSection>
          );
        })}
      </m.div>
      <div className="compact-dialog-footer">
        <Dialog.Close asChild>
          <Button>{t('deleteButton.cancel')}</Button>
        </Dialog.Close>
        <Button
          variant="primary"
          disabled={!canApply}
          onClick={() =>
            onApply(
              machineId,
              updates,
              hiddenUpdates,
              linkedInputs ? bindings : undefined,
              linkedInputs ? undefined : promptReferences,
            )
          }
        >
          {t('runParameterDialog.apply')}
        </Button>
      </div>
    </DialogContent>
  );
}

function RunParameterSection({
  title,
  expandable,
  forceOpen,
  expanded,
  onExpandedChange,
  actions,
  notice,
  children,
}: {
  title: string;
  expandable: boolean;
  forceOpen: boolean;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  actions?: ReactNode;
  notice?: ReactNode;
  children: ReactNode;
}) {
  return expandable ? (
    <Collapsible.Root
      open={forceOpen || expanded}
      onOpenChange={onExpandedChange}
      className="run-parameter-section"
    >
      <div className="run-parameter-section-heading">
        <h3>
          {forceOpen ? (
            <span>{title}</span>
          ) : (
            <Collapsible.Trigger asChild>
              <Button variant="ghost" className="run-parameter-section-trigger">
                {title}
                <ChevronDownIcon />
              </Button>
            </Collapsible.Trigger>
          )}
        </h3>
        {actions}
      </div>
      {notice}
      <Collapsible.Content>
        <ul className="run-parameter-list">
          <ListPresence>{children}</ListPresence>
        </ul>
      </Collapsible.Content>
    </Collapsible.Root>
  ) : (
    <section className="run-parameter-section" aria-label={title}>
      <h3>{title}</h3>
      <ul className="run-parameter-list">
        <ListPresence>{children}</ListPresence>
      </ul>
    </section>
  );
}
