import type { Media } from '@comfyshop/api-client';
import { audioBuffer, maxAudioBytes } from '../media-editor/audio-edit';
import {
  AudioBufferSink,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  Mp4OutputFormat,
  MP4,
  Output,
  QUALITY_HIGH,
  Input,
  type InputAudioTrack,
} from 'mediabunny';
import { t } from '../../app/i18n';
import { openVideoInput } from '../media-editor/video-export';
import type { SequenceSegment } from './tv-sequence';

const audioFormat = { sampleRate: 48000, numberOfChannels: 2 };

type Span = { atMs: number; durationMs: number };
type Layer = Span & { startMs: number; media: Media };
type Track = Layer & { gain: number };
type Overlay = Layer & { x: number; y: number; width: number; opacity: number };
type ExportOptions = {
  width: number;
  height: number;
  frameRate: number;
  withAudio: boolean;
  speed?: number;
  gain?: number;
  fadeMs?: number;
  dissolveMs?: number;
  tracks?: Track[];
  overlays?: Overlay[];
  captions?: (Span & { text: string; position: 'top' | 'bottom' | 'center' })[];
};

export async function verifyMp4(media: Media, signal: AbortSignal, encoded?: Blob) {
  if (!media.video || !media.durationMs) return false;
  signal.throwIfAborted();
  const input = encoded
    ? new Input({ source: new BlobSource(encoded), formats: [MP4] })
    : await openVideoInput(media.video, signal);
  const close = () => input.dispose();
  signal.addEventListener('abort', close, { once: true });
  try {
    const [video, audio] = await Promise.all([
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack(),
    ]);
    if (
      !video ||
      (await input.getFormat()) !== MP4 ||
      (await video.getDisplayWidth()) !== media.width ||
      (await video.getDisplayHeight()) !== media.height ||
      (media.hasAudio != null && !!audio !== media.hasAudio)
    )
      return false;
    // 容器可能比视频多一小段音频，不能由文件时长推断视频多出一帧。
    const [end, picture, sound, samples] = await Promise.all([
      input.computeDuration(),
      video.computeDuration(),
      audio?.computeDuration(),
      video.computePacketStats(undefined, { metadataOnly: true }),
    ]);
    signal.throwIfAborted();
    if (Math.abs(end * 1000 - media.durationMs) >= 125 || !(picture > 0)) return false;
    return {
      videoFrameCount: samples.packetCount,
      videoEndMs: Math.round(picture * 1000),
      audioEndMs: sound == null ? null : Math.round(sound * 1000),
    };
  } finally {
    signal.removeEventListener('abort', close);
    input.dispose();
  }
}

async function loadMix(tracks: Track[], signal: AbortSignal) {
  const cache = new Map<string, AudioBuffer>();
  const mix = [];
  let bytes = 0;
  for (const track of tracks) {
    const key = track.media.video ?? track.media.src;
    let buffer = cache.get(key);
    if (!buffer) {
      buffer = await audioBuffer(track.media, signal);
      bytes += buffer.length * buffer.numberOfChannels * Float32Array.BYTES_PER_ELEMENT;
      if (bytes > maxAudioBytes) throw new RangeError(t('mediaEdit.videoUnsupported'));
      cache.set(key, buffer);
    }
    if ((track.startMs + track.durationMs) / 1000 > buffer.duration + 0.025)
      throw new Error(t('tv.sequence.unavailable'));
    mix.push({ ...track, buffer });
  }
  return mix;
}

