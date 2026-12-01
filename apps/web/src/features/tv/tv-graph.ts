import type { ComponentType } from 'react';
import type {
  Asset,
  Tv,
  TvGraph,
  TvNode,
  TvOutput,
  TvWorkflow,
  WorkflowFormData,
} from '@comfyshop/api-client';
import type { Node, XYPosition } from '@xyflow/react';
import {
  FileTextIcon,
  FrameIcon,
  ImageIcon,
  SpeakerLoudIcon,
  VideoIcon,
} from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import { createRequestId } from '../../data/request-id';
import { groupParameters, isAssetInput } from '../workflows/parameter-layout';

export type NodeKind = TvNode['kind'];
export type MaterialKind = Exclude<NodeKind, 'group'>;
export type FlowNode = Node<{ node: TvNode; memberCount?: number }, 'material' | 'group'>;
export type NodeMaterial = { text: string } | { item: Asset | TvOutput; output: boolean };
export type EditableGraph = Pick<TvGraph, 'nodes' | 'edges' | 'dismissed'>;
type MediaLookup = Pick<Tv, 'outputs' | 'assets'>;

export const kinds = ['text', 'image', 'video', 'audio', 'group'] as const;
export const materialNodeSize = { width: 232, height: 144 };
export const minNodeDimension = 80;
export const maxMaterialDimension = 6000;
export const tvCoordinateLimit = 1e7;
const groupNodeSize = { width: 416, height: 288 };
const newAudioNodeHeight = 120;
const defaultNodeSizes: Record<NodeKind, typeof materialNodeSize> = {
  text: materialNodeSize,
  image: materialNodeSize,
  video: { width: 256, height: 144 },
  audio: { width: 232, height: 96 },
  group: groupNodeSize,
};
const maxDefaultMediaHeight = 320;
export const kindIcons: Record<NodeKind, ComponentType> = {
  text: FileTextIcon,
  image: ImageIcon,
  video: VideoIcon,
  audio: SpeakerLoudIcon,
  group: FrameIcon,
};

export function kindLabel(kind: NodeKind) {
  return t(`tv.kind.${kind}`);
}

export function nodeSize(node: TvNode, material?: NodeMaterial) {
  const media = material && 'item' in material ? material.item.media : undefined;
  const size = defaultNodeSizes[node.kind];
  if ((media?.kind === 'image' || media?.kind === 'video') && media.width && media.height) {
    const sizedWidth =
      node.width ?? (node.height == null ? undefined : (node.height * media.width) / media.height);
    const width = Math.min(sizedWidth ?? size.width, maxMaterialDimension);
    const height = sizedWidth == null ? maxDefaultMediaHeight : maxMaterialDimension;
    const scale = Math.min(width / media.width, height / media.height);
    return {
      width: Math.max(minNodeDimension, Math.round(media.width * scale)),
      height: Math.max(minNodeDimension, Math.round(media.height * scale)),
    };
  }
  return { width: node.width ?? size.width, height: node.height ?? size.height };
}

export function materialLabel(node: TvNode, material?: NodeMaterial) {
  return (
    node.name ?? (material && 'item' in material ? material.item.filename : kindLabel(node.kind))
  );
}

export function makeNode(kind: NodeKind, position: XYPosition): TvNode {
  return {
    id: createRequestId(),
    kind,
    ...position,
    parentId: null,
    name: null,
    color: null,
    width: kind === 'group' ? groupNodeSize.width : null,
    height: kind === 'group' ? groupNodeSize.height : kind === 'audio' ? newAudioNodeHeight : null,
    text: null,
    assetId: null,
    activeOutput: null,
    workflow: null,
  };
}

export function fileKind(file: File): MaterialKind | undefined {
  const major = file.type.split('/')[0];
  if (major === 'image' || major === 'video' || major === 'audio' || major === 'text') return major;
  if (/\.(png|jpe?g|webp|gif|bmp|tiff?|avif|heic|heif)$/i.test(file.name)) return 'image';
  if (/\.(mp4|webm|mov|mkv)$/i.test(file.name)) return 'video';
  if (/\.(wav|mp3|ogg|flac|aac|m4a|opus|pcm|mulaw|ulaw|alaw|raw)$/i.test(file.name)) return 'audio';
  if (/\.(txt|md|csv|json)$/i.test(file.name)) return 'text';
}

