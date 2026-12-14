import { FrameIcon } from '@radix-ui/react-icons';
import { Button, ToggleGroup } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { frameRatio } from './image-edits';

const square = frameRatio(1, 1);
const landscape = frameRatio(4, 3);
const portrait = frameRatio(3, 4);
const wide = frameRatio(16, 9);
const tall = frameRatio(9, 16);
export const cropRatios = [square, landscape, portrait, wide, tall];
export const outpaintRatios = [
  frameRatio(21, 9),
  wide,
  frameRatio(3, 2),
  landscape,
  square,
  frameRatio(4, 5),
  portrait,
  frameRatio(2, 3),
  tall,
];

export function FrameRatios({
  presets,
  ratio,
  onChange,
}: {
  presets: { value: string; aspect: number | null; disabled?: boolean }[];
  ratio: string;
  onChange: (ratio: string) => void;
}) {
  return (
    <ToggleGroup.Root
      type="single"
      className="image-frame-ratios"
      aria-label={t('frame.aspectRatio')}
      value={ratio}
      onValueChange={onChange}
    >
      {presets.map(({ value, aspect, disabled }) => (
        <ToggleGroup.Item key={value} value={value} disabled={disabled} asChild>
          <Button variant="ghost" className="image-frame-ratio">
            {aspect ? (
              <span
                className="image-frame-ratio-shape"
                aria-hidden="true"
                style={{
                  width: `calc(var(--space-3) * ${Math.min(5 / 3, aspect)})`,
                  aspectRatio: aspect,
                }}
              />
            ) : (
              <FrameIcon aria-hidden="true" />
            )}
            {aspect ? value : t('imageEdit.free')}
          </Button>
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
