import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Image as KonvaImage } from 'react-konva/lib/ReactKonvaCore.js';
import { ResetIcon } from '@radix-ui/react-icons';
import { IconButton } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import FrameSelection from '../image-editor/frame-selection';
import { cropRatios, FrameRatios } from '../image-editor/frame-ratios';
import { cropForRatio, dragCrop, type Box, type ImageSize } from '../image-editor/image-edits';

export type VideoCrop = { box: Box; ratio?: (typeof cropRatios)[number] };

// 编码按偶数像素输出，预览和导出共用校正后的边界。
export function videoBox(size: ImageSize, box: Box = { x: 0, y: 0, ...size }): Box {
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  const width = even(box.width);
  const height = even(box.height);
  return {
    width,
    height,
    x: Math.max(0, Math.min(box.x, size.width - width)),
    y: Math.max(0, Math.min(box.y, size.height - height)),
  };
}

type CropProps = { size: ImageSize; crop: VideoCrop; change: (value: VideoCrop) => void };

export function VideoCropFrame({
  video,
  position,
  size,
  crop,
  change,
}: CropProps & { video: HTMLVideoElement; position: number }) {
  const image = useRef<ComponentRef<typeof KonvaImage>>(null);
  const [draft, setDraft] = useState<Box>();
  const box = draft ?? crop.box;
  useEffect(() => {
    const redraw = () => image.current?.getLayer()?.batchDraw();
    video.addEventListener('seeked', redraw);
    video.addEventListener('loadeddata', redraw);
    return () => {
      video.removeEventListener('seeked', redraw);
      video.removeEventListener('loadeddata', redraw);
    };
  }, [video]);
  useEffect(() => {
    image.current?.getLayer()?.batchDraw();
  }, [position]);
  return (
    <FrameSelection
      scene={{
        size,
        paper: { x: 0, y: 0, ...size },
        content: <KonvaImage ref={image} image={video} {...size} />,
      }}
      shade
      box={box}
      keyStep={2}
      onDrag={(handle, delta, commit) => {
        const next = videoBox(
          size,
          dragCrop(crop.box, handle, delta.x, delta.y, size, crop.ratio?.aspect ?? null),
        );
        setDraft(commit ? undefined : next);
        if (commit) change({ ...crop, box: next });
      }}
      onCancel={() => setDraft(undefined)}
      viewStatus={
        <output className="image-edit-dimensions" aria-label={t('imageEdit.dimensions')}>
          <span>
            {box.width} × {box.height} px
          </span>
        </output>
      }
    />
  );
}

export function VideoCropControls({ size, crop, change }: CropProps) {
  return (
    <div className="ui-action-row media-edit-crop">
      <FrameRatios
        presets={[{ value: 'free', aspect: null }, ...cropRatios]}
        ratio={crop.ratio?.value ?? 'free'}
        onChange={(value) => {
          const ratio = cropRatios.find((item) => item.value === value);
          change({
            ratio,
            box: ratio ? videoBox(size, cropForRatio(crop.box, size, ratio.aspect)) : crop.box,
          });
        }}
      />
      <IconButton
        size="small"
        variant="ghost"
        label={t('imageEdit.reset')}
        onClick={() => change({ box: videoBox(size) })}
      >
        <ResetIcon />
      </IconButton>
    </div>
  );
}
