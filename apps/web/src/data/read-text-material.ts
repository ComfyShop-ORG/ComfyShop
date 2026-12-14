import { t } from '../app/i18n';

export const maxTextLength = 65_536;

// 多读一个字节来识别截断。服务器忽略 Range 时，也只保留预览所需的字节。
export async function readTextExcerpt(src: string, bytes: number, signal?: AbortSignal) {
  const response = await fetch(src, { signal, headers: { Range: 'bytes=0-' + bytes } });
  const reader = response.body?.getReader();
  if (!reader) throw new Error(t('mediaPreview.textUnavailable'));
  try {
    if (!response.ok) throw new Error(t('mediaPreview.textUnavailable'));
    let total = Infinity;
    if (response.status === 206) {
      const match = response.headers.get('Content-Range')?.match(/^bytes 0-(\d+)\/(\d+)$/i);
      if (!match) throw new Error(t('mediaPreview.textUnavailable'));
      total = Number(match[2]);
      if (Number(match[1]) + 1 < Math.min(total, bytes))
        throw new Error(t('mediaPreview.textUnavailable'));
    }
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        if (Number.isFinite(total) && size < Math.min(total, bytes))
          throw new Error(t('mediaPreview.textUnavailable'));
        return { text: text + decoder.decode(), clipped: false };
      }
      const take = Math.min(value.length, bytes - size);
      text += decoder.decode(value.subarray(0, take), { stream: true });
      size += take;
      if (take < value.length || (size === bytes && Number.isFinite(total) && total > bytes))
        return { text, clipped: true };
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readTextMaterial(src: string | File, signal?: AbortSignal) {
  // UTF-8 中每个 UTF-16 码元最多占三个字节，开头还可能有 BOM。
  const maxBytes = maxTextLength * 3 + 3;
  if (typeof src !== 'string' && src.size > maxBytes) throw new RangeError(t('tv.textTooLong'));
  const { text, clipped } =
    typeof src === 'string'
      ? await readTextExcerpt(src, maxBytes, signal)
      : { text: await src.text(), clipped: false };
  if (clipped || text.length > maxTextLength) throw new RangeError(t('tv.textTooLong'));
  return text;
}
