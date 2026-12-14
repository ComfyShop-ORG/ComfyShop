import { useState } from 'react';

/** Radix 退场时继续呈现原内容，卸载后清理。 */
export function useClosingContent<T>(value: T | null | undefined) {
  const [retained, setRetained] = useState<T | undefined>(() => value ?? undefined);
  if (value != null && value !== retained) setRetained(() => value);

  const content = value ?? retained;
  function clear() {
    if (value == null) {
      setRetained((previous) => (previous === content ? undefined : previous));
    }
  }

  return [content, clear] as const;
}
