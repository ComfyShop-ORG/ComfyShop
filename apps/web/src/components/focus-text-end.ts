/** 开始行内重命名时，将插入点放在现有名称末尾。 */
export function focusTextEnd(input: HTMLInputElement | null) {
  if (!input) return;
  input.focus({ preventScroll: true });
  input.setSelectionRange(input.value.length, input.value.length);
}