async function addSound(
  track: InputAudioTrack | null,
  source: AudioBufferSource,
  clip: SequenceSegment,
  signal: AbortSignal,
  mix: Awaited<ReturnType<typeof loadMix>>,
  { speed = 1, gain = 1, dissolveMs = 0 }: ExportOptions,
  previous?: { track: InputAudioTrack | null; end: number },
) {
  const { sampleRate, numberOfChannels } = audioFormat;
  const overlap = previous ? dissolveMs / 1000 : 0;
  const sources = [
    { track, start: clip.inMs / 1000, end: clip.sourceEndMs / 1000, outgoing: false },
  ];
  if (previous?.track)
    sources.push({ ...previous, start: previous.end - overlap * speed, outgoing: true });
  const streams = sources.flatMap(({ track, ...spec }) =>
    track
      ? [{ ...spec, track, buffers: new AudioBufferSink(track).buffers(spec.start, spec.end) }]
      : [],
  );
  // 按段流式解码。转场只需额外读取上一段尾部，独立音轨使用成片时间。
  try {
    const next = await Promise.all(
      streams.map(async ({ track, buffers }) => {
        if (!(await track.canDecode())) throw new Error(t('mediaEdit.videoUnsupported'));
        return buffers.next();
      }),
    );
    const frames = Math.round(clip.end * sampleRate) - Math.round(clip.start * sampleRate);
    for (let offset = 0; offset < frames; offset += sampleRate) {
      signal.throwIfAborted();
      const length = Math.min(frames - offset, sampleRate);
      const block = new OfflineAudioContext(numberOfChannels, length, sampleRate);
      function play(
        buffer: AudioBuffer,
        when: number,
        from: number,
        duration: number,
        volume: number,
        rate: number,
        outgoing?: boolean,
      ) {
        const node = block.createBufferSource();
        node.buffer = buffer;
        node.playbackRate.value = rate;
        const g = block.createGain();
        const remaining = overlap - offset / sampleRate;
        if (outgoing != null && remaining > 0) {
          const weight = (time: number) => (outgoing ? 1 - time / overlap : time / overlap);
          g.gain.setValueAtTime(volume * weight(offset / sampleRate), 0);
          g.gain.linearRampToValueAtTime(outgoing ? 0 : volume, remaining);
        } else g.gain.value = volume;
        node.connect(g).connect(block.destination);
        node.start(when, from, duration);
      }
      for (const [i, stream] of streams.entries()) {
        const left = stream.start + (offset * speed) / sampleRate;
        const right = Math.min(stream.end, left + (length * speed) / sampleRate);
        let current = next[i];
        while (!current.done && current.value.timestamp < right && left < right) {
          signal.throwIfAborted();
          const { timestamp, buffer, duration } = current.value;
          const at = Math.max(left, timestamp);
          const until = Math.min(timestamp + duration, right);
          if (until > at)
            play(
              buffer,
              (at - left) / speed,
              at - timestamp,
              until - at,
              gain,
              speed,
              stream.outgoing,
            );
          if (timestamp + duration > right) break;
          next[i] = current = await stream.buffers.next();
        }
      }
      const t0 = clip.start + offset / sampleRate;
      for (const t of mix) {
        const begin = t.atMs / 1000;
        const at = Math.max(t0, begin);
        const until = Math.min(t0 + length / sampleRate, begin + t.durationMs / 1000);
        if (until > at)
          play(t.buffer, at - t0, t.startMs / 1000 + at - begin, until - at, t.gain, 1);
      }
      await source.add(await block.startRendering());
    }
  } finally {
    await Promise.all(streams.map((s) => s.buffers.return()));
  }
}

async function bitmap(src: string, signal: AbortSignal) {
  const response = await fetch(src, { signal });
  if (!response.ok) throw new Error(t('tv.sequence.unavailable'));
  return createImageBitmap(await response.blob());
}

async function picture(
  media: Media,
  width: number,
  signal: AbortSignal,
  dispose: (close: () => void) => void,
) {
  if (!media.video) {
    const image = await bitmap(media.src, signal);
    dispose(() => image.close());
    return { input: undefined, frame: () => image };
  }
  const input = await openVideoInput(media.video, signal);
  dispose(() => input.dispose());
  const track = await input.getPrimaryVideoTrack();
  if (!track || !(await track.canDecode())) throw new Error(t('mediaEdit.videoUnsupported'));
  const sink = new CanvasSink(track, {
    width,
    poolSize: 1,
  });
  const first = await track.getFirstTimestamp();
  return {
    input,
    frame: async (ms: number) => (await sink.getCanvas(Math.max(first, ms / 1000)))?.canvas,
  };
}

