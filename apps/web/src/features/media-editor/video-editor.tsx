import { useCallback, useRef, useState } from 'react';
import { Button, IconButton } from '@comfyshop/ui';
import {
  CropIcon,
  MagicWandIcon,
  CameraIcon,
  ScissorsIcon,
  TrackNextIcon,
  TrackPreviousIcon,
} from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import { PlayPauseButton } from '../../components/media-player';
import { timeLabel, useClipControls } from './clip-range';
import { EditorShell, type PrepareEdit } from './editor-shell';
import { editedFile, type EditorSession, type EditSource } from './media-edit';
import { captureFrame, trimVideo } from './video-export';
import { videoBox, VideoCropControls, VideoCropFrame, type VideoCrop } from './video-crop';
import { useVideoIntro } from './video-intro';
import { useClipEnd, useVideoPosition, VideoTimeline } from './video-timeline';

const modes = { frame: CameraIcon, trim: ScissorsIcon, videoCrop: CropIcon, intro: MagicWandIcon };
export default function VideoEditor({
  source,
  mediaStart,
  ...destination
}: EditorSession & { source: Extract<EditSource, { kind: 'video' }> }) {
  const { src, filename } = source;
  const player = useRef<HTMLVideoElement>(null);
  const [mode, setMode] = useState<keyof typeof modes>(
    mediaStart?.kind === 'trim' || mediaStart?.kind === 'videoCrop' || mediaStart?.kind === 'intro'
      ? mediaStart.kind
      : 'frame',
  );
  const [surface, setSurface] = useState<HTMLVideoElement>();
  const [crop, setCrop] = useState<VideoCrop>();
  const cropProps =
    surface && crop && mode === 'videoCrop'
      ? { size: { width: surface.videoWidth, height: surface.videoHeight }, crop, change: setCrop }
      : undefined;
  const intro = useVideoIntro(source, mode === 'intro' ? surface : undefined);
  const clipping = mode === 'trim' || mode === 'videoCrop';
  const [duration, setDuration] = useState(0);
  const { position, setPosition, playing, events } = useVideoPosition(player);
  const [error, setError] = useState('');
  const { start, end, change, onKeyDown, markers } = useClipControls({
    duration,
    seek,
    position,
    currentTime: () => player.current?.currentTime ?? position,
    play,
    onMark: () => {
      if (!clipping) setMode('trim');
    },
  });
  const last = Math.max(0, duration - 0.001);
  useClipEnd(player, playing && clipping, end, last);
  function seek(time: number) {
    const video = player.current;
    if (!video || !duration) return;
    video.pause();
    video.currentTime = Math.min(time, last);
    setPosition(video.currentTime);
  }
  function play() {
    const video = player.current;
    if (!video) return;
    if (playing) {
      video.pause();
      return;
    }
    if (clipping && (video.currentTime < start || video.currentTime >= end - 0.001))
      video.currentTime = start;
    setError('');
    void video.play().catch(() => setError(t('mediaEdit.videoUnsupported')));
  }
  const frameTime = mode === 'frame' ? Math.min(position, last) : 0;
  const prepare = useCallback<PrepareEdit>(
    async (_, signal, progress) => {
      const video = player.current!;
      if (mode === 'frame') {
        const time = video.paused ? frameTime : Math.min(video.currentTime, last);
        const blob = await captureFrame(video, time, signal);
        return [editedFile(blob, filename, `frame-${Math.round(time * 1000)}ms.png`)];
      }
      video.pause();
      const { blob, extension } = await trimVideo(
        src,
        [start, end],
        signal,
        progress,
        mode === 'videoCrop' ? crop?.box : undefined,
      );
      return [
        editedFile(
          blob,
          filename,
          `${mode === 'videoCrop' ? 'crop' : 'clip'}-${Math.round(start * 1000)}-${Math.round(end * 1000)}${extension}`,
        ),
      ];
    },
    [mode, filename, src, start, end, frameTime, last, crop],
  );
  return (
    <EditorShell
      {...destination}
      loading={!surface || duration <= 0}
      ready={
        !!surface && duration > 0 && !error && (mode !== 'videoCrop' || !!cropProps) && !intro.busy
      }
      error={error || intro.error}
      replaceLabel={mode !== 'frame' ? t('imageEdit.replaceNode') : undefined}
      prepare={mode === 'intro' ? intro.prepare : prepare}
      onKeyDown={mode === 'intro' ? undefined : onKeyDown}
      tools={
        <>
          {(Object.keys(modes) as (keyof typeof modes)[]).map((kind) => {
            const Icon = modes[kind];
            return (
              <Button
                key={kind}
                size="small"
                variant={mode === kind ? 'secondary' : 'ghost'}
                aria-pressed={mode === kind}
                onClick={() => {
                  player.current?.pause();
                  intro.reset();
                  setMode(kind);
                }}
              >
                <Icon />
                {t(`mediaEdit.${kind}`)}
              </Button>
            );
          })}
        </>
      }
    >
      <div className="media-edit-video" data-mode={mode}>
        <video
          ref={player}
          src={src}
          playsInline
          preload="auto"
          onDurationChange={(event) => {
            const length = event.currentTarget.duration;
            if (Number.isFinite(length) && length > 0) setDuration(length);
          }}
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            const { duration: length, videoWidth: width, videoHeight: height } = video;
            if (!Number.isFinite(length) || length <= 0 || !width || !height) {
              setError(t('mediaEdit.videoUnsupported'));
              return;
            }
            setSurface(video);
            setCrop({ box: videoBox({ width, height }) });
            if (mediaStart?.kind === 'frame') {
              const last = Math.max(0, length - 0.001);
              const time = mediaStart.at === 'last' ? last : Math.min(last, mediaStart.time ?? 0);
              if (time > 0) video.currentTime = time;
              setPosition(time);
            }
          }}
          {...events}
          onError={() => {
            setDuration(0);
            setError(t('mediaEdit.videoUnsupported'));
          }}
        />
        {cropProps && surface && (
          <VideoCropFrame {...cropProps} video={surface} position={position} />
        )}
        {mode === 'intro' && intro.stage}
      </div>
      {duration > 0 && mode === 'intro' && intro.controls}
      {duration > 0 && mode !== 'intro' && (
        <div className="media-edit-console">
          {cropProps && <VideoCropControls {...cropProps} />}
          <VideoTimeline
            src={src}
            duration={duration}
            position={position}
            seek={seek}
            pause={() => player.current?.pause()}
            range={clipping ? [start, end] : undefined}
            change={change}
          />
          <div className="ui-action-row media-edit-transport ui-toolbar">
            <div className="ui-action-row">
              <PlayPauseButton paused={!playing} onClick={play} />
              <output>
                {timeLabel(position)} / {timeLabel(duration)}
              </output>
            </div>
            <div className="ui-action-row">
              <IconButton
                responsiveLabel
                size="small"
                variant="ghost"
                label={t('mediaEdit.firstFrame')}
                onClick={() => seek(0)}
              >
                <TrackPreviousIcon />
              </IconButton>
              <IconButton
                responsiveLabel
                size="small"
                variant="ghost"
                label={t('mediaEdit.lastFrame')}
                onClick={() => seek(last)}
              >
                <TrackNextIcon />
              </IconButton>
            </div>
            {markers}
          </div>
        </div>
      )}
    </EditorShell>
  );
}
