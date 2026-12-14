import type { GenerationInputs, InputValue, Media, WorkflowFormData } from '@comfyshop/api-client';

import { countInput } from './run-parameter-state.ts';

export type PromptReferences = NonNullable<GenerationInputs['promptReferences']>;
export type PromptBindings = PromptReferences[string];

export type PromptMaterial = {
  sourceId: string;
  fieldId: string;
  label: string;
  name: string;
  filename?: string;
  media?: Media;
  assetId?: string;
  revealField?: () => void;
};

type ReferenceGroup = NonNullable<WorkflowFormData['promptReferences']>[number];

export type PromptOption = PromptMaterial & { token?: string; group?: ReferenceGroup };

type PromptMention = { name: string; start: number; end: number; option?: PromptOption };
type DisplayMention = PromptMention & { displayStart: number; displayEnd: number };

type PromptDisplay = { value: string; text: string; mentions: DisplayMention[] };

type PromptEdit = Pick<PromptDisplay, 'value' | 'text'>;
export type PromptEditHistory = { index: number; edits: PromptEdit[] };

export function promptOptions(
  form: WorkflowFormData | undefined,
  fieldId: string,
  materials: readonly PromptMaterial[],
  values: Readonly<Record<string, InputValue | undefined>>,
): PromptOption[] {
  const occupied = new Map(materials.map((source) => [source.fieldId, source]));
  const tokens = new Map<string, { token?: string; group: ReferenceGroup }>();
  for (const group of form?.promptReferences ?? []) {
    if (group.promptFieldId !== fieldId) continue;
    const tracks = (group.audioTrackFieldIds ?? [])
      .filter((id) => occupied.has(id))
      .map((id) => occupied.get(id)?.media?.hasAudio);
    const fields = group.precedingFieldIds ?? [];
    const lines = group.precedingLineFieldIds ?? [];
    const known =
      tracks.every((track) => typeof track === 'boolean') &&
      [...fields, ...lines].every((id) => !Object.hasOwn(values, id) || values[id] !== undefined);
    const offset =
      tracks.filter(Boolean).length +
      fields.filter((id) => {
        const value = values[id];
        return (
          occupied.has(id) ||
          (value !== null && typeof value === 'object') ||
          (typeof value === 'string' && value.trim())
        );
      }).length +
      lines.reduce((count, id) => count + countInput(values[id]), 0);
    const filled = group.fieldIds.filter((id) => occupied.has(id));
    for (const [index, id] of filled.entries()) {
      tokens.set(id, {
        token: known
          ? (group.literal ??
            group.prefix + (index + offset + (group.startIndex ?? 1)) + (group.suffix ?? ''))
          : undefined,
        group,
      });
    }
  }
  return materials.map((material) => ({ ...material, ...tokens.get(material.fieldId) }));
}

export function referenceMarker(name: string) {
  return '@[' + name + ']';
}

export function promptMentionLabel(name: string, option?: PromptOption) {
  return '@' + (option?.label.replace(/\s+/gu, ' ').trim() || name);
}

export function promptMentionText(name: string, option?: PromptOption) {
  // 用同一串文字排布原生输入和高亮层，避免把 @、字段名和编号拆到不同行。
  const label = promptMentionLabel(name, option)
    .replace(/^@/u, '@\u2060')
    .replace(/ /gu, '\u00a0')
    .replace(
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}](?=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu,
      '$&\u2060',
    );
  return '\u202f' + label + '\u202f';
}

function plainMentionText(text: string) {
  return text.replace(/[\u2060\u202f]/gu, '').replace(/\u00a0/gu, ' ');
}

export function promptReferenceName(
  name: string,
  label: string,
  bindings: PromptBindings,
  sourceId: string,
) {
  const existing = Object.entries(bindings).find(([, source]) => source === sourceId);
  if (existing) return existing[0];
  const parts = [name, label].map((part) => part.replace(/[[\]\s]+/g, ' ').trim());
  const cleaned = Array.from(parts.find(Boolean) ?? sourceId)
    .slice(0, 64)
    .join('');
  let alias = cleaned;
  for (let index = 2; Object.hasOwn(bindings, alias); index++) alias = cleaned + ' ' + index;
  return alias;
}

