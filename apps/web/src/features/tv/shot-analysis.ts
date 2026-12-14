import type { ApiClient, AssistantInput, TvGraph, TvNode } from '@comfyshop/api-client';
import { z } from 'zod';
import { t } from '../../app/i18n';
import { language } from '../../app/language';
import { readVideoSamples } from '../../components/video-samples';
import { maxTextLength } from '../../data/read-text-material';
import { createRequestId } from '../../data/request-id';
import { audioBuffer, audioWav, createAudioEdit } from '../media-editor/audio-edit';
import { timeLabel } from '../media-editor/clip-range';
import { editedFile, type EditSource } from '../media-editor/media-edit';
import { captureFrame, trimVideo } from '../media-editor/video-export';
import { checkGraphLimits, previewEdit, References, storyboardEdit } from './assistant/canvas';
import { jpeg, maxVisuals, outputPosition } from './assistant/references';
import { readSkill } from './assistant/workflows';
import { shotSamples, type Scan, type Shot } from './shot-detection';
import type { useTvEditor } from './tv-context';
import {
  absolutePosition,
  makeNode,
  nodeGap,
  nodeSize,
  openTvPosition,
  wrapTvGroup,
} from './tv-graph';

type Editor = ReturnType<typeof useTvEditor>;
export type ShotSource = Extract<EditSource, { kind: 'video' }>;
export const shotTextLimit = maxTextLength - 160;
export const shotRange = (shot: Shot) => timeLabel(shot.start) + ' – ' + timeLabel(shot.end);

const result = z.array(
  z.object({
    id: z.number().int().positive(),
    text: z.string().trim().min(1).max(shotTextLimit),
  }),
);

export function readShotResult(text: string, ids: number[]) {
  try {
    const items = result.parse(
      JSON.parse(
        text
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/, ''),
      ),
    );
    const byId = new Map(items.map((item) => [item.id, item.text]));
    if (items.length === ids.length && ids.every((id) => byId.has(id))) return byId;
  } catch {
    // 不按返回位置猜测镜号，重试只分析未填的镜头。
  }
  throw new Error(t('tv.shotsInvalid'));
}

export async function analyzeShots(
  api: ApiClient,
  editor: Editor,
  source: ShotSource,
  node: TvNode,
  itemId: string,
  scan: Scan,
  signal: AbortSignal,
  receive: (results: Map<number, string>, samples: Map<number, number[]>) => void,
) {
  const skill = await readSkill('shot-analysis');
  const position = outputPosition(editor.data, node.id, itemId);
  const queue = scan.shots.flatMap((shot, i) =>
    shot.selected && !shot.text.trim() ? [{ shot, id: i + 1 }] : [],
  );
  while (queue.length) {
    const batch = queue.splice(0, Math.floor(maxVisuals / 3));
    const visuals: NonNullable<AssistantInput['visuals']> = [];
    const samples = new Map<number, number[]>();
    const ranges = [];
    for (const { shot, id } of batch) {
      signal.throwIfAborted();
      const ratios = shotSamples(shot, scan);
      const { frames, times } = await readVideoSamples(source.src, signal, {
        start: shot.start * 1000,
        end: shot.end * 1000,
        ratios,
        maxSide: 768,
        format: 'image/jpeg',
      });
      if (
        !frames.length ||
        frames.length !== ratios.length ||
        times.some(
          (ms, i) =>
            ms < Math.round(shot.start * 1000) ||
            ms >= Math.round(shot.end * 1000) ||
            (i && ms <= times[i - 1]),
        )
      )
        throw new Error(t('mediaEdit.frameFailed'));
      frames.forEach((url, i) =>
        visuals.push({ ref: 1, ...position, jpeg: jpeg(url), atMs: times[i] }),
      );
      samples.set(id, times);
      ranges.push({
        id,
        startMs: Math.round(shot.start * 1000),
        endMs: Math.round(shot.end * 1000),
        samplesMs: times,
      });
    }
    signal.throwIfAborted();
    const instruction = [
      skill,
      '本次只分析下列镜头，样本时间单位为毫秒。每镜用简短的多行文字描述景别构图、动作、运镜和节奏。',
      '只返回 JSON 数组，每项为 {"id":原镜号整数,"text":"分析正文"}。逐项对应，不要合并或增补。正文语言 ' +
        language,
      JSON.stringify(ranges),
    ].join('\n');
    const response = await api.assistant(
      editor.data.id,
      {
        dialogue: [{ role: 'user', text: instruction }],
        scene: '{}',
        readOnly: true,
        enableTools: false,
        visuals,
      },
      signal,
    );
    signal.throwIfAborted();
    receive(
      readShotResult(
        response.text,
        batch.map((b) => b.id),
      ),
      samples,
    );
  }
}

