export type PromptPlacement = 'insert' | 'append' | 'replace';

const placeholder = /\{\{([^{}\r\n]{1,80})\}\}/gu;

export function promptVariables(content: string) {
  return [
    ...new Set(
      Array.from(content.matchAll(placeholder), (match) => match[1].trim()).filter(Boolean),
    ),
  ];
}

export function fillPrompt(content: string, values: ReadonlyMap<string, string>) {
  return content.replace(
    placeholder,
    (original, name: string) => values.get(name.trim())?.trim() || original,
  );
}

/** 返回待替换的可见范围，由提示词编辑器按原有素材标记换算原文位置。 */
export function promptInsertion(
  field: HTMLTextAreaElement | HTMLInputElement,
  content: string,
  placement: PromptPlacement,
) {
  const end = field.value.length;
  const singleLine = field.tagName === 'INPUT';
  const text = singleLine ? content.replace(/\r?\n/gu, ' ') : content;
  if (placement === 'replace') return { start: 0, end, text };
  if (placement === 'append') {
    const separator = !end || /\s$/u.test(field.value) ? '' : singleLine ? ' ' : '\n';
    return { start: end, end, text: separator + text };
  }
  return { start: field.selectionStart ?? end, end: field.selectionEnd ?? end, text };
}
