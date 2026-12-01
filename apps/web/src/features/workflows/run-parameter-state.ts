import { t } from '../../app/i18n.ts';
import type { InputValue, WorkflowFormData } from '@comfyshop/api-client';
import { formValues } from './form-values.ts';
import { groupParameters, isAssetInput, unavailableChoice } from './parameter-layout.ts';

type RunParameterIssue = { kind: 'asset' | 'choice'; message: string };
type CountInput = (id?: string | null) => number;

export function countInput(value: InputValue | undefined) {
  if (typeof value === 'string') return value.split(/\r?\n/).filter((line) => line.trim()).length;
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

export function reachedAssetLimit(
  form: WorkflowFormData | undefined,
  fieldId: string,
  count: CountInput,
) {
  return form?.assetMaximums?.find(
    (rule) =>
      rule.fieldIds.includes(fieldId) &&
      [...rule.fieldIds, ...rule.sourceFieldIds].reduce((sum, id) => sum + count(id), 0) >=
        rule.maximum,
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
  const issues = new Map<string, RunParameterIssue>();
  for (const row of rows) {
    const value = values[row.id];
    if (!row.optional && isAssetInput(row.kind) && (!value || typeof value !== 'object')) {
      issues.set(row.id, {
        kind: 'asset',
        message: t('runParameterState.upload', row.displayName || row.label),
      });
    }
  }
  if (form) {
    for (const [id, message] of assetMinimumIssues(form, (id) => countInput(values[id ?? '']))) {
      if (!issues.has(id)) issues.set(id, { kind: 'asset', message });
    }
  }
  for (const row of rows) {
    if (unavailableChoice(row, values[row.id])) {
      issues.set(row.id, {
        kind: 'choice',
        message: row.choices.length
          ? t('runParameterState.theCurrentValueForIsUnavailable', row.displayName || row.label)
          : t('runParameterState.noOptionsAreAvailableForSelect', row.displayName || row.label),
      });
    }
  }
  const visibleRows = new Map([...groups.default, ...groups.advanced].map((row) => [row.id, row]));
  const sharedAssets = new Map(form?.sharedAssets?.map((asset) => [asset.id, asset]));
  return { groups, rows, values, locked, changedHidden, issues, visibleRows, sharedAssets };
}
