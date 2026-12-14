import { useEffect, useRef, useState } from 'react';
import { size, space } from '@comfyshop/tokens';
import { readDisplayPreference, rememberDisplayPreference } from '../../../app/display-preferences';
import { t } from '../../../app/i18n';

const key = 'tvAssistantWidth';
const minimum = 320;
const step = parseFloat(space['4']);

export function usePanelWidth() {
  const [viewport, setViewport] = useState(window.innerWidth);
  const [width, setWidth] = useState(() => Number(readDisplayPreference(key)) || undefined);
  const origin = useRef<{ start: number; width: number; saved?: number } | null>(null);
  const max = Math.max(minimum, Math.min(viewport - 380, Math.floor(viewport * 0.6)));
  const clamp = (n: number) => Math.min(max, Math.max(minimum, Math.round(n)));
  const pixels = clamp(width ?? Math.min(parseFloat(size.sidebar), viewport * 0.4));
  const save = (n?: number) => {
    const px = n === undefined ? undefined : clamp(n);
    setWidth(px);
    rememberDisplayPreference(key, px?.toString() ?? null);
  };
  useEffect(() => {
    const update = () => {
      if (origin.current) setWidth(origin.current.saved);
      origin.current = null;
      setViewport(window.innerWidth);
    };
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  return {
    pixels: viewport > 700 ? pixels : undefined,
    handle: (
      <div
        className="assistant-handle"
        tabIndex={0}
        role="separator"
        aria-orientation="vertical"
        aria-label={t('tv.assistantResize')}
        aria-valuemin={minimum}
        aria-valuemax={max}
        aria-valuenow={pixels}
        onDoubleClick={() => save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') save();
          else if (e.key === 'ArrowLeft') save(pixels + step);
          else if (e.key === 'ArrowRight') save(pixels - step);
          else if (e.key === 'Home') save(minimum);
          else if (e.key === 'End') save(max);
          else return;
          e.preventDefault();
        }}
        onPointerDown={(e) => {
          if (e.button || !e.isPrimary) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          origin.current = { start: e.clientX, width: pixels, saved: width };
        }}
        onPointerMove={(e) => {
          const drag = origin.current;
          if (drag && e.currentTarget.hasPointerCapture(e.pointerId))
            setWidth(clamp(drag.width + drag.start - e.clientX));
        }}
        onPointerUp={(e) => {
          const drag = origin.current;
          if (drag && e.currentTarget.hasPointerCapture(e.pointerId) && drag.start !== e.clientX)
            save(drag.width + drag.start - e.clientX);
          origin.current = null;
        }}
        onLostPointerCapture={() => {
          if (origin.current) setWidth(origin.current.saved);
          origin.current = null;
        }}
      />
    ),
  };
}
