import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button, IconButton, ToggleGroup } from '@comfyshop/ui';
import { ZoomInIcon, ZoomOutIcon } from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import { FilmstripFrames } from '../../components/filmstrip-frames';
import { readVideoSamples } from '../../components/video-samples';
import { ClipTimeline, timeLabel } from '../media-editor/clip-range';
import { frameIndex, insideFrame, overviewFrames, shotFrames, type Scan } from './shot-detection';

// 同一时刻可能同时出现在镜头卡和胶片条，只解码一次。滚出视口时撤销排队的请求。
function thumbnailReader(src: string, duration: number, times: number[], sampled: boolean) {
  type Listener = (image: string) => void;
  const waiting = new Map<number, Set<Listener>>();
  const cache = new Map<number, string>();
  let pending: AbortController | undefined;
  async function read() {
    if (pending || !waiting.size) return;
    const controller = new AbortController();
    pending = controller;
    const batch = [...waiting.keys()].slice(0, 12).sort((a, b) => a - b);
    const ratios = batch.map(
      (time) => (sampled ? time : insideFrame(time, times, duration)) / duration,
    );
    function complete(time: number, image: string) {
      if (controller.signal.aborted) return;
      if (image) {
        cache.set(time, image);
        if (cache.size > 160) cache.delete(cache.keys().next().value!);
      }
      waiting.get(time)?.forEach((notify) => notify(image));
      waiting.delete(time);
    }
    try {
      await readVideoSamples(src, controller.signal, {
        start: 0,
        end: duration * 1000,
        ratios,
        maxSide: 192,
        format: 'image/jpeg',
        onSample: (image, i) => complete(batch[i], image),
      });
    } catch {
      // 保留未读出画面的时间标签，仍可点击回看原片。
    } finally {
      if (!controller.signal.aborted) {
        for (const time of batch) if (waiting.has(time)) complete(time, '');
        pending = undefined;
        void read();
      }
    }
  }
  return {
    subscribe(time: number, notify: Listener) {
      const hit = cache.get(time);
      if (hit) {
        notify(hit);
        return;
      }
      const group = waiting.get(time) ?? new Set<Listener>();
      group.add(notify);
      waiting.set(time, group);
      if (!pending && waiting.size === 1) queueMicrotask(() => void read());
      return () => {
        group.delete(notify);
        if (!group.size && waiting.get(time) === group) waiting.delete(time);
      };
    },
    stop() {
      pending?.abort();
      pending = undefined;
      waiting.clear();
    },
  };
}

export function useShotThumbnails(src: string, duration: number, scan?: Scan) {
  const times = scan?.times;
  const sampled = scan?.sampled;
  const reader = useMemo(
    () => thumbnailReader(src, duration, times ?? [], !!sampled),
    [src, duration, times, sampled],
  );
  useEffect(() => () => reader.stop(), [reader]);
  return reader;
}

type Reader = ReturnType<typeof useShotThumbnails>;

export function ShotThumbnail({
  reader,
  time,
  image,
  seek,
  active,
  showTime,
}: {
  reader: Reader;
  time: number;
  image?: string;
  seek: (at: number) => void;
  active?: boolean;
  showTime?: boolean;
}) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    if (!image) return reader.subscribe(time, setSrc);
  }, [reader, time, image]);
  const label = timeLabel(time);
  return (
    <Button
      variant="ghost"
      className="tv-shot-thumbnail"
      aria-label={t('tv.describeFrameAt', label)}
      title={label}
      aria-pressed={active}
      onClick={() => seek(time)}
    >
      <FilmstripFrames frames={[image || src]} />
      {(showTime || src === '') && <small>{label}</small>}
    </Button>
  );
}

const scales = [72, 96, 128, 160];

