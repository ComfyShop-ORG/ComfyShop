import { createContext } from 'react';

export const masonryDensityLevels = ['1', '2', '3', '4', '5'] as const;
export const defaultMasonryDensity = masonryDensityLevels[0];
export type MasonryDensity = (typeof masonryDensityLevels)[number];

export const MasonryDensityContext = createContext<MasonryDensity>(defaultMasonryDensity);

export function isMasonryDensity(value: string | null): value is MasonryDensity {
  return masonryDensityLevels.some((level) => level === value);
}