function promptReferenceTarget(options: readonly PromptOption[], id: string) {
  const exact = options.find((option) => option.sourceId === id);
  if (exact) return exact;
  // 表单中的素材可调序。原槽位空出后，用同一参考组中的素材 ID 找回它。
  const [assetId, previousField] = id.split('/');
  if (!previousField) return undefined;
  const matches = options.filter(
    (option) => option.assetId === assetId && option.group?.fieldIds.includes(previousField),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function resolvePromptText(
  text: string,
  references: PromptBindings | undefined,
  options: readonly PromptOption[],
) {
  const found = new Map<string, PromptOption | undefined>();
  const mentions: PromptMention[] = [];
  const resolved = text.replace(
    /@\[([^\][\r\n]{1,80})\]/gu,
    (marker, name: string, start: number) => {
      if (!references || !Object.hasOwn(references, name)) return marker;
      const option = promptReferenceTarget(options, references[name]);
      const target = option?.token ? option : undefined;
      found.set(name, target);
      mentions.push({ name, start, end: start + marker.length, option });
      return target?.token ?? marker;
    },
  );
  return { text: resolved, found, mentions };
}

export function displayPrompt(value: string, mentions: readonly PromptMention[]): PromptDisplay {
  let text = '';
  let end = 0;
  const displayMentions = mentions.map((mention) => {
    text += value.slice(end, mention.start);
    const displayStart = text.length;
    text += promptMentionText(mention.name, mention.option);
    end = mention.end;
    return { ...mention, displayStart, displayEnd: text.length };
  });
  return { value, text: text + value.slice(end), mentions: displayMentions };
}

function promptBoundary(display: PromptDisplay, offset: number, start: boolean) {
  let shift = 0;
  for (const mention of display.mentions) {
    if (offset <= mention.displayStart) break;
    if (offset < mention.displayEnd) {
      // 编辑引用内部时保留用户看见的那部分文字，结束这处素材引用。
      return start
        ? {
            index: mention.start,
            text: plainMentionText(display.text.slice(mention.displayStart, offset)),
          }
        : {
            index: mention.end,
            text: plainMentionText(display.text.slice(offset, mention.displayEnd)),
          };
    }
    shift = mention.end - mention.displayEnd;
  }
  return { index: offset + shift, text: '' };
}

export function replacePromptSelection(
  display: PromptDisplay,
  start: number,
  end: number,
  text: string,
) {
  const left = promptBoundary(display, start, true);
  const right = promptBoundary(display, end, false);
  return (
    display.value.slice(0, left.index) +
    left.text +
    text +
    right.text +
    display.value.slice(right.index)
  );
}

export function editPromptDisplay(display: PromptDisplay, text: string, caret: number) {
  const previous = display.text;
  if (text === previous) return display.value;
  if (display.mentions.length && plainMentionText(text) === plainMentionText(previous))
    return display.value;
  let end = caret + previous.length - text.length;
  let nextEnd = caret;
  // 以浏览器给出的光标区分相同的相邻引用，例如删除两个同名引用中的第一个。
  if (end < 0 || previous.slice(end) !== text.slice(nextEnd)) {
    end = previous.length;
    nextEnd = text.length;
    while (end > 0 && nextEnd > 0 && previous[end - 1] === text[nextEnd - 1]) {
      end--;
      nextEnd--;
    }
  }
  let start = 0;
  while (start < end && start < nextEnd && previous[start] === text[start]) start++;
  return replacePromptSelection(display, start, end, text.slice(start, nextEnd));
}

export function recordPromptEdit(
  display: PromptDisplay,
  text: string,
  caret: number,
  inputType: string,
  history: PromptEditHistory,
) {
  const current = history.edits[history.index];
  if (
    current &&
    (current.value !== display.value ||
      plainMentionText(current.text) !== plainMentionText(display.text))
  ) {
    history.edits = [];
    history.index = 0;
  }
  if (!history.edits.length && !display.mentions.length)
    return editPromptDisplay(display, text, caret);
  if (!history.edits.length) history.edits.push({ value: display.value, text: display.text });
  // 浏览器撤销的是可见文字，用对应的原文恢复素材引用。
  const step = inputType === 'historyUndo' ? -1 : inputType === 'historyRedo' ? 1 : 0;
  if (step) {
    for (
      let index = history.index + step;
      index >= 0 && index < history.edits.length;
      index += step
    ) {
      if (history.edits[index].text === text) {
        history.index = index;
        return history.edits[index].value;
      }
    }
  }
  const value = editPromptDisplay(display, text, caret);
  if (value === display.value) return value;
  history.edits = history.edits.slice(Math.max(0, history.index - 30), history.index + 1);
  history.edits.push({ value, text });
  history.index = history.edits.length - 1;
  return value;
}

export function restorePromptCaret(from: string, to: string, position: number) {
  if (plainMentionText(from) !== plainMentionText(to)) return undefined;
  const length = plainMentionText(from.slice(0, position)).length;
  let offset = 0;
  let visible = 0;
  while (offset < to.length && visible < length) {
    visible += Number(to[offset] !== '\u2060' && to[offset] !== '\u202f');
    offset++;
  }
  return offset;
}

export function promptLength(text: string) {
  let length = 0;
  for (const character of text) {
    if (character) length++;
  }
  return length;
}

export function joinPrompt(upstream: string | undefined, manual: string) {
  if (!upstream?.trim()) return manual;
  return manual.trim() ? upstream.trim() + '\n' + manual.trim() : upstream;
}