export function ShotScale({
  detail,
  sampled,
  toggle,
  zoom,
  resize,
}: {
  detail: boolean;
  sampled: boolean;
  toggle: (next: boolean) => void;
  zoom: number;
  resize: (level: number) => void;
}) {
  return (
    <div className="ui-action-row tv-shot-scale">
      <ToggleGroup.Root
        className="tv-action-row"
        type="single"
        aria-label={t('tv.shotStrip')}
        value={detail ? 'detail' : 'all'}
        onValueChange={(next) => {
          if (next) toggle(next === 'detail');
        }}
      >
        <ToggleGroup.Item value="all" asChild>
          <Button size="small" variant={detail ? 'ghost' : 'secondary'}>
            {t('tv.shotAllFilm')}
          </Button>
        </ToggleGroup.Item>
        <ToggleGroup.Item value="detail" asChild>
          <Button size="small" variant={detail ? 'secondary' : 'ghost'}>
            {t(sampled ? 'tv.shotSampleStrip' : 'tv.shotDetail')}
          </Button>
        </ToggleGroup.Item>
      </ToggleGroup.Root>
      <IconButton label={t('canvasView.zoomOut')} onClick={() => resize(zoom - 1)} disabled={!zoom}>
        <ZoomOutIcon />
      </IconButton>
      <IconButton
        label={t('canvasView.zoomIn')}
        onClick={() => resize(zoom + 1)}
        disabled={zoom === scales.length - 1}
      >
        <ZoomInIcon />
      </IconButton>
    </div>
  );
}

export function ShotFilmstrip({
  scan,
  index,
  reader,
  duration,
  position,
  seek,
  pause,
  zoom,
  detail,
}: {
  scan: Scan;
  index: number;
  reader: Reader;
  duration: number;
  position: number;
  seek: (at: number) => void;
  pause: () => void;
  zoom: number;
  detail: boolean;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [left, setLeft] = useState(0);
  useLayoutEffect(() => {
    const element = strip.current!;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const shot = scan.shots[index];
  const local = shotFrames(shot, scan.times);
  const slots = Math.max(1, Math.round(width / scales[1]));
  const overview = useMemo(() => overviewFrames(scan, slots), [scan, slots]);
  const count = detail ? local.count : overview.length;
  const active = detail
    ? frameIndex(scan.times, position) - local.first
    : frameIndex(overview, position);
  const size = zoom === 1 && width ? width / slots : scales[zoom];
  const images = useMemo(() => new Map(scan.shots.map((s) => [s.start, s.image])), [scan.shots]);
  // 仅渲染视口及两侧两格。时间轴保持绝对时间，胶片条以实际帧顺序滚动。
  const start = Math.max(0, Math.min(count - 1, Math.floor(left / size)) - 2);
  const end = Math.min(count, start + Math.ceil(width / size) + 5);
  const origin = detail ? shot.start : 0;
  useLayoutEffect(() => {
    const element = strip.current!;
    const edge = active * size;
    if (edge < element.scrollLeft || edge + size > element.scrollLeft + width)
      element.scrollLeft = Math.max(0, edge - (width - size) / 2);
    setLeft(element.scrollLeft);
  }, [active, size, width, origin, detail, count]);
  const cuts = useMemo(
    () =>
      scan.shots
        .slice(1)
        .map((s) => (
          <span
            key={s.start}
            className="media-edit-cut"
            style={{ left: (s.start / duration) * 100 + '%' }}
          />
        )),
    [scan.shots, duration],
  );
  return (
    <div className="tv-shot-track">
      <ClipTimeline
        kind="video"
        duration={duration}
        position={position}
        seek={seek}
        pause={pause}
        change={() => {}}
      >
        <span
          className="tv-shot-span"
          style={{
            left: (shot.start / duration) * 100 + '%',
            width: ((shot.end - shot.start) / duration) * 100 + '%',
          }}
        />
        {cuts}
      </ClipTimeline>
      <div
        ref={strip}
        className="tv-shot-strip"
        role="group"
        aria-label={t('tv.shotStrip')}
        onScroll={(event) => setLeft(event.currentTarget.scrollLeft)}
      >
        <div style={{ width: count * size, paddingLeft: start * size }}>
          {Array.from({ length: end - start }, (_, offset) => {
            const i = start + offset;
            const time = detail ? local.at(i) : overview[i];
            return (
              <div key={time} style={{ width: size }}>
                <ShotThumbnail
                  reader={reader}
                  time={time}
                  image={images.get(time)}
                  active={i === active}
                  seek={seek}
                  showTime
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
