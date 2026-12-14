/** 作者在弹框内调整参数的展示和默认值，保存时才提交。 */
import { t } from '../../app/i18n.ts';
import { useId, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { DragDropProvider, useDroppable } from '@dnd-kit/react';
import { useSortable } from '@dnd-kit/react/sortable';
import { move } from '@dnd-kit/helpers';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  DragHandleDots2Icon,
} from '@radix-ui/react-icons';
import {
  DialogPresence,
  Button,
  Collapsible,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  IconButton,
  Input,
  Select,
} from '@comfyshop/ui';
import type { WorkflowFormData, WorkflowParameterDisplay } from '@comfyshop/api-client';
import { DialogActions } from '../../components/dialog-actions';
import { useDialogFocus } from '../../components/use-dialog-focus';
import { ParameterValueField } from './parameter-value-field';
import { canHideParameter, isAssetInput, parameterSections } from './parameter-layout';
import type { ParameterGroups, ParameterRow, ParameterSection } from './parameter-layout';

const allParameterTypes = ['parameter', 'asset'];
const acceptedTypes = (section: ParameterSection) =>
  section === 'hidden' ? 'parameter' : allParameterTypes;

const parameterTypeLabels: Record<ParameterRow['kind'], string> = {
  string: t('parameterEditor.text'),
  integer: t('parameterEditor.integer'),
  number: t('parameterEditor.decimal'),
  boolean: t('parameterEditor.boolean'),
  choice: t('parameterEditor.options'),
  image: t('parameterEditor.image'),
  video: t('mediaCards.video'),
  audio: t('mediaCards.audio'),
  '3d': t('workflowCategories.dModels'),
};

const controlLabels: Record<NonNullable<ParameterRow['control']>, string> = {
  text: t('parameterEditor.singleLineInput'),
  textarea: t('parameterEditor.multilineInput'),
  slider: t('parameterEditor.slider'),
  checkbox: t('parameterEditor.checkbox'),
  radio: t('parameterEditor.radioButtons'),
};

type PromptForm = Pick<WorkflowFormData, 'referenceGroups' | 'promptReferences'>;
type PromptReferenceTarget = { id: string; label: string; numbered: boolean; detail?: string };

type EditorProps = {
  groups: ParameterGroups;
  promptForm?: PromptForm;
  onSave: (layout: WorkflowParameterDisplay[]) => Promise<void>;
};

type EditableParameter = Pick<
  ParameterRow,
  'displayName' | 'help' | 'control' | 'defaultValue' | 'showWhen' | 'promptReferencePatterns'
>;

const referencePattern = /^[^{}\p{Cc}]{0,32}\{n0?\}[^{}\p{Cc}]{0,32}$/u;
const referenceLiteral = /^[^{}\p{Cc}]{1,68}$/u;

function validReferencePattern(pattern: string, numbered: boolean) {
  return numbered
    ? referencePattern.test(pattern)
    : !!pattern.trim() && referenceLiteral.test(pattern);
}

export default function ParameterEditor({
  groups,
  promptForm,
  onSave,
  disabled,
}: EditorProps & { disabled: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button size="small" disabled={disabled}>
          {t('parameterEditor.editParameters')}
        </Button>
      </Dialog.Trigger>
      <DialogPresence>
        {open && (
          <ParameterEditorContent
            groups={groups}
            promptForm={promptForm}
            onSave={onSave}
            onSaved={() => setOpen(false)}
          />
        )}
      </DialogPresence>
    </Dialog.Root>
  );
}

