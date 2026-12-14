import { t } from '../app/i18n.ts';
import { lazy, Suspense, useContext, useEffect, useRef, useState } from 'react';
import type { PointerEvent, ReactNode } from 'react';
import {
  ArrowTopRightIcon,
  BookmarkFilledIcon,
  BookmarkIcon,
  Component1Icon,
  CubeIcon,
  FileTextIcon,
  PlayIcon,
  SpeakerLoudIcon,
} from '@radix-ui/react-icons';
import { Button, IconButton } from '@comfyshop/ui';
import type { MediaRendererProps } from '@comfyshop/media';
import type { Workflow } from '../domain/types';
import type { Media, Work } from '@comfyshop/api-client';
import { useWorkspace } from '../app/use-workspace';
import audioWorkflowCoverUrl from '../assets/audio-workflow-cover.webp';
import { cardThumbnail, cardVideoPreview } from '../data/card-thumbnail';
import { CardActions } from './card-actions';
import { CardAttribution } from './publication-attribution';
import type { CardView } from './media-grid';

const VideoPlayer = lazy(() => import('./media-player'));
const hoverDelayMs = 300;
const motionHover =
  '(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)';
const defaultAudioCover = { src: audioWorkflowCoverUrl, width: 768, height: 768 };
type ThumbnailRequest = { src: string; onSettled: () => void };
const mediaIcons = {
  audio: SpeakerLoudIcon,
  '3d': CubeIcon,
  text: FileTextIcon,
  video: Component1Icon,
} as const;
const mediaLabels = {
  video: () => t('mediaCards.video'),
  audio: () => t('mediaCards.audio'),
  '3d': () => t('mediaCards.dModel'),
  text: () => t('mediaCards.text'),
} as const;

export function workCardView(work: Work, showTeam = false): CardView {
  return {
    label: t('workCollection.viewWork', work.title),
    title: work.title,
    media: work.media,
    coverImage: work.coverImage,
    detail: (
      <>
        <CardAttribution content={work} showTeam={showTeam} />
        <span className={work.published ? 'media-card-dimensions' : undefined}>
          {t('workCollection.outputCount', work.assetCount)}
          {!work.published && t('workCollection.unpublished')}
        </span>
      </>
    ),
  };
}

