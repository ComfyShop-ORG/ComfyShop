import { useEffect, useLayoutEffect, useRef } from 'react';
import { FileInput, IconButton } from '@comfyshop/ui';
import { Cross2Icon, ImageIcon } from '@radix-ui/react-icons';
import { t } from '../../../app/i18n';
import themesUrl from '../../../assets/script-themes.webp';
import { useNotify } from '../../../components/notify';
import { useAction } from '../../../components/use-action';
import { captureImage } from '../assistant/references';

const themes = new Image();
themes.src = themesUrl;
const columns = 6;
const inset = 2;

// 图集边界有混色。按原图像素等量裁去四边，再独立缩放，避免采到相邻单元。
export function Art({ cell }: { cell: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    function draw() {
      const target = canvas.current;
      if (!target || !themes.naturalWidth) return;
      const step = themes.naturalWidth / columns;
      const side = step - inset * 2;
      const left = (cell % columns) * step + inset;
      const top = Math.floor(cell / columns) * step + inset;
      target.width = target.height = side;
      target.getContext('2d')?.drawImage(themes, left, top, side, side, 0, 0, side, side);
    }
    if (themes.complete) return draw();
    themes.addEventListener('load', draw);
    return () => themes.removeEventListener('load', draw);
  }, [cell]);
  return (
    <span className="tv-script-art" aria-hidden="true">
      <canvas ref={canvas} />
    </span>
  );
}

export function ImageInput({
  label,
  image,
  set,
}: {
  label: string;
  image?: string;
  set: (jpeg?: string) => void;
}) {
  const action = useAction();
  const active = useRef<AbortController | null>(null);
  const notify = useNotify();
  useEffect(() => () => active.current?.abort(), []);
  async function select(file: File) {
    const request = new AbortController();
    active.current = request;
    const src = URL.createObjectURL(file);
    try {
      const jpeg = await captureImage(
        {
          kind: 'image',
          src,
          width: null,
          height: null,
          video: null,
          videoPreview: null,
          thumbnail: null,
          filename: file.name,
          durationMs: null,
          waveform: null,
        },
        request.signal,
      );
      if (!request.signal.aborted) set(jpeg);
    } catch {
      if (!request.signal.aborted) notify(t('imageEdit.unreadable'));
    } finally {
      URL.revokeObjectURL(src);
    }
  }
  return image ? (
    <span className="tv-script-thumbnail">
      <img alt={label} src={'data:image/jpeg;base64,' + image} />
      <IconButton
        className="media-glass ui-glass"
        size="small"
        label={t('mediaEdit.removeMaterial', label)}
        onClick={() => set()}
      >
        <Cross2Icon />
      </IconButton>
    </span>
  ) : (
    <FileInput
      className="tv-script-image"
      variant="inline"
      title={label}
      aria-label={label}
      disabled={action.busy}
      accept="image/png,image/jpeg,image/webp"
      onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) void action.run(() => select(file));
      }}
    >
      <ImageIcon />
    </FileInput>
  );
}