function ParameterEditorContent({
  groups: initialGroups,
  promptForm,
  onSave,
  onSaved,
}: EditorProps & { onSaved: () => void }) {
  const [initial] = useState(initialGroups);
  const [groups, setGroups] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const beforeDrag = useRef<ParameterGroups | null>(null);
  const editorId = useId();
  const { titleRef, focusProps } = useDialogFocus();
  const rows = parameterSections.flatMap(({ value: section }) => groups[section]);
  const conditionSources = rows.filter(
    (row) =>
      row.kind === 'boolean' ||
      (row.kind === 'choice' && row.choices.length > 0) ||
      ((row.kind === 'integer' || row.kind === 'number') && row.default != null),
  );
  const referenceGroups = promptForm?.referenceGroups ?? [];
  const repeated = new Set(referenceGroups.flatMap((group) => group.fieldIds));
  const promptTargets: PromptReferenceTarget[] = promptForm
    ? [
        ...referenceGroups.map(({ fieldIds: [id], label }) => ({ id, label, numbered: true })),
        ...rows
          .filter((row) => isAssetInput(row.kind) && !repeated.has(row.id))
          .map((row) => ({
            id: row.id,
            label: row.displayName?.trim() || row.label,
            numbered: false,
            detail: [row.nodeTitle, row.nodeId].filter(Boolean).join(' · '),
          })),
      ]
    : [];
  const targetKinds = new Map(promptTargets.map(({ id, numbered }) => [id, numbered]));
  const initialPatterns = new Map(
    Object.values(initial)
      .flat()
      .map((row) => [row.id, row.promptReferencePatterns]),
  );
  const invalidPattern = rows.some((row) =>
    Object.entries(row.promptReferencePatterns ?? {}).some(([id, pattern]) => {
      const numbered = targetKinds.get(id);
      return (
        numbered !== undefined &&
        initialPatterns.get(row.id)?.[id] !== pattern &&
        !validReferencePattern(pattern, numbered)
      );
    }),
  );

  async function save() {
    if (saving || beforeDrag.current || groups === initial || invalidPattern) return;
    setSaving(true);
    setError('');
    try {
      await onSave(
        parameterSections.flatMap(({ value: section }) =>
          groups[section].map((row) => ({
            fieldId: row.id,
            section,
            displayName: row.displayName?.trim() || null,
            help: row.help?.trim() || null,
            control: row.control ?? null,
            defaultValue: row.defaultValue ?? null,
            showWhen: row.showWhen ?? null,
            promptReferencePatterns: row.promptReferencePatterns,
          })),
        ),
      );
      onSaved();
    } catch (error) {
      setError(error instanceof Error ? error.message : t('parameterEditor.couldNotSave'));
    } finally {
      setSaving(false);
    }
  }

  function relocate(from: ParameterSection, index: number, to: ParameterSection, position: number) {
    const id = groups[from][index].id;
    setGroups((current) => {
      const source = [...current[from]];
      const [row] = source.splice(index, 1);
      const destination = from === to ? source : [...current[to]];
      destination.splice(position, 0, row);
      return { ...current, [from]: source, [to]: destination };
    });
    // 跨区后该行会重新挂载，将焦点交还给它的编辑按钮。
    requestAnimationFrame(() => document.getElementById(`${editorId}-${id}`)?.focus());
  }

  return (
    <DialogContent
      size="compact"
      className="parameter-dialog ui-glass--above-default"
      {...focusProps}
      onEscapeKeyDown={(event) => {
        if (saving || beforeDrag.current) event.preventDefault();
      }}
      onInteractOutside={(event) => {
        if (saving || beforeDrag.current) event.preventDefault();
      }}
    >
      <div className="compact-dialog-heading">
        <Dialog.Title ref={titleRef} tabIndex={-1}>
          {t('parameterEditor.editParameters')}
        </Dialog.Title>
        <DialogClose label={t('common.close')} disabled={saving} />
      </div>
      <form
        className="parameter-editor"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <DragDropProvider
          onDragStart={() => {
            beforeDrag.current = groups;
          }}
          onDragOver={(event) => setGroups((current) => move(current, event))}
          onDragEnd={(event) => {
            if ((event.canceled || !event.operation.target) && beforeDrag.current)
              setGroups(beforeDrag.current);
            beforeDrag.current = null;
          }}
        >
          <div className="parameter-groups">
            {parameterSections.map(({ value: section, label }) => (
              <ParameterGroup key={section} section={section} label={label} disabled={saving}>
                {groups[section].map((row, index, rows) => (
                  <SortableParameter
                    key={row.id}
                    row={row}
                    section={section}
                    index={index}
                    count={rows.length}
                    triggerId={`${editorId}-${row.id}`}
                    disabled={saving}
                    conditionSources={conditionSources}
                    promptTargets={promptTargets}
                    promptRules={promptForm?.promptReferences}
                    onEdit={(patch) =>
                      setGroups((current) => ({
                        ...current,
                        [section]: current[section].map((item) =>
                          item.id === row.id ? { ...item, ...patch } : item,
                        ),
                      }))
                    }
                    onMove={(targetSection, position) =>
                      relocate(
                        section,
                        index,
                        targetSection,
                        position ?? groups[targetSection].length,
                      )
                    }
                  />
                ))}
              </ParameterGroup>
            ))}
          </div>
        </DragDropProvider>
        <DialogActions busy={saving} error={error}>
          <Button
            type="submit"
            variant="primary"
            disabled={saving || groups === initial || invalidPattern}
          >
            {saving ? t('avatarCropDialog.saving') : t('machinesPage.save')}
          </Button>
        </DialogActions>
      </form>
    </DialogContent>
  );
}

