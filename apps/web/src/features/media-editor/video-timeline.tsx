import { useEffect, useRef, useState, type RefObject, type SyntheticEvent } from 'react';
import { FilmstripFrames } from '../../components/filmstrip-frames';
import { readVideoSamples } from '../../components/video-samples';
import { ClipTimeline, type ClipTimelineProps } from './clip-range';

// 播放时按实际呈现的帧更新，暂停、拖动和不支持逐帧回调时沿用媒体事件。
export function useVideoPosition(player: RefObject<HTMLVideoElement | null>) {
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const video = player.current;
    if (!playing || !video?.requestVideoFrameCallback) return;
    let frame = video.requestVideoFrameCallback(update);
    function update() {
      if (!video || video.paused) return;
      setPosition(video.currentTime);
      frame = video.requestVideoFrameCallback(update);
    }
    return () => video.cancelVideoFrameCallback(frame);
  }, [player, playing]);
  return {
    position,
    setPosition,
    playing,
    events: {
      onTimeUpdate: (event: SyntheticEvent<HTMLVideoElement>) =>
        setPosition(event.currentTarget.currentTime),
      onPlay: () => setPlaying(true),
      onPause: () => setPlaying(false),
      onEnded: () => setPlaying(false),
    },
  };
}

export function useClipEnd(
  player: RefObject<HTMLVideoElement | null>,
  playing: boolean,
  end: number,
  last: number,
) {
  useEffect(() => {
    const video = player.current;
    if (!video || !playing) return;
    let timer: ReturnType<typeof setTimeout>;
    function stopAtEnd() {
      if (!video || video.paused) return;
      const left = end - video.currentTime;
      if (left > 0) timer = setTimeout(stopAtEnd, Math.max(4, left * 1000));
      else {
        video.pause();
        video.currentTime = Math.min(end, last);
      }
    }
    stopAtEnd();
    return () => clearTimeout(timer);
  }, [player, playing, end, last]);
}

export function VideoTimeline({ src, duration, ...props }: ClipTimelineProps & { src: string }) {
  const rail = useRef<HTMLDivElement>(null);
  const [samples, setSamples] = useState<readonly (string | undefined)[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    const count = Math.min(16, Math.max(4, Math.round(rail.current!.clientWidth / 80)));
    const frames = new Array<string | undefined>(count);
    // 时间格均匀覆盖原片，裁剪和预览都不改变取样范围。
    void readVideoSamples(src, controller.signal, {
      start: 0,
      end: duration * 1000,
      ratios: Array.from({ length: count }, (_, i) => (i + 0.5) / count),
      onSample: (frame, i) => {
        if (controller.signal.aborted) return;
        frames[i] = frame;
        setSamples([...frames]);
      },
    }).catch(() => {
      // 未能读取的预览保留空位，播放、定位和导出仍使用原视频。
    });
    return () => controller.abort();
  }, [src, duration]);
  return (
    <ClipTimeline ref={rail} kind="video" duration={duration} {...props}>
      {samples.length ? <FilmstripFrames frames={samples} /> : undefined}
    </ClipTimeline>
  );
}
