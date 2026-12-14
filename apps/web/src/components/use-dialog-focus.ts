/** 在弹框打开时聚焦标题或弹框本身，并在关闭后恢复焦点。 */
import { useRef } from 'react';

export function focusOverlayOnOpen(event: Event, target?: HTMLElement | null) {
  const element =
    target ?? (event.currentTarget instanceof HTMLElement ? event.currentTarget : null);
  if (element) {
    event.preventDefault();
    element.focus({ preventScroll: true });
  }
}

export function restoreFocusOnClose(restoreFocus?: () => void) {
  if (!restoreFocus) return undefined;
  return (event: Event) => {
    event.preventDefault();
    restoreFocus();
  };
}

/**
 * @param restoreFocus 关闭后的焦点恢复函数。省略时使用 Radix 的默认行为。
 * @returns 挂在可聚焦弹框标题上的 `titleRef` 和传给弹框内容的 `focusProps`。
 */
export function useDialogFocus(restoreFocus?: () => void) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  return {
    titleRef,
    focusProps: {
      onOpenAutoFocus(event: Event) {
        focusOverlayOnOpen(event, titleRef.current);
      },
      onCloseAutoFocus: restoreFocusOnClose(restoreFocus),
    },
  };
}
