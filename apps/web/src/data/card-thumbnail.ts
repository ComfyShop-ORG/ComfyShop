import type { Media } from '@comfyshop/api-client';
import { mediaUrl } from './media-url.ts';

function cardLongEdge(width: number, height: number, cardWidth: number) {
  return Math.max(1, (cardWidth * Math.max(width, height)) / width);
}

function sizeAtLeast(sizes: number[], edge: number) {
  return sizes.find((size) => size >= edge) ?? sizes.at(-1)!;
}

function thumbnailTarget(media: Media, cardWidth: number, cardHeight = Infinity) {
  const thumbnail = media.thumbnail;
  if (!thumbnail?.sizes.length || !media.width || !media.height) return null;
  const fittedWidth = Math.min(cardWidth, (cardHeight * media.width) / media.height);
  return { thumbnail, edge: cardLongEdge(media.width, media.height, fittedWidth) };
}

export function cardThumbnail(media: Media, cardWidth: number) {
  const target = thumbnailTarget(media, cardWidth);
  if (!target) return null;
  const { thumbnail, edge } = target;
  const normal = sizeAtLeast(thumbnail.sizes, edge);
  const url = (size: number) => mediaUrl(thumbnail.src, 'size', size);
  return {
    src: url(normal),
    srcSet: thumbnail.sizes
      .map((size) => `${url(size)} ${size === normal ? 1 : size / edge}x`)
      .join(', '),
  };
}

/** 为缩放画布中显示的卡片选择一个服务端缩略图档位。 */
export function fittedCardThumbnail(media: Media, width: number, height: number, density: number) {
  const target = thumbnailTarget(media, width, height);
  if (!target) return null;
  const size = sizeAtLeast(target.thumbnail.sizes, target.edge * density);
  return { src: mediaUrl(target.thumbnail.src, 'size', size), size };
}

export function cardVideoPreview(media: Media, cardWidth: number) {
  const preview = media.videoPreview;
  if (!preview?.sizes.length || !media.width || !media.height) return null;
  return mediaUrl(
    preview.src,
    'size',
    sizeAtLeast(preview.sizes, cardLongEdge(media.width, media.height, cardWidth)),
  );
}
