import { assetEditSource, type EditSource } from '../media-editor/media-edit';
import type { ComponentType } from 'react';
import type { PromptMaterial } from '../workflows/prompt-references';
import type {
  Asset,
  InputValue,
  Media,
  Tv,
  TvGraph,
  TvNode,
  TvOutput,
  TvWorkflow,
  Workflow,
  WorkflowFormData,
  WorkflowInput,
} from '@comfyshop/api-client';
import type { Node, XYPosition } from '@xyflow/react';
import { size, space } from '@comfyshop/tokens';
import {
  FileTextIcon,
  FrameIcon,
  ImageIcon,
  SpeakerLoudIcon,
  TrackNextIcon,
  VideoIcon,
} from '@radix-ui/react-icons';
import { t } from '../../app/i18n';
import { createRequestId } from '../../data/request-id';
import { groupParameters, isAssetInput } from '../workflows/parameter-layout';

export type NodeKind = TvNode['kind'];
export type MaterialKind = Exclude<NodeKind, 'group' | 'sequence'>;
export type FlowNode = Node<
  { node: TvNode; memberCount?: number; sequenceAspectRatio?: number },
  'material' | 'group'
>;
export type NodeMaterial = { text: string } | { item: Asset | TvOutput; output: boolean };
export type EditableGraph = Pick<TvGraph, 'nodes' | 'edges' | 'dismissed'>;
type MediaLookup = Pick<Tv, 'outputs' | 'assets'>;

export const kinds = ['text', 'image', 'video', 'audio', 'sequence', 'group'] as const;

export function isMaterialKind(kind: NodeKind): kind is MaterialKind {
  return kind !== 'group' && kind !== 'sequence';
}

export function canConnectKinds(source: NodeKind, target: NodeKind) {
  if (target === 'sequence') return source === 'image' || source === 'video';
  return isMaterialKind(source) && isMaterialKind(target);
}
export const materialNodeSize = {
  width: Number.parseFloat(size['tv-node-width']),
  height: Number.parseFloat(size['tv-node-height']),
};
const minNodeDimension = 80;
const maxMaterialDimension = 6000;
export const tvCoordinateLimit = 1e7;

export const nodeGap = Number.parseFloat(space['6']);
export const arrangeGeometry = { standardGap: nodeGap, coordinateLimit: tvCoordinateLimit };
type MeasureNode = (node: TvNode) => { width: number; height: number };

export function canConnect(
  graph: TvGraph,
  { source, target }: Pick<TvGraph['edges'][number], 'source' | 'target'>,
) {
  if (source === target) return false;
  const from = graph.nodes.find((node) => node.id === source);
  const to = graph.nodes.find((node) => node.id === target);
  return (
    !!from &&
    !!to &&
    canConnectKinds(from.kind, to.kind) &&
    !graph.edges.some((edge) => edge.source === source && edge.target === target)
  );
}

export function openTvPosition(
  graph: TvGraph,
  { x, y }: XYPosition,
  { width, height }: typeof materialNodeSize,
  sizeOf: MeasureNode,
) {
  const occupied = graph.nodes
    .map((node) => ({ ...absolutePosition(node, graph.nodes), ...sizeOf(node) }))
    .filter((node) => x + width + nodeGap > node.x && x < node.x + node.width + nodeGap)
    .toSorted((left, right) => left.y - right.y);
  for (const node of occupied) {
    if (y + height + nodeGap <= node.y) break;
    y = Math.max(y, node.y + node.height + nodeGap);
  }
  return clampPoint({ x, y });
}

