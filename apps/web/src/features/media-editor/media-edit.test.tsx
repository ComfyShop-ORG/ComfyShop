import { afterEach, expect, it, vi } from 'vitest';
import { maxTextLength, readTextExcerpt, readTextMaterial } from '../../data/read-text-material';
import { createAudioEdit, maxAudioBytes, readAudioBytes } from './audio-edit';
import { editedFile } from './media-edit';
import { t } from '../../app/i18n';

afterEach(() => vi.unstubAllGlobals());

it('完整保留上限处的多字节正文，包括跨块字符', async () => {
  const text = '汉'.repeat(maxTextLength);
  const bytes = new TextEncoder().encode('\uFEFF' + text);
  vi.stubGlobal(
    'fetch',
    () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(bytes.subarray(0, 5));
            c.enqueue(bytes.subarray(5));
            c.close();
          },
        }),
      ),
  );
  expect(await readTextMaterial('/original')).toBe(text);
});

it('服务器忽略范围时停止读取，截断的多字节字符不进入预览', async () => {
  const cancel = vi.fn();
  vi.stubGlobal(
    'fetch',
    () =>
      new Response(
        new ReadableStream({
          pull(c) {
            c.enqueue(new TextEncoder().encode('a汉'));
          },
          cancel,
        }),
      ),
  );
  expect(await readTextExcerpt('/original', 3)).toEqual({ text: 'a', clipped: true });
  expect(cancel).toHaveBeenCalledOnce();
});

it('超出编辑上限或不完整的范围响应均不可作为完整正文', async () => {
  vi.stubGlobal('fetch', () => new Response('a'.repeat(maxTextLength + 1)));
  await expect(readTextMaterial('/original')).rejects.toThrow(t('tv.textTooLong'));
  vi.stubGlobal(
    'fetch',
    () => new Response('abc', { status: 206, headers: { 'Content-Range': 'bytes 0-2/10' } }),
  );
  await expect(readTextMaterial('/original')).rejects.toThrow(t('mediaPreview.textUnavailable'));
});

it('长文件名保留完整字符、编辑标记和扩展名', () => {
  const { file } = editedFile(new Blob(), '🎬'.repeat(196) + '.png', 'edited-r1-c2.png');
  expect(Array.from(file.name)).toHaveLength(200);
  expect(file.name).toMatch(/^🎬+-edited-r1-c2\.png$/u);
});

it('音频头声明超限时直接取消响应体', async () => {
  const cancel = vi.fn();
  const body = new ReadableStream({ cancel });
  await expect(
    readAudioBytes(
      new Response(body, { headers: { 'Content-Length': String(maxAudioBytes + 1) } }),
    ),
  ).rejects.toBeInstanceOf(RangeError);
  expect(cancel).toHaveBeenCalledOnce();
});

it('本地超限文本在读取前即被拒绝', async () => {
  const text = vi.fn();
  await expect(readTextMaterial({ size: 256 * 1024, text } as unknown as File)).rejects.toThrow(
    t('tv.textTooLong'),
  );
  expect(text).not.toHaveBeenCalled();
});

it('变速按累计采样数计算输出切点，跳过删除区间并限制减速后的内存', async () => {
  const source = { length: 16000, sampleRate: 16000, numberOfChannels: 2 } as AudioBuffer;
  const edit = createAudioEdit(source, [0.25, 0.5], 'remove', 1.25, true);
  expect(edit.duration).toBe(0.6);
  expect(edit.sourceTime(0.1)).toBeCloseTo(0.125);
  expect(edit.sourceTime(0.2)).toBe(0.5);
  expect(edit.sourceTime(0.6)).toBe(1);
  const long = { ...source, length: maxAudioBytes / 8 };
  const slow = createAudioEdit(long, [0, long.length / long.sampleRate], 'keep', 0.5, false);
  expect(slow.tooLarge).toBe(true);
  await expect(slow.render(new AbortController().signal)).rejects.toBeInstanceOf(RangeError);
});
