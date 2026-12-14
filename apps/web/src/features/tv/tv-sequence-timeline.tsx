import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentProps, KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { TvNode } from '@comfyshop/api-client';
import { size } from '@comfyshop/tokens';
import { Button, IconButton, Popover } from '@comfyshop/ui';
import { DotsHorizontalIcon, ScissorsIcon } from '@radix-ui/react-icons';
import { Timeline } from '@xzdarcy/react-timeline-editor';
import type { TimelineState } from '@xzdarcy/react-timeline-editor';
import '@xzdarcy/react-timeline-editor/dist/react-timeline-editor.css';
import { t } from '../../app/i18n';
import { durationLabel } from '../../components/generation-stage';
import { PlaybackMuteButton, PlayPauseButton, PreviewVideo } from '../../components/media-player';
import { FilmstripFrames } from '../../components/filmstrip-frames';
import { cardThumbnail } from '../../data/card-thumbnail';
import { createRequestId } from '../../data/request-id';
import { useTvEditor } from './tv-context';
import { kindIcons, materialLabel } from './tv-graph';
import { NodeActions } from './tv-node';
import type { EditedFile } from '../media-editor/media-edit';
import { TvSequenceExportDialog } from './tv-sequence-export-dialog';
import {
  emptySequence,
  maximumSequenceClips,
  minimumClipMs,
  placeSequence,
  trimLimits,
  updateSequenceTrack,
} from './tv-sequence';
import type { SequenceClip, SequenceSegment, TrimSide } from './tv-sequence';
import { useSequenceDurations, useSequenceFrames } from './tv-sequence-media';
import { SequenceTrimHandles, trimPosition } from './tv-sequence-trim';
import { useTvSequencePlayback } from './use-tv-sequence-playback';
import '../../styles/tv-sequence-timeline.css';

type TimelineRows = ComponentProps<typeof Timeline>['editorData'];
const gutter = Number.parseFloat(size.touch) / 2 + 2;
const effects = { clip: { id: 'clip', name: '' } };
const rulerSelector = '.timeline-editor-time-area-interact';
const cursorSelector = '.timeline-editor-cursor-area';

function scaleInterval(pixelsPerSecond: number) {
  const minimum = Math.max(1, 48 / pixelsPerSecond);
  const unit = 10 ** Math.floor(Math.log10(minimum));
  return unit * ([1, 2, 5, 10].find((step) => step * unit >= minimum) ?? 10);
}

