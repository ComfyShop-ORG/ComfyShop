import { useState, type KeyboardEventHandler, type ReactNode, type Ref } from 'react';
import { Button, Input, Slider, TrackSlider } from '@comfyshop/ui';
import { t } from '../../app/i18n';

export type ClipBounds = readonly [number, number];
export function timeLabel(seconds: number) {
  const ms = Math.round(seconds * 1000);
  return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

type ClipRangeProps = {
  duration: number;
  range: ClipBounds;
  change: (next: ClipBounds) => void;
};

function ClipRangeTrack({
  duration,
  range: [start, end],
  change,
  previewBoundary,
}: ClipRangeProps & { previewBoundary: (time: number) => void }) {
  const step = Math.min(0.001, duration);
  return (
    <Slider.Root
      className="ui-slider media-edit-range-track"
      min={0}
      max={duration}
      step={step}
      minStepsBetweenThumbs={1}
      preserveThumbOrder
      value={[start, end]}
      onValueChange={([a, b]) => {
        if (b > a) change([a, b]);
      }}
    >
      <Slider.Track className="ui-slider-track">
        <Slider.Range className="ui-slider-range" />
      </Slider.Track>
      <Slider.Thumb
        className="ui-slider-thumb"
        aria-label={t('mediaEdit.start')}
        aria-valuetext={timeLabel(start)}
        onPointerDown={() => previewBoundary(start)}
      />
      <Slider.Thumb
        className="ui-slider-thumb"
        aria-label={t('mediaEdit.end')}
        aria-valuetext={timeLabel(end)}
        onPointerDown={() => previewBoundary(end)}
      />
    </Slider.Root>
  );
}

function ClipRangeFields({ duration, range, change }: ClipRangeProps) {
  const [start, end] = range;
  const step = Math.min(0.001, duration);
  return (
    <div className="media-edit-times">
      {([0, 1] as const).map((i) => {
        const min = i === 0 ? 0 : start + step;
        const max = i === 0 ? end - step : duration;
        return (
          <label key={i}>
            {t(i === 0 ? 'mediaEdit.start' : 'mediaEdit.end')}
            <Input
              key={range[i]}
              type="number"
              min={min}
              max={max}
              step="0.001"
              defaultValue={Number(range[i].toFixed(3))}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
              onBlur={(event) => {
                const val = event.currentTarget.valueAsNumber;
                const next = Number.isFinite(val) ? Math.max(min, Math.min(max, val)) : range[i];
                event.currentTarget.value = String(next);
                if (next !== range[i]) change(i === 0 ? [next, end] : [start, next]);
              }}
            />
          </label>
        );
      })}
      <output>{t('mediaEdit.selection', timeLabel(end - start))}</output>
    </div>
  );
}

export type ClipTimelineProps = Omit<ClipRangeProps, 'range'> & {
  position: number;
  seek: (time: number) => void;
  pause: () => void;
  range?: ClipBounds;
};

export function ClipTimeline({
  ref,
  kind,
  children,
  duration,
  position,
  seek,
  pause,
  range,
  change,
}: ClipTimelineProps & {
  ref?: Ref<HTMLDivElement>;
  kind: 'audio' | 'video';
  children: ReactNode;
}) {
  return (
    <div className="media-edit-range">
      <div
        ref={ref}
        className={`media-edit-timeline ${kind === 'video' ? 'media-edit-filmstrip' : 'media-edit-waveform media-glass ui-floating'}`}
      >
        <TrackSlider
          className="media-edit-seek"
          label={t('mediaPreview.playbackPosition')}
          min={0}
          max={duration}
          step={Math.min(0.001, duration)}
          value={Math.min(position, duration)}
          onValueChange={seek}
          onPointerDown={pause}
          trackContent={children}
          thumbProps={{ 'aria-valuetext': timeLabel(position) }}
        />
        {range && (
          <ClipRangeTrack
            duration={duration}
            range={range}
            change={change}
            previewBoundary={seek}
          />
        )}
      </div>
      {range && <ClipRangeFields duration={duration} range={range} change={change} />}
    </div>
  );
}

// 工具栏和快捷键共用边界校验，按下时读取播放时钟，避免取到上一次渲染的位置。
export function useClipControls({
  duration,
  seek,
  position,
  currentTime,
  play,
  onMark,
}: {
  duration: number;
  seek: (time: number) => void;
  position: number;
  currentTime: () => number;
  play: () => void;
  onMark: () => void;
}) {
  const [selection, setSelection] = useState<ClipBounds>();
  const [start, end] = selection ?? [0, duration];
  function change(range: ClipBounds) {
    setSelection(range);
    seek(range[0] !== start ? range[0] : range[1]);
  }
  function markTime(value: number) {
    return Math.min(duration, Math.round(value * 1000) / 1000);
  }
  function canMark(side: 'start' | 'end', time: number) {
    const step = Math.min(0.001, duration);
    return side === 'start' ? time <= end - step : time >= start + step;
  }
  function mark(side: 'start' | 'end') {
    const time = markTime(currentTime());
    if (!canMark(side, time)) return;
    onMark();
    setSelection(side === 'start' ? [time, end] : [start, time]);
    if (side === 'end') seek(time);
  }
  const onKeyDown: KeyboardEventHandler<HTMLDivElement> = (event) => {
    if (
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      !(event.target instanceof Element) ||
      event.target.closest(
        'input, textarea, select, [contenteditable="true"], [role="menu"], [role="combobox"], [role="listbox"]',
      )
    )
      return;
    const key = event.key.toLowerCase();
    if (key === 'i' || key === 'o') {
      event.preventDefault();
      if (!event.repeat) mark(key === 'i' ? 'start' : 'end');
    } else if (key === ' ' && !event.target.closest('button, a[href], [role="button"]')) {
      event.preventDefault();
      if (!event.repeat) play();
    }
  };
  const markers = (
    <div className="ui-action-row">
      {(['start', 'end'] as const).map((side) => {
        const label = t(side === 'start' ? 'mediaEdit.markStart' : 'mediaEdit.markEnd');
        const key = side === 'start' ? 'I' : 'O';
        return (
          <Button
            key={side}
            size="small"
            variant="secondary"
            aria-label={label}
            aria-keyshortcuts={key}
            title={`${label} (${key})`}
            disabled={!canMark(side, markTime(position))}
            onClick={() => mark(side)}
          >
            {label}
            <kbd aria-hidden="true">{key}</kbd>
          </Button>
        );
      })}
    </div>
  );
  return { start, end, change, onKeyDown, markers };
}