export function wrapTvGroup(
  graph: TvGraph,
  group: TvNode,
  members: TvNode[],
  sizeOf: MeasureNode,
  mergedGroups: string[] = [],
): TvGraph {
  const positions = members.map((node) => {
    const position = absolutePosition(node, graph.nodes);
    const size = sizeOf(node);
    return {
      id: node.id,
      ...position,
      right: position.x + size.width,
      bottom: position.y + size.height,
    };
  });
  const { x, y } = clampPoint({
    x: Math.min(...positions.map((pos) => pos.x)) - nodeGap,
    y: Math.min(...positions.map((pos) => pos.y)) - nodeGap,
  });
  const width = Math.min(
    tvCoordinateLimit,
    Math.max(...positions.map((pos) => pos.right)) - x + nodeGap,
  );
  const height = Math.min(
    tvCoordinateLimit,
    Math.max(...positions.map((pos) => pos.bottom)) - y + nodeGap,
  );
  const positionsById = new Map(positions.map((position) => [position.id, position]));
  const removed = new Set(mergedGroups);

  const nodes = graph.nodes.flatMap((node) => {
    if (node.id === group.id) {
      return node.x === x && node.y === y && node.width === width && node.height === height
        ? node
        : { ...node, x, y, width, height };
    }
    if (removed.has(node.id)) return [];
    const position = positionsById.get(node.id);
    if (!position) return node;
    const relative = clampPoint({ x: position.x - x, y: position.y - y });
    return node.parentId === group.id && node.x === relative.x && node.y === relative.y
      ? node
      : { ...node, ...relative, parentId: group.id };
  });
  if (!nodes.some((node) => node.id === group.id)) nodes.push({ ...group, x, y, width, height });
  return nodes.length === graph.nodes.length && nodes.every((node, i) => node === graph.nodes[i])
    ? graph
    : { ...graph, nodes };
}

export function clampPoint({ x, y }: XYPosition) {
  return {
    x: Math.max(-tvCoordinateLimit, Math.min(tvCoordinateLimit, x)),
    y: Math.max(-tvCoordinateLimit, Math.min(tvCoordinateLimit, y)),
  };
}

export function mediaAspectRatio(media?: Media) {
  if ((media?.kind === 'image' || media?.kind === 'video') && media.width && media.height) {
    return media.width / media.height;
  }
}

export function nodeResizeBounds(kind: NodeKind, aspectRatio?: number) {
  const max = kind === 'group' ? tvCoordinateLimit : maxMaterialDimension;
  return {
    minWidth: kind === 'audio' ? materialNodeSize.width : minNodeDimension,
    minHeight: minNodeDimension,
    maxWidth: max,
    maxHeight: max,
    keepAspectRatio: kind === 'image' || kind === 'video' || (kind === 'sequence' && !!aspectRatio),
  };
}

const groupNodeSize = { width: 416, height: 288 };
const defaultNodeSizes: Record<NodeKind, typeof materialNodeSize> = {
  text: { width: materialNodeSize.width, height: materialNodeSize.width },
  image: materialNodeSize,
  video: { ...materialNodeSize, width: Number.parseFloat(size['tv-video-width']) },
  audio: { ...materialNodeSize, height: Number.parseFloat(size['tv-audio-height']) },
  sequence: {
    width: Number.parseFloat(size['tv-sequence-width']),
    height: Number.parseFloat(size['tv-sequence-height']),
  },
  group: groupNodeSize,
};
const maxDefaultMediaHeight = Number.parseFloat(size['tv-media-height-limit']);
export const kindIcons: Record<NodeKind, ComponentType> = {
  text: FileTextIcon,
  image: ImageIcon,
  video: VideoIcon,
  audio: SpeakerLoudIcon,
  sequence: TrackNextIcon,
  group: FrameIcon,
};

export function kindLabel(kind: NodeKind) {
  return t(`tv.kind.${kind}`);
}

export function selectTvWorkflow(node: TvNode, workflow: Workflow): TvWorkflow {
  if (node.workflow?.versionId === workflow.versionId) return node.workflow;
  const references = node.workflow?.promptReferences;
  const values = Object.fromEntries(
    Object.keys(references ?? {}).flatMap((field) => {
      const value = node.workflow?.values[field];
      return typeof value === 'string' ? [[field, value]] : [];
    }),
  );
  return { ...tvWorkflowChoice(workflow), values, promptReferences: references };
}

export function tvWorkflowChoice(workflow: Workflow): TvWorkflow {
  return {
    workflowId: workflow.id,
    versionId: workflow.versionId,
    machineId: null,
    values: {},
    hiddenValues: {},
    bindings: {},
  };
}

