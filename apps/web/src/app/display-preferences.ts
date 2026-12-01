import { useSyncExternalStore } from 'react';

export type DisplayToggle = 'glass' | 'fullWidth' | 'workflowFullscreen';
type DisplayPreference = DisplayToggle | 'theme' | 'radius' | 'modelGestureHintSeen';

const radiusProperty = '--radius-default';
const radiusChangeEvent = 'comfyshop:radius-change';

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
