import { t } from '../../app/i18n.ts';
import type { InputValue, WorkflowFormData } from '@comfyshop/api-client';
import { formValues } from './form-values.ts';
import {
  groupParameters,
  isAssetInput,
  type ParameterRow,
  unavailableChoice,
} from './parameter-layout.ts';

type RunParameterIssue = { kind: 'asset' | 'choice' | 'text'; message: string };
type CountInput = (id?: string | null) => number;

export function countInput(value: InputValue | undefined) {
  if (typeof value === 'string')
    return value.split(/\r\n?|\n|\u0085|\u2028|\u2029/u).filter((line) => line.trim()).length;
  return Number(!!value && typeof value === 'object');
}

export function assetMinimumIssues(form: WorkflowFormData, count: CountInput) {
  const missing = new Map<string, string>();
  for (const rule of form.assetMinimums ?? []) {
    const empty = rule.fieldIds.filter(
      (id, index) => !count(id) && !count(rule.orderedSourceFieldIds[index]),
    );
    const filled = rule.fieldIds.length - empty.length;
    const fromText =
      count(rule.sourceFieldId) +
      (rule.sourceFieldIds ?? []).reduce((sum, id) => sum + count(id), 0);
    const remaining = rule.minimum - filled - fromText;
    if (remaining <= 0) continue;
    for (const id of empty.slice(0, remaining))
      missing.set(id, t('referenceInputs.requiredCount', rule.minimum));
  }
  return missing;
}

function assetCount(fields: readonly string[], sources: readonly string[], count: CountInput) {
  return [...fields, ...sources].reduce((sum, id) => sum + count(id), 0);
}

export function assetMaximumIssues(form: WorkflowFormData, count: CountInput) {
  const issues = new Map<string, string>();
  for (const rule of form.assetMaximums ?? []) {
    if (assetCount(rule.fieldIds, rule.sourceFieldIds, count) <= rule.maximum) continue;
    const message = t('referenceInputs.totalMaximum', rule.maximum);
    for (const id of [...rule.fieldIds, ...rule.sourceFieldIds]) {
      if (count(id) && !issues.has(id)) issues.set(id, message);
    }
  }
  return issues;
}

export function reachedAssetLimit(
  form: WorkflowFormData | undefined,
  fieldId: string,
  count: CountInput,
) {
  return form?.assetMaximums?.find(
    (rule) =>
      rule.fieldIds.includes(fieldId) &&
      assetCount(rule.fieldIds, rule.sourceFieldIds, count) >= rule.maximum,
  )?.maximum;
}

export function sameInputValue(left: InputValue | undefined, right: InputValue | undefined) {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      typeof left === 'object' &&
      typeof right === 'object' &&
      left.assetId === right.assetId)
  );
}

function inactiveParameters(rows: ParameterRow[], values: Record<string, InputValue>) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const active = new Map<string, boolean>();
  function isActive(row: ParameterRow): boolean {
    const cached = active.get(row.id);
    if (cached !== undefined) return cached;
    const rule = row.showWhen;
    const source = rule && byId.get(rule.fieldId);
    if (!rule || !source) return true;
    const value = values[source.id];
    const blank =
      value === null || (value === '' && (source.kind === 'integer' || source.kind === 'number'));
    const invalid = unavailableChoice(source, value) || (blank && !source.optional);
    const matches = !blank && value === rule.value;
    // 条件字段的待处理值保持可见。上游未启用时，整条条件链都使用默认值。
    active.set(row.id, true);
    const visible = isActive(source) && (invalid || matches !== (rule.negate ?? false));
    active.set(row.id, visible);
    return visible;
  }
  return new Set(rows.filter((row) => !isActive(row)).map(({ id }) => id));
}

/** 为运行表单和本次参数面板计算同一份可编辑字段、实际输入和字段问题。 */
export function runParameterState(
  form: WorkflowFormData | undefined,
  draft: Record<string, InputValue> | null,
  {
    hiddenValues = {},
    editHidden = false,
  }: { hiddenValues?: Record<string, InputValue>; editHidden?: boolean } = {},
) {
  const groups = groupParameters(
    form?.fields ?? [],
    form?.parameterLayout ?? [],
    form?.parameterControls ?? {},
    form?.originalDefaults ?? {},
    form?.parameterPresentation ?? {},
    form?.referenceGroups,
  );
  const rows = [...groups.default, ...groups.advanced, ...groups.hidden];
  // 普通草稿里的隐藏值只用于修复失效选项。用户明确编辑的隐藏值独立保存。
  const useDefaults = new Set(
    groups.hidden
      .filter((row) => !unavailableChoice(row, row.default) || row.choices.length === 0)
      .map((row) => row.id),
  );
  const values = formValues(form?.fields ?? [], draft, useDefaults);
  const locked = new Set<string>();
  const changedHidden = new Set<string>();
  for (const row of groups.hidden) {
    const overridden = Object.hasOwn(hiddenValues, row.id);
    if (overridden) values[row.id] = hiddenValues[row.id];
    const value = values[row.id];
    if (!sameInputValue(value, row.default)) changedHidden.add(row.id);
    const noOptions = row.kind === 'choice' && row.choices.length === 0;
    const needsChoice = (!overridden && !useDefaults.has(row.id)) || unavailableChoice(row, value);
    if (noOptions || (!editHidden && !needsChoice)) locked.add(row.id);
  }
  const inactive = inactiveParameters(rows, values);
  const effectiveValues = { ...values };
  for (const row of rows) {
    if (!inactive.has(row.id)) continue;
    effectiveValues[row.id] = row.default;
    changedHidden.delete(row.id);
  }
  const issues = new Map<string, RunParameterIssue>();
  for (const row of rows) {
    const value = effectiveValues[row.id];
    if (!row.optional && isAssetInput(row.kind) && (!value || typeof value !== 'object')) {
      issues.set(row.id, {
        kind: 'asset',
        message: t('runParameterState.upload', row.displayName || row.label),
      });
    }
  }
  if (form) {
    const count: CountInput = (id) => countInput(effectiveValues[id ?? '']);
    for (const [id, message] of assetMinimumIssues(form, count)) {
      if (!issues.has(id)) issues.set(id, { kind: 'asset', message });
    }
    for (const [id, message] of assetMaximumIssues(form, count)) {
      issues.set(id, { kind: 'text', message });
    }
  }
  for (const row of rows) {
    if (unavailableChoice(row, effectiveValues[row.id])) {
      issues.set(row.id, {
        kind: 'choice',
        message: row.choices.length
          ? t('runParameterState.theCurrentValueForIsUnavailable', row.displayName || row.label)
          : t('runParameterState.noOptionsAreAvailableForSelect', row.displayName || row.label),
      });
    }
  }
  const visibleRows = new Map(
    [...groups.default, ...groups.advanced]
      .filter((row) => !inactive.has(row.id))
      .map((row) => [row.id, row]),
  );
  const sharedAssets = new Map(form?.sharedAssets?.map((asset) => [asset.id, asset]));
  return {
    groups,
    rows,
    values,
    effectiveValues,
    locked,
    changedHidden,
    issues,
    inactive,
    visibleRows,
    sharedAssets,
  };
}