function ParameterGroup({
  section,
  label,
  disabled,
  children,
}: {
  section: ParameterSection;
  label: string;
  disabled: boolean;
  children: ReactNode;
}) {
  const { ref, isDropTarget } = useDroppable({
    id: section,
    accept: acceptedTypes(section),
    // 行和区域同时命中时优先按行定位。空区域和列表末尾也可以放入参数。
    collisionPriority: 1,
    disabled,
  });
  return (
    <section
      ref={ref}
      className="parameter-group"
      aria-label={label}
      data-drop-target={isDropTarget}
    >
      <h3>{label}</h3>
      <ul className="parameter-list">{children}</ul>
    </section>
  );
}

function SortableParameter({
  row,
  section,
  index,
  count,
  triggerId,
  disabled,
  conditionSources,
  promptTargets,
  promptRules,
  onEdit,
  onMove,
}: {
  row: ParameterRow;
  section: ParameterSection;
  index: number;
  count: number;
  triggerId: string;
  disabled: boolean;
  conditionSources: ParameterRow[];
  promptTargets: PromptReferenceTarget[];
  promptRules?: PromptForm['promptReferences'];
  onEdit: (patch: EditableParameter) => void;
  onMove: (section: ParameterSection, position?: number) => void;
}) {
  const canHide = canHideParameter(row);
  const { ref, handleRef, isDragging } = useSortable({
    id: row.id,
    index,
    group: section,
    type: canHide ? 'parameter' : 'asset',
    accept: acceptedTypes(section),
    disabled,
  });
  const inputId = useId();
  const label = row.displayName?.trim() || row.label;
  const controlOptions = row.controls?.options ?? [];
  return (
    <li ref={ref} className="parameter-row" data-dragging={isDragging}>
      <Collapsible.Root>
        <div className="parameter-row-heading">
          <IconButton
            ref={handleRef}
            label={t('parameterEditor.drag', label)}
            className="parameter-drag-handle"
            disabled={disabled}
          >
            <DragHandleDots2Icon />
          </IconButton>
          <Collapsible.Trigger asChild>
            <Button
              id={triggerId}
              variant="ghost"
              size="small"
              className="parameter-row-trigger"
              disabled={disabled}
            >
              <span>
                <strong>{label}</strong>
                <small>
                  {[parameterTypeLabels[row.kind], row.nodeTitle, row.inputName, row.nodeId]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              <ChevronDownIcon />
            </Button>
          </Collapsible.Trigger>
        </div>
        <Collapsible.Content className="ui-collapsible parameter-row-fields">
          <Field label={t('parameterEditor.displayName')} htmlFor={inputId}>
            <Input
              id={inputId}
              value={row.displayName ?? ''}
              placeholder={row.label}
              maxLength={160}
              disabled={disabled}
              onChange={(event) => onEdit({ displayName: event.target.value })}
            />
          </Field>
          <Field label={t('parameterEditor.helpText')} htmlFor={`${inputId}-help`}>
            <Input
              id={`${inputId}-help`}
              value={row.help ?? ''}
              placeholder={t('parameterEditor.optionalShownViaTheHelpIcon')}
              maxLength={500}
              disabled={disabled}
              onChange={(event) => onEdit({ help: event.target.value })}
            />
          </Field>
          {canHide && (
            <ParameterConditionEditor
              id={`${inputId}-condition`}
              row={row}
              sources={conditionSources}
              disabled={disabled}
              onChange={(showWhen) => onEdit({ showWhen })}
            />
          )}
          {row.kind === 'string' && promptTargets.length > 0 && (
            <PromptReferencePatterns
              id={`${inputId}-reference`}
              row={row}
              targets={promptTargets}
              rules={promptRules}
              disabled={disabled}
              onEdit={onEdit}
            />
          )}
          {(controlOptions.length > 0 || row.control) && (
            <Field label={t('parameterEditor.control')} htmlFor={`${inputId}-control`}>
              <Select
                id={`${inputId}-control`}
                label={t('parameterEditor.control')}
                value={row.control ?? 'auto'}
                disabled={disabled}
                options={[
                  { value: 'auto', label: t('parameterEditor.auto') },
                  ...controlOptions.map((value) => ({ value, label: controlLabels[value] })),
                  ...(row.control && !controlOptions.includes(row.control)
                    ? [
                        {
                          value: row.control,
                          label: t(
                            'parameterEditor.unavailableOnThisWorkMachine',
                            controlLabels[row.control],
                          ),
                          disabled: true,
                        },
                      ]
                    : []),
                ]}
                onValueChange={(next) =>
                  onEdit({ control: controlOptions.find((value) => value === next) ?? null })
                }
              />
            </Field>
          )}
          {row.originalDefault !== undefined && (
            <>
              <ParameterValueField
                id={`${inputId}-default`}
                field={{ ...row, label: t('parameterEditor.defaultValue'), primary: true }}
                value={row.defaultValue ?? row.originalDefault}
                disabled={disabled}
                onChange={(value) => {
                  if (value === null || typeof value !== 'object') onEdit({ defaultValue: value });
                }}
              />
              {row.defaultValue != null && (
                <Button
                  size="small"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => onEdit({ defaultValue: null })}
                >
                  {t('parameterEditor.restoreWorkflowDefault')}
                </Button>
              )}
            </>
          )}
          <div className="parameter-row-actions">
            <Select
              label={t('parameterEditor.move', label)}
              value={section}
              disabled={disabled}
              options={parameterSections.map((option) => ({
                ...option,
                disabled: option.value === 'hidden' && !canHide,
              }))}
              onValueChange={(next) => {
                const target = parameterSections.find(({ value }) => value === next);
                if (target && target.value !== section) onMove(target.value);
              }}
            />
            <IconButton
              label={t('parameterEditor.moveUp', label)}
              disabled={disabled || index === 0}
              onClick={() => onMove(section, index - 1)}
            >
              <ArrowUpIcon />
            </IconButton>
            <IconButton
              label={t('parameterEditor.moveDown', label)}
              disabled={disabled || index === count - 1}
              onClick={() => onMove(section, index + 1)}
            >
              <ArrowDownIcon />
            </IconButton>
          </div>
        </Collapsible.Content>
      </Collapsible.Root>
    </li>
  );
}

