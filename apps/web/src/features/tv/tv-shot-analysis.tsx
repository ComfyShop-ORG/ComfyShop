import {
  useCallback,
  useMemo,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import {
  CameraIcon,
  TrackPreviousIcon,
  TrackNextIcon,
  SpeakerLoudIcon,
  ScissorsIcon,
  VideoIcon,
  CheckIcon,
  Link2Icon,
} from '@radix-ui/react-icons';
import { MediaMasonry, type MediaRendererProps } from '@comfyshop/media';
import { Button, Checkbox, FieldHelp, IconButton, ProgressBar, TextArea } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { useWorkspace } from '../../app/use-workspace';
import { PlayPauseButton } from '../../components/media-player';
import { useAction } from '../../components/use-action';
import { useNotify } from '../../components/notify';
import { timeLabel } from '../media-editor/clip-range';
import { EditorWindowActions } from '../media-editor/editor-loading';
import { assetEditSource, type EditorSession } from '../media-editor/media-edit';
import { useClipEnd, useVideoPosition } from '../media-editor/video-timeline';
import {
  analyzeShots,
  extractReference,
  insertShots,
  shotRange,
  shotTextLimit,
  type ShotSource,
} from './shot-analysis';
import {
  detectShots,
  frameIndex,
  newShot,
  shotFrames,
  shotThumbnail,
  type Scan,
  type Shot,
} from './shot-detection';
import { ShotFilmstrip, ShotScale, ShotThumbnail, useShotThumbnails } from './tv-shot-filmstrip';
import { useTvEditor } from './tv-context';
import { materialFor } from './tv-graph';

type ShotCardData = Shot & {
  active: boolean;
  seek: (at: number) => void;
  times: number[];
  reader: ReturnType<typeof useShotThumbnails>;
  toggle: () => void;
  disabled: boolean;
};

function ShotCard({ data, index }: MediaRendererProps<ShotCardData>) {
  const name = t('tv.shotNumber', index + 1);
  return (
    <div className="tv-shot-card" data-active={data.active}>
      <Checkbox
        aria-label={t('tv.shotPick', name)}
        checked={data.selected}
        disabled={data.disabled}
        onCheckedChange={data.toggle}
      />
      <Button
        className="tv-shot-heading"
        variant="ghost"
        aria-label={name}
        aria-pressed={data.active}
        onClick={() => data.seek(data.start)}
      >
        <strong>
          {name} {data.text.trim() && <CheckIcon aria-label={t('tv.shotReady')} />}
        </strong>
        <small>{shotRange(data)}</small>
      </Button>
      <div className="tv-shot-stills">
        {shotFrames(data, data.times).previews.map((time) => (
          <ShotThumbnail
            key={time}
            reader={data.reader}
            time={time}
            seek={data.seek}
            image={time === data.start ? data.image : undefined}
          />
        ))}
      </div>
      <span className="tv-shot-summary">
        {data.text.trim() || t('tv.shotDuration', (data.end - data.start).toFixed(2))}
      </span>
    </div>
  );
}

const references = [
  { kind: 'frame', label: 'tv.shotFrame', Icon: CameraIcon },
  { kind: 'clip', label: 'tv.shotClip', Icon: VideoIcon },
  { kind: 'audio', label: 'tv.shotAudio', Icon: SpeakerLoudIcon },
] as const;

export default function TvShotAnalysis({
  source,
  sourceId,
  view,
  close,
  onSave,
  reveal,
}: EditorSession & { source: ShotSource; sourceId: string; reveal: (id: string) => void }) {
  const { api, state } = useWorkspace();
  const editor = useTvEditor();
  const node = editor.graph.nodes.find((n) => n.id === sourceId);
  const material = node && materialFor(node, editor.data);
  const item = material && 'item' in material ? material.item : undefined;
  const [original] = useState(item?.id);
  const available =
    !!item && item.id === original && assetEditSource(item)?.src === source.src && editor.editable;
  const player = useRef<HTMLVideoElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const [portrait, setPortrait] = useState(false);
  const [duration, setDuration] = useState(0);
  const { position, setPosition, playing, events } = useVideoPosition(player);
  const [scan, setScan] = useState<Scan>();
  const [detail, setDetail] = useState(false);
  const [zoom, setZoom] = useState(1);
  const reader = useShotThumbnails(source.src, duration, scan);
  const [percent, setPercent] = useState(0);
  const [failed, setFailed] = useState('');
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const [job, setJob] = useState<'analysis' | 'export' | 'saving'>();
  const task = useRef<AbortController | null>(null);
  const action = useAction();
  const notify = useNotify();
  const busy = action.busy;
  const { shots, times, starts, selected, remaining } = useMemo(() => {
    const shots = scan?.shots ?? [];
    const checked = shots.filter((s) => s.selected);
    return {
      shots,
      times: scan?.times ?? [],
      starts: shots.map((s) => s.start),
      selected: checked.length,
      remaining: checked.filter((s) => !s.text.trim()).length,
    };
  }, [scan]);
  const frame = frameIndex(times, position);
  const index = frameIndex(starts, position);
  const current = shots[index];
  const local = detail && current ? shotFrames(current, times) : undefined;
  useEffect(() => {
    if (!index) scrollRoot?.scrollTo({ top: 0 });
  }, [index, scrollRoot]);
  const [until, setUntil] = useState(0);
  const endFrame = times[frameIndex(times, until - 0.00001)] ?? 0;
  useClipEnd(player, playing, until, scan?.sampled ? Math.max(0, until - 0.001) : endFrame);
  useEffect(() => {
    if (!duration || !available) return;
    const controller = new AbortController();
    void detectShots(source.src, duration, controller.signal, setPercent).then(
      (result) => {
        if (!controller.signal.aborted) setScan(result);
      },
      () => {
        if (!controller.signal.aborted) setFailed(t('mediaEdit.frameFailed'));
      },
    );
    return () => controller.abort();
  }, [source.src, duration, available]);
  useEffect(() => () => task.current?.abort(), [available, state.canUseTvAssistant]);

  const seek = useCallback(
    (at: number) => {
      const video = player.current;
      if (!video || !duration) return;
      video.pause();
      setUntil(0);
      video.currentTime = Math.max(0, Math.min(at, duration - 0.00001));
      setPosition(video.currentTime);
    },
    [duration, setPosition],
  );
  const jumpFromCard = useCallback(
    (time: number) => {
      seek(time);
      main.current?.scrollTo({ top: 0 });
    },
    [seek],
  );
  function step(by: number) {
    const at = times[frame + by];
    if (at !== undefined) seek(at);
  }
  function play() {
    const video = player.current;
    if (!video || !current) return;
    if (!video.paused) return video.pause();
    if (
      position >= current.end - 0.001 ||
      (until === current.end && frame === frameIndex(times, current.end - 0.00001))
    )
      video.currentTime = current.start;
    setUntil(current.end);
    void video.play().catch(() => notify(t('mediaEdit.videoUnsupported')));
  }
  function onKeyDown(event: KeyboardEvent) {
    if (
      !scan ||
      busy ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      !(event.target instanceof Element) ||
      event.target.closest('textarea,input,[contenteditable="true"],.tv-shot-scale')
    )
      return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      step(event.key === 'ArrowLeft' ? -1 : 1);
    } else if (event.key === ' ' && !event.target.closest('button')) {
      event.preventDefault();
      play();
    }
  }
  useImperativeHandle(view.commands, () => ({ busy, canCancel: job !== 'saving', onKeyDown }));

  const change = useCallback((update: (s: Shot, i: number) => Shot) => {
    setScan((old) => old && { ...old, shots: old.shots.map(update) });
  }, []);
  // 播放时仅在切换镜头或修改数据后重建卡片列表。
  const cards = useMemo(
    () =>
      shots.map((s, i) => ({
        ...s,
        active: i === index,
        disabled: busy,
        seek: jumpFromCard,
        times,
        reader,
        toggle: () =>
          change((other, j) => (i === j ? { ...other, selected: !other.selected } : other)),
      })),
    [shots, index, busy, times, reader, jumpFromCard, change],
  );
  // 校正边界后保留用户的文字，新区间不再标成用旧样本分析过。
  const cut = scan?.sampled ? position : times[frame];
  const canSplit = current && cut > current.start + 0.00001 && cut < current.end - 0.00001;
  function split() {
    const video = player.current;
    if (!scan || !video || !canSplit || video.seeking) return;
    const after = newShot(
      cut,
      current.end,
      shotThumbnail(video, video.videoWidth, video.videoHeight),
    );
    const next = shots.slice();
    next.splice(
      index,
      1,
      { ...current, end: cut, samples: undefined },
      { ...after, selected: current.selected },
    );
    setScan({ ...scan, shots: next });
    seek(cut);
  }
  function merge() {
    if (!index || !scan) return;
    const previous = shots[index - 1];
    const text = [previous.text, current.text].filter(Boolean).join('\n');
    if (text.length > shotTextLimit) return notify(t('tv.textTooLong'));
    const next = shots.slice();
    next.splice(index - 1, 2, {
      ...previous,
      end: current.end,
      selected: previous.selected || current.selected,
      text,
      samples: undefined,
    });
    setScan({ ...scan, shots: next });
    seek(previous.start);
  }

  function run(kind: 'analysis' | 'export', work: (signal: AbortSignal) => Promise<void>) {
    void action.run(async () => {
      const controller = new AbortController();
      task.current = controller;
      setJob(kind);
      setPercent(0);
      player.current?.pause();
      try {
        await work(controller.signal);
      } catch (error) {
        if (!controller.signal.aborted)
          throw error instanceof Error && error.message
            ? error
            : new Error(t(kind === 'analysis' ? 'tv.assistantFailed' : 'mediaEdit.saveFailed'));
      } finally {
        task.current = null;
        setJob(undefined);
      }
    });
  }
  function analyze() {
    if (!node || !item || !scan || !available || !state.canUseTvAssistant || !remaining) return;
    run('analysis', (signal) =>
      analyzeShots(api, editor, source, node, item.id, scan, signal, (result, samples) => {
        change((s, i) =>
          result.has(i + 1) ? { ...s, text: result.get(i + 1)!, samples: samples.get(i + 1) } : s,
        );
      }),
    );
  }
  function extract(kind: (typeof references)[number]['kind']) {
    const video = player.current;
    if (!video || !current || !available) return;
    run('export', async (signal) => {
      const file = await extractReference(kind, video, source, current, signal, (ratio) =>
        setPercent(Math.round(ratio * 100)),
      );
      signal.throwIfAborted();
      setJob('saving');
      await onSave([file], 'create');
      if (!signal.aborted) notify(t('tv.shotSaved'));
    });
  }
  function write() {
    if (!node || !available || !selected || remaining) return;
    void action.run(() => {
      const { next, groupId } = insertShots(editor, editor.graph, node, shots);
      editor.changeGraph((graph) => {
        if (graph !== editor.graph) throw new Error(t('tv.assistantChanged'));
        return next;
      });
      reveal(groupId);
      close();
      return Promise.resolve();
    });
  }

  const error = !available ? t('tv.assistantChanged') : failed;
  const loading = !duration || !!error;
  const title = t('tv.shots');
  return (
    <>
      <div
        className="media-edit-shell tv-shots"
        data-portrait={portrait}
        hidden={loading}
        inert={loading || undefined}
      >
        <header className="ui-action-row media-edit-heading">
          <div className="ui-action-row">
            <strong>{title}</strong>
            <FieldHelp label={t('common.fieldHelp', title)} help={t('tv.shotsNotice')} />
            {scan && (
              <span className="tv-shots-mode">
                {local
                  ? t(
                      scan.sampled ? 'tv.shotSampleCount' : 'tv.shotFrameCount',
                      frame - local.first + 1,
                      local.count,
                    )
                  : t(scan.sampled ? 'tv.shotsSampled' : 'tv.shotsFull', times.length)}
              </span>
            )}
          </div>
          <div className="media-edit-actions">
            <EditorWindowActions {...view} close={close} disabled={job === 'saving'} />
          </div>
        </header>
        <div className="tv-shot-main" ref={main}>
          <section className="tv-shot-player">
            <div className="media-edit-video">
              <video
                src={source.src}
                playsInline
                preload="auto"
                poster={source.preview}
                ref={player}
                onLoadedMetadata={(e) => {
                  const video = e.currentTarget;
                  if (
                    Number.isFinite(video.duration) &&
                    video.duration > 0 &&
                    video.videoWidth &&
                    video.videoHeight
                  ) {
                    video.style.setProperty(
                      '--tv-shot-aspect',
                      String(video.videoWidth / video.videoHeight),
                    );
                    setPortrait(video.videoHeight > video.videoWidth);
                    setDuration(video.duration);
                  } else setFailed(t('mediaEdit.videoUnsupported'));
                }}
                {...events}
                onError={() => setFailed(t('mediaEdit.videoUnsupported'))}
              />
            </div>
            {scan && current && (
              <>
                <div className="media-edit-console" onKeyDownCapture={onKeyDown}>
                  <ShotFilmstrip
                    reader={reader}
                    scan={scan}
                    index={index}
                    detail={detail}
                    zoom={zoom}
                    duration={duration}
                    position={position}
                    seek={seek}
                    pause={() => player.current?.pause()}
                  />
                  <div className="ui-action-row media-edit-transport ui-toolbar">
                    <div className="ui-action-row tv-shot-transport">
                      <IconButton
                        label={t(scan.sampled ? 'tv.shotPrevSample' : 'tv.shotPrev')}
                        disabled={!frame}
                        onClick={() => step(-1)}
                      >
                        <TrackPreviousIcon />
                      </IconButton>
                      <PlayPauseButton paused={!playing} onClick={play} />
                      <IconButton
                        label={t(scan.sampled ? 'tv.shotNextSample' : 'tv.shotNext')}
                        disabled={frame >= times.length - 1}
                        onClick={() => step(1)}
                      >
                        <TrackNextIcon />
                      </IconButton>
                      <output>
                        {timeLabel(position)} / {timeLabel(duration)}
                      </output>
                    </div>
                    <ShotScale
                      detail={detail}
                      sampled={scan.sampled}
                      toggle={setDetail}
                      zoom={zoom}
                      resize={setZoom}
                    />
                    <div className="ui-action-row">
                      <IconButton
                        responsiveLabel
                        size="small"
                        label={t('mediaEdit.addCut')}
                        disabled={busy || !canSplit}
                        onClick={split}
                      >
                        <ScissorsIcon />
                      </IconButton>
                      <IconButton
                        responsiveLabel
                        size="small"
                        label={t('tv.shotMerge')}
                        disabled={busy || !index}
                        onClick={merge}
                      >
                        <Link2Icon />
                      </IconButton>
                    </div>
                  </div>
                </div>
                <div className="tv-shot-notes">
                  <div className="ui-action-row ui-toolbar">
                    <strong>{t('tv.shotNumber', index + 1)}</strong>
                    <div className="ui-action-row">
                      {references.map(({ kind, label, Icon }) => (
                        <Button
                          key={kind}
                          size="small"
                          variant="ghost"
                          disabled={busy || (kind === 'audio' && source.media.hasAudio === false)}
                          onClick={() => extract(kind)}
                        >
                          <Icon />
                          {t(label)}
                        </Button>
                      ))}
                    </div>
                  </div>
                  <TextArea
                    rows={4}
                    key={current.id}
                    value={current.text}
                    disabled={busy}
                    maxLength={shotTextLimit}
                    aria-label={t('tv.shotNotes')}
                    placeholder={t('tv.shotPlaceholder')}
                    onChange={(e) => {
                      const text = e.target.value;
                      change((s, i) => (i === index ? { ...s, text } : s));
                    }}
                  />
                  {current.samples && (
                    <div className="ui-action-row tv-shot-samples">
                      {t('tv.shotSamples')}
                      {current.samples.map((ms) => (
                        <Button
                          key={ms}
                          size="small"
                          variant="ghost"
                          onClick={() => seek(ms / 1000)}
                        >
                          {timeLabel(ms / 1000)}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </section>
          {scan ? (
            <aside className="tv-shot-list">
              <div className="ui-action-row ui-toolbar">
                <strong>{t('tv.shotCount', selected, shots.length)}</strong>
                <Button
                  size="small"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => change((s) => ({ ...s, selected: selected !== shots.length }))}
                >
                  {t(
                    selected === shots.length
                      ? 'executionPublicationBar.clearSelection'
                      : 'tv.shotAll',
                  )}
                </Button>
              </div>
              <div className="tv-shot-scroll" ref={setScrollRoot}>
                {scrollRoot && (
                  <MediaMasonry
                    items={cards}
                    label={title}
                    resetKey={sourceId + ':' + shots.length}
                    initialItemId={current?.id}
                    scrollRoot={scrollRoot}
                    render={ShotCard}
                    columns={1}
                    itemHeightEstimate={144}
                  />
                )}
              </div>
            </aside>
          ) : (
            <div className="tv-shot-pending" role="status">
              <span>{t('tv.shotScanning', percent)}</span>
              <ProgressBar value={percent} label={title} />
            </div>
          )}
        </div>
        {scan && (
          <footer className="ui-action-row ui-toolbar tv-shot-footer">
            {action.error ? (
              <span role="alert" className="form-error">
                {action.error}
              </span>
            ) : (
              <span role="status">
                {job === 'saving'
                  ? t('mediaEdit.saving')
                  : job === 'export'
                    ? t('mediaEdit.exporting') + ' ' + percent + '%'
                    : job === 'analysis'
                      ? t('tv.shotAnalyzing', selected - remaining, selected)
                      : !state.canUseTvAssistant
                        ? t('tv.describeUnavailable')
                        : scan.sampled
                          ? t('tv.shotWarning')
                          : t('tv.shotLocal')}
              </span>
            )}
            <div className="ui-action-row">
              {job ? (
                <Button disabled={job === 'saving'} onClick={() => task.current?.abort()}>
                  {t('taskState.stop')}
                </Button>
              ) : (
                remaining > 0 && (
                  <Button
                    variant="primary"
                    disabled={!state.canUseTvAssistant || busy}
                    onClick={analyze}
                  >
                    {t('tv.shotAnalyze', remaining)}
                  </Button>
                )
              )}
              <Button
                variant={remaining ? 'secondary' : 'primary'}
                disabled={busy || !!remaining || !selected}
                onClick={write}
              >
                {t('tv.shotWrite', selected)}
              </Button>
            </div>
          </footer>
        )}
      </div>
      {loading && view.loading(error)}
    </>
  );
}
