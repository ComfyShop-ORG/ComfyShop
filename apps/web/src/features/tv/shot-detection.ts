import { t } from '../../app/i18n';
import { readVideoSamples } from '../../components/video-samples';
import { openVideoInput } from '../media-editor/video-export';

export type Shot = {
  id: string;
  start: number;
  end: number;
  image: string;
  selected: boolean;
  text: string;
  samples?: number[];
};

export type Scan = { shots: Shot[]; times: number[]; sampled: boolean };

// 使用实际显示时间，避免把可变帧率素材按固定帧率推算。相邻区间共用切点。
export function frameIndex(times: readonly number[], position: number) {
  let lo = 0;
  let hi = times.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= position + 0.000001) lo = mid;
    else hi = mid;
  }
  return lo;
}

// 切点属于后一镜。抽样时手动添加的起点可能位于两个已知样本之间。
export function shotFrames(shot: Shot, times: readonly number[]) {
  const first = frameIndex(times, shot.start);
  const last = frameIndex(times, shot.end - 0.00001);
  const count = last - first + 1;
  const at = (offset: number) => (offset ? times[first + offset] : shot.start);
  const previews = [...new Set([0, Math.floor((count - 1) / 2), count - 1])].map(at);
  return { first, count, at, previews };
}

// 每一镜保留起点。较长的镜头再按时长补帧，单帧闪切也有独立位置。
export function overviewFrames(scan: Scan, slots: number) {
  const duration = scan.shots.at(-1)?.end ?? 0;
  return scan.shots.flatMap((shot) => {
    const { count, at } = shotFrames(shot, scan.times);
    const cells = Math.min(
      count,
      Math.max(1, Math.round(((shot.end - shot.start) / duration) * slots)),
    );
    return Array.from({ length: cells }, (_, i) => at(Math.floor((i * count) / cells)));
  });
}

export function insideFrame(time: number, times: readonly number[], end: number) {
  const next = times[frameIndex(times, time) + 1] ?? end;
  return (time + Math.min(next, end)) / 2;
}

// 将相邻帧的空间差异和颜色分布一起比较。以近期运动幅度作基线，减轻摇镜误切。
export function cutDetector() {
  let previous: { pixels: Uint8ClampedArray; bins: Uint32Array } | undefined;
  let movement = 0;
  return (pixels: Uint8ClampedArray) => {
    const bins = new Uint32Array(64);
    let distance = 0;
    for (let p = 0; p < pixels.length; p += 4) {
      bins[((pixels[p] >> 6) << 4) | ((pixels[p + 1] >> 6) << 2) | (pixels[p + 2] >> 6)]++;
      if (previous) {
        for (let c = p; c < p + 3; c++) distance += Math.abs(pixels[c] - previous.pixels[c]);
      }
    }
    const before = previous;
    previous = { pixels, bins };
    if (!before) return false;
    let changed = 0;
    for (let i = 0; i < bins.length; i++) changed += Math.abs(bins[i] - before.bins[i]);
    const count = pixels.length / 4;
    const difference = distance / (3 * count);
    const cut =
      difference > Math.max(26, movement * 2.25) &&
      (changed / (2 * count) > 0.25 || difference > 66);
    movement = cut ? 0 : 0.8 * movement + 0.2 * difference;
    return cut;
  };
}

export function shotThumbnail(frame: CanvasImageSource, width: number, height: number) {
  const canvas = document.createElement('canvas');
  const scale = 192 / Math.max(width, height);
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d')!.drawImage(frame, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.8);
}

export function newShot(start: number, end: number, image: string): Shot {
  return { id: String(start), start, end, image, selected: true, text: '' };
}

function scanner(duration: number, signal: AbortSignal, progress: (percent: number) => void) {
  const surface = document.createElement('canvas');
  surface.width = 48;
  surface.height = 27;
  const context = surface.getContext('2d', { willReadFrequently: true })!;
  const isCut = cutDetector();
  const times: number[] = [];
  const shots: Shot[] = [];
  let percent = -1;
  function add(frame: CanvasImageSource, time: number, width: number, height: number) {
    signal.throwIfAborted();
    const start = times.length ? time : 0;
    if (start >= duration || start <= (times.at(-1) ?? -1)) return;
    times.push(start);
    context.drawImage(frame, 0, 0, surface.width, surface.height);
    if (isCut(context.getImageData(0, 0, surface.width, surface.height).data) || !shots.length) {
      if (shots.length) shots[shots.length - 1].end = start;
      // 只预热开头几屏的首帧。后续缩略图随可见范围读取。
      shots.push(
        newShot(start, duration, shots.length < 24 ? shotThumbnail(frame, width, height) : ''),
      );
    }
    const next = Math.floor((100 * start) / duration);
    if (next !== percent) {
      percent = next;
      progress(next);
    }
  }
  return { add, times, shots };
}

export async function detectShots(
  src: string,
  duration: number,
  signal: AbortSignal,
  progress: (percent: number) => void,
): Promise<Scan> {
  try {
    const { CanvasSink } = await import('mediabunny');
    const input = await openVideoInput(src, signal);
    const dispose = () => input.dispose();
    signal.addEventListener('abort', dispose, { once: true });
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw new Error();
      const wide = (await track.getDisplayWidth()) >= (await track.getDisplayHeight());
      const sink = new CanvasSink(track, {
        poolSize: 2,
        ...(wide ? { width: 192 } : { height: 192 }),
      });
      const scan = scanner(duration, signal, progress);
      for await (const { canvas, timestamp } of sink.canvases()) {
        scan.add(canvas, timestamp, canvas.width, canvas.height);
      }
      if (scan.times.length) return { shots: scan.shots, times: scan.times, sampled: false };
    } finally {
      signal.removeEventListener('abort', dispose);
      input.dispose();
    }
  } catch {
    signal.throwIfAborted();
  }
  // 部分浏览器能播放原片但没有对应的 WebCodecs 解码器。显式标记抽样范围。
  const scan = scanner(duration, signal, progress);
  const count = Math.min(240, Math.max(2, Math.ceil(duration * 6)));
  await readVideoSamples(src, signal, {
    start: 0,
    end: duration * 1000,
    maxSide: 192,
    ratios: Array.from({ length: count }, (_, i) => i / count),
    onSample: (_, __, video) =>
      scan.add(video, video.currentTime, video.videoWidth, video.videoHeight),
  });
  if (!scan.shots.length) throw new Error(t('mediaEdit.frameFailed'));
  return { shots: scan.shots, times: scan.times, sampled: true };
}

// 模型每镜只看首、中、尾三个样本。定位在帧内，避免浏览器舍入到切点另一侧。
export function shotSamples(shot: Shot, scan: Pick<Scan, 'sampled' | 'times'>) {
  const { start, end } = shot;
  const { times } = scan;
  const ratios = scan.sampled
    ? [0.1, 0.5, 0.9]
    : shotFrames(shot, times).previews.map(
        (time) => (insideFrame(time, times, end) - start) / (end - start),
      );
  return ratios.filter((ratio, i) => {
    const ms = (value: number) => Math.round((start + (end - start) * value) * 1000);
    return i === 0 || ms(ratio) !== ms(ratios[i - 1]);
  });
}
