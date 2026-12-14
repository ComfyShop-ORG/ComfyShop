import type { Media, TvGraph, TvNode } from '@comfyshop/api-client';
import type { TvCanvasData } from './tv-context';
import { materialFor, materialLabel, mediaAspectRatio } from './tv-graph';

type TvEdge = TvGraph['edges'][number];
export type SequenceRange = NonNullable<TvNode['sequenceClips']>[number];
export type SequenceClip = SequenceRange & { label: string; media: Media };
export type SequenceSegment = SequenceClip & {
  start: number;
  end: number;
  duration: number;
  sourceDurationMs: number;
  sourceEndMs: number;
};
export type TrimSide = 'head' | 'tail';

export const emptySequence: readonly SequenceClip[] = [];
export const minimumClipMs = 100;
export const maximumSequenceClips = 4000;
const imageDurationMs = 3000;

export function sequenceTrack(node: TvNode, inputs: TvEdge[]) {
  const saved = node.sequenceClips ?? [];
  const recorded = new Set(saved.map(({ edgeId }) => edgeId));
  return [
    ...saved,
    ...inputs.flatMap(({ id }) =>
      recorded.has(id) ? [] : [{ id, edgeId: id, inMs: 0, outMs: null }],
    ),
  ];
}

export function sequenceClipsByNode(nodes: TvNode[], edges: TvEdge[], data: TvCanvasData) {
  const inputs = new Map<string, TvEdge[]>();
  for (const node of nodes) if (node.kind === 'sequence') inputs.set(node.id, []);
  if (!inputs.size) return new Map<string, SequenceClip[]>();
  const byNode = new Map(nodes.map((node) => [node.id, node]));
  const byEdge = new Map(edges.map((edge) => [edge.id, edge]));
  for (const edge of edges) inputs.get(edge.target)?.push(edge);

  const tracks = new Map<string, SequenceClip[]>();
  for (const [id, connections] of inputs) {
    tracks.set(
      id,
      sequenceTrack(byNode.get(id)!, connections).flatMap<SequenceClip>((clip) => {
        const edge = byEdge.get(clip.edgeId);
        const source = edge?.target === id && byNode.get(edge.source);
        if (!source) return [];
        const material = materialFor(source, data);
        if (!material || !('item' in material)) return [];
        const { media } = material.item;
        return media.kind === 'image' || (media.kind === 'video' && media.video)
          ? [{ ...clip, label: materialLabel(source, material), media }]
          : [];
      }),
    );
  }
  return tracks;
}

export function placeSequence(
  clips: readonly SequenceClip[],
  measuredDurations: ReadonlyMap<string, number>,
) {
  let endMs = 0;
  return clips.flatMap<SequenceSegment>((clip) => {
    const sourceDurationMs = clip.media.video
      ? clip.media.durationMs || measuredDurations.get(clip.media.video)
      : Math.max(imageDurationMs, clip.outMs ?? 0);
    if (!sourceDurationMs) return [];
    const sourceEndMs = Math.min(sourceDurationMs, clip.outMs ?? sourceDurationMs);
    const durationMs = sourceEndMs - clip.inMs;
    if (durationMs <= 0) return [];
    const start = endMs / 1000;
    endMs += durationMs;
    return [
      {
        ...clip,
        start,
        end: endMs / 1000,
        duration: durationMs / 1000,
        sourceDurationMs,
        sourceEndMs,
      },
    ];
  });
}

export function frameSize(ratio: string, resolution: number, first?: SequenceSegment) {
  const [x, y] = ratio.split(':').map(Number);
  const aspect = ratio === 'source' ? (mediaAspectRatio(first?.media) ?? 16 / 9) : x / y;
  // 以所选档位的长短边为上限，并保持编码器需要的偶数尺寸。
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  const height = Math.min(
    resolution / Math.min(1, aspect),
    (resolution * 16) / 9 / Math.max(1, aspect),
  );
  return { width: even(height * aspect), height: even(height) };
}

export function trimLimits(clip: SequenceSegment, side: TrimSide) {
  return side === 'head'
    ? { min: 0, max: clip.sourceEndMs - minimumClipMs, value: clip.inMs }
    : { min: clip.inMs + minimumClipMs, max: clip.sourceDurationMs, value: clip.sourceEndMs };
}

export function updateSequenceTrack(
  graph: TvGraph,
  id: string,
  update: (track: SequenceRange[]) => SequenceRange[],
) {
  const node = graph.nodes.find((node) => node.id === id && node.kind === 'sequence');
  if (!node) return graph;
  const track = sequenceTrack(
    node,
    graph.edges.filter((edge) => edge.target === id),
  );
  const next = update(track);
  if (next === track || next.length > maximumSequenceClips) return graph;
  return {
    ...graph,
    nodes: graph.nodes.map((entry) => (entry === node ? { ...node, sequenceClips: next } : entry)),
  };
}
