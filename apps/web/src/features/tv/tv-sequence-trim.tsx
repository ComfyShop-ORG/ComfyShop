import { useRef } from 'react';
import { Button } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { durationLabel } from '../../components/generation-stage';
import { trimLimits } from './tv-sequence';
import type { SequenceSegment, TrimSide } from './tv-sequence';

export function trimPosition(milliseconds: number) {
  const tenths = Math.round(milliseconds / 100);
  return `${durationLabel(Math.floor(tenths / 10) * 1000)}.${tenths % 10}`;
}

function SequenceTrimHandle({
  clip,
  side,
  pixelsPerSecond,
  docked = false,
  disabled = false,
  previewValue,
  onBegin,
  onPreview,
  onFinish,
}: {
  clip: SequenceSegment;
  side: TrimSide;
  pixelsPerSecond: number;
  docked?: boolean;
  disabled?: boolean;
  previewValue?: number;
  onBegin: () => void;
  onPreview: (side: TrimSide, value: number) => void;
  onFinish: (side: TrimSide, value?: number) => void;
}) {
  const drag = useRef<{ pointer: number; x: number; value: number } | null>(null);
  const { min, max, value } = trimLimits(clip, side);
  if (!docked && min >= max) return null;
  const limit = (target: number) => Math.min(max, Math.max(min, Math.round(target)));
  const label = t(side === 'head' ? 'tv.sequence.trimHead' : 'tv.sequence.trimTail');
  const displayed = previewValue ?? value;
  return (
    <Button
      size="small"
      variant="ghost"
      className="tv-sequence-trim-handle"
      data-side={side}
      role="slider"
      disabled={disabled || min >= max}
      title={label}
      aria-label={label}
      aria-valuemin={min / 1000}
      aria-valuemax={max / 1000}
      aria-valuenow={displayed / 1000}
      aria-valuetext={trimPosition(displayed)}
      onMouseDown={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.stopPropagation();
        drag.current = { pointer: event.pointerId, x: event.clientX, value };
        event.currentTarget.setPointerCapture(event.pointerId);
        onBegin();
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start || start.pointer !== event.pointerId) return;
        const distance = event.clientX - start.x;
        const next =
          Math.abs(distance) < 2 ? value : limit(value + (distance * 1000) / pixelsPerSecond);
        if (next === start.value) return;
        start.value = next;
        onPreview(side, next);
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointer !== event.pointerId) return;
        const next = drag.current.value;
        drag.current = null;
        onFinish(side, next);
      }}
      onLostPointerCapture={() => {
        if (!drag.current) return;
        drag.current = null;
        onFinish(side);
      }}
      onKeyDown={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const step = event.shiftKey ? 1000 : 100;
        const next = {
          ArrowLeft: value - step,
          ArrowDown: value - step,
          ArrowRight: value + step,
          ArrowUp: value + step,
          Home: min,
          End: max,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        event.stopPropagation();
        onFinish(side, limit(next));
      }}
    >
      {docked && (
        <>
          <span>{t(side === 'head' ? 'tv.sequence.start' : 'tv.sequence.end')}</span>
          <span aria-hidden="true">{trimPosition(displayed)}</span>
        </>
      )}
    </Button>
  );
}

export function SequenceTrimHandles({
  clip,
  pixelsPerSecond,
  docked,
  disabled,
  preview,
  onBegin,
  onPreview,
  onFinish,
}: {
  clip: SequenceSegment;
  pixelsPerSecond: number;
  docked?: boolean;
  disabled: boolean;
  preview?: { id: string; side: TrimSide; value: number };
  onBegin: () => void;
  onPreview: (clip: SequenceSegment, side: TrimSide, value: number) => void;
  onFinish: (clip: SequenceSegment, side: TrimSide, value?: number) => void;
}) {
  return (['head', 'tail'] as const).map((side) => (
    <SequenceTrimHandle
      key={side}
      clip={clip}
      side={side}
      pixelsPerSecond={pixelsPerSecond}
      docked={docked}
      disabled={disabled}
      previewValue={preview?.id === clip.id && preview.side === side ? preview.value : undefined}
      onBegin={onBegin}
      onPreview={(side, value) => onPreview(clip, side, value)}
      onFinish={(side, value) => onFinish(clip, side, value)}
    />
  ));
}
