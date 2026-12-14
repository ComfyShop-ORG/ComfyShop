import { useState } from 'react';
import { Crosshair2Icon } from '@radix-ui/react-icons';
import { FieldHelp, IconButton } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { FrameRatios, outpaintRatios } from './frame-ratios';
import { Image as CanvasImage } from 'react-konva/lib/ReactKonvaCore.js';
import FrameSelection from './frame-selection';
import { dragPadding, imageSize, paddedSize, type ImageSize, type Padding } from './image-edits';
import { placeOutpaintImage, samePadding, type OutpaintEditor } from './outpaint-fields';

function paddingForRatio(
  image: ImageSize,
  { width: w, height: h }: ImageSize,
  maximum: Padding,
  step: number,
) {
  const difference = image.height * w - image.width * h;
  const right = Math.ceil(Math.max(0, difference) / (h * step)) * step;
  const bottom = Math.ceil(Math.max(0, -difference) / (w * step)) * step;
  if (right > maximum.left + maximum.right || bottom > maximum.top + maximum.bottom) return null;
  return placeOutpaintImage({ left: 0, top: 0, right, bottom }, maximum, step);
}

export function OutpaintSurface({
  image,
  editor,
}: {
  image: HTMLImageElement;
  editor: OutpaintEditor;
}) {
  const [preview, setPreview] = useState<Padding | null>(null);
  const { padding: current, maximum, step } = editor;
  const padding = preview ?? current;
  const centered = placeOutpaintImage(padding, maximum, step);
  const size = imageSize(image);
  const presets = outpaintRatios.map((ratio) => {
    const padding = paddingForRatio(size, ratio, maximum, step);
    return { ...ratio, padding, disabled: !padding };
  });
  function apply(next: Padding) {
    setPreview(null);
    editor.apply(next);
  }
  const { width, height } = paddedSize(size, padding);
  const paper = { x: current.left - padding.left, y: current.top - padding.top, width, height };
  return (
    <div className="image-ai-surface">
      <div className="canvas-editor-toolbar">
        <FrameRatios
          presets={presets}
          ratio={presets.find((p) => p.padding && samePadding(p.padding, padding))?.value ?? ''}
          onChange={(ratio) => {
            const next = presets.find((p) => p.value === ratio)?.padding;
            if (next) apply(next);
          }}
        />
        <IconButton
          label={t('frame.center')}
          disabled={samePadding(padding, centered)}
          onClick={() => apply(centered)}
        >
          <Crosshair2Icon />
        </IconButton>
        <FieldHelp
          label={t('common.fieldHelp', t('imageEdit.outpaint'))}
          help={t('outpaint.dragHelp') + ' ' + t('canvasView.help')}
        />
      </div>
      <div className="image-edit-stage" data-handles="true">
        <FrameSelection
          scene={{
            size: paddedSize(size, current),
            paper,
            content: (
              <CanvasImage image={image} x={paper.x + padding.left} y={paper.y + padding.top} />
            ),
          }}
          box={paper}
          frameLabel={t('outpaint.resizeFrame')}
          viewStatus={
            <span className="image-edit-dimensions">{t('outpaint.outputSize', width, height)}</span>
          }
          keyStep={step}
          onCancel={() => setPreview(null)}
          onDrag={(handle, delta, commit) => {
            const next = handle
              ? dragPadding(current, handle, delta, false, maximum, step)
              : placeOutpaintImage(current, maximum, step, {
                  x: current.left + delta.x,
                  y: current.top + delta.y,
                });
            if (commit) apply(next);
            else setPreview(next);
          }}
        />
      </div>
    </div>
  );
}
