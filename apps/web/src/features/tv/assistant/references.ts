import type { AssistantInput, Media, Tv } from '@comfyshop/api-client';
import { t } from '../../../app/i18n';
import { readVideoSamples } from '../../../components/video-samples';
import { readTextMaterial } from '../../../data/read-text-material';
import { fittedCardThumbnail } from '../../../data/card-thumbnail';
import type { useTvEditor } from '../tv-context';
import { materialFor, materialLabel } from '../tv-graph';
import type { References } from './canvas';

type Visuals = NonNullable<AssistantInput['visuals']>;
export const maxVisuals = 12;
export class MediaInputError extends Error {}

export function jpeg(url: string) {
  const header = 'data:image/jpeg;base64,';
  if (!url.startsWith(header) || url.length > 2000000) throw new Error();
  return url.slice(header.length);
}

export async function captureImage(media: Media, signal: AbortSignal) {
  const src = fittedCardThumbnail(media, 1024, 1024, 1)?.src ?? media.src;
  const response = await fetch(src, { signal });
  if (!response.ok) throw new MediaInputError(t('imageEdit.unreadable'));
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1024 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return jpeg(canvas.toDataURL('image/jpeg', 0.88));
  } finally {
    bitmap.close();
  }
}

// 版本属于生成目标。分组、移动和解组都不应改变原任务的版本号与成品序号。
type Versions = Pick<Tv, 'resultVersions'>;

export function taskVersion(data: Versions, id: string, task: string) {
  const index = data.resultVersions[id]?.findIndex((v) => v.taskId === task);
  return index != null && index >= 0 ? index + 1 : undefined;
}

export function outputPosition(data: Versions, id: string, selected?: string) {
  if (!selected) return {};
  const versions = data.resultVersions[id] ?? [];
  for (const [index, { artifactIds }] of versions.entries()) {
    const number = artifactIds.indexOf(selected);
    if (number >= 0)
      return { version: index + 1, output: artifactIds.length > 1 ? number + 1 : undefined };
  }
  return {};
}

export type PreviewSource = {
  ref: number;
  name: string;
  media?: Media;
  version?: number;
  output?: number;
  atMs?: number[];
  interval?: { startMs: number; endMs: number; samples: number } | null;
  asset?: string;
};

// 成片复核要看到开场和收尾。按片段分配中间帧，避免短镜头落在等时采样的间隙。
export function sampleRatios(count: number, cuts?: number[]) {
  return Array.from({ length: count }, (_, i) => {
    const ratio = (i + 0.5) / count;
    if (!cuts?.length) return ratio;
    const duration = cuts.at(-1)!;
    if (!i) return Math.min(50, cuts[0] / (2 * count)) / duration;
    if (i === count - 1)
      return 1 - Math.min(50, (duration - (cuts.at(-2) ?? 0)) / (2 * count)) / duration;
    const position = ratio * cuts.length;
    const index = Math.floor(position);
    const start = cuts[index - 1] ?? 0;
    return (start + (position % 1) * (cuts[index] - start)) / duration;
  });
}

export async function capture(
  refs: References,
  editor: ReturnType<typeof useTvEditor>,
  signal: AbortSignal,
) {
  const items = refs.selected.map((id) => {
    const node = editor.graph.nodes.find((n) => n.id === id);
    if (!node) throw new MediaInputError(t('tv.assistantChanged'));
    const source = materialFor(node, editor.data);
    const item = source && 'item' in source ? source.item : undefined;
    return {
      ref: refs.ref(id),
      name: materialLabel(node, source),
      media: item?.media,
      asset: item?.id,
      ...outputPosition(editor.data, id, item?.id),
    };
  });
  return (await captureSources(items, refs, signal, [])).visuals;
}

// 当前引用与工具按需读取的成品共用帧预算。原文件、预览和地址不写入会话。
export async function captureSources(
  sources: PreviewSource[],
  refs: References,
  signal: AbortSignal,
  prior: Visuals,
) {
  const requested = sources.map((item) => ({
    ...item,
    cuts: item.asset ? refs.filmCuts.get(item.asset) : undefined,
    count:
      item.media?.kind === 'video'
        ? item.atMs?.length || item.interval?.samples || 2
        : item.media?.kind === 'image'
          ? 1
          : 0,
  }));
  // 精查时间点替换同一来源的均匀缩略图，保留其他来源用于对照。
  const same = (s: PreviewSource, f: Visuals[number]) =>
    s.ref === f.ref && s.version === f.version && (s.output ?? 1) === (f.output ?? 1);
  prior = prior.filter((f) => !requested.some((s) => (s.atMs?.length || s.interval) && same(s, f)));
  let items = requested.filter((s) => !prior.some((f) => same(s, f)));
  const remaining = () => maxVisuals - prior.length - items.reduce((n, m) => n + m.count, 0);
  // 已审过的批次不能挤占本次明确请求的目标。读取成功后才交替两批预览。
  const replacedVisuals = prior.length > 0 && remaining() < 0;
  if (replacedVisuals) {
    prior = [];
    items = requested;
  }
  let free = remaining();
  if (free < 0)
    throw new MediaInputError(
      t(
        'tv.assistantMediaLimit',
        items
          .filter((x) => x.count)
          .map((x) => x.name)
          .join('、'),
      ),
    );
  for (const threshold of [6000, 24000]) {
    for (const item of items) {
      if (
        item.media?.kind === 'video' &&
        !item.interval &&
        !item.atMs?.length &&
        ((item.media.durationMs ?? 6000) >= threshold || (item.cuts?.length ?? 0) > item.count) &&
        free >= 2
      ) {
        free -= 2;
        item.count += 2;
      }
    }
  }
  const frames: Visuals = [...prior];
  for (const { name, media, ref, version, output, count, cuts, atMs, interval } of items) {
    signal.throwIfAborted();
    if (!media) continue;
    try {
      if (media.kind === 'image')
        frames.push({ ref, version, output, jpeg: await captureImage(media, signal) });
      if (media.kind === 'text') {
        refs.text.set(ref, await readTextMaterial(media.src, signal));
      }
      if (media.kind === 'video') {
        if (!media.video) throw new Error();
        const duration = media.durationMs ?? 0;
        if ((interval && interval.endMs > duration) || atMs?.some((t) => t >= duration))
          throw new Error();
        const samples = await readVideoSamples(media.video, signal, {
          start: interval?.startMs ?? 0,
          end: interval?.endMs ?? (atMs?.length ? duration : (cuts?.at(-1) ?? Infinity)),
          ratios: atMs?.length
            ? atMs.map((time) => time / duration)
            : sampleRatios(count, interval ? undefined : cuts),
          maxSide: 1024,
          format: 'image/jpeg',
        });
        if (new Set(samples.times).size !== count) throw new Error();
        samples.frames.forEach((url, i) =>
          frames.push({ ref, version, output, jpeg: jpeg(url), atMs: samples.times[i] }),
        );
      }
    } catch {
      signal.throwIfAborted();
      throw new MediaInputError(t('tv.assistantMediaError', name));
    }
  }
  return { visuals: frames, replacedVisuals: replacedVisuals || undefined };
}