// 仅在新分镜组成的临时子图上排版，再整体避让原画布，避免移动用户调整过的来源和分组。
export function insertShots(editor: Editor, graph: TvGraph, source: TvNode, shots: Shot[]) {
  const selected = shots.flatMap((shot, i) => {
    if (!shot.selected) return [];
    const name = t('tv.shotNumber', i + 1);
    const text = name + '  ' + shotRange(shot) + '\n\n' + shot.text.trim();
    if (text.length > maxTextLength) throw new Error(t('tv.textTooLong'));
    return [{ name, text, first: null, last: null }];
  });
  if (!selected.length || !graph.nodes.some((n) => n.id === source.id))
    throw new Error(t('tv.assistantChanged'));
  const base = { ...graph, nodes: [{ ...source, parentId: null, x: 0, y: 0 }], edges: [] };
  const edit = storyboardEdit({
    tool: 'write_storyboard',
    source: 1,
    count: selected.length,
    shots: selected,
    scope: 'tree',
    layout: null,
    relation: 'new',
  });
  edit.commands.push({
    op: 'arrange',
    mode: selected.length <= 5 ? 'column' : 'grid',
    targets: selected.map((_, i) => -i - 1),
    fitText: false,
    spacing: 'standard',
    columns: selected.length <= 5 ? null : Math.ceil(Math.sqrt(selected.length)),
  });
  const placed = previewEdit(
    base,
    edit,
    new References(base, []),
    [],
    createRequestId(),
    editor,
  ).graph;
  const members = placed.nodes.slice(1);
  const group = { ...makeNode('group', { x: 0, y: 0 }), name: t('tv.shots') };
  const wrapped = wrapTvGroup(placed, group, members, editor.displayedSize);
  const container = wrapped.nodes.at(-1)!;
  const anchor = graph.nodes.find((n) => n.id === source.parentId) ?? source;
  const origin = absolutePosition(source, graph.nodes);
  const size = nodeSize(container);
  origin.x = anchor.x + editor.displayedSize(anchor).width + nodeGap * 3;
  origin.y += (editor.displayedSize(source).height - size.height) / 2;
  const point = openTvPosition(graph, origin, size, editor.displayedSize);
  const next = {
    ...graph,
    nodes: [...graph.nodes, ...wrapped.nodes.slice(1, -1), { ...container, ...point }],
    edges: [...graph.edges, ...wrapped.edges],
  };
  checkGraphLimits(next);
  return { next, groupId: group.id };
}

export async function extractReference(
  kind: 'frame' | 'clip' | 'audio',
  player: HTMLVideoElement,
  source: ShotSource,
  shot: Shot,
  signal: AbortSignal,
  progress: (ratio: number) => void,
) {
  const { start, end } = shot;
  const range = Math.round(start * 1000) + '-' + Math.round(end * 1000);
  if (kind === 'frame') {
    const time = player.currentTime;
    const frame = await captureFrame(player, time, signal);
    return editedFile(frame, source.filename, 'frame-' + Math.round(time * 1000) + 'ms.png');
  }
  if (kind === 'clip') {
    const { blob, extension } = await trimVideo(source.src, [start, end], signal, progress);
    return editedFile(blob, source.filename, 'clip-' + range + extension);
  }
  try {
    const buffer = await audioBuffer(source.media, signal);
    if (start >= buffer.duration) throw new Error();
    const audio = await createAudioEdit(buffer, [start, end], 'keep', 1, true).render(signal);
    const wav = await audioWav(audio, signal, progress);
    return editedFile(wav, source.filename, 'audio-' + range + '.wav');
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(
      t(error instanceof RangeError ? 'mediaEdit.audioTooLarge' : 'mediaEdit.audioUnsupported'),
      { cause: error },
    );
  }
}
