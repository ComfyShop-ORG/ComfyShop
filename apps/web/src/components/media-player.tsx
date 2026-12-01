import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { Ref, SyntheticEvent } from 'react';
import { flushSync } from 'react-dom';
import {
  OpenInNewWindowIcon,
  PauseIcon,
  PlayIcon,
  SpeakerLoudIcon,
  SpeakerOffIcon,
} from '@radix-ui/react-icons';
import { IconButton, TrackSlider } from '@comfyshop/ui';
import { Container, Hotkey } from '@videojs/react';
import { Audio, AudioPlayer, usePlayer as useAudioPlayer } from '@videojs/react/audio';
import { Video, VideoPlayer as Player, usePlayer as useVideoPlayer } from '@videojs/react/video';
import { t } from '../app/i18n.ts';
import { durationLabel } from './generation-stage';
import { useNotify } from './notify';
import { usePictureInPicture, useSystemPlayback } from './system-media';

const dialogSelector = '[role="dialog"], [role="alertdialog"]';
const spaceConsumers =
  "button, a[href], input, select, textarea, summary, audio, [contenteditable]:not([contenteditable='false']), [role=button], [role=slider]";
const waveformWidth = 96;
const waveformHeight = 24;

type InteractiveVideoProps = {
  mode?: 'controls';
  src: string;
  name: string;
  poster?: string;
  width?: number | null;
  height?: number | null;
  /** true 为静音自动播放，尊重减少动态效果设置。sound 由打开预览的操作直接触发。 */
  autoPlay?: boolean | 'sound';
  /** 一个弹框有一份主视频时，空格也可在弹框的非控件区域使用。 */
  keyboardScope?: 'player' | 'dialog';
  /** 当前播放位置，单位为毫秒。 */
  onPosition?: (milliseconds: number) => void;
};

type VideoClipProps = {
  mode: 'clip';
  src: string;
  className?: string;
  visible?: boolean;
  onPlaying?: () => void;
  onUnavailable?: () => void;
};

function playbackState(state: {
  duration: number;
  currentTime: number;
  paused: boolean;
  muted: boolean;
}) {
  return {
    duration: Number.isFinite(state.duration) ? Math.round(state.duration * 1000) : 0,
    position: Math.round(state.currentTime * 1000),
    paused: state.paused,
    muted: state.muted,
  };
}

function waveformPath(peaks: readonly number[], columns: number) {
  const count = Math.min(columns, peaks.length);
  const center = waveformHeight / 2;
  return Array.from({ length: count }, (_, index) => {
    const start = Math.floor((index * peaks.length) / count);
    const end = Math.floor(((index + 1) * peaks.length) / count);
    const peak = Math.max(...peaks.slice(start, end));
    const height = Math.max(1, Math.round(Math.sqrt(peak / 100) * (center - 1)));
    const x = ((index + 0.5) * waveformWidth) / count;
    return `M${x},${center - height}V${center + height}`;
  }).join('');
}

function AudioWaveform({ peaks, progress }: { peaks: readonly number[]; progress: number }) {
  const gradient = useId();
  const paths = useMemo(
    () => ({
      compact: waveformPath(peaks, 28),
      detail: waveformPath(peaks, 60),
      wide: waveformPath(peaks, 160),
    }),
    [peaks],
  );
  return (
    <svg
      className="playback-waveform"
      viewBox={`0 0 ${waveformWidth} ${waveformHeight}`}
      preserveAspectRatio="none"
      fill="none"
      stroke={progress > 0 ? `url(#${gradient})` : 'currentColor'}
      aria-hidden="true"
    >
      {progress > 0 && (
        <defs>
          <linearGradient id={gradient} x2={waveformWidth} gradientUnits="userSpaceOnUse">
            <stop offset={progress} stopColor="var(--color-media-accent)" />
            <stop offset={progress} stopColor="currentColor" />
          </linearGradient>
        </defs>
      )}
      <path className="playback-waveform-detail" d={paths.detail} />
      <path className="playback-waveform-compact" d={paths.compact} />
      <path className="playback-waveform-wide" d={paths.wide} />
    </svg>
  );
}

