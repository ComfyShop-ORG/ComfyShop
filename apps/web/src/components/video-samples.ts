import { waitForMedia } from './wait-for-media';

/** 用独立的视频元素串行取样，避免跳动正在播放的画面。区间单位为毫秒。 */
export async function readVideoSamples(
  src: string,
  cancellation: AbortSignal,
  range?: {
    start: number;
    end: number;
    ratios?: readonly number[];
    maxSide?: number;
    format?: 'image/jpeg' | 'image/webp';
    /** 需要不同尺寸时，可在下一次定位前同步读取当前原画面。 */
    onSample?: (frame: string, index: number, video: HTMLVideoElement) => void;
  },
) {
  const budget = Math.max(8_000, (range?.ratios?.length ?? 4) * 2_000);
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(budget)]);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'metadata';
  try {
    const metadata = waitForMedia(video, 'loadedmetadata', signal);
    video.src = src;
    await metadata;
    const duration = Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0;
    const frames: string[] = [];
    const times: number[] = [];
    if (range && duration > range.start && video.videoWidth && video.videoHeight) {
      const canvas = document.createElement('canvas');
      const side = Math.max(video.videoWidth, video.videoHeight);
      const scale = range.maxSide ? Math.min(1, range.maxSide / side) : 160 / side;
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext('2d')!;
      const end = Math.min(duration, range.end);
      for (const ratio of range.ratios ?? [0.08, 0.35, 0.62, 0.89]) {
        signal.throwIfAborted();
        const seeked = waitForMedia(video, 'seeked', signal);
        video.currentTime = Math.min(
          video.duration,
          (range.start + (end - range.start) * ratio) / 1000,
        );
        await seeked;
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        const frame = canvas.toDataURL(
          range.format ?? 'image/webp',
          range.format === 'image/jpeg' ? 0.86 : 0.72,
        );
        times.push(Math.round(video.currentTime * 1000));
        frames.push(frame);
        range.onSample?.(frame, frames.length - 1, video);
      }
    }
    return { duration, frames, times };
  } finally {
    video.removeAttribute('src');
    video.load();
  }
}
