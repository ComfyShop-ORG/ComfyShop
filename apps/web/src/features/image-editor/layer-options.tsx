import { useRef, useState } from 'react';
import {
  ArrowUpIcon,
  ArrowDownIcon,
  RotateCounterClockwiseIcon,
  TrashIcon,
  PlusIcon,
  Crosshair2Icon,
  SizeIcon,
  StretchHorizontallyIcon,
} from '@radix-ui/react-icons';
import { FileInput, IconButton, Select } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { AssetLibraryPicker } from '../assets/asset-library-picker';
import { EditSlider } from './edit-options';
import { decodeImage, type ImageEdits, type ImageLayer } from './image-edits';
import { addLayer, positionLayer, updateLayer, layerBounds } from './image-layers';
import type { ChangeEdit } from './edit-canvas';

export function LayerOptions({
  edit,
  layer,
  select,
  change,
  cancel,
}: {
  edit: ImageEdits;
  layer?: ImageLayer;
  select: (id: string) => void;
  change: ChangeEdit;
  cancel: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const index = layer ? edit.layers.indexOf(layer) : -1;
  async function add(name: string, src: string | File) {
    setLoading(true);
    setError(false);
    try {
      const image = await decodeImage(src);
      if (!panel.current?.closest('[data-state="open"]')) return;
      const next = addLayer(edit, image, name);
      change({ ...edit, layers: [...edit.layers, next] }, true);
      select(next.id);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }
  function move(direction: number) {
    const layers = [...edit.layers];
    const [picked] = layers.splice(index, 1);
    if (direction) layers.splice(index + direction, 0, picked);
    change({ ...edit, layers }, true);
  }
  const bounds = layer && layerBounds(edit, layer);
  return (
    <div ref={panel} className="image-edit-options" inert={loading}>
      <div className="image-edit-turns">
        <FileInput
          aria-label={t('imageEdit.addLayer')}
          accept="image/png,image/jpeg,image/webp,image/gif"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void add(file.name, file);
          }}
        >
          <PlusIcon />
          {t('imageEdit.addLayer')}
        </FileInput>
        <AssetLibraryPicker
          kind="image"
          onSelect={(asset) => void add(asset.filename, asset.media.src)}
        />
      </div>
      {loading && <span role="status">{t('common.loading')}</span>}
      {error && (
        <span className="form-error" role="alert">
          {t('imageEdit.unreadable')}
        </span>
      )}
      {layer && bounds && (
        <>
          <Select
            label={t('layers.active')}
            value={layer.id}
            options={edit.layers
              .map(({ id, name }, i) => ({ value: id, label: i + 1 + ' · ' + name }))
              .reverse()}
            onValueChange={select}
          />
          <div className="image-edit-caption">
            <span>
              {Math.round(bounds.width)} × {Math.round(bounds.height)} px
            </span>
            <span>
              {Math.round(bounds.x)}, {Math.round(bounds.y)}
            </span>
          </div>
          <div className="canvas-editor-toolbar">
            <div className="canvas-tool-group">
              <IconButton
                label={t('frame.center')}
                onClick={() => change(positionLayer(edit, layer, 'center'), true)}
              >
                <Crosshair2Icon />
              </IconButton>
              <IconButton
                label={t('canvasView.fit')}
                onClick={() => change(positionLayer(edit, layer, 'fit'), true)}
              >
                <SizeIcon />
              </IconButton>
              <IconButton
                label={t('imageEdit.stretch')}
                onClick={() => change(positionLayer(edit, layer, 'stretch'), true)}
              >
                <StretchHorizontallyIcon />
              </IconButton>
              <IconButton
                label={t('layers.rotate')}
                onClick={() => change(positionLayer(edit, layer, 'rotate'), true)}
              >
                <RotateCounterClockwiseIcon className="image-edit-clockwise" />
              </IconButton>
            </div>
            <div className="canvas-tool-group">
              <IconButton
                label={t('parameterEditor.moveUp', layer.name)}
                disabled={index === edit.layers.length - 1}
                onClick={() => move(1)}
              >
                <ArrowUpIcon />
              </IconButton>
              <IconButton
                label={t('parameterEditor.moveDown', layer.name)}
                disabled={!index}
                onClick={() => move(-1)}
              >
                <ArrowDownIcon />
              </IconButton>
              <IconButton label={t('inputField.remove', layer.name)} onClick={() => move(0)}>
                <TrashIcon />
              </IconButton>
            </div>
          </div>
          <EditSlider
            label={t('imageEdit.opacity')}
            value={layer.opacity}
            min={0}
            max={100}
            unit="%"
            change={(opacity, commit) => change(updateLayer(edit, layer, { opacity }), commit)}
            cancel={cancel}
          />
          <span className="form-hint">{t('layers.help')}</span>
        </>
      )}
    </div>
  );
}