function PlaybackControls({
  duration,
  position,
  paused,
  muted,
  className = '',
  primaryPlay = false,
  inlineAudio = false,
  waveform,
  playButtonRef,
  pictureInPicture,
  onTogglePlayback,
  onToggleMute,
  onSeek,
}: ReturnType<typeof playbackState> & {
  className?: string;
  primaryPlay?: boolean;
  inlineAudio?: boolean;
  waveform?: readonly number[];
  playButtonRef?: Ref<HTMLButtonElement>;
  pictureInPicture?: { active: boolean; onToggle: () => void };
  onTogglePlayback: () => void;
  onToggleMute: () => void;
  onSeek: (milliseconds: number) => void;
}) {
  const size = primaryPlay ? 'large' : 'small';
  const canvasControl = inlineAudio ? 'nodrag nopan' : undefined;
  const elapsed = durationLabel(position);
  const total = durationLabel(duration);
  const seek = duration > 0 && (
    <TrackSlider
      className={inlineAudio ? 'playback-seek nodrag nopan nokey' : 'playback-seek'}
      label={t('mediaPreview.playbackPosition')}
      min={0}
      max={duration}
      step={50}
      value={Math.min(position, duration)}
      trackContent={
        inlineAudio && waveform?.length ? (
          <AudioWaveform peaks={waveform} progress={Math.min(position / duration, 1)} />
        ) : undefined
      }
      thumbProps={{
        'aria-valuetext': t('mediaPreview.of', elapsed, total),
      }}
      onValueChange={onSeek}
    />
  );
  const mute = (
    <IconButton
      label={muted ? t('mediaPreview.unmute') : t('mediaPreview.mute')}
      size={size}
      className={canvasControl}
      onClick={onToggleMute}
    >
      {muted ? <SpeakerOffIcon /> : <SpeakerLoudIcon />}
    </IconButton>
  );
  const play = (
    <IconButton
      ref={playButtonRef}
      label={paused ? t('mediaPreview.play') : t('mediaPreview.pause')}
      variant={primaryPlay || inlineAudio ? 'primary' : 'ghost'}
      size={size}
      className={canvasControl}
      aria-keyshortcuts="Space"
      onClick={onTogglePlayback}
    >
      {paused ? <PlayIcon /> : <PauseIcon />}
    </IconButton>
  );
  if (inlineAudio)
    return (
      <div className="audio-inline-player">
        <div className="audio-inline-track">{seek}</div>
        <div className="playback-controls audio-inline-controls">
          <span className="playback-time">{elapsed}</span>
          {play}
          <div className="audio-inline-end">
            {duration > 0 && <span className="playback-time">{total}</span>}
            {mute}
          </div>
        </div>
      </div>
    );

  return (
    <div className={`playback-controls ${className}`}>
      {play}
      {mute}
      {duration > 0 && (
        <div className="playback-position">
          {seek}
          <span className="playback-time">
            {elapsed} / {total}
          </span>
        </div>
      )}
      {pictureInPicture && (
        <IconButton
          label={t('mediaPreview.pictureInPicture')}
          aria-pressed={pictureInPicture.active}
          onClick={pictureInPicture.onToggle}
        >
          <OpenInNewWindowIcon />
        </IconButton>
      )}
    </div>
  );
}

type PlaybackTarget = {
  target: unknown;
  state: { paused: boolean };
  play: () => Promise<unknown>;
  pause: () => void;
};

function togglePlayback(player: PlaybackTarget) {
  if (!player.target) return;
  if (player.state.paused) void player.play().catch(() => undefined);
  else player.pause();
}