function PromptReferencePatterns({
  id,
  row,
  targets,
  rules = [],
  disabled,
  onEdit,
}: {
  id: string;
  row: ParameterRow;
  targets: PromptReferenceTarget[];
  rules?: PromptForm['promptReferences'];
  disabled: boolean;
  onEdit: (patch: EditableParameter) => void;
}) {
  const patterns =
    row.promptReferencePatterns ??
    Object.fromEntries(
      rules
        .filter((rule) => rule.promptFieldId === row.id)
        .map((rule) => [
          rule.fieldIds[0],
          rule.literal ??
            rule.prefix + (rule.startIndex === 0 ? '{n0}' : '{n}') + (rule.suffix ?? ''),
        ]),
    );
  const hasGroups = targets.some((target) => target.numbered);
  const hasFixed = targets.some((target) => !target.numbered);
  return (
    <fieldset className="parameter-reference-patterns" aria-describedby={`${id}-help`}>
      <legend>{t('parameterEditor.promptReferencePatterns')}</legend>
      <p className="form-hint" id={`${id}-help`}>
        {hasGroups && t('parameterEditor.promptReferencePatternHelp', '{n}', '{n0}')}
        {hasGroups && hasFixed && ' '}
        {hasFixed && t('parameterEditor.promptReferenceLiteralHelp', 'the first frame')}
      </p>
      {targets.map(({ id: sourceId, label, numbered, detail }) => {
        const value = patterns[sourceId] ?? '';
        const inputId = `${id}-${sourceId}`;
        return (
          <Field key={sourceId} label={label} detail={detail} htmlFor={inputId}>
            <Input
              id={inputId}
              value={value}
              placeholder={numbered ? '#{n}' : 'the first frame'}
              maxLength={68}
              disabled={disabled}
              aria-invalid={(!!value && !validReferencePattern(value, numbered)) || undefined}
              onChange={(event) => {
                const next = { ...patterns };
                if (event.target.value) next[sourceId] = event.target.value;
                else delete next[sourceId];
                onEdit({ promptReferencePatterns: next });
              }}
            />
          </Field>
        );
      })}
    </fieldset>
  );
}

