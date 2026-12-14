import type { Media } from '@comfyshop/api-client';
import { audioBuffer } from '../../media-editor/audio-edit';
import { readVideoSamples } from '../../../components/video-samples';
import type { ToolInput } from './workflows';

type Inspect = Extract<ToolInput, { tool: 'inspect_sources' }>;
type Transcript = { text: string; chunks?: { text: string; timestamp: (number | null)[] }[] };

async function analyze<T>(worker: Worker, input: unknown, signal: AbortSignal) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
  try {
    return await new Promise<T | null>((resolve) => {
      stop.throwIfAborted();
      stop.addEventListener('abort', () => resolve(null), { once: true });
      worker.onmessage = ({ data }: MessageEvent<T | null>) => resolve(data);
      worker.onerror = () => resolve(null);
      worker.postMessage(input);
    });
  } finally {
    worker.terminate();
    signal.throwIfAborted();
  }
}

async function speech(
  buffer: AudioBuffer,
  start: number,
  end: number,
  language: string | null,
  signal: AbortSignal,
) {
  const until = Math.min(start + 30000, end);
  const offline = new OfflineAudioContext(1, Math.ceil((until - start) * 16), 16000);
  const src = offline.createBufferSource();
  src.buffer = buffer;
  src.connect(offline.destination);
  src.start(0, start / 1000, (until - start) / 1000);
  const samples = (await offline.startRendering()).getChannelData(0);
  signal.throwIfAborted();
  const result = await analyze<Transcript>(
    new Worker(new URL('./transcribe.worker.ts', import.meta.url), { type: 'module' }),
    { samples, language: language ?? undefined },
    signal,
  );
  if (!result?.text.trim()) return { unavailable: true };
  return {
    startMs: start,
    endMs: Math.round(until),
    text: result.text,
    segments: result.chunks?.map(({ text, timestamp }) => ({
      text,
      ms: timestamp.map((t) => (t == null ? null : start + Math.round(t * 1000))),
    })),
  };
}

export function compareMotion(gaps: (number | null)[], db: number[]) {
  // 按相同时间窗计算相关。错峰可能来自配乐、噪声或构图变化，不能推断逐字同步。
  const valid = gaps.flatMap((gap, i) => (gap == null ? [] : [{ gap, i }]));
  if (valid.length < Math.max(10, gaps.length * 0.75))
    return { uncertain: 'insufficient_single_face' };
  const scores = [];
  for (let shift = -3; shift <= 3; shift++) {
    const pairs = valid.filter(({ i }) => db[i + shift] != null);
    const x = pairs.map(({ gap }) => gap),
      y = pairs.map(({ i }) => Math.max(-60, db[i + shift]));
    const mean = (values: number[]) => values.reduce((s, v) => s + v, 0) / values.length;
    const mx = mean(x),
      my = mean(y);
    const sx = Math.sqrt(mean(x.map((v) => (v - mx) ** 2))),
      sy = Math.sqrt(mean(y.map((v) => (v - my) ** 2)));
    if (sx < 0.01 || sy < 2) continue;
    const r = mean(x.map((v, i) => (v - mx) * (y[i] - my))) / (sx * sy);
    scores.push({ audioLagMs: shift * 100, correlation: Math.round(r * 100) / 100 });
  }
  return scores.length ? { scores } : { uncertain: 'insufficient_variation' };
}

async function lips(
  url: string,
  start: number,
  end: number,
  buffer: AudioBuffer,
  signal: AbortSignal,
) {
  const count = Math.min(120, Math.floor((end - start) / 100));
  if (!count) return { unavailable: true };
  const until = start + count * 100;
  const { frames, times } = await readVideoSamples(url, signal, {
    start,
    end: until,
    ratios: Array.from({ length: count }, (_, i) => (i + 0.5) / count),
    maxSide: 480,
  });
  if (frames.length !== count) return { unavailable: true };
  const gaps = await analyze<(number | null)[]>(
    new Worker(new URL('./mouth.worker.ts', import.meta.url), { type: 'module' }),
    frames,
    signal,
  );
  if (!gaps) return { unavailable: true };
  const db = times.map((at) => levelAt(buffer, at - 50, at + 50));
  return { times, gaps, db, ...compareMotion(gaps, db) };
}

function levelAt(buffer: AudioBuffer, startMs: number, endMs: number) {
  const from = Math.max(0, Math.floor((startMs * buffer.sampleRate) / 1000));
  const until = Math.min(buffer.length, Math.ceil((endMs * buffer.sampleRate) / 1000));
  let sum = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const samples = buffer.getChannelData(c);
    for (let i = from; i < until; i++) sum += samples[i] * samples[i];
  }
  return Math.round(
    10 * Math.log10(Math.max(1e-12, sum / Math.max(1, (until - from) * buffer.numberOfChannels))),
  );
}

// 以实际解码波形测量相对声能和起音。音轨存在与对白、节拍或口型是否准确是不同问题。
export async function soundEvidence(media: Media, signal: AbortSignal, input: Inspect) {
  const range = input.interval;
  if (media.hasAudio === false) return { unavailable: true };
  try {
    const buffer = await audioBuffer(media, signal);
    const start = range?.startMs ?? 0,
      end = Math.min(range?.endMs ?? Infinity, buffer.duration * 1000);
    if (start >= end) return { unavailable: true };
    const windowMs = Math.max(50, Math.ceil((end - start) / 240));
    const rmsDb: number[] = [],
      attacksMs: number[] = [];
    let last = -120;
    for (let at = start; at < end; at += windowMs) {
      const level = levelAt(buffer, at, Math.min(at + windowMs, end));
      rmsDb.push(level);
      if (level > -42 && level - last >= 8) attacksMs.push(at);
      last = level;
    }
    const unavailable = () => {
      signal.throwIfAborted();
      return { unavailable: true };
    };
    const transcript = input.transcribe
      ? Math.max(...rmsDb) > -58
        ? await speech(buffer, start, end, input.language, signal).catch(unavailable)
        : { unavailable: true }
      : undefined;
    const lipMotion =
      input.lipMotion && media.video
        ? await lips(media.video, start, end, buffer, signal).catch(unavailable)
        : undefined;
    return {
      startMs: start,
      endMs: Math.round(end),
      windowMs,
      rmsDb,
      attacksMs,
      transcribed: !!transcript && 'text' in transcript,
      transcript,
      lipMotion,
    };
  } catch {
    signal.throwIfAborted();
    return { unavailable: true };
  }
}