export function activeOutput(node: TvNode, outputs: TvOutput[]): TvOutput | undefined {
  return node.activeOutput === 'input'
    ? undefined
    : (outputs.find((item) => item.id === node.activeOutput) ?? outputs[0]);
}

export function materialFor(node: TvNode, read: MediaLookup): NodeMaterial | undefined {
  const output = activeOutput(node, read.outputs[node.id] ?? []);
  if (output) return { item: output, output: true };
  if (node.text?.trim()) return { text: node.text };
  const asset = node.assetId && read.assets[node.assetId];
  if (asset) return { item: asset, output: false };
}

export function absolutePosition(node: TvNode, nodes: TvNode[]): XYPosition {
  const parent = nodes.find((item) => item.id === node.parentId);
  return { x: node.x + (parent?.x ?? 0), y: node.y + (parent?.y ?? 0) };
}

export function removeElements(
  graph: TvGraph,
  nodes: Set<string>,
  edges: Set<string>,
  generated: string[],
) {
  return {
    ...graph,
    nodes: graph.nodes
      .filter((node) => !nodes.has(node.id))
      .map((node) =>
        node.parentId && nodes.has(node.parentId)
          ? { ...node, ...absolutePosition(node, graph.nodes), parentId: null }
          : node,
      ),
    edges: graph.edges.filter(
      (edge) => !edges.has(edge.id) && !nodes.has(edge.source) && !nodes.has(edge.target),
    ),
    dismissed: [...new Set([...graph.dismissed, ...generated.filter((id) => nodes.has(id))])],
  };
}

/** 撤销一次编辑，同时保留编辑后回传的成品。 */
export function replayEdit(current: TvGraph, from: EditableGraph, to: EditableGraph): TvGraph {
  function replay<T extends { id: string }>(list: T[], before: T[], after: T[]) {
    const items = new Map(list.map((item) => [item.id, item]));
    const old = new Map(before.map((item) => [item.id, item]));
    const desired = new Set(after.map((item) => item.id));
    for (const id of old.keys()) if (!desired.has(id)) items.delete(id);
    for (const item of after) if (item !== old.get(item.id)) items.set(item.id, item);
    return [
      ...after.flatMap(({ id }) => items.get(id) ?? []),
      ...[...items.values()].filter(({ id }) => !desired.has(id)),
    ];
  }
  const restored = new Set(from.dismissed.filter((id) => !to.dismissed.includes(id)));
  return {
    ...current,
    nodes: replay(current.nodes, from.nodes, to.nodes),
    edges: replay(current.edges, from.edges, to.edges),
    dismissed: [...new Set([...current.dismissed, ...to.dismissed])].filter(
      (id) => !restored.has(id),
    ),
  };
}

export function linkedFields(form: WorkflowFormData) {
  const { default: main, advanced } = groupParameters(
    form.fields,
    form.parameterLayout,
    form.parameterControls,
    form.originalDefaults,
    form.parameterPresentation,
  );
  return [...main, ...advanced].filter(
    (field) => field.kind === 'string' || isAssetInput(field.kind),
  );
}

type MaterialEdge = { id: string; source: TvNode; contentType?: string };
export type FieldLink = { options: MaterialEdge[]; selected?: MaterialEdge };
const draftSourcePrefix = 'source:';

export function unconnectedReferenceSources(graph: TvGraph, nodeId: string, data: MediaLookup) {
  const connected = new Set(
    graph.edges.filter((edge) => edge.target === nodeId).map((edge) => edge.source),
  );
  return graph.nodes.flatMap<MaterialEdge>((source) => {
    if (source.id === nodeId || connected.has(source.id)) return [];
    const material = materialFor(source, data);
    return material && 'item' in material
      ? [{ id: draftSourcePrefix + source.id, source, contentType: material.item.contentType }]
      : [];
  });
}

