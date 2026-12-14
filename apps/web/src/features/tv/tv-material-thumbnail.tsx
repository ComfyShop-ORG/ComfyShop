import { PlayIcon } from '@radix-ui/react-icons';
import type { Media, TvNode } from '@comfyshop/api-client';
import { MediaCardContent } from '../../components/media-cards';
import { kindIcons, mediaAspectRatio } from './tv-graph';

/** 定位列表与生成面板共用方形封面。音频和文本使用节点类型图标。 */
export function TvMaterialThumbnail({
  kind,
  media,
  width,
  index = 0,
}: {
  kind: TvNode['kind'];
  media?: Media;
  width: number;
  index?: number;
}) {
  const Icon = kindIcons[kind];
  const cover = media?.thumbnail?.sizes.length && mediaAspectRatio(media);
  return (
    <span className="tv-locator-thumb" aria-hidden="true">
      {cover && media ? (
        <MediaCardContent
          media={media}
          width={width}
          index={index}
          compact
          hoverVideoSource="none"
          placeholder={<Icon />}
        />
      ) : (
        <Icon />
      )}
      {cover && kind === 'video' ? (
        <span className="tv-locator-play media-glass ui-glass">
          <PlayIcon />
        </span>
      ) : null}
    </span>
  );
}
