import { Zip, ZipPassThrough } from 'fflate';
import { t } from '../../app/i18n';
import { downloadFile } from '../../data/download';
import { mediaUrl } from '../../data/media-url';
import type { NodeMaterial } from './tv-graph';

export async function downloadMaterials(
  entries: { filename: string; material: NodeMaterial }[],
  signal: AbortSignal,
  progress: (done: number) => void,
) {
  const parts: Blob[] = [];
  let size = 0;
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    // 普通 ZIP 的文件偏移量只有 32 位，超限时不生成损坏的压缩包。
    size += chunk.length;
    if (size >= 2 ** 32) throw new Error(t('tv.zipLimit'));
    parts.push(new Blob([chunk]));
  });
  try {
    for (const [index, { material, filename }] of entries.entries()) {
      signal.throwIfAborted();
      const name =
        String(index + 1).padStart(String(entries.length).length, '0') +
        '-' +
        filename.replace(/[\\/:*?"<>|]/g, '_');
      const file = new ZipPassThrough(name);
      zip.add(file);
      if ('text' in material) file.push(new TextEncoder().encode(material.text), true);
      else {
        const { media } = material.item;
        const response = await fetch(mediaUrl(media.video || media.src, 'download', 'true'), {
          signal,
        });
        if (!response.ok || !response.body)
          throw new Error(filename + ' · ' + t('workflowDialog.downloadFailed'));
        const reader = response.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            file.push(value);
          }
          file.push(new Uint8Array(), true);
        } finally {
          await reader.cancel();
        }
      }
      progress(index + 1);
    }
    zip.end();
    signal.throwIfAborted();
    downloadFile(new Blob(parts, { type: 'application/zip' }), 'TV.zip');
  } finally {
    zip.terminate();
  }
}
