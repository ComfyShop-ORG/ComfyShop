import { useSyncExternalStore } from 'react';
import { defaultMasonryDensity, isMasonryDensity } from '@comfyshop/media/density';
import type { MasonryDensity } from '@comfyshop/media/density';

export type DisplayToggle = 'fullWidth' | 'workflowFullscreen';
type DensityPreference = 'masonryDensity' | 'promptLibraryDensity';
type DisplayPreference =
  | DisplayToggle
  | 'theme'
  | 'glass'
  | 'radius'
  | DensityPreference
  | 'promptLibrarySidebar'
  | 'tvAssistantWidth'
  | 'modelGestureHintSeen'
  | `tvCanvas.${string}.${string}`;

const glassStrengthProperty = '--ui-glass-strength';
const radiusProperty = '--radius-default';
const radiusChangeEvent = 'comfyshop:radius-change';
export const maxCustomRadius = 24;

export function readDisplayPreference(key: DisplayPreference) {
  try {
    return localStorage.getItem(`comfyshop.${key}`);
  } catch {
    return null;
  }
}

export function rememberDisplayPreference(key: DisplayPreference, value: string | null) {
  const storageKey = `comfyshop.${key}`;
  try {
    if (value === null) localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, value);
  } catch {
    // 浏览器禁止保存时，切换仍在当前页面生效。
  }
}

export function readMasonryDensity(
  key: DensityPreference = 'masonryDensity',
  fallback: MasonryDensity = defaultMasonryDensity,
): MasonryDensity {
  const saved = readDisplayPreference(key);
  return isMasonryDensity(saved) ? saved : fallback;
}

/** 在首次渲染前恢复控件外观。 */
export function restoreDisplayPreferences() {
  const root = document.documentElement;
  const glass = readDisplayPreference('glass');
  if (glass !== null && /^(?:[1-9]?\d|100)$/.test(glass)) setGlassStrength(Number(glass));

  const radius = readDisplayPreference('radius');
  if (radius && /^\d{1,2}px$/.test(radius)) {
    root.style.setProperty(
      radiusProperty,
      `${Math.min(Number.parseInt(radius, 10), maxCustomRadius)}px`,
    );
  }
  for (const preference of ['fullWidth', 'workflowFullscreen'] as const) {
    const value = readDisplayPreference(preference);
    if (value === 'on' || value === 'off') root.dataset[preference] = value;
  }
}

export function readGlassStrength() {
  return Number(getComputedStyle(document.documentElement).getPropertyValue(glassStrengthProperty));
}

export function setGlassStrength(strength: number) {
  const root = document.documentElement;
  const value = String(strength);
  root.dataset.glass = strength === 0 ? 'off' : 'on';
  root.toggleAttribute('data-glass-above-default', strength > 50);
  root.style.setProperty(glassStrengthProperty, value);
}

function readCustomRadius() {
  return document.documentElement.style.getPropertyValue(radiusProperty);
}

function subscribeToRadius(update: () => void) {
  window.addEventListener(radiusChangeEvent, update);
  return () => window.removeEventListener(radiusChangeEvent, update);
}

export function useCustomRadius() {
  return useSyncExternalStore(subscribeToRadius, readCustomRadius);
}

export function setCustomRadius(value: string | null) {
  const style = document.documentElement.style;
  if (value === null) style.removeProperty(radiusProperty);
  else style.setProperty(radiusProperty, value);
  rememberDisplayPreference('radius', value);
  window.dispatchEvent(new Event(radiusChangeEvent));
}