export type AudioControlsLayout = 'inline' | 'dialog';
type AudioPreviewProps = {
  src: string;
  name: string;
  durationMs?: number | null;
  controlsLayout?: AudioControlsLayout;
  waveform?: readonly number[];
};

export function AudioPreview(props: AudioPreviewProps) {
  return <AudioPreviewContent key={props.src} {...props} />;
}

function AudioPreviewContent({
  src,
  name,
  durationMs,
  controlsLayout,
  waveform,
}: AudioPreviewProps) {
  const [started, setStarted] = useState(false);
  const [position, setPosition] = useState(0);
  const [muted, setMuted] = useState(false);
  const play = useRef<HTMLButtonElement>(null);
  const duration = durationMs ?? 0;

  if (controlsLayout === 'inline' && !started)
    return (
      <div className="audio-preview" role="group" aria-label={name}>
        <PlaybackControls
          duration={duration}
          position={position}
          paused
          muted={muted}
          inlineAudio
          waveform={waveform}
          playButtonRef={play}
          onTogglePlayback={() => {
            const focused = play.current === play.current?.ownerDocument.activeElement;
            // 在同一次用户手势中挂载并启动播放，以兼容 Safari。
            flushSync(() => setStarted(true));
            if (focused) play.current?.focus({ preventScroll: true });
          }}
          onToggleMute={() => setMuted((value) => !value)}
          onSeek={setPosition}
        />
      </div>
    );

  return (
    <AudioPlayer>
      <InteractiveAudio
        src={src}
        name={name}
        durationMs={durationMs}
        controlsLayout={controlsLayout}
        waveform={waveform}
        autoPlay={started}
        startPosition={position < duration ? position : 0}
        startMuted={muted}
        playButtonRef={play}
      />
    </AudioPlayer>
  );
}

function InteractiveAudio({
  src,
  name,
  durationMs,
  controlsLayout,
  waveform,
  autoPlay,
  startPosition,
  startMuted,
  playButtonRef,
}: AudioPreviewProps & {
  autoPlay: boolean;
  startPosition: number;
  startMuted: boolean;
  playButtonRef: Ref<HTMLButtonElement>;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  useSystemPlayback(audio, name);
  const player = useAudioPlayer();
  const playback = useAudioPlayer(playbackState);
  const [unavailable, setUnavailable] = useState(false);

  useLayoutEffect(() => {
    const element = audio.current;
    if (!autoPlay || !element) return;
    if (startPosition) element.currentTime = startPosition / 1000;
    void element.play().catch(() => undefined);
    return () => element.pause();
  }, [autoPlay, startPosition]);

  return (
    <Container className="audio-preview" role="group" aria-label={name}>
      <Audio
        ref={audio}
        src={src}
        muted={startMuted}
        preload="metadata"
        onError={() => setUnavailable(true)}
      />
      {unavailable ? (
        <p className="form-hint" role="status">
          {t('mediaPreview.audioUnavailable')}
        </p>
      ) : (
        <>
          <Hotkey keys="Space" action="togglePaused" />
          <PlaybackControls
            {...playback}
            duration={playback.duration || durationMs || 0}
            position={playback.duration ? playback.position : startPosition}
            className={controlsLayout ? undefined : 'audio-controls'}
            primaryPlay={controlsLayout === 'dialog'}
            inlineAudio={controlsLayout === 'inline'}
            waveform={waveform}
            playButtonRef={playButtonRef}
            onTogglePlayback={() => togglePlayback(player)}
            onToggleMute={() => player.setMuted(!player.state.muted)}
            onSeek={(milliseconds) => void player.seek(milliseconds / 1000)}
          />
        </>
      )}
    </Container>
  );
}

/** 站内视频播放入口。短片模式用于卡片，挂载时静音播放一次。 */
export default function VideoPlayer(props: InteractiveVideoProps | VideoClipProps) {
  if (props.mode === 'clip') return <VideoClip {...props} />;
  return (
    <Player key={props.src}>
      <InteractiveVideo {...props} />
    </Player>
  );
}

function VideoClip({ src, className, visible, onPlaying, onUnavailable }: VideoClipProps) {
  const video = useRef<HTMLVideoElement>(null);
  const reportUnavailable = useEffectEvent(() => onUnavailable?.());
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    let active = true;
    element.src = src;
    void element.play().catch(() => {
      if (active) reportUnavailable();
    });
    return () => {
      active = false;
      element.pause();
      element.removeAttribute('src');
      element.load();
    };
  }, [src]);

  return (
    <Video
      ref={video}
      className={className}
      data-visible={visible}
      aria-hidden="true"
      muted
      playsInline
      preload="none"
      onPlaying={onPlaying}
      onError={onUnavailable}
    />
  );
}

