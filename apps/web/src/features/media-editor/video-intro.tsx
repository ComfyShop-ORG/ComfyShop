import { useCallback, useEffect, useRef, useState } from 'react';
import { Cross2Icon, PlayIcon } from '@radix-ui/react-icons';
import type { Asset } from '@comfyshop/api-client';
import { Button, IconButton, Input, Select } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import VideoPlayer from '../../components/media-player';
import { AssetLibraryPicker } from '../assets/asset-library-picker';
import { editedFile, type EditSource } from './media-edit';
import type { PrepareEdit } from './editor-shell';
import { captureFrame, openVideoInput } from './video-export';

type VideoSource = Extract<EditSource, { kind: 'video' }>;
const presets = {
  center: { label: 'mediaEdit.introCenter', dissolve: 400 },
  bottom: { label: 'mediaEdit.introBottom', dissolve: 0 },
  top: { label: 'mediaEdit.introTop', dissolve: 700 },
} as const;
type Intro = {
  title: string;
  position: keyof typeof presets;
  seconds: number;
  cover?: Asset;
  music?: Asset;
  badge?: Asset;
};

const introAssets = {
  cover: 'mediaEdit.introCover',
  badge: 'mediaEdit.introBadge',
  music: 'mediaEdit.introMusic',
} as const;

// 角标放在标题对侧，按视频和图片的显示比例限制宽、高。预览与成片使用同一组坐标。
function badgeBox(intro: Intro, aspect: number) {
  const image = intro.badge?.media;
  const ratio = image?.width && image.height ? image.width / image.height : 1;
  const width = Math.min(0.2, (0.2 * ratio) / aspect);
  return {
    width,
    x: 0.95 - width,
    y: intro.position === 'top' ? 0.95 - (width * aspect) / ratio : 0.05,
  };
}

async function renderIntro(
  source: VideoSource,
  player: HTMLVideoElement,
  intro: Intro,
  preview: boolean,
  signal: AbortSignal,
  report: (value: number) => void,
) {
  const [{ placeSequence }, { exportSequence }] = await Promise.all([
    import('../tv/tv-sequence'),
    import('../tv/tv-sequence-export'),
  ]);
  signal.throwIfAborted();
  const { cover, music, position, seconds, title } = intro;
  const durationMs = seconds * 1000;
  const bodyMs = Math.round(player.duration * 1000);
  const media = { ...source.media, video: source.src, durationMs: bodyMs };
  let withAudio = media.hasAudio;
  if (withAudio == null) {
    const input = await openVideoInput(source.src, signal);
    try {
      withAudio = !!(await input.getPrimaryAudioTrack());
    } finally {
      input.dispose();
    }
  }
  // 预览只编码片头和正片开头，完整导出沿用同一组标题、转场和声音参数。
  const scale = preview ? Math.min(1, 960 / Math.max(player.videoWidth, player.videoHeight)) : 1;
  const size = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
  const still = cover
    ? undefined
    : URL.createObjectURL(
        await captureFrame(
          player,
          Math.min(player.currentTime, Math.max(0, player.duration - 0.001)),
          signal,
        ),
      );
  try {
    const image = cover?.media ?? {
      ...media,
      kind: 'image' as const,
      src: still!,
      video: null,
      hasAudio: false,
      durationMs: null,
    };
    const clips = placeSequence(
      [
        { id: 'intro', edgeId: 'intro', inMs: 0, outMs: durationMs, label: title, media: image },
        {
          id: 'body',
          edgeId: 'body',
          inMs: 0,
          outMs: preview ? Math.min(bodyMs, 1500) : null,
          label: source.filename,
          media,
        },
      ],
      new Map(),
    );
    if (clips.length !== 2) throw new Error(t('mediaEdit.videoUnsupported'));
    return await exportSequence(
      clips,
      {
        width: size(player.videoWidth),
        height: size(player.videoHeight),
        frameRate: 30,
        withAudio: withAudio || !!music,
        dissolveMs: Math.min(presets[position].dissolve, Math.floor(bodyMs / 2)),
        captions: title.trim() ? [{ position, atMs: 0, durationMs, text: title.trim() }] : [],
        overlays: intro.badge
          ? [
              {
                media: intro.badge.media,
                atMs: 0,
                startMs: 0,
                durationMs,
                opacity: 1,
                ...badgeBox(intro, player.videoWidth / player.videoHeight),
              },
            ]
          : [],
        tracks: music
          ? [
              {
                media: music.media,
                atMs: 0,
                startMs: 0,
                durationMs: Math.min(durationMs, music.media.durationMs ?? durationMs),
                gain: 1,
              },
            ]
          : [],
      },
      signal,
      (percent) => report(percent / 100),
    );
  } finally {
    if (still) URL.revokeObjectURL(still);
  }
}