function ParameterConditionEditor({
  id,
  row,
  sources,
  disabled,
  onChange,
}: {
  id: string;
  row: ParameterRow;
  sources: ParameterRow[];
  disabled: boolean;
  onChange: (condition: WorkflowParameterDisplay['showWhen']) => void;
}) {
  const rule = row.showWhen;
  const available = sources.filter((source) => source.id !== row.id);
  const source = available.find((entry) => entry.id === rule?.fieldId);
  if (!available.length && !rule) return null;

  const label = t('parameterEditor.showWhen');
  const operator = t('parameterEditor.conditionOperator');
  return (
    <>
      <Field label={label} htmlFor={id}>
        <Select
          id={id}
          label={label}
          value={rule?.fieldId ?? '-'}
          disabled={disabled}
          options={[
            { value: '-', label: t('parameterEditor.alwaysShow') },
            ...available.map((entry) => ({
              value: entry.id,
              label: [entry.displayName || entry.label, entry.nodeTitle]
                .filter(Boolean)
                .join(' · '),
            })),
            ...(rule && !source
              ? [
                  {
                    value: rule.fieldId,
                    label: t('parameterEditor.conditionSourceUnavailable'),
                    disabled: true,
                  },
                ]
              : []),
          ]}
          onValueChange={(next) => {
            const selected = available.find((entry) => entry.id === next);
            if (!selected) return onChange(null);
            const value =
              selected.kind === 'boolean'
                ? true
                : selected.kind === 'choice'
                  ? (selected.choices.find((choice) => choice === selected.default) ??
                    selected.choices[0])
                  : selected.default;
            if (value !== null && typeof value !== 'object')
              onChange({ fieldId: selected.id, value, negate: false });
          }}
        />
      </Field>
      {source && rule && (
        <>
          <Field label={operator} htmlFor={`${id}-operator`}>
            <Select
              id={`${id}-operator`}
              label={operator}
              value={rule.negate ? 'different' : 'same'}
              disabled={disabled}
              options={[
                { value: 'same', label: t('parameterEditor.conditionEquals') },
                { value: 'different', label: t('parameterEditor.conditionDiffers') },
              ]}
              onValueChange={(value) => onChange({ ...rule, negate: value === 'different' })}
            />
          </Field>
          <ParameterValueField
            id={`${id}-value`}
            field={{
              ...source,
              primary: true,
              control: null,
              label: t('parameterEditor.conditionValue'),
            }}
            value={rule.value}
            disabled={disabled}
            onChange={(value) => {
              if (value !== null && typeof value !== 'object') onChange({ ...rule, value });
            }}
          />
        </>
      )}
    </>
  );
}
