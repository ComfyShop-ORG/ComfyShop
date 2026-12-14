import type { KeyboardEventHandler, ReactNode, Ref } from 'react';
import type { Asset, TaskCreate } from '@comfyshop/api-client';
import { t } from '../../app/i18n';
import { fittedCardThumbnail } from '../../data/card-thumbnail';
import { createRequestId } from '../../data/request-id';

export type EditSource =
  | { kind: 'image'; filename: string; src: string; preview?: string }
  | { kind: 'video'; filename: string; src: string; preview?: string; media: Asset['media'] }
  | { kind: 'audio'; filename: string; src: string; durationMs: number | null; preview?: never }
  | { kind: 'text'; filename: string; src?: string; text?: string };
export type EditedFile = { file: File; id: string; row: number; column: number };
export type EditSaveMode = 'create' | 'replace';
export const maxParts = 100;
export const gridPresets = [2, 3, 4, 5] as const;
export type MediaStart =
  | { kind: 'grid'; size: (typeof gridPresets)[number] | 'custom' }
  | { kind: 'inpaint'; prompt?: string }
  | { kind: 'crop' | 'orientation' | 'annotate' | 'outpaint' }
  | { kind: 'frame'; at: 'current' | 'first' | 'last'; time?: number }
  | { kind: 'trim' | 'videoCrop' | 'intro' }
  | { kind: 'audioTrim' | 'split' | 'speed' };
export type EditDestination = {
  mediaStart?: MediaStart;
  canvasTarget?: () => Promise<NonNullable<TaskCreate['tvEdit']>>;
  saveToInput?: boolean;
  sourceAction?: {
    label: string;
    render: (context: {
      image: HTMLImageElement;
      back: () => void;
      close: () => void;
    }) => ReactNode;
  };
  onSave: (files: EditedFile[], mode: EditSaveMode) => Promise<void>;
  close: () => void;
};

// 弹框在加载和编辑之间保持挂载，具体工具处理自己的快捷键和退出条件。
export type EditorCommands = {
  busy: boolean;
  canCancel?: boolean;
  cancelTool?: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
};
export type EditorWindow = {
  fullscreen: boolean;
  setFullscreen: (next: boolean) => void;
  commands: Ref<EditorCommands>;
  loading: (error?: string) => ReactNode;
};
export type EditorSession = EditDestination & { view: EditorWindow };

export function assetEditSource({
  media,
  filename,
}: Pick<Asset, 'media' | 'filename'>): EditSource | undefined {
  const { kind } = media;
  if (kind !== 'image' && kind !== 'video' && kind !== 'audio' && kind !== 'text') return;
  const src = kind === 'video' ? media.video || media.src : media.src;
  if (!src) return;
  if (kind === 'image' || kind === 'video') {
    const preview = fittedCardThumbnail(media, 192, 144, 1)?.src;
    return kind === 'video'
      ? { kind, src, filename, preview, media }
      : { kind, src, filename, preview };
  }
  if (kind === 'audio') return { kind, src, filename, durationMs: media.durationMs };
  return { kind, src, filename };
}

export function editorTitle(kind: EditSource['kind']) {
  return t(kind === 'image' ? 'imageEdit.title' : `mediaEdit.${kind}`);
}

export function pauseMedia(container?: Element | null) {
  container?.querySelectorAll<HTMLMediaElement>('video, audio').forEach((media) => media.pause());
}

export function editedFile(
  blob: Blob,
  filename: string,
  suffix: string,
  row = 0,
  column = 0,
): EditedFile {
  const base = filename.replace(/\.[^.]+$/, '') || filename;
  return {
    file: new File(
      [blob],
      `${Array.from(base)
        .slice(0, 199 - Array.from(suffix).length)
        .join('')}-${suffix}`,
      { type: blob.type },
    ),
    id: createRequestId(),
    row,
    column,
  };
}

export function splitText(text: string, mode: 'lines' | 'paragraphs') {
  const normalized = text.replace(/\r\n?/g, '\n');
  return normalized
    .split(mode === 'lines' ? /\n/ : /\n(?:[^\S\n]*\n)+/)
    .filter((part) => part.trim().length > 0);
}
