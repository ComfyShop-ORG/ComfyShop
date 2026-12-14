import { useLayoutEffect, useMemo } from 'react';
import { useStoreApi } from '@xyflow/react';
import type { Media } from '@comfyshop/api-client';
import { fittedCardThumbnail } from '../../data/card-thumbnail';
import type { FlowNode } from './tv-graph';

const maxRequests = 4;
const nearRequests = 2;
const nearMargin = 160;
const upgradeDelay = 160;

type Source = { src: string; size: number };
export type TvMediaRequest = Source & { onSettled: () => void };
type ShowRequest = (request: TvMediaRequest) => void | (() => void);
export type TvMediaLoader = (id: string, media: Media, show: ShowRequest) => () => void;
type Entry = {
  media: Media;
  show: ShowRequest;
  requested?: Source;
  unsubscribe?: () => void;
  pending: boolean;
};

function createLoader(store: ReturnType<typeof useStoreApi<FlowNode>>) {
  const entries = new Map<string, Entry>();
  let observing = false;
  let pending = 0;
  let activeWaveform: Entry | undefined;
  let frame: number | undefined;
  let upgradeTimer: number | undefined;

  function schedule() {
    if (observing && entries.size && frame === undefined && pending < maxRequests)
      frame = requestAnimationFrame(load);
  }

  function finish(entry: Entry) {
    if (!entry.pending) return;
    entry.pending = false;
    entry.unsubscribe?.();
    entry.unsubscribe = undefined;
    if (activeWaveform === entry) activeWaveform = undefined;
    pending -= 1;
    schedule();
  }

  function load() {
    frame = undefined;
    const { panZoom, transform, width, height, nodeLookup } = store.getState();
    if (!panZoom || !width || !height) return;
    const [x, y, zoom] = transform;
    const density = zoom * window.devicePixelRatio;
    const ready: {
      id: string;
      entry: Entry;
      source: Source;
      priority: number;
      distance: number;
    }[] = [];

    for (const [id, entry] of entries) {
      const audio = entry.media.kind === 'audio';
      if (entry.pending || (audio && activeWaveform)) continue;
      if (entry.requested && (entry.requested.size === 0 || upgradeTimer !== undefined)) continue;
      const node = nodeLookup.get(id);
      if (!node) continue;
      const cardWidth = node.measured.width ?? node.width ?? 0;
      const cardHeight = node.measured.height ?? node.height ?? 0;
      if (!cardWidth || !cardHeight) continue;
      if (entry.requested && Math.max(cardWidth, cardHeight) * density <= entry.requested.size)
        continue;
      const position = node.internals.positionAbsolute;
      const left = position.x * zoom + x;
      const top = position.y * zoom + y;
      const right = left + cardWidth * zoom;
      const bottom = top + cardHeight * zoom;
      if (
        right < -nearMargin ||
        bottom < -nearMargin ||
        left > width + nearMargin ||
        top > height + nearMargin
      )
        continue;

      const visible = left < width && right > 0 && top < height && bottom > 0;
      if (!visible && (audio || entry.requested)) continue;
      const source =
        audio && entry.media.waveform
          ? { src: entry.media.waveform, size: 0 }
          : entry.media.kind === 'text'
            ? { src: entry.media.src, size: 0 }
            : fittedCardThumbnail(entry.media, cardWidth, cardHeight, density);
      if (!source || (entry.requested && source.size <= entry.requested.size)) continue;
      const priority = visible ? (audio || entry.requested ? 1 : 0) : 2;
      const distance = (left + right - width) ** 2 + (top + bottom - height) ** 2;
      ready.push({ id, entry, source, priority, distance });
    }

    // 优先读取可见封面。波形只在视口内加载，每次一条。
    ready.sort((a, b) => a.priority - b.priority || a.distance - b.distance);
    const prefetch = ready[0]?.priority === 2;
    const limit = prefetch ? nearRequests : maxRequests;
    for (const { id, entry, source, priority } of ready) {
      if (pending >= limit || (!prefetch && priority === 2)) break;
      if (entry.media.kind === 'audio') {
        if (activeWaveform) continue;
        activeWaveform = entry;
      }
      entry.requested = source;
      entry.pending = true;
      pending += 1;
      const unsubscribe = entry.show({
        ...source,
        onSettled: () => {
          if (entries.get(id) === entry && entry.requested === source) finish(entry);
        },
      });
      if (unsubscribe) {
        if (entry.pending) entry.unsubscribe = unsubscribe;
        else unsubscribe();
      }
    }
  }

  const register: TvMediaLoader = (id, media, show) => {
    const entry: Entry = { media, show, pending: false };
    entries.set(id, entry);
    schedule();
    return () => {
      if (entries.get(id) !== entry) return;
      entries.delete(id);
      finish(entry);
    };
  };

  function observe() {
    observing = true;
    schedule();
    // 平移时立刻发起加载。升级缩略图档位前等待缩放和尺寸变化结束。
    const unsubscribe = store.subscribe((state, previous) => {
      if (state.transform[2] !== previous.transform[2] || state.nodes !== previous.nodes) {
        window.clearTimeout(upgradeTimer);
        upgradeTimer = window.setTimeout(() => {
          upgradeTimer = undefined;
          schedule();
        }, upgradeDelay);
      }
      if (
        state.transform !== previous.transform ||
        state.nodes !== previous.nodes ||
        state.panZoom !== previous.panZoom ||
        state.width !== previous.width ||
        state.height !== previous.height
      )
        schedule();
    });
    window.addEventListener('resize', schedule);
    return () => {
      observing = false;
      unsubscribe();
      window.removeEventListener('resize', schedule);
      if (frame !== undefined) cancelAnimationFrame(frame);
      window.clearTimeout(upgradeTimer);
      frame = undefined;
      upgradeTimer = undefined;
    };
  }

  return { register, observe, schedule };
}

export function useTvMediaLoader() {
  const store = useStoreApi<FlowNode>();
  const loader = useMemo(() => createLoader(store), [store]);
  useLayoutEffect(() => loader.observe(), [loader]);
  return loader;
}
