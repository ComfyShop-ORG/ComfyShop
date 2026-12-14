import type { Media } from '@comfyshop/api-client';
import type { ClipBounds } from './clip-range';
export type AudioOperation = 'keep' | 'remove' | 'mute';

// 编辑器需要整段 PCM 供波形、试听与导出共用，在解码前检查内存预算。
export const maxAudioBytes = 128 * 1024 * 1024;

export async function readAudioBytes(response: Response) {
  if (!response.ok || !response.body) throw new Error('audio');
  if (Number(response.headers.get('Content-Length')) > maxAudioBytes) {
    void response.body.cancel().catch(() => {});
    throw new RangeError('audio');
  }
  let size = 0;
  const bounded = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.length;
        if (size > maxAudioBytes) throw new RangeError('audio');
        controller.enqueue(chunk);
      },
    }),
  );
  return new Response(bounded).arrayBuffer();
}

export async function decodeAudio(
  bytes: ArrayBuffer,
  durationMs: number | null,
  signal: AbortSignal,
) {
  const { Input, BufferSource, MP4, QTFF, WEBM, MATROSKA, MP3, ADTS, WAVE, OGG, FLAC } =
    await import('mediabunny');
  const input = new Input({
    source: new BufferSource(bytes),
    formats: [MP4, QTFF, WEBM, MATROSKA, MP3, ADTS, WAVE, OGG, FLAC],
  });
  let rate: number | undefined;
  let channels = 2;
  let seconds = (durationMs ?? 0) / 1000;
  try {
    const track = await input.getPrimaryAudioTrack();
    if (track) {
      rate = await track.getSampleRate();
      channels = await track.getNumberOfChannels();
      seconds = Math.max(
        seconds,
        (await track.getDurationFromMetadata()) ?? (seconds || (await track.computeDuration())),
      );
    }
  } catch {
    /* 原生解码器还可识别部分容器，使用服务端探测的时长。 */
  } finally {
    input.dispose();
  }
  signal.throwIfAborted();
  if (!seconds) throw new Error('audio');
  if (seconds * (rate ?? 48000) * channels * Float32Array.BYTES_PER_ELEMENT > maxAudioBytes)
    throw new RangeError('audio');
  const context = new OfflineAudioContext(1, 1, rate ?? 48000);
  return context.decodeAudioData(bytes);
}

export async function audioBuffer(media: Media, signal: AbortSignal) {
  const response = await fetch(media.video ?? media.src, { signal });
  const buffer = await decodeAudio(await readAudioBytes(response), media.durationMs, signal);
  signal.throwIfAborted();
  return buffer;
}

export function audioPeaks(buffer: AudioBuffer) {
  const peaks = new Array<number>(Math.min(512, buffer.length)).fill(0);
  const step = buffer.length / peaks.length;
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let n = 0; n < peaks.length; n++) {
      const end = Math.floor((n + 1) * step);
      let peak = peaks[n] / 100;
      for (let i = Math.floor(n * step); i < end; i++) peak = Math.max(peak, Math.abs(samples[i]));
      peaks[n] = Math.min(100, peak * 100);
    }
  }
  return peaks;
}

// 试听与导出共用以采样点为单位的区间，避免切点和静音范围不一致。
function audioSpans(
  length: number,
  rate: number,
  [start, end]: ClipBounds,
  operation: AudioOperation,
) {
  const a = Math.min(length - 1, Math.max(0, Math.round(start * rate)));
  const b = Math.min(length, Math.max(a + 1, Math.round(end * rate)));
  const spans = [];
  if (operation !== 'keep' && a > 0) spans.push({ from: 0, to: a, silent: false });
  if (operation !== 'remove') spans.push({ from: a, to: b, silent: operation === 'mute' });
  if (operation !== 'keep' && b < length) spans.push({ from: b, to: length, silent: false });
  return spans;
}