export function nodeSize(node: TvNode, material?: NodeMaterial, sequenceCover?: Media) {
  const media = sequenceCover ?? (material && 'item' in material ? material.item.media : undefined);
  const size = defaultNodeSizes[node.kind];
  if ((media?.kind === 'image' || media?.kind === 'video') && media.width && media.height) {
    if (
      node.width != null &&
      node.height != null &&
      Math.abs(node.width - (node.height * media.width) / media.height) < 0.000001
    )
      return { width: node.width, height: node.height };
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
  const fixed = kind === 'group' || kind === 'text' ? defaultNodeSizes[kind] : undefined;
  return {
    id: createRequestId(),
    kind,
    ...position,
    parentId: null,
    name: null,
    color: null,
    width: fixed?.width ?? null,
    height: fixed?.height ?? null,
    text: null,
    assetId: null,
    activeOutput: null,
    workflow: null,
    sequenceClips: null,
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

export function expandedTiles(
  nodes: TvNode[],
  outputs: Tv['outputs'],
  matches: (output: TvOutput) => boolean,
) {
  return nodes.filter(
    (node) =>
      node.resultArtifactId &&
      outputs[node.id]?.some((output) => output.id === node.resultArtifactId && matches(output)),
  );
}

// 只认本次任务实际固定在画布上的成品，同组里后来添加的素材不计入交付数量。
export function taskResultGroup(
  doc: Pick<Tv, 'tasks' | 'graph' | 'outputs'>,
  node: string,
  task: string,
) {
  if (doc.tasks[node]?.id !== task) return;
  const tiles = expandedTiles(
    doc.graph.nodes,
    doc.outputs,
    (out) => out.taskId === task && out.media.kind === 'image',
  );
  const parent = tiles[0]?.parentId;
  if (!parent || tiles.length < 2 || tiles.some((tile) => tile.parentId !== parent)) return;
  const group = doc.graph.nodes.find((n) => n.id === parent && n.kind === 'group');
  if (group) return { group, tiles };
}

export function activeOutput(node: TvNode, outputs: TvOutput[]): TvOutput | undefined {
  if (node.activeOutput === 'input') return undefined;
  return (
    outputs.find((item) => item.id === node.activeOutput) ??
    (node.resultArtifactId ? outputs.find((item) => item.id === node.resultArtifactId) : outputs[0])
  );
}

export function materialFor(node: TvNode, read: MediaLookup): NodeMaterial | undefined {
  const output = activeOutput(node, read.outputs[node.id] ?? []);
  if (output) return { item: output, output: true };
  if (node.resultArtifactId && node.activeOutput !== 'input') return undefined;
  if (node.text?.trim()) return { text: node.text };
  const asset = node.assetId && read.assets[node.assetId];
  if (asset) return { item: asset, output: false };
}

export function nodeEditSource(node: TvNode, material?: NodeMaterial): EditSource | undefined {
  if (!material || !isMaterialKind(node.kind)) return;
  if ('text' in material)
    return { kind: 'text', text: material.text, filename: materialLabel(node, material) + '.txt' };
  return assetEditSource(material.item);
}

export function absolutePosition(node: TvNode, nodes: TvNode[]): XYPosition {
  const parent = nodes.find((item) => item.id === node.parentId);
  return { x: node.x + (parent?.x ?? 0), y: node.y + (parent?.y ?? 0) };
}

export function placeNode(
  node: TvNode,
  pos: XYPosition,
  graph: TvGraph,
  size: { width?: number; height?: number } = {},
): TvNode {
  if (node.kind === 'group') return { ...node, ...clampPoint(pos) };
  const x = pos.x + (size.width ?? 0) / 2;
  const y = pos.y + (size.height ?? 0) / 2;
  const parent = graph.nodes.findLast(
    (group) =>
      group.kind === 'group' &&
      x >= group.x &&
      x <= group.x + (group.width ?? 0) &&
      y >= group.y &&
      y <= group.y + (group.height ?? 0),
  );
  return {
    ...node,
    ...clampPoint({ x: pos.x - (parent?.x ?? 0), y: pos.y - (parent?.y ?? 0) }),
    parentId: parent?.id ?? null,
  };
}

/** 一次图编辑写入整批节点，并从可选的来源向每个新节点连线。 */
export function insertTvNodes(
  graph: TvGraph,
  nodes: TvNode[],
  data: MediaLookup,
  offset: XYPosition,
  sourceId?: string,
): TvGraph {
  if (!nodes.length) return graph;
  const source = sourceId ? graph.nodes.find((node) => node.id === sourceId) : undefined;
  if (sourceId && !source) return graph;
  const ids = new Set(graph.nodes.map((node) => node.id));
  for (const node of nodes) {
    if (ids.has(node.id) || (source && !canConnectKinds(source.kind, node.kind))) return graph;
    ids.add(node.id);
  }
  const placed = nodes.map((node) =>
    placeNode(
      node,
      { x: node.x + offset.x, y: node.y + offset.y },
      graph,
      nodeSize(node, materialFor(source && node.kind === 'sequence' ? source : node, data)),
    ),
  );
  return {
    ...graph,
    nodes: [...graph.nodes, ...placed],
    edges: source
      ? [
          ...graph.edges,
          ...nodes.map((node) => ({ id: createRequestId(), source: source.id, target: node.id })),
        ]
      : graph.edges,
  };
}

export function wiresForSelection(graph: TvGraph, selected: ReadonlySet<string>) {
  const visible = new Set<string>();
  if (!selected.size) return visible;

  const parents = new Map(graph.nodes.map(({ id, parentId }) => [id, parentId]));
  for (const { id, source, target } of graph.edges) {
    const sourceGroup = parents.get(source);
    const targetGroup = parents.get(target);
    const crossesSelectedGroup =
      sourceGroup !== targetGroup &&
      (selected.has(sourceGroup ?? '') || selected.has(targetGroup ?? ''));
    if (selected.has(source) || selected.has(target) || crossesSelectedGroup) visible.add(id);
  }
  return visible;
}

export type TvImageEdit = {
  fieldId: string;
  linkId: string;
  sourceId: string;
  originalId: string;
  asset: Asset;
};

/** 单独接入处理后的图片，保留上游原件以及通往其他节点的连线。 */
export function applyTvImageEdits(
  graph: TvGraph,
  target: string,
  bindings: TvWorkflow['bindings'],
  edits: TvImageEdit[],
  data: MediaLookup,
): TvGraph {
  if (!edits.length) return graph;
  const nodes = [...graph.nodes];
  const edges = [...graph.edges];
  for (const edit of edits) {
    const edgeId = Object.hasOwn(bindings, edit.fieldId) ? bindings[edit.fieldId] : edit.linkId;
    const index = edges.findIndex(
      (edge) => edge.id === edgeId && edge.target === target && edge.source === edit.sourceId,
    );
    const source = nodes.find((node) => node.id === edit.sourceId);
    const original = source && materialFor(source, data);
    if (
      index < 0 ||
      !source ||
      !original ||
      !('item' in original) ||
      original.item.id !== edit.originalId
    )
      continue;
    const position = absolutePosition(source, nodes);
    const placed = {
      ...makeNode('image', {
        x: position.x,
        y: position.y + nodeSize(source, original).height + 32,
      }),
      assetId: edit.asset.id,
    };
    nodes.push(placed);
    edges[index] = { ...edges[index], source: placed.id };
  }
  return { ...graph, nodes, edges };
}

export function removeElements(
  graph: TvGraph,
  nodes: Set<string>,
  edges: Set<string>,
  generated: string[],
) {
  const remaining = graph.edges.filter(
    (edge) => !edges.has(edge.id) && !nodes.has(edge.source) && !nodes.has(edge.target),
  );
  const edgeIds = new Set(remaining.map(({ id }) => id));
  return {
    ...graph,
    nodes: graph.nodes
      .filter((node) => !nodes.has(node.id))
      .map((node) => {
        const sequenceClips = node.sequenceClips?.filter(({ edgeId }) => edgeIds.has(edgeId));
        if (sequenceClips && sequenceClips.length !== node.sequenceClips?.length) {
          node = { ...node, sequenceClips: sequenceClips.length ? sequenceClips : null };
        }
        return node.parentId && nodes.has(node.parentId)
          ? { ...node, ...absolutePosition(node, graph.nodes), parentId: null }
          : node;
      }),
    edges: remaining,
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

export function linkedFields(form: WorkflowFormData, inactive: ReadonlySet<string>) {
  const { default: main, advanced } = groupParameters(
    form.fields,
    form.parameterLayout,
    form.parameterControls,
    form.originalDefaults,
    form.parameterPresentation,
  );
  return [...main, ...advanced].filter(
    (field) => !inactive.has(field.id) && (field.kind === 'string' || isAssetInput(field.kind)),
  );
}

type MaterialEdge = { id: string; source: TvNode; contentType?: string };
export type FieldLink = { options: MaterialEdge[]; selected?: MaterialEdge };
const draftSourcePrefix = 'source:';
export const draftSource = (id: string) => draftSourcePrefix + id;

// 生成面板、助手绑定和受理核对共用同一组边、素材槽位和提示词编号。
export function tvPromptContext(
  form: WorkflowFormData,
  links: Map<string, FieldLink>,
  inactive: ReadonlySet<string>,
  settings: TvWorkflow,
  data: MediaLookup,
) {
  const materials: PromptMaterial[] = form.fields.flatMap((field) => {
    const link = links.get(field.id)?.selected;
    if (!link || link.source.kind === 'text') return [];
    const material = materialFor(link.source, data);
    if (!material || !('item' in material)) return [];
    const label =
      form.parameterLayout.find((row) => row.fieldId === field.id)?.displayName || field.label;
    return [
      {
        sourceId: link.id,
        fieldId: field.id,
        label,
        name: link.source.name ?? material.item.filename,
        filename: material.item.filename,
        media: material.item.media,
      },
    ];
  });
  const overrides = { ...settings.values, ...settings.hiddenValues };
  const values: Record<string, InputValue | undefined> = {};
  for (const field of form.fields) {
    const link = links.get(field.id);
    const source = link?.selected?.source;
    if (source?.kind === 'text') {
      const content = materialFor(source, data);
      // 文字成品的实际行数由服务端读取，预览时保留待解析的编号。
      values[field.id] = content && 'text' in content ? content.text : undefined;
    } else {
      values[field.id] =
        !link && !inactive.has(field.id) && Object.hasOwn(overrides, field.id)
          ? overrides[field.id]
          : field.default;
    }
  }
  return { materials, sourceValues: values };
}

export function unconnectedReferenceSources(graph: TvGraph, nodeId: string, data: MediaLookup) {
  const connected = new Set(
    graph.edges.filter((edge) => edge.target === nodeId).map((edge) => edge.source),
  );
  return graph.nodes.flatMap<MaterialEdge>((source) => {
    if (source.id === nodeId || connected.has(source.id)) return [];
    const material = materialFor(source, data);
    return material && 'item' in material
      ? [{ id: draftSource(source.id), source, contentType: material.item.contentType }]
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
  inactive: ReadonlySet<string>,
  unconnected: MaterialEdge[] = [],
) {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const links = graph.edges.flatMap<MaterialEdge>((edge) => {
    const source = nodes.get(edge.source);
    return edge.target === nodeId && source ? [{ id: edge.id, source }] : [];
  });
  const assigned = new Set<string>();
  const result = new Map<string, FieldLink>();
  const fields = linkedFields(form, inactive);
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

type BindingSlot = {
  field: Pick<WorkflowInput, 'id' | 'kind' | 'acceptedContentTypes'>;
  group: readonly string[];
};

export function acceptsLinkedMaterial(field: BindingSlot['field'], material?: NodeMaterial) {
  return (
    !material ||
    'text' in material ||
    field.kind === 'string' ||
    field.acceptedContentTypes.includes(material.item.contentType)
  );
}

/** 沿兼容的已绑定位置依次交换，将一次拖动保存为一次节点修改。 */
export function moveReferenceBinding(
  slots: readonly BindingSlot[],
  links: Map<string, FieldLink>,
  bindings: TvWorkflow['bindings'],
  data: MediaLookup,
  from: string,
  to: string,
) {
  const moving = links.get(from)?.selected;
  if (!moving || from === to) return;
  function accepts({ field }: BindingSlot, edge: MaterialEdge) {
    return (
      links.get(field.id)?.options.some((option) => option.id === edge.id) &&
      acceptsLinkedMaterial(field, materialFor(edge.source, data))
    );
  }
  const occupied = slots.filter(
    (slot) =>
      links.get(slot.field.id)?.selected && (slot.field.id === from || accepts(slot, moving)),
  );
  const start = occupied.findIndex(({ field }) => field.id === from);
  const end = occupied.findIndex(({ field }) => field.id === to);
  if (start < 0 || end < 0) return;
  const step = start < end ? 1 : -1;
  const current = new Map(links);
  let next = bindings;
  for (let i = start; i !== end; i += step) {
    const origin = occupied[i];
    const target = occupied[i + step];
    const displaced = current.get(target.field.id)!.selected!;
    if (!accepts(origin, displaced)) return;
    next = swapBinding(current, next, target.field.id, moving.id, target.group);
    current.set(origin.field.id, { ...current.get(origin.field.id)!, selected: displaced });
    current.set(target.field.id, { ...current.get(target.field.id)!, selected: moving });
  }
  return next;
}
