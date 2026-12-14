import { readTextExcerpt } from '../data/read-text-material';
import { m } from '../motion';
import type { ItemDirection } from '../data/collection-position';
import { t } from '../app/i18n.ts';
import { lazy, Suspense, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@comfyshop/ui';
import { readDisplayPreference, rememberDisplayPreference } from '../app/display-preferences';
import { useMediaQuery } from '../app/use-media-query';
import { useWorkspace } from '../app/use-workspace';
import type { Media } from '../domain/types';
import type { AudioControlsLayout } from './media-player';
import ModelPreview from './model-preview';
import type { ModelView } from './model-preview';

const VideoPlayer = lazy(() => import('./media-player'));
const AudioPlayer = lazy(() =>
  import('./media-player').then(({ AudioPreview }) => ({ default: AudioPreview })),
);

export function useTextPreview(src: string, bytes = 65536) {
  const { state } = useWorkspace();
  return useQuery({
    queryKey: ['text-preview', state.userId, src, bytes],
    queryFn: ({ signal }) => readTextExcerpt(src, bytes, signal),
    retry: false,
  });
}

export function TextPreviewExcerpt({ src }: { src: string }) {
  const preview = useTextPreview(src);
  if (preview.isPending) return t('mediaPreview.loadingText');
  if (!preview.data) return t('mediaPreview.textUnavailable');
  return preview.data.text.trim() || t('mediaPreview.emptyText');
}

export function TextPreview({
  src,
  name,
  onSettled,
}: {
  src: string;
  name: string;
  onSettled?: () => void;
}) {
  const preview = useTextPreview(src);
  useEffect(() => {
    if (!preview.isPending) onSettled?.();
  }, [preview.isPending, onSettled]);
  if (preview.isPending) return <p role="status">{t('mediaPreview.loadingText')}</p>;
  if (!preview.data) return <p role="status">{t('mediaPreview.textUnavailable')}</p>;
  const { text, clipped } = preview.data;
  return (
    <section className="text-preview" aria-label={name}>
      <pre tabIndex={0}>{text.trim() ? text : t('mediaPreview.emptyText')}</pre>
      {clipped && <p className="form-hint">{t('mediaPreview.downloadFullText')}</p>}
    </section>
  );
}

let modelGestureHintShown = false;

function ModelGestureHint() {
  const [show] = useState(
    () => !modelGestureHintShown && readDisplayPreference('modelGestureHintSeen') !== 'on',
  );
  const touch = useMediaQuery('(pointer: coarse)');
  useEffect(() => {
    if (!show) return;
    modelGestureHintShown = true;
    rememberDisplayPreference('modelGestureHintSeen', 'on');
  }, [show]);

  return show ? (
    <p className="form-hint">
      {t(touch ? 'modelPreview.touchGestures' : 'modelPreview.pointerGestures')}
    </p>
  ) : null;
}

function ModelMediaPreview({
  src,
  name,
  zoomExit,
}: {
  src?: string;
  name: string;
  zoomExit?: ReactNode;
}) {
  const [view, setView] = useState<ModelView | null>(null);
  const unavailable = (
    <p role="status">{t('modelPreview.previewUnavailableDownloadTheOriginalTo')}</p>
  );
  if (!src && !zoomExit) return unavailable;

  const reset = src && (zoomExit || view) && (
    <Button size="small" disabled={!view} onClick={() => view?.reset()}>
      {t('modelPreview.resetView')}
    </Button>
  );
  return (
    <div className="model-preview" data-expanded={!!zoomExit}>
      {zoomExit && (
        <div className="model-preview-toolbar">
          <div className="model-preview-actions">
            {reset}
            {zoomExit}
          </div>
          {view && <ModelGestureHint />}
        </div>
      )}
      <div className="model-preview-stage">
        {src ? <ModelPreview src={src} name={name} ref={setView} /> : unavailable}
      </div>
      {!zoomExit && reset}
    </div>
  );
}

export function MediaPreview({
  media,
  name,
  autoPlay,
  audioControls,
  waveform,
  keyboardScope,
  onPosition,
  modelZoomExit,
  imageMotion,
}: {
  media: Media;
  name: string;
  autoPlay?: boolean;
  audioControls?: AudioControlsLayout;
  waveform?: readonly number[];
  keyboardScope?: 'player' | 'dialog';
  onPosition?: (milliseconds: number) => void;
  modelZoomExit?: ReactNode;
  imageMotion?: { expanded: boolean } | { direction: ItemDirection };
}) {
  if (media.kind === 'text') return <TextPreview src={media.src} name={name} />;
  if (media.kind === 'audio' && /\.(raw|pcm|mulaw|ulaw|alaw)$/i.test(media.filename ?? ''))
    return <p>{t('mediaPreview.rawAudio')}</p>;
  if (media.kind === 'audio')
    return (
      <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
        <AudioPlayer
          src={media.src}
          name={name}
          durationMs={media.durationMs}
          controlsLayout={audioControls}
          waveform={waveform}
        />
      </Suspense>
    );
  if (media.kind === '3d') {
    const unsupported = media.filename && /\.(fbx|obj|mtl|stl|usdz|3mf|zip)$/i.test(media.filename);
    return (
      <ModelMediaPreview
        key={media.src}
        src={unsupported ? undefined : media.src}
        name={name}
        zoomExit={modelZoomExit}
      />
    );
  }
  const imageProps = {
    className: 'preview-image',
    src: media.src,
    width: media.width ?? undefined,
    height: media.height ?? undefined,
    alt: name,
  };
  if (media.kind === 'image' && imageMotion) {
    if ('expanded' in imageMotion)
      return <m.img {...imageProps} layout layoutDependency={imageMotion.expanded} />;
    return (
      <m.img
        {...imageProps}
        initial={{ x: imageMotion.direction === 1 ? '2%' : '-2%', opacity: 0 }}
        animate={{ x: '0%', opacity: 1 }}
      />
    );
  }
  const image = <img {...imageProps} />;
  if (!media.video) return image;
  return (
    <Suspense fallback={media.src ? image : null}>
      <VideoPlayer
        src={media.video}
        name={name}
        poster={media.src}
        width={media.width}
        height={media.height}
        autoPlay={autoPlay}
        keyboardScope={keyboardScope}
        onPosition={onPosition}
      />
    </Suspense>
  );
}
