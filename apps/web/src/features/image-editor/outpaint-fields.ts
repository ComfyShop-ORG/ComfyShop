import type { ImageTool, InputValue, WorkflowFormData } from '@comfyshop/api-client';
import { t } from '../../app/i18n.ts';
import {
  allEdges,
  canExport,
  edges,
  maxImageSide,
  paddedSize,
  type Padding,
  type ImageSize,
} from './image-edits.ts';
import type { ParameterRow } from '../workflows/parameter-layout';

export function outpaintIssue(
  { valid, step, padding, maxPixels }: OutpaintEditor,
  size: ImageSize,
) {
  if (!valid) return t('outpaint.checkPadding', step);
  if (!edges.some((side) => padding[side])) return t('outpaint.noPadding');
  const output = paddedSize(size, padding);
  if (maxPixels && output.width * output.height > maxPixels)
    return t('outpaint.tooLarge', maxPixels);
  if (!canExport(output)) return t('imageEdit.limit');
}

export type ToolDraft = { values: Record<string, InputValue>; schemaHash?: string };

// 首次连接或切换工作机时，向外对齐离线选区。保留当前表单内手动输入的无效值，交给字段提示。
export function alignOutpaintDraft(
  mapping: ImageTool['outpaint'],
  form: WorkflowFormData | undefined,
  draft: ToolDraft,
) {
  if (!mapping || !form || form.schemaHash === draft.schemaHash) return draft.values;
  const values = { ...draft.values };
  for (const side of edges) {
    const id = mapping[side];
    const value = values[id];
    const step = Number(form.fields.find((field) => field.id === id)?.step);
    if (typeof value === 'number' && value > 0 && Number.isSafeInteger(step) && step > 1)
      values[id] = Math.ceil(value / step) * step;
  }
  return values;
}

function paddingLimits(field?: ParameterRow) {
  if (!field || field.kind !== 'integer' || field.integerAsString || field.maximum == null) return;
  const step = Number(field.step ?? 1);
  if (Number(field.minimum ?? 0) !== 0 || !Number.isSafeInteger(step) || step < 1) return;
  const maximum = Math.floor(Number(field.maximum) / step) * step;
  if (Number.isSafeInteger(maximum) && maximum >= 0) return { maximum, step };
}

export function outpaintEditorFor(
  mapping: ImageTool['outpaint'],
  visibleRows: ReadonlyMap<string, ParameterRow>,
  values: Record<string, InputValue>,
  onApply: (patch: Record<string, number>) => void,
) {
  if (!mapping) return;
  const limits = edges.map((side) => paddingLimits(visibleRows.get(mapping[side])));
  const active = limits.every((limit) => limit && limit.step === limits[0]?.step)
    ? limits
    : undefined;
  const step = active?.[0]?.step ?? 1;
  const padding = allEdges(0);
  const maximum = allEdges(maxImageSide);
  let valid = true;
  edges.forEach((side, index) => {
    const id = mapping[side];
    maximum[side] = active?.[index]?.maximum ?? maxImageSide;
    const value = Object.hasOwn(values, id) ? values[id] : mapping.defaults[id];
    if (
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value <= maximum[side] &&
      value % step === 0
    ) {
      padding[side] = value;
    } else valid = false;
  });
  return {
    padding,
    maximum,
    step,
    valid,
    ready: !!active,
    maxPixels: mapping.maxPixels,
    apply(next: Padding) {
      onApply(Object.fromEntries(edges.map((side) => [mapping[side], next[side]])));
    },
  };
}

export type OutpaintEditor = NonNullable<ReturnType<typeof outpaintEditorFor>>;

function clampImageOffset(
  offset: number,
  total: number,
  step: number,
  before: number,
  after: number,
) {
  return Math.min(total, before, Math.max(0, total - after, Math.round(offset / step) * step));
}

/** 在固定画框内重新摆放原图。未指定偏移量时居中。 */
export function placeOutpaintImage(
  padding: Padding,
  maximum: Padding,
  step: number,
  offset?: { x: number; y: number },
) {
  const horizontal = padding.left + padding.right;
  const vertical = padding.top + padding.bottom;
  const left = clampImageOffset(
    offset?.x ?? horizontal / 2,
    horizontal,
    step,
    maximum.left,
    maximum.right,
  );
  const top = clampImageOffset(
    offset?.y ?? vertical / 2,
    vertical,
    step,
    maximum.top,
    maximum.bottom,
  );
  return { left, top, right: horizontal - left, bottom: vertical - top };
}

export function samePadding(left: Padding, right: Padding) {
  return edges.every((side) => left[side] === right[side]);
}