function InteractiveVideo({
  src,
  name,
  poster,
  width,
  height,
  autoPlay = false,
  keyboardScope = 'player',
  onPosition,
}: InteractiveVideoProps) {
  const preview = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const pictureInPicture = usePictureInPicture(video);
  useSystemPlayback(video, name, poster);
  const notify = useNotify();
  const player = useVideoPlayer();
  const playback = useVideoPlayer(playbackState);
  const toggle = useCallback(() => togglePlayback(player), [player]);

  useLayoutEffect(() => {
    if (autoPlay !== 'sound') return;
    const element = video.current;
    if (!element) return;
    void element.play().catch(() => undefined);
    return () => element.pause();
  }, [autoPlay, src]);

  useEffect(() => {
    if (keyboardScope !== 'dialog') return;
    const container = preview.current;
    const dialog = container?.closest(dialogSelector);
    if (!container || !dialog) return;
    const ownerDocument = container.ownerDocument;
    // 播放器获得焦点时由 Video.js 处理。主视频也响应弹框标题等非控件区域的空格。
    const handleSpace = (event: KeyboardEvent) => {
      if (
        event.key !== ' ' ||
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        !(event.target instanceof Element) ||
        event.target.closest(dialogSelector) !== dialog ||
        container.contains(event.target) ||
        event.target.closest(spaceConsumers) ||
        container.closest('[aria-hidden="true"], [inert]') ||
        !container.getClientRects().length
      )
        return;
      event.preventDefault();
      if (!event.repeat) toggle();
    };
    ownerDocument.addEventListener('keydown', handleSpace);
    return () => ownerDocument.removeEventListener('keydown', handleSpace);
  }, [keyboardScope, toggle]);

  function reportPosition(event: SyntheticEvent<HTMLVideoElement>) {
    onPosition?.(Math.round(event.currentTarget.currentTime * 1000));
  }

  return (
    <Container ref={preview} className="video-preview" aria-label={name}>
      <Video
        ref={video}
        src={src}
        width={width ?? undefined}
        height={height ?? undefined}
        poster={poster || undefined}
        muted={autoPlay !== 'sound'}
        autoPlay={autoPlay === true && !matchMedia('(prefers-reduced-motion: reduce)').matches}
        loop
        playsInline
        onLoadedMetadata={reportPosition}
        onPause={reportPosition}
        onTimeUpdate={reportPosition}
        aria-label={name}
      />
      <Hotkey keys="Space" action="togglePaused" />
      <PlaybackControls
        {...playback}
        className="video-controls ui-glass ui-floating"
        pictureInPicture={
          pictureInPicture.available
            ? {
                active: pictureInPicture.active,
                onToggle: () =>
                  void pictureInPicture
                    .toggle()
                    .catch(() => notify(t('mediaPreview.pipUnavailable'))),
              }
            : undefined
        }
        onTogglePlayback={toggle}
        onToggleMute={() => player.setMuted(!player.state.muted)}
        onSeek={(next) => {
          void player.seek(next / 1000);
          onPosition?.(next);
        }}
      />
    </Container>
  );
}
