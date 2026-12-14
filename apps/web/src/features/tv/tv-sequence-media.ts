import { readVideoSamples } from '../../components/video-samples';
import { useEffect, useEffectEvent, useState } from 'react';
import type { SequenceClip, SequenceSegment } from './tv-sequence';

/** 旧视频或部分容器缺少服务端时长时，读取浏览器可识别的时长。 */
export function useSequenceDurations(clips: readonly SequenceClip[]) {
  const [durations, setDurations] = useState<ReadonlyMap<string, number>>(() => new Map());
  const missing = clips.flatMap(({ media }) =>
    media.video && !media.durationMs ? [media.video] : [],
  );
  const next = missing.find((src) => !durations.has(src));
  useEffect(() => {
    if (!next) return;
    const controller = new AbortController();
    function store(duration: number) {
      if (!controller.signal.aborted)
        setDurations((previous) => new Map(previous).set(next!, duration));
    }
    void readVideoSamples(next, controller.signal).then(
      ({ duration }) => store(duration),
      () => store(0),
    );
    return () => controller.abort();
  }, [next]);
  return {
    durations,
    pending: !!next,
    unavailable: missing.some((src) => durations.get(src) === 0),
  };
}

function frameKey(clip: SequenceSegment) {
  return JSON.stringify([clip.media.video, clip.inMs, clip.sourceEndMs]);
}

/** 只在可见轨道附近按片段的素材区间串行取样。 */
export function useSequenceFrames(segments: SequenceSegment[]) {
  const [frames, setFrames] = useState<ReadonlyMap<string, string[]>>(() => new Map());
  const visible = new Map<string, SequenceSegment>();
  for (const clip of segments) {
    if (clip.media.video) visible.set(frameKey(clip), clip);
    if (visible.size === 16) break;
  }
  const next = [...visible.keys()].find((key) => !frames.has(key));
  const pending = next ? visible.get(next) : undefined;
  const src = pending?.media.video;
  const start = pending?.inMs ?? 0;
  const end = pending?.sourceEndMs ?? 0;
  const remember = useEffectEvent((key: string, samples: string[]) => {
    setFrames((previous) => {
      const cache = new Map(previous).set(key, samples);
      if (cache.size > 48) {
        const expired = [...cache.keys()].find(
          (candidate) => candidate !== key && !visible.has(candidate),
        );
        if (expired) cache.delete(expired);
      }
      return cache;
    });
  });
  useEffect(() => {
    if (!next || !src) return;
    const controller = new AbortController();
    function store(samples: string[]) {
      if (!controller.signal.aborted) remember(next!, samples);
    }
    void readVideoSamples(src, controller.signal, { start, end }).then(
      ({ frames }) => store(frames),
      () => store([]),
    );
    return () => controller.abort();
  }, [next, src, start, end]);
  return (clip: SequenceSegment) => frames.get(frameKey(clip));
}