export function persistReferenceLinks(
  graph: TvGraph,
  nodeId: string,
  draft: TvWorkflow['bindings'],
) {
  const edges = [...graph.edges];
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const bindings = Object.fromEntries(
    Object.entries(draft).map(([field, link]) => {
      if (!link?.startsWith(draftSourcePrefix)) return [field, link];
      const source = link.slice(draftSourcePrefix.length);
      if (source === nodeId || !nodes.has(source) || nodes.get(source)?.kind === 'group')
        return [field, null];
      const existing = edges.find((edge) => edge.source === source && edge.target === nodeId);
      if (existing) return [field, existing.id];
      const id = createRequestId();
      edges.push({ id, source, target: nodeId });
      return [field, id];
    }),
  );
  return { edges, bindings };
}

export function fieldLinks(
  graph: TvGraph,
  nodeId: string,
  form: WorkflowFormData,
  bindings: TvWorkflow['bindings'],
  unconnected: MaterialEdge[] = [],
) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const links = graph.edges.flatMap<MaterialEdge>((edge) => {
    const source = nodes.get(edge.source);
    return edge.target === nodeId && source ? [{ id: edge.id, source }] : [];
  });
  const assigned = new Set<string>();
  const result = new Map<string, FieldLink>();
  const fields = linkedFields(form);
  const positions = new Map(
    form.referenceGroups?.flatMap((group) =>
      group.fieldIds.map((id, index) => [id, index + 1] as const),
    ),
  );
  for (const field of fields) {
    const kinds =
      field.kind === 'string' ? ['text'] : [field.kind, ...(field.additionalAssetKinds ?? [])];
    const options = links.filter(({ source }) => kinds.includes(source.kind));
    if (positions.has(field.id)) {
      options.push(
        ...unconnected.filter(
          ({ source, contentType }) =>
            kinds.includes(source.kind) &&
            !!contentType &&
            field.acceptedContentTypes.includes(contentType),
        ),
      );
    }
    const selected = options.find(({ id }) => id === bindings[field.id] && !assigned.has(id));
    if (selected) assigned.add(selected.id);
    result.set(field.id, { options, selected });
  }
  const priority = (field: (typeof fields)[number]) =>
    field.optional ? (positions.get(field.id) ?? 0) : 0;
  for (const field of fields.toSorted((a, b) => priority(a) - priority(b))) {
    const link = result.get(field.id)!;
    if (link.selected || (Object.hasOwn(bindings, field.id) && bindings[field.id] === null))
      continue;
    link.selected = link.options.find(
      ({ id }) => !assigned.has(id) && !id.startsWith(draftSourcePrefix),
    );
    if (link.selected) assigned.add(link.selected.id);
  }
  for (const group of form.referenceGroups ?? []) {
    const slots = group.fieldIds.flatMap((id) => {
      const link = result.get(id);
      return link ? [link] : [];
    });
    const selected = slots.flatMap((slot) => (slot.selected ? [slot.selected] : []));
    slots.forEach((slot, index) => {
      slot.selected = selected[index];
    });
  }
  return result;
}

export function swapBinding(
  links: Map<string, FieldLink>,
  bindings: TvWorkflow['bindings'],
  fieldId: string,
  nextId: string | null,
  group: readonly string[],
) {
  const next = { ...bindings };
  if (nextId === null) {
    const removed = links.get(fieldId)?.selected?.id;
    if (!removed) return bindings;
    for (const [id, link] of links) {
      if (link.options.some((option) => option.id === removed)) {
        next[id] = link.selected?.id ?? null;
      }
    }
    const kept = group.flatMap((id) => {
      const selected = links.get(id)?.selected;
      return id !== fieldId && selected ? [selected.id] : [];
    });
    group.forEach((id, index) => {
      next[id] = kept[index] ?? null;
    });
    return next;
  }
  const previous = links.get(fieldId)?.selected;
  for (const id of group) next[id] = links.get(id)?.selected?.id ?? null;
  next[fieldId] = nextId;
  for (const [id, link] of links) {
    if (id === fieldId || link.selected?.id !== nextId) continue;
    if (previous && link.options.some((edge) => edge.id === previous.id)) next[id] = previous.id;
    else if (group.includes(id)) next[id] = null;
    else delete next[id];
  }
  return next;
}

export async function readTextMaterial(src: string) {
  const response = await fetch(src, { headers: { Range: 'bytes=0-262147' } });
  if (!response.ok) throw new Error(t('mediaPreview.textUnavailable'));
  const text = await response.text();
  if (text.length > 65536) throw new Error(t('tv.textTooLong'));
  return text;
}
