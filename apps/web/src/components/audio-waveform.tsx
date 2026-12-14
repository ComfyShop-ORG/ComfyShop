import { useId, useMemo } from 'react';

const waveformWidth = 96;
const waveformHeight = 24;

function waveformPath(peaks: readonly number[], columns: number) {
  const count = Math.min(columns, peaks.length);
  const center = waveformHeight / 2;
  return Array.from({ length: count }, (_, index) => {
    const start = Math.floor((index * peaks.length) / count);
    const end = Math.floor(((index + 1) * peaks.length) / count);
    const peak = Math.max(...peaks.slice(start, end));
    const height = Math.max(1, Math.round(Math.sqrt(peak / 100) * (center - 1)));
    const x = ((index + 0.5) * waveformWidth) / count;
    return `M${x},${center - height}V${center + height}`;
  }).join('');
}

export function AudioWaveform({ peaks, progress }: { peaks: readonly number[]; progress: number }) {
  const gradient = useId();
  const paths = useMemo(
    () => ({
      compact: waveformPath(peaks, 28),
      detail: waveformPath(peaks, 60),
      wide: waveformPath(peaks, 160),
    }),
    [peaks],
  );
  return (
    <svg
      className="playback-waveform"
      viewBox={`0 0 ${waveformWidth} ${waveformHeight}`}
      preserveAspectRatio="none"
      fill="none"
      stroke={progress > 0 ? `url(#${gradient})` : 'currentColor'}
      aria-hidden="true"
    >
      {progress > 0 && (
        <defs>
          <linearGradient id={gradient} x2={waveformWidth} gradientUnits="userSpaceOnUse">
            <stop offset={progress} stopColor="var(--color-media-accent)" />
            <stop offset={progress} stopColor="currentColor" />
          </linearGradient>
        </defs>
      )}
      <path className="playback-waveform-detail" d={paths.detail} />
      <path className="playback-waveform-compact" d={paths.compact} />
      <path className="playback-waveform-wide" d={paths.wide} />
    </svg>
  );
}
