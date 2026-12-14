import { useState } from 'react';
import { readDisplayPreference, rememberDisplayPreference } from '../../app/display-preferences';

export type TvCanvasPreferences = {
  gridStyle: 'dots' | 'lines' | 'blank';
  snapToGrid: boolean;
  showSelectedWiresOnly: boolean;
  showNodeCaptions: boolean;
  assistantOpen: boolean;
};

export function useTvCanvasPreferences(tvId: string) {
  const prefix = `tvCanvas.${tvId}` as const;
  const [preferences, setPreferences] = useState<TvCanvasPreferences>(() => {
    const grid = readDisplayPreference(`${prefix}.gridStyle`);
    return {
      gridStyle: grid === 'lines' || grid === 'blank' ? grid : 'dots',
      snapToGrid: readDisplayPreference(`${prefix}.snapToGrid`) === 'true',
      showSelectedWiresOnly: readDisplayPreference(`${prefix}.showSelectedWiresOnly`) === 'true',
      showNodeCaptions: readDisplayPreference(`${prefix}.showNodeCaptions`) === 'true',
      assistantOpen: readDisplayPreference(`${prefix}.assistantOpen`) === 'true',
    };
  });

  function update<Key extends keyof TvCanvasPreferences>(
    key: Key,
    value: TvCanvasPreferences[Key],
  ) {
    setPreferences((previous) => ({ ...previous, [key]: value }));
    // 每项单独写入，两个标签页修改不同设置时可以各自保留。
    rememberDisplayPreference(
      `${prefix}.${key}`,
      value === false || value === 'dots' ? null : String(value),
    );
  }

  return [preferences, update] as const;
}