function Filmstrip({
  clip,
  frames,
  pixels,
  active,
  onLocate,
  onMove,
  trimHandles,
}: {
  clip: SequenceSegment;
  frames?: string[];
  pixels: number;
  active: boolean;
  onLocate: () => void;
  onMove?: (offset: number) => void;
  trimHandles?: ReactNode;
}) {
  const cover = cardThumbnail(clip.media, 80)?.src ?? clip.media.src;
  const thumbnails = frames?.length ? frames : [cover];
  const count = Math.min(24, Math.max(1, Math.ceil(pixels / 80)));
  const Icon = kindIcons[clip.media.kind === 'video' ? 'video' : 'image'];
  return (
    <div className="tv-sequence-action">
      <Button
        size="small"
        variant="ghost"
        className="tv-sequence-filmstrip"
        data-clip={clip.id}
        data-start={clip.start}
        data-end={clip.end}
        data-source-in={clip.inMs}
        data-source-out={clip.sourceEndMs}
        draggable={false}
        title={clip.label}
        aria-label={clip.label}
        aria-current={active || undefined}
        aria-keyshortcuts={onMove ? 'Alt+ArrowLeft Alt+ArrowRight' : undefined}
        onClick={(event) => {
          if (event.detail === 0) onLocate();
        }}
        onKeyDown={(event) => {
          if (!onMove || !event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
          event.preventDefault();
          onMove(event.key === 'ArrowLeft' ? -1 : 1);
        }}
      >
        <FilmstripFrames frames={thumbnails} count={count} />
        {pixels >= 40 && (
          <span className="tv-sequence-filmstrip-label media-glass ui-glass" aria-hidden="true">
            <Icon />
            <span>{clip.label}</span>
          </span>
        )}
      </Button>
      {trimHandles}
    </div>
  );
}

export default function TvSequenceTimeline({
  node,
  mobile,
  clips = emptySequence,
  preview,
  onSave,
}: {
  node: TvNode;
  mobile: boolean;
  clips?: readonly SequenceClip[];
  preview?: HTMLDivElement;
  onSave: (file: EditedFile) => Promise<void>;
}) {
  const { editable, changeGraph } = useTvEditor();
  const { durations, pending, unavailable } = useSequenceDurations(clips);
  const segments = useMemo(() => placeSequence(clips, durations), [clips, durations]);
  const byId = useMemo(() => new Map(segments.map((clip) => [clip.id, clip])), [segments]);
  const video = useRef<HTMLVideoElement>(null);
  const getVideo = useCallback(() => video.current, []);
  const playback = useTvSequencePlayback(segments, getVideo);
  const { active, time, duration } = playback;
  const canReorder = editable && segments.length > 1;
  const rail = useRef<HTMLDivElement>(null);
  const timeline = useRef<TimelineState>(null);
  const scrubbing = useRef(false);
  const reorder = useRef<string | undefined>(undefined);
  const followEdit = useRef(false);
  const pan = useRef<{ id: number; x: number; y: number; offset: number; moved: boolean } | null>(
    null,
  );
  const ignoreRulerClick = useRef(false);
  const [width, setWidth] = useState(0);
  const [offset, setOffset] = useState(0);
  const [insertAt, setInsertAt] = useState<number>();
  const [drop, setDrop] = useState(0);
  const [trim, setTrim] = useState<{ id: string; side: TrimSide; value: number }>();
  const seconds = duration || 1;
  const pixelsPerSecond = Math.max(
    Math.min(36, 12_000 / seconds),
    (width - gutter * 2) / Math.max(1, seconds),
  );
  const interval = scaleInterval(pixelsPerSecond);
  const maxScroll = Math.max(0, seconds * pixelsPerSecond + gutter * 2 - width);
  // 窄屏滚到末尾时，给最后一格的文字和播放头保留与起点相同的边距。
  const lastTick = seconds + (maxScroll > 0 ? gutter / pixelsPerSecond : 0);
  const scaleCount = Math.max(1, Math.ceil(lastTick / interval));
  const rowHeight = width < 640 ? 48 : 64;
  const visibleVideos = segments.filter(
    (clip) =>
      clip.media.video &&
      (clip.duration * pixelsPerSecond > 80 || clip.inMs > 0 || clip.outMs != null) &&
      clip.end * pixelsPerSecond >= offset - 80 &&
      clip.start * pixelsPerSecond <= offset + width + 80,
  );
  const framesFor = useSequenceFrames(visibleVideos);
  const rows = useMemo<TimelineRows>(
    () => makeTimelineRows(segments, canReorder, drop),
    [segments, canReorder, drop],
  );

  useLayoutEffect(() => {
    const element = rail.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    rail.current?.querySelectorAll<HTMLElement>('.ReactVirtualized__Grid').forEach((grid) => {
      grid.tabIndex = -1;
    });
  }, [width]);

  const elapsed = durationLabel(Math.floor(time + 0.001) * 1000);
  const preciseTime = trimPosition(time * 1000);
  const total = durationLabel(duration * 1000);

  useLayoutEffect(() => {
    const marker = rail.current?.querySelector<HTMLDivElement>('.timeline-editor-cursor');
    const grip = marker?.querySelector<HTMLDivElement>(cursorSelector);
    if (marker && grip) {
      marker.dataset.time = preciseTime;
      grip.tabIndex = duration ? 0 : -1;
      grip.setAttribute('role', 'slider');
      grip.setAttribute('aria-label', t('mediaPreview.playbackPosition'));
      grip.setAttribute('aria-valuemin', '0');
      grip.setAttribute('aria-valuemax', String(duration));
      grip.setAttribute('aria-valuenow', time.toFixed(3));
      grip.setAttribute('aria-valuetext', t('mediaPreview.of', preciseTime, total));
    }
    if (!scrubbing.current) timeline.current?.setTime(time);
    if (playback.playing || followEdit.current) {
      followEdit.current = false;
      const x = gutter + time * pixelsPerSecond;
      if (x < offset + 12 || x > offset + width - 18) {
        timeline.current?.setScrollLeft(Math.min(maxScroll, Math.max(0, x - width / 2)));
      }
    }
  }, [
    duration,
    maxScroll,
    offset,
    pixelsPerSecond,
    playback.playing,
    preciseTime,
    time,
    total,
    width,
  ]);

  function seek(seconds: number) {
    playback.pause();
    playback.seek(seconds);
  }

  function revealTime(seconds: number) {
    const x = gutter + Math.min(duration, Math.max(0, seconds)) * pixelsPerSecond;
    if (x < offset + 12 || x > offset + width - 18) {
      timeline.current?.setScrollLeft(Math.min(maxScroll, Math.max(0, x - width / 2)));
    }
  }

  function commitOrder(ranked: SequenceSegment[]) {
    if (!canReorder || ranked.every(({ id }, index) => segments[index].id === id)) return;
    playback.pause();
    followEdit.current = true;
    changeGraph((graph) =>
      updateSequenceTrack(graph, node.id, (track) => {
        const ranges = new Map(track.map((clip) => [clip.id, clip]));
        if (ranked.some(({ id }) => !ranges.has(id))) return track;
        // 只交换可播放片段的位置，保留尚未就绪的输入。
        let index = 0;
        return track.map((clip) => (byId.has(clip.id) ? ranges.get(ranked[index++].id)! : clip));
      }),
    );
  }

  const cut = active ? Math.round(active.inMs + (time - active.start) * 1000) : 0;
  const canSplit =
    editable &&
    !trim &&
    !!active &&
    Math.max(clips.length, node.sequenceClips?.length ?? 0) < maximumSequenceClips &&
    cut - active.inMs >= minimumClipMs &&
    active.sourceEndMs - cut >= minimumClipMs;

  function split() {
    if (!active || !canSplit) return;
    const id = createRequestId();
    playback.pause();
    changeGraph((graph) =>
      updateSequenceTrack(graph, node.id, (track) => {
        const index = track.findIndex((clip) => clip.id === active.id);
        if (index < 0) return track;
        const clip = track[index];
        return track.toSpliced(index, 1, { ...clip, outMs: cut }, { ...clip, id, inMs: cut });
      }),
    );
    playback.seekSource({ ...active, id, inMs: cut }, cut);
  }

  function commitTrim(clip: SequenceSegment, side: TrimSide, value?: number) {
    setTrim(undefined);
    const limits = trimLimits(clip, side);
    if (!editable || value === undefined || value === limits.value) {
      playback.restoreFrame();
      return;
    }
    const patch =
      side === 'head'
        ? { inMs: value }
        : {
            outMs: value === clip.sourceDurationMs ? null : value,
          };
    playback.pause();
    followEdit.current = true;
    changeGraph((graph) =>
      updateSequenceTrack(graph, node.id, (track) => {
        const index = track.findIndex(({ id }) => id === clip.id);
        return index < 0 ? track : track.toSpliced(index, 1, { ...track[index], ...patch });
      }),
    );
    const changed = { ...clip, ...patch, sourceEndMs: side === 'tail' ? value : clip.sourceEndMs };
    playback.seekSource(changed, side === 'tail' ? value - 1 : value);
  }

  function insertion(clip: SequenceSegment, start: number) {
    const rest = segments.filter(({ id }) => id !== clip.id);
    const leadingEdge = start < clip.start ? start : start + clip.duration;
    const n = rest.findIndex((entry) => leadingEdge < entry.start + entry.duration / 2);
    return { rest, index: n < 0 ? rest.length : n };
  }

  function seekByKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLElement) || !event.target.matches(cursorSelector)) return;
    const step = event.shiftKey ? 1 : 0.25;
    const targets: Record<string, number> = {
      ArrowLeft: time - step,
      ArrowRight: time + step,
      Home: 0,
      End: duration,
    };
    if (!(event.key in targets)) return;
    event.preventDefault();
    seek(targets[event.key]);
    revealTime(targets[event.key]);
  }

  function beginPan(event: PointerEvent<HTMLDivElement>) {
    ignoreRulerClick.current = false;
    if (
      event.pointerType !== 'touch' ||
      !(event.target instanceof Element) ||
      !event.target.closest(rulerSelector)
    )
      return;
    pan.current = { id: event.pointerId, x: event.clientX, y: event.clientY, offset, moved: false };
  }

  function movePan(event: PointerEvent<HTMLDivElement>) {
    const gesture = pan.current;
    if (gesture?.id !== event.pointerId) return;
    const dx = event.clientX - gesture.x;
    if (!gesture.moved && (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(event.clientY - gesture.y)))
      return;
    gesture.moved = true;
    timeline.current?.setScrollLeft(Math.min(maxScroll, Math.max(0, gesture.offset - dx)));
  }

  function endPan(event: PointerEvent<HTMLDivElement>) {
    const gesture = pan.current;
    if (gesture?.id !== event.pointerId) return;
    pan.current = null;
    ignoreRulerClick.current = true;
    if (gesture.moved || event.type !== 'pointerup') return;
    const left = event.currentTarget.getBoundingClientRect().left;
    seek((event.clientX - left + offset - gutter) / pixelsPerSecond);
  }

  const title = materialLabel(node);
  const TitleIcon = kindIcons.sequence;
  const poster = active && cardThumbnail(active.media, 560)?.src;
  const error = t('tv.sequence.unavailable');
  const trimmed = trim && byId.get(trim.id);
  const trimTime =
    trimmed &&
    trim &&
    (trim.side === 'head'
      ? trimmed.start + (trim.value - trimmed.inMs) / 1000
      : trimmed.end + (trim.value - trimmed.sourceEndMs) / 1000);

  const exportVideo = editable && (
    <TvSequenceExportDialog
      name={materialLabel(node)}
      segments={segments}
      mobile={mobile}
      disabled={!segments.length || pending || unavailable || segments.length !== clips.length}
      pause={playback.pause}
      onSave={onSave}
    />
  );
  const trimControls = {
    pixelsPerSecond,
    disabled: playback.playing,
    preview: trim,
    onBegin: playback.pause,
    onPreview(clip: SequenceSegment, side: TrimSide, value: number) {
      setTrim({ id: clip.id, side, value });
      playback.previewFrame(side === 'tail' ? value - 1 : value);
    },
    onFinish: commitTrim,
  };

  return (
    <section
      className="tv-sequence-dock ui-floating"
      aria-label={t('tv.sequence.timeline')}
      onKeyDown={(event) => {
        if (
          canSplit &&
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          !event.shiftKey &&
          event.key.toLowerCase() === 'b'
        ) {
          event.preventDefault();
          split();
        }
      }}
    >
      {preview &&
        active &&
        createPortal(
          playback.failed ? (
            <p className="tv-material-empty" role="status">
              {error}
            </p>
          ) : active.media.video ? (
            <PreviewVideo
              key={active.media.video}
              ref={video}
              src={active.media.video}
              poster={poster}
              preload="auto"
              muted={playback.muted}
              aria-label={active.label}
              data-sequence-clip={active.id}
              data-sequence-source={active.media.video}
              onLoadedMetadata={(event) => playback.loaded(event.currentTarget)}
              onEnded={playback.ended}
              onError={playback.mediaError}
            />
          ) : (
            <img
              key={active.id}
              src={poster ?? active.media.src}
              alt={active.label}
              data-sequence-clip={active.id}
              draggable={false}
              onError={playback.mediaError}
            />
          ),
          preview,
        )}
      <header className="tv-sequence-toolbar" data-action-menu={mobile && editable}>
        <div className="tv-sequence-heading">
          <h2 title={title}>
            <TitleIcon />
            <span>{title}</span>
          </h2>
          {editable && (
            <IconButton
              label={t('tv.sequence.split')}
              aria-keyshortcuts="Control+B Meta+B"
              disabled={!canSplit}
              onClick={split}
            >
              <ScissorsIcon />
            </IconButton>
          )}
        </div>
        <div className="tv-sequence-transport">
          <span aria-hidden="true">{elapsed}</span>
          <PlayPauseButton
            paused={!playback.playing}
            disabled={!duration || !preview}
            onClick={playback.toggle}
          />
          <span className="tv-sequence-total" aria-hidden="true">
            {total}
          </span>
        </div>
        <div className="tv-sequence-tools">
          {!mobile && exportVideo}
          <PlaybackMuteButton
            muted={playback.muted}
            disabled={!segments.some(({ media }) => media.video)}
            onClick={playback.toggleMute}
          />
          {mobile && editable && (
            <Popover.Root>
              <Popover.Trigger asChild>
                <IconButton label={t('tv.nodeActions')}>
                  <DotsHorizontalIcon />
                </IconButton>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content side="top" align="end" sideOffset={4} collisionPadding={12}>
                  <NodeActions node={node} />
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
          )}
        </div>
      </header>
      {mobile && editable && active && (
        <div className="tv-sequence-trim-controls">
          <SequenceTrimHandles {...trimControls} clip={active} docked />
          {exportVideo}
        </div>
      )}
      {(pending || unavailable || segments.length < clips.length) && (
        <p className="tv-sequence-status" role="status">
          {t(pending ? 'tv.sequence.readingDuration' : 'tv.sequence.unavailable')}
        </p>
      )}
      <div
        className="tv-sequence-rail"
        ref={rail}
        onKeyDown={seekByKey}
        onPointerDown={beginPan}
        onPointerMove={movePan}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onClickCapture={(event) => {
          if (
            ignoreRulerClick.current &&
            event.target instanceof Element &&
            event.target.closest(rulerSelector)
          ) {
            event.preventDefault();
            event.stopPropagation();
            ignoreRulerClick.current = false;
          }
        }}
      >
        {width > 0 && (
          <Timeline
            ref={timeline}
            style={{ width: '100%', height: rowHeight + 48 }}
            editorData={rows}
            effects={effects}
            startLeft={gutter}
            rowHeight={rowHeight}
            scale={interval}
            scaleWidth={pixelsPerSecond * interval}
            scaleSplitCount={4}
            minScaleCount={scaleCount}
            maxScaleCount={scaleCount}
            autoScroll
            autoReRender={false}
            getScaleRender={(seconds) => (seconds <= duration ? durationLabel(seconds * 1000) : '')}
            getActionRender={(action) => {
              const clip = byId.get(action.id);
              if (!clip) return null;
              return (
                <Filmstrip
                  clip={clip}
                  frames={framesFor(clip)}
                  pixels={clip.duration * pixelsPerSecond}
                  active={clip.id === active?.id}
                  onLocate={() => {
                    seek(clip.start);
                    revealTime(clip.start);
                  }}
                  onMove={
                    canReorder
                      ? (step) => {
                          const from = segments.indexOf(clip);
                          const to = from + step;
                          if (to < 0 || to >= segments.length) return;
                          const ranked = segments.toSpliced(from, 1);
                          ranked.splice(to, 0, clip);
                          commitOrder(ranked);
                        }
                      : undefined
                  }
                  trimHandles={
                    !mobile &&
                    editable &&
                    !playback.playing &&
                    clip.id === active?.id && <SequenceTrimHandles {...trimControls} clip={clip} />
                  }
                />
              );
            }}
            onClickActionOnly={(event, { action, time }) => {
              const clip = byId.get(action.id);
              if (event.detail && clip && !reorder.current)
                seek(Math.max(clip.start, Math.min(clip.end - 0.001, time)));
            }}
            onClickTimeArea={(seconds) => {
              seek(seconds);
              return false;
            }}
            onCursorDragStart={() => {
              scrubbing.current = true;
              playback.pause();
            }}
            onCursorDrag={playback.seek}
            onCursorDragEnd={(seconds) => {
              scrubbing.current = false;
              seek(seconds);
            }}
            onScroll={({ scrollLeft }) => setOffset(scrollLeft)}
            onActionMoveStart={({ action }) => {
              reorder.current = action.id;
              playback.pause();
            }}
            onActionMoving={({ action, start }) => {
              const clip = byId.get(action.id);
              if (!clip) return false;
              const { rest, index } = insertion(clip, start);
              setInsertAt(rest[index]?.start ?? duration);
            }}
            onChange={(rows) => {
              const moved = rows[0]?.actions.find(({ id }) => id === reorder.current);
              const clip = moved && byId.get(moved.id);
              if (moved && clip) {
                const { rest, index } = insertion(clip, moved.start);
                commitOrder(rest.toSpliced(index, 0, clip));
              }
              return false;
            }}
            onActionMoveEnd={() => {
              reorder.current = undefined;
              setInsertAt(undefined);
              // 拖放组件会就地改写时间，原顺序也要重新生成紧贴的时间段。
              setDrop((previous) => previous + 1);
            }}
          />
        )}
        {insertAt !== undefined && (
          <span
            className="tv-sequence-insertion"
            aria-hidden="true"
            style={{ left: gutter + insertAt * pixelsPerSecond - offset }}
          />
        )}
        {trim && trimTime !== undefined && (
          <span
            className="tv-sequence-trim-marker"
            aria-hidden="true"
            style={{ left: gutter + trimTime * pixelsPerSecond - offset }}
          >
            <span>{trimPosition(trim.value)}</span>
          </span>
        )}
      </div>
    </section>
  );
}

function makeTimelineRows(
  segments: SequenceSegment[],
  movable: boolean,
  revision: number,
): TimelineRows {
  return [
    {
      id: 'sequence-' + revision,
      actions: segments.map(({ id, start, end }) => ({
        id,
        start,
        end,
        effectId: 'clip',
        flexible: false,
        movable,
      })),
    },
  ];
}