function active(layer: Span, ms: number) {
  return ms >= layer.atMs && ms < layer.atMs + layer.durationMs;
}

export async function exportSequence(
  segments: SequenceSegment[],
  options: ExportOptions,
  signal: AbortSignal,
  progress: (percent: number) => void,
) {
  const { width, height, frameRate, withAudio } = options;
  const { speed = 1, gain = 1, fadeMs = 0, captions = [] } = options;
  const quality = QUALITY_HIGH;
  const videoCodec = await getFirstEncodableVideoCodec(['avc', 'vp9'], {
    width,
    height,
    frameRate,
    quality,
  });
  const audioCodec = withAudio
    ? await getFirstEncodableAudioCodec(['aac', 'opus'], audioFormat)
    : null;
  signal.throwIfAborted();
  if (!videoCodec || (withAudio && !audioCodec)) throw new Error(t('mediaEdit.videoUnsupported'));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error(t('mediaEdit.frameFailed'));
  const output = new Output({ target: new BufferTarget(), format: new Mp4OutputFormat() });
  const video = new CanvasSource(canvas, { codec: videoCodec, quality });
  output.addVideoTrack(video, { frameRate });
  const audio = audioCodec ? new AudioBufferSource({ codec: audioCodec, quality }) : null;
  if (audio) output.addAudioTrack(audio);
  const total = Math.round(segments.at(-1)!.end * frameRate);
  let input: Input | undefined;
  let releaseTail: (() => void) | undefined;
  const dispose: (() => void)[] = [];
  const cancel = () => {
    input?.dispose();
    void output.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    const mix = await loadMix(options.tracks ?? [], signal);
    const layers: { layer: Overlay; frame: Awaited<ReturnType<typeof picture>>['frame'] }[] = [];
    for (const layer of options.overlays ?? []) {
      const { frame } = await picture(
        layer.media,
        Math.max(1, Math.round(width * layer.width)),
        signal,
        (close) => dispose.push(close),
      );
      layers.push({ layer, frame });
    }
    signal.throwIfAborted();
    await output.start();
    for (const [index, clip] of segments.entries()) {
      signal.throwIfAborted();
      const overlap = index ? (options.dissolveMs ?? 0) : 0;
      const previous = segments[index - 1];
      const tail = overlap
        ? await picture(previous.media, width, signal, (close) => {
            releaseTail = close;
          })
        : undefined;
      const previousSound =
        tail && audio && gain
          ? {
              end: previous.sourceEndMs / 1000,
              track: tail.input ? await tail.input.getPrimaryAudioTrack() : null,
            }
          : undefined;
      // 用整条轨道的帧序号取整，连续分割后不会逐段累积舍入误差。
      let frame = Math.round(clip.start * frameRate);
      const last = Math.round(clip.end * frameRate);
      async function encode() {
        signal.throwIfAborted();
        const ms = (frame * 1000) / frameRate;
        const c = context!;
        if (tail && ms < clip.start * 1000 + overlap) {
          const left = Math.min(overlap, clip.start * 1000 + overlap - ms);
          const image = await tail.frame(previous.sourceEndMs - left * speed);
          if (!image) throw new Error(t('tv.sequence.unavailable'));
          const scale = Math.min(width / image.width, height / image.height);
          const w = image.width * scale,
            h = image.height * scale;
          c.globalAlpha = left / overlap;
          // 与主轨一致地等比补边。补边随旧画面一同淡出。
          c.fillStyle = 'black';
          if (w < width) {
            c.fillRect(0, 0, (width - w) / 2, height);
            c.fillRect((width + w) / 2, 0, (width - w) / 2, height);
          }
          if (h < height) {
            c.fillRect(0, 0, width, (height - h) / 2);
            c.fillRect(0, (height + h) / 2, width, (height - h) / 2);
          }
          c.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
          c.globalAlpha = 1;
        }
        if (fadeMs) {
          const distance = Math.min(ms - clip.start * 1000, clip.end * 1000 - ms);
          c.globalAlpha = Math.max(
            0,
            Math.min(1, 1 - distance / Math.min(fadeMs, clip.duration * 500)),
          );
          c.fillStyle = 'black';
          c.fillRect(0, 0, width, height);
          c.globalAlpha = 1;
        }
        for (const overlay of layers) {
          const l = overlay.layer;
          if (!active(l, ms)) continue;
          const image = await overlay.frame(ms - l.atMs + l.startMs);
          if (!image) throw new Error(t('tv.sequence.unavailable'));
          c.globalAlpha = l.opacity;
          c.drawImage(
            image,
            l.x * width,
            l.y * height,
            width * l.width,
            (width * l.width * image.height) / image.width,
          );
          c.globalAlpha = 1;
        }
        for (const title of captions) {
          if (!active(title, ms)) continue;
          const h = Math.round(
            Math.min(width, height) * (title.position === 'center' ? 0.08 : 0.055),
          );
          c.font = '600 ' + h + 'px sans-serif';
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.lineJoin = 'round';
          c.lineWidth = h * 0.13;
          c.strokeStyle = 'black';
          c.fillStyle = 'white';
          const y = height * { top: 0.1, center: 0.5, bottom: 0.9 }[title.position];
          const lines = title.text.split('\n');
          for (const [i, line] of lines.entries()) {
            const dy = y + (i - (lines.length - 1) / 2) * h * 1.15;
            c.strokeText(line, width / 2, dy, width * 0.9);
            c.fillText(line, width / 2, dy, width * 0.9);
          }
        }
        await video.add(frame / frameRate, 1 / frameRate);
        progress(Math.floor((++frame * 100) / total));
      }
      if (clip.media.video) {
        input = await openVideoInput(clip.media.video, signal);
        const track = await input.getPrimaryVideoTrack();
        if (!track || !(await track.canDecode())) throw new Error(t('mediaEdit.videoUnsupported'));
        const sink = new CanvasSink(track, { width, height, fit: 'contain', poolSize: 2 });
        const first = await track.getFirstTimestamp();
        function* timestamps() {
          for (let i = frame; i < last; i++)
            yield Math.max(
              first,
              clip.inMs / 1000 + speed * Math.max(0, i / frameRate - clip.start),
            );
        }
        async function frames() {
          for await (const picture of sink.canvasesAtTimestamps(timestamps())) {
            if (!picture) throw new Error(t('tv.sequence.unavailable'));
            context!.drawImage(picture.canvas, 0, 0);
            await encode();
          }
        }
        const sound = audio && gain ? await input.getPrimaryAudioTrack() : null;
        await Promise.all([
          frames(),
          audio && addSound(sound, audio, clip, signal, mix, options, previousSound),
        ]);
        input.dispose();
        input = undefined;
      } else {
        const image = await bitmap(clip.media.src, signal);
        try {
          const scale = Math.min(width / image.width, height / image.height);
          const w = image.width * scale,
            h = image.height * scale;
          async function still() {
            while (frame < last) {
              context!.clearRect(0, 0, width, height);
              context!.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
              await encode();
            }
          }
          await Promise.all([
            still(),
            audio && addSound(null, audio, clip, signal, mix, options, previousSound),
          ]);
        } finally {
          image.close();
        }
      }
      releaseTail?.();
      releaseTail = undefined;
      if (frame !== last) throw new Error(t('tv.sequence.unavailable'));
    }
    signal.throwIfAborted();
    await output.finalize();
    signal.throwIfAborted();
    if (!output.target.buffer) throw new Error(t('mediaEdit.videoUnsupported'));
    return new Blob([output.target.buffer], { type: 'video/mp4' });
  } finally {
    signal.removeEventListener('abort', cancel);
    releaseTail?.();
    for (const close of dispose) close();
    input?.dispose();
    if (output.state === 'started') await output.cancel().catch(() => {});
  }
}