export function useVideoIntro(source: VideoSource, player?: HTMLVideoElement) {
  const [intro, setIntro] = useState<Intro>(() => ({
    title: source.filename.replace(/\.[^.]+$/, '').slice(0, 80),
    position: 'center',
    seconds: 2,
  }));
  const [preview, setPreview] = useState('');
  const [progress, setProgress] = useState<number>();
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(
    () => () => {
      if (preview) URL.revokeObjectURL(preview);
    },
    [preview],
  );

  function reset() {
    active.current?.abort();
    active.current = null;
    setProgress(undefined);
    setPreview('');
    setError('');
  }
  function change(next: Partial<Intro>) {
    reset();
    setIntro({ ...intro, ...next });
  }
  async function showPreview() {
    if (!player || active.current) return;
    const job = new AbortController();
    active.current = job;
    setProgress(0);
    setError('');
    try {
      const blob = await renderIntro(source, player, intro, true, job.signal, (value) => {
        if (!job.signal.aborted) setProgress(Math.round(value * 100));
      });
      if (!job.signal.aborted) setPreview(URL.createObjectURL(blob));
    } catch {
      if (!job.signal.aborted) setError(t('mediaEdit.videoUnsupported'));
    } finally {
      if (active.current === job) {
        active.current = null;
        setProgress(undefined);
      }
    }
  }
  const prepare = useCallback<PrepareEdit>(
    async (_, signal, report) => {
      if (!player) throw new Error(t('mediaEdit.videoUnsupported'));
      setPreview('');
      const blob = await renderIntro(source, player, intro, false, signal, report);
      return [editedFile(blob, source.filename, 'intro.mp4')];
    },
    [intro, player, source],
  );

  if (!player) return { prepare, reset, error, busy: false, stage: null, controls: null };
  const aspect = player.videoWidth / player.videoHeight;
  const badge = badgeBox(intro, aspect);
  return {
    prepare,
    reset,
    error,
    busy: progress !== undefined,
    stage: preview ? (
      <VideoPlayer src={preview} name={t('mediaEdit.previewIntro')} autoPlay="sound" />
    ) : (
      <div
        className="media-edit-intro-still"
        style={{ aspectRatio: aspect, width: `min(100cqw, ${100 * aspect}cqh)` }}
      >
        {intro.cover && (
          <img
            className="media-edit-intro-cover"
            src={intro.cover.media.src}
            alt={intro.cover.filename}
          />
        )}
        {intro.badge && (
          <img
            className="media-edit-intro-badge"
            alt={intro.badge.filename}
            src={intro.badge.media.src}
            style={{
              width: `${badge.width * 100}%`,
              left: `${badge.x * 100}%`,
              top: `${badge.y * 100}%`,
            }}
          />
        )}
        <span className="media-edit-intro-title" data-position={intro.position}>
          {intro.title}
        </span>
      </div>
    ),
    controls: (
      <div className="media-edit-console">
        <div className="ui-action-row media-edit-intro-fields">
          <Input
            aria-label={t('mediaEdit.introTitle')}
            placeholder={t('mediaEdit.introTitle')}
            value={intro.title}
            maxLength={80}
            onChange={(e) => change({ title: e.currentTarget.value })}
          />
          <Select
            size="small"
            label={t('mediaEdit.introStyle')}
            value={intro.position}
            options={Object.entries(presets).map(([value, { label }]) => ({
              value,
              label: t(label),
            }))}
            onValueChange={(position) => change({ position: position as Intro['position'] })}
          />
          <Select
            size="small"
            label={t('mediaEdit.introLength')}
            value={String(intro.seconds)}
            options={[1, 2, 3, 5].map((n) => ({
              value: String(n),
              label: t('mediaEdit.seconds', n),
            }))}
            onValueChange={(value) => change({ seconds: Number(value) })}
          />
        </div>
        <div className="ui-action-row media-edit-transport">
          <div className="ui-action-row">
            {(Object.keys(introAssets) as (keyof typeof introAssets)[]).map((key) => {
              const asset = intro[key];
              return (
                <div className="ui-action-row" key={key}>
                  <AssetLibraryPicker
                    label={t(introAssets[key])}
                    kind={key === 'music' ? 'audio' : 'image'}
                    onSelect={(item) => change({ [key]: item })}
                  />
                  {asset && (
                    <>
                      <span className="media-edit-intro-name" title={asset.filename}>
                        {asset.filename}
                      </span>
                      <IconButton
                        size="small"
                        variant="ghost"
                        label={t('mediaEdit.removeMaterial', asset.filename)}
                        onClick={() => change({ [key]: undefined })}
                      >
                        <Cross2Icon />
                      </IconButton>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <Button
            size="small"
            aria-label={progress !== undefined ? t('deleteButton.cancel') : undefined}
            onClick={progress !== undefined || preview ? reset : () => void showPreview()}
          >
            {progress !== undefined ? (
              <>
                <Cross2Icon />
                {progress}%
              </>
            ) : preview ? (
              <>
                <Cross2Icon />
                {t('mediaEdit.endPreview')}
              </>
            ) : (
              <>
                <PlayIcon />
                {t('mediaEdit.previewIntro')}
              </>
            )}
          </Button>
        </div>
      </div>
    ),
  };
}