// 切点按添加顺序保留供撤销。分段时用同一个采样位置作为前段终点和后段起点。
export function splitAudio(source: AudioBuffer, cuts: number[]) {
  const { length, sampleRate } = source;
  const boundaries = [0, ...cuts.slice().sort((a, b) => a - b), length];
  return boundaries.slice(1).map((to, i) => {
    const start = boundaries[i] / sampleRate;
    const end = to / sampleRate;
    return { start, end, edit: createAudioEdit(source, [start, end], 'keep', 1, true) };
  });
}

export function createAudioEdit(
  source: AudioBuffer,
  range: ClipBounds,
  operation: AudioOperation,
  speed: number,
  preservePitch: boolean,
) {
  const { sampleRate, numberOfChannels } = source;
  let frames = 0;
  // 按累计采样数取整，避免删除或静音时多个片段各自舍入改变总时长。
  const spans = audioSpans(source.length, sampleRate, range, operation).map((span) => {
    const outFrom = Math.round(frames / speed);
    frames += span.to - span.from;
    return { ...span, outFrom, outTo: Math.round(frames / speed) };
  });
  const length = Math.round(frames / speed);
  const tooLarge = length * numberOfChannels * Float32Array.BYTES_PER_ELEMENT > maxAudioBytes;
  let rendered: AudioBuffer | undefined;
  return {
    duration: length / sampleRate,
    tooLarge,
    sourceTime(seconds: number) {
      const frame = seconds * sampleRate;
      const span = spans.find((s) => frame < s.outTo);
      return span
        ? (span.from + (frame - span.outFrom) * speed) / sampleRate
        : (spans.at(-1)?.to ?? 0) / sampleRate;
    },
    async render(signal: AbortSignal, progress?: (value: number) => void) {
      signal.throwIfAborted();
      if (!length || tooLarge) throw new RangeError('audio');
      if (rendered) return rendered;
      if (speed === 1 && operation === 'keep' && length === source.length) return source;
      const result = new AudioBuffer({ sampleRate, numberOfChannels, length });
      for (const span of spans) {
        if (span.silent) continue;
        if (speed === 1) {
          for (let i = 0; i < numberOfChannels; i++) {
            result
              .getChannelData(i)
              .set(source.getChannelData(i).subarray(span.from, span.to), span.outFrom);
          }
        } else {
          const { changeAudioSpeed } = await import('./audio-speed');
          await changeAudioSpeed(source, result, span, speed, preservePitch, signal, progress);
        }
      }
      signal.throwIfAborted();
      rendered = result;
      return result;
    },
  };
}

export async function audioWav(
  buffer: AudioBuffer,
  signal: AbortSignal,
  progress: (value: number) => void,
) {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) =>
    buffer.getChannelData(i),
  );
  const stride = channels.length * 2;
  const size = buffer.length * stride;
  if (!size || size > 0xffffffff - 36) throw new RangeError('WAV');
  const header = new DataView(new ArrayBuffer(44));
  const tag = (offset: number, word: string) =>
    [...word].forEach((char, i) => header.setUint8(offset + i, char.charCodeAt(0)));
  tag(0, 'RIFF');
  header.setUint32(4, 36 + size, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, channels.length, true);
  header.setUint32(24, buffer.sampleRate, true);
  header.setUint32(28, buffer.sampleRate * stride, true);
  header.setUint16(32, stride, true);
  header.setUint16(34, 16, true);
  tag(36, 'data');
  header.setUint32(40, size, true);
  const chunks: BlobPart[] = [header.buffer];
  let lastYield = performance.now();
  for (let first = 0; first < buffer.length; first += 65536) {
    signal.throwIfAborted();
    const end = Math.min(buffer.length, first + 65536);
    const pcm = new DataView(new ArrayBuffer((end - first) * stride));
    let offset = 0;
    for (let i = first; i < end; i++) {
      for (const channel of channels) {
        const value = Math.max(-1, Math.min(1, channel[i]));
        pcm.setInt16(offset, Math.round(value * (value < 0 ? 32768 : 32767)), true);
        offset += 2;
      }
    }
    chunks.push(pcm.buffer);
    if (performance.now() - lastYield > 25) {
      progress(end / buffer.length);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
  }
  return new Blob(chunks, { type: 'audio/wav' });
}
