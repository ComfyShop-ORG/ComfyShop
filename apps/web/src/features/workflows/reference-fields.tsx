import type { ReactNode } from 'react';
import { ArrowDownIcon, ArrowUpIcon, Cross2Icon } from '@radix-ui/react-icons';
import { IconButton } from '@comfyshop/ui';
import type { InputValue, WorkflowReferenceGroup } from '@comfyshop/api-client';
import { t } from '../../app/i18n.ts';
import type { InputPatch } from './form-values';
import type { ParameterRow } from './parameter-layout';

export function referenceFieldIds(groups: WorkflowReferenceGroup[] | undefined) {
  return new Set(groups?.flatMap((group) => group.fieldIds));
}

export function groupReferenceRows(
  rows: ParameterRow[],
  groups: WorkflowReferenceGroup[] | undefined,
) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const byField = new Map(
    groups?.flatMap((group) => group.fieldIds.map((id) => [id, group] as const)),
  );
  const used = new Set<WorkflowReferenceGroup>();
  const result: Array<ParameterRow | { group: WorkflowReferenceGroup; slots: ParameterRow[] }> = [];
  for (const row of rows) {
    const group = byField.get(row.id);
    if (!group) {
      result.push(row);
    } else if (!used.has(group)) {
      used.add(group);
      result.push({
        group,
        slots: group.fieldIds.flatMap((id) => {
          const slot = byId.get(id);
          return slot ? [slot] : [];
        }),
      });
    }
  }
  return result;
}

export function referenceAsset(value: InputValue | undefined) {
  return value != null && typeof value === 'object';
}

export function changeReference(
  group: WorkflowReferenceGroup,
  values: Record<string, InputValue>,
  fieldId: string,
  move?: -1 | 1,
): InputPatch {
  const filled = group.fieldIds.filter((id) => referenceAsset(values[id]));
  const index = filled.indexOf(fieldId);
  if (index === -1) return {};
  const reordered = filled.map((id) => values[id]);
  if (move === undefined) {
    reordered.splice(index, 1);
  } else {
    const other = index + move;
    if (other < 0 || other >= filled.length) return {};
    [reordered[index], reordered[other]] = [reordered[other], reordered[index]];
  }
  return Object.fromEntries(
    group.fieldIds.flatMap((id, position) => {
      const value = reordered[position] ?? null;
      return values[id] === value ? [] : [[id, value]];
    }),
  );
}

export function ReferenceFields({
  group,
  slots,
  filled,
  show,
  visible,
  canAdd,
  maxReached,
  disabled,
  onMove,
  onRemove,
  renderSlot,
}: {
  group: WorkflowReferenceGroup;
  slots: ParameterRow[];
  filled: (id: string) => boolean;
  show?: (id: string) => boolean;
  visible?: (id: string) => boolean;
  canAdd?: boolean;
  maxReached?: number;
  disabled?: boolean;
  onMove?: (id: string, move: -1 | 1) => void;
  onRemove?: (id: string) => void;
  renderSlot: (row: ParameterRow, actions?: ReactNode) => ReactNode;
}) {
  const selected = slots.filter((slot) => filled(slot.id));
  const next = canAdd ? slots.find((slot) => !filled(slot.id)) : undefined;
  return (
    <fieldset className="reference-fields">
      <legend>{group.label}</legend>
      <p className="form-hint">
        {t('referenceInputs.count', selected.length, group.fieldIds.length)}
        {group.minimum > 0 && <> · {t('referenceInputs.minimum', group.minimum)}</>}
      </p>
      {maxReached != null && (
        <p className="form-hint">{t('referenceInputs.totalMaximum', maxReached)}</p>
      )}
      {!canAdd && maxReached == null && selected.length === 0 && (
        <p className="form-hint">{t('referenceInputs.connect')}</p>
      )}
      {slots.map((slot) => {
        const position = selected.indexOf(slot);
        if (visible && !visible(slot.id)) return null;
        if (position === -1 && slot !== next && !show?.(slot.id)) return null;
        const move = selected.length > 1 ? onMove : undefined;
        const actions = position !== -1 && (move || onRemove) && (
          <div className="reference-order">
            {move && (
              <>
                <IconButton
                  label={t('referenceInputs.moveUp', slot.label)}
                  disabled={disabled || position === 0}
                  onClick={() => move(slot.id, -1)}
                >
                  <ArrowUpIcon />
                </IconButton>
                <IconButton
                  label={t('referenceInputs.moveDown', slot.label)}
                  disabled={disabled || position === selected.length - 1}
                  onClick={() => move(slot.id, 1)}
                >
                  <ArrowDownIcon />
                </IconButton>
              </>
            )}
            {onRemove && (
              <IconButton
                label={t('inputField.remove', slot.label)}
                disabled={disabled}
                onClick={() => onRemove(slot.id)}
              >
                <Cross2Icon />
              </IconButton>
            )}
          </div>
        );
        return (
          <div className="reference-slot" key={slot.id}>
            {renderSlot(slot, actions)}
          </div>
        );
      })}
    </fieldset>
  );
}