export function MediaCardContent({
  media,
  coverImage,
  audioCoverFallback,
  placeholder,
  title,
  width,
  detail,
  compactDetail,
  compact = false,
  index = 0,
  thumbnailRequest,
  hoverVideoSource = 'preview',
}: {
  media: Media | null;
  coverImage?: Media | null;
  audioCoverFallback?: boolean;
  placeholder?: ReactNode;
  title?: string;
  width: number;
  detail?: ReactNode;
  compactDetail?: string;
  compact?: boolean;
  index?: number;
  thumbnailRequest?: ThumbnailRequest | null;
  hoverVideoSource?: 'preview' | 'original' | 'none';
}) {
  // 每层只保留最近一次失败。TV 重新调度同一地址时可以重试。
  const [failed, setFailed] = useState<{
    coverSrc?: string;
    thumbnail?: string | ThumbnailRequest;
    audioCover?: boolean;
  }>();
  const image = coverImage && coverImage.src !== failed?.coverSrc ? coverImage : media;
  const thumbnail =
    thumbnailRequest === undefined
      ? image && cardThumbnail(image, width)
      : thumbnailRequest && { src: thumbnailRequest.src };
  const fallbackImage = audioCoverFallback && !failed?.audioCover ? defaultAudioCover : undefined;
  const picture =
    image && thumbnail && (thumbnailRequest ?? thumbnail.src) !== failed?.thumbnail
      ? { ...thumbnail, width: image.width ?? undefined, height: image.height ?? undefined }
      : fallbackImage;
  const preview =
    hoverVideoSource === 'original'
      ? (media?.video ?? null)
      : hoverVideoSource === 'preview' && media && cardVideoPreview(media, width);
  const kind = media?.kind;
  const mediaKind = kind === 'image' ? undefined : kind;
  const Placeholder = (mediaKind && mediaIcons[mediaKind]) || Component1Icon;
  const [clip, setClip] = useState<{ src: string; visible: boolean } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const activeSrc = clip?.src === preview ? clip.src : null;

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function beginPreview(event: PointerEvent<HTMLSpanElement>) {
    if (
      !preview ||
      event.pointerType !== 'mouse' ||
      event.buttons ||
      !matchMedia(motionHover).matches
    )
      return;
    const surface = event.currentTarget;
    timer.current = window.setTimeout(() => {
      if (
        surface.isConnected &&
        surface.matches(':hover') &&
        !surface.closest('[aria-hidden="true"]')
      )
        setClip({ src: preview, visible: false });
    }, hoverDelayMs);
  }

  function stopPreview() {
    window.clearTimeout(timer.current);
    setClip(null);
  }

  const surface = (
    <span
      className={
        compact ? 'media-card-surface media-card-surface--thumbnail' : 'media-card-surface'
      }
      onPointerEnter={beginPreview}
      onPointerLeave={stopPreview}
      onPointerCancel={stopPreview}
      onPointerDown={stopPreview}
    >
      {picture ? (
        <img
          key={picture === defaultAudioCover ? picture.src : image?.src}
          {...picture}
          alt=""
          decoding="async"
          loading={thumbnailRequest || index < 4 ? 'eager' : 'lazy'}
          // 已缓存的图片在挂载时直接显示。
          ref={(image) => {
            if (!image?.complete || !image.naturalWidth) return;
            image.dataset.loaded = 'true';
            thumbnailRequest?.onSettled();
          }}
          onLoad={(event) => {
            event.currentTarget.dataset.loaded = 'true';
            thumbnailRequest?.onSettled();
          }}
          onError={() => {
            thumbnailRequest?.onSettled();
            setFailed((previous) =>
              picture === defaultAudioCover
                ? { ...previous, audioCover: true }
                : {
                    ...previous,
                    coverSrc: image && image === coverImage ? image.src : previous?.coverSrc,
                    thumbnail: thumbnailRequest ?? picture.src,
                  },
            );
          }}
        />
      ) : (
        <span
          className="media-placeholder"
          aria-hidden="true"
          style={
            image?.width && image.height
              ? { aspectRatio: `${image.width} / ${image.height}` }
              : undefined
          }
        >
          {placeholder ?? <Placeholder />}
        </span>
      )}
      {activeSrc && (
        <Suspense fallback={null}>
          <VideoPlayer
            mode="clip"
            src={activeSrc}
            className="media-card-video"
            visible={clip?.visible}
            onPlaying={() =>
              setClip((current) =>
                current && !current.visible ? { ...current, visible: true } : current,
              )
            }
            onUnavailable={stopPreview}
          />
        </Suspense>
      )}
      {mediaKind && !compact && (
        <span className="media-card-kind media-glass ui-glass">
          {mediaKind === 'video' ? <PlayIcon /> : <Placeholder />}
          {mediaLabels[mediaKind]()}
        </span>
      )}
      {title !== undefined && !compact && (
        <span className="media-card-caption">
          <strong>{title}</strong>
          {detail && <span className="media-card-author">{detail}</span>}
        </span>
      )}
    </span>
  );
  return compact && title !== undefined ? (
    <>
      {surface}
      <span className="media-card-thumbnail-title" title={title}>
        {title}
      </span>
      {compactDetail && <span className="media-card-thumbnail-meta">{compactDetail}</span>}
    </>
  ) : (
    surface
  );
}

export function WorkflowCard({
  data,
  index,
  width,
  compact = false,
  compactDetail,
  showTeam = false,
  showVersion = false,
}: MediaRendererProps<Workflow> & {
  compact?: boolean;
  compactDetail?: string;
  showTeam?: boolean;
  showVersion?: boolean;
}) {
  const actions = useContext(CardActions);
  const { state, canEditWorkspace, workspaceTeam } = useWorkspace();
  const saved = state.favorites.includes(data.id);
  return (
    <article className={compact ? 'media-card media-card--compact' : 'media-card workflow-card'}>
      <Button
        variant="ghost"
        className="media-card-open"
        aria-label={showVersion ? `${data.name} · v${data.version}` : data.name}
        aria-description={compactDetail}
        onClick={(event) => actions.openWorkflow(data, event.currentTarget)}
      >
        <MediaCardContent
          media={data.media}
          audioCoverFallback={data.category === 'audio'}
          title={data.name}
          width={width}
          index={index}
          compact={compact}
          compactDetail={compactDetail}
          detail={
            <>
              <CardAttribution content={data} showTeam={showTeam} />
              {showVersion && <span>v{data.version}</span>}
              <ArrowTopRightIcon />
            </>
          }
        />
      </Button>
      {actions.workflowAction !== undefined
        ? actions.workflowAction?.(data)
        : (canEditWorkspace || (workspaceTeam && saved)) && (
            <IconButton
              className="media-card-action media-glass ui-glass"
              label={t(
                saved ? 'mediaCards.removeFromFavorites' : 'mediaCards.addToFavorites',
                data.name,
              )}
              aria-pressed={saved}
              disabled={!state.ready || !canEditWorkspace}
              onClick={(event) => actions.favorite(data, event.currentTarget)}
            >
              {saved ? <BookmarkFilledIcon /> : <BookmarkIcon />}
            </IconButton>
          )}
    </article>
  );
}
