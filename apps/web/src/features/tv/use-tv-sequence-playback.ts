import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { SequenceSegment } from './tv-sequence';

type Cursor = { clip: string; edge: string; sourceMs: number };

function clampSource(clip: SequenceSegment, value: number) {
  return Math.min(clip.sourceEndMs, Math.max(clip.inMs, value));
}

function showFrame(video: HTMLVideoElement | null, sourceMs: number) {
  if (!video || video.readyState < 1) return;
  const seconds = Math.min(video.duration, sourceMs / 1000);
  if (Math.abs(video.currentTime - seconds) > 0.001) video.currentTime = seconds;
}

export function useTvSequencePlayback(
  segments: SequenceSegment[],
  getVideo: () => HTMLVideoElement | null,
) {
  const cursor = useRef<Cursor | undefined>(undefined);
  const [position, setPosition] = useState<Cursor>();
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [failedClip, setFailedClip] = useState<string>();
  // 撤销分割后，原来的片段仍可按素材位置定位。
  const active =
    segments.find(({ id }) => id === position?.clip) ??
    segments.find(
      (clip) =>
        position?.edge === clip.edgeId &&
        position.sourceMs >= clip.inMs &&
        position.sourceMs <= clip.sourceEndMs,
    ) ??
    segments[0];
  const clipId = active?.id;
  const edgeId = active?.edgeId;
  const src = active?.media.video;
  const inMs = active?.inMs ?? 0;
  const outMs = active?.sourceEndMs ?? 0;
  const duration = segments.at(-1)?.end ?? 0;
  const sourceMs =
    active && position?.edge === edgeId && position ? clampSource(active, position.sourceMs) : inMs;
  const time = (active?.start ?? 0) + (sourceMs - inMs) / 1000;
  const failed = !!clipId && failedClip === clipId;

  const publish = useCallback((clip: string, edge: string, sourceMs: number) => {
    const next = { clip, edge, sourceMs };
    cursor.current = next;
    setPosition(next);
  }, []);

  function pause() {
    getVideo()?.pause();
    setPlaying(false);
  }

  function seekSource(clip: SequenceSegment, value: number) {
    const element = getVideo();
    const target = clampSource(clip, value);
    if (element?.dataset.sequenceSource === clip.media.video) showFrame(element, target);
    publish(clip.id, clip.edgeId, target);
  }

  function seek(seconds: number) {
    if (!segments.length) return;
    const target = Math.min(duration, Math.max(0, seconds));
    const clip = segments.find(({ end }) => target < end) ?? segments[segments.length - 1];
    seekSource(clip, clip.inMs + (target - clip.start) * 1000);
  }

  function toggle() {
    if (!active) return;
    if (playing) {
      pause();
      return;
    }
    if (sourceMs >= outMs - 0.01) seek(time >= duration - 0.00001 ? 0 : active.end);
    setFailedClip(undefined);
    setPlaying(true);
  }

  function toggleMute() {
    const video = getVideo();
    if (video) video.muted = !muted;
    setMuted(!muted);
  }

  function loaded(video: HTMLVideoElement) {
    showFrame(video, sourceMs);
  }

  function advance() {
    if (!active) return;
    const video = getVideo();
    const next = segments[segments.indexOf(active) + 1];
    if (!next) {
      video?.pause();
      publish(active.id, active.edgeId, outMs);
      setPlaying(false);
      return;
    }
    // 同一视频的相邻区间可以继续用当前解码器播放。
    if (video && src === next.media.video && outMs === next.inMs) {
      publish(next.id, next.edgeId, clampSource(next, video.currentTime * 1000));
    } else {
      video?.pause();
      seekSource(next, next.inMs);
    }
  }

  const finishActive = useEffectEvent(advance);
  const syncFrame = useEffectEvent(() => showFrame(getVideo(), sourceMs));

  useLayoutEffect(() => {
    const video = getVideo();
    return () => video?.pause();
  }, [getVideo, src]);

  useLayoutEffect(() => {
    syncFrame();
  }, [clipId, src, inMs, outMs]);

  useLayoutEffect(() => {
    if (!playing || !clipId || !edgeId || failed) return;
    const video = src ? getVideo() : null;
    if (src && !video) return;
    const origin = performance.now();
    const start = cursor.current;
    const initial = start?.edge === edgeId ? Math.min(outMs, Math.max(inMs, start.sourceMs)) : inMs;
    let cancelled = false;
    let frame = 0;

    if (video) {
      void video.play().catch(async (error: unknown) => {
        if (cancelled) return;
        if (error instanceof DOMException && error.name === 'NotAllowedError' && !video.muted) {
          video.muted = true;
          setMuted(true);
          try {
            await video.play();
            return;
          } catch {
            if (cancelled) return;
          }
        }
        setFailedClip(clipId);
        setPlaying(false);
      });
    }

    function tick(now: number) {
      if (!clipId || !edgeId) return;
      if (!video || (!video.paused && !video.seeking && video.readyState >= 2)) {
        const value = video ? video.currentTime * 1000 : initial + now - origin;
        if (value >= outMs) {
          finishActive();
          return;
        }
        publish(clipId, edgeId, Math.max(inMs, value));
      }
      frame = requestAnimationFrame(tick);
    }

    frame = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [clipId, edgeId, failed, getVideo, inMs, outMs, playing, publish, src]);

  return {
    active,
    duration,
    time,
    playing,
    muted,
    failed,
    seek,
    seekSource,
    toggle,
    toggleMute,
    pause,
    loaded,
    previewFrame: (value: number) => showFrame(getVideo(), value),
    restoreFrame: () => showFrame(getVideo(), sourceMs),
    ended: () => playing && advance(),
    mediaError: () => {
      setFailedClip(clipId);
      setPlaying(false);
    },
  };
}
