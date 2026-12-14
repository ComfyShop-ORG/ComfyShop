import { useState, type ReactNode } from 'react';
import { Button, IconButton, Popover } from '@comfyshop/ui';
import {
  TransformIcon,
  RotateCounterClockwiseIcon,
  CropIcon,
  LayersIcon,
  DimensionsIcon,
  PaddingIcon,
  ColorWheelIcon,
  Pencil2Icon,
} from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import { focusOverlayOnOpen } from '../../components/use-dialog-focus';
import { FrameRatios, cropRatios } from './frame-ratios';
import type { ChangeEdit, DrawingTool, EditTool } from './edit-canvas';
import { LayerOptions } from './layer-options';
import {
  cropForRatio,
  type ImageSize,
  flip,
  rotate,
  type ImageEdits,
  type ImageLayer,
} from './image-edits';
import {
  EditSlider,
  GridOptions,
  ResizeOptions,
  PaddingOptions,
  ToneOptions,
  MarkOptions,
} from './edit-options';

const icons = {
  crop: CropIcon,
  resize: DimensionsIcon,
  pad: PaddingIcon,
  orientation: TransformIcon,
  tone: ColorWheelIcon,
  annotate: Pencil2Icon,
  layers: LayersIcon,
};

export function EditTools({
  initialPanel,
  tool,
  edit,
  source,
  originalSize,
  maxBorder,
  change,
  cancel,
  choose,
  linked,
  link,
  drawing,
  draw,
  sample,
  layer,
  selectLayer,
  allowGrid,
  children,
}: {
  layer?: ImageLayer;
  selectLayer: (id: string) => void;
  allowGrid: boolean;
  initialPanel?: EditTool;
  children: ReactNode;
  tool: EditTool;
  edit: ImageEdits;
  source: ImageSize;
  originalSize: ImageSize;
  maxBorder: number;
  change: ChangeEdit;
  cancel: () => void;
  choose: (next: EditTool) => void;
  linked: boolean;
  link: () => void;
  drawing: DrawingTool;
  draw: (d: DrawingTool) => void;
  sample: () => void;
}) {
  const [open, setOpen] = useState<EditTool | null>(initialPanel ?? null);
  const [locked, setLocked] = useState(true);
  const close = () => setOpen(null);
  function options(key: EditTool) {
    switch (key) {
      case 'crop':
        return (
          <div className="image-edit-options">
            <span className="image-edit-caption">{t('frame.aspectRatio')}</span>
            <FrameRatios
              ratio={edit.ratio?.value ?? 'free'}
              presets={[{ value: 'free', aspect: null }, ...cropRatios]}
              onChange={(value) => {
                if (value) {
                  const ratio = cropRatios.find((item) => item.value === value) ?? null;
                  change(
                    {
                      ...edit,
                      ratio,
                      crop: ratio ? cropForRatio(edit.crop, source, ratio.aspect) : edit.crop,
                    },
                    true,
                  );
                }
                close();
              }}
            />
            {allowGrid && <GridOptions edit={edit} change={change} />}
          </div>
        );
      case 'resize':
        return (
          <ResizeOptions
            edit={edit}
            change={change}
            cancel={cancel}
            locked={locked}
            lock={() => setLocked(!locked)}
          />
        );
      case 'pad':
        return (
          <PaddingOptions
            edit={edit}
            change={change}
            cancel={cancel}
            linked={linked}
            link={link}
            maxBorder={maxBorder}
            pick={() => {
              sample();
              close();
            }}
          />
        );
      case 'orientation':
        return (
          <OrientationTools edit={edit} source={originalSize} change={change} cancel={cancel} />
        );
      case 'tone':
        return <ToneOptions edit={edit} change={change} cancel={cancel} />;
      case 'layers':
        return (
          <LayerOptions
            layer={layer}
            select={selectLayer}
            edit={edit}
            change={change}
            cancel={cancel}
          />
        );
      case 'annotate':
        return <MarkOptions drawing={drawing} choose={draw} close={close} />;
    }
  }
  return (
    <div className="image-edit-tools" role="group" aria-label={t('imageEdit.title')}>
      {(Object.keys(icons) as EditTool[]).map((key) => {
        const label = t(key === 'orientation' ? 'imageEdit.direction' : `imageEdit.${key}`);
        const Icon = icons[key];
        return (
          <Popover.Root
            key={key}
            open={open === key}
            onOpenChange={(next) => {
              setOpen((current) => (next ? key : current === key ? null : current));
              if (next) choose(key);
            }}
          >
            <Popover.Trigger asChild>
              <IconButton
                variant={key === tool ? 'secondary' : 'ghost'}
                size="large"
                label={label}
                aria-pressed={key === tool}
              >
                <Icon aria-hidden="true" />
              </IconButton>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                className="ui-menu image-edit-panel"
                aria-label={label}
                onOpenAutoFocus={focusOverlayOnOpen}
                align="center"
                side="bottom"
                sideOffset={10}
                collisionPadding={12}
              >
                {options(key)}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        );
      })}
      {children}
    </div>
  );
}

function OrientationTools({
  edit,
  source,
  change,
  cancel,
}: {
  edit: ImageEdits;
  source: ImageSize;
  change: ChangeEdit;
  cancel: () => void;
}) {
  return (
    <div className="image-edit-orientation" role="group" aria-label={t('imageEdit.orientation')}>
      <div className="image-edit-caption">
        {t('imageEdit.orientation')} <span>{edit.turns * 90}°</span>
      </div>
      <div className="image-edit-turns">
        <Button
          size="large"
          variant="ghost"
          aria-label={t('imageEdit.left')}
          onClick={() => change(rotate(edit, source, -1), true)}
        >
          <RotateCounterClockwiseIcon />
          {t('imageEdit.turnLeft')}
        </Button>
        <Button
          size="large"
          variant="ghost"
          aria-label={t('layers.rotate')}
          onClick={() => change(rotate(edit, source, 1), true)}
        >
          <RotateCounterClockwiseIcon className="image-edit-clockwise" />
          {t('imageEdit.turnRight')}
        </Button>
        {(['flipX', 'flipY'] as const).map((axis) => (
          <Button
            key={axis}
            size="large"
            aria-label={t(`imageEdit.${axis}`)}
            variant={edit[axis] ? 'secondary' : 'ghost'}
            aria-pressed={edit[axis]}
            onClick={() => change(flip(edit, source, axis), true)}
          >
            <svg
              viewBox="0 0 20 20"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinejoin="round"
            >
              <g transform={axis === 'flipY' ? 'rotate(90 10 10)' : undefined}>
                <path d="M2 15.5 7.2 4.5v11Z" fill="currentColor" />
                <path d="m18 15.5-5.2-11v11Z" />
                <path d="M10 1v18" strokeDasharray="2 2" />
              </g>
            </svg>
            {t(`imageEdit.${axis}`)}
          </Button>
        ))}
      </div>
      <EditSlider
        label={t('imageEdit.straighten')}
        value={edit.angle}
        min={-45}
        max={45}
        step={0.1}
        unit="°"
        cancel={cancel}
        change={(angle, end) => change({ ...edit, angle }, end)}
      />
    </div>
  );
}
