import { readVideoSamples } from '../../components/video-samples';
import { jpeg, maxVisuals, sampleRatios } from './assistant/references';

// 每张图只排一行或一列。沿短边拼接，保留整帧和原始宽高比。
function appendFrame(
  strip: HTMLCanvasElement,
  video: HTMLVideoElement,
  index: number,
  size: number,
) {
  const { videoWidth: w, videoHeight: h } = video;
  const across = w < h;
  const columns = across ? size : 1;
  const rows = across ? 1 : size;
  const scale = Math.min(1, 1024 / (columns * w), 1024 / (rows * h));
  const width = Math.max(1, Math.floor(w * scale));
  const height = Math.max(1, Math.floor(h * scale));
  if (!index) {
    strip.width = columns * width;
    strip.height = rows * height;
  }
  strip
    .getContext('2d')!
    .drawImage(video, across ? index * width : 0, across ? 0 : index * height, width, height);
}

/** 同一次定位生成胶片和模型用图。超过单次图片上限时，将所有帧均分到各图。 */
export async function samplePromptFrames(src: string, count: number, signal: AbortSignal) {
  const strip = count > maxVisuals ? document.createElement('canvas') : undefined;
  const images: string[] = [];
  const endOf = (n: number) => Math.floor((n * count) / Math.min(count, maxVisuals));
  const { frames, times } = await readVideoSamples(src, signal, {
    start: 0,
    end: Infinity,
    ratios: sampleRatios(count),
    maxSide: strip ? 240 : 1024,
    format: 'image/jpeg',
    onSample(url, index, video) {
      if (!strip) {
        images.push(jpeg(url));
        return;
      }
      const start = endOf(images.length);
      const end = endOf(images.length + 1);
      appendFrame(strip, video, index - start, end - start);
      if (index + 1 === end) images.push(jpeg(strip.toDataURL('image/jpeg', 0.86)));
    },
  });
  if (new Set(times).size !== count || images.length !== Math.min(count, maxVisuals)) {
    throw new Error();
  }
  return {
    frames: frames.map((src, i) => ({ src, atMs: times[i] })),
    groups: images.map((jpeg, i) => ({ jpeg, times: times.slice(endOf(i), endOf(i + 1)) })),
  };
}

export type PromptSamples = Awaited<ReturnType<typeof samplePromptFrames>>;
