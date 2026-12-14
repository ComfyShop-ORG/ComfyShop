import type { CanvasEdit, TvGraph, TvNode } from '@comfyshop/api-client';
import { z } from 'zod';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { t } from '../../../app/i18n';
import { canvasSpace, measureNode, placement } from './space';
import type { ToolInput } from './workflows';
import { createRequestId } from '../../../data/request-id';
import { maxTextLength } from '../../../data/read-text-material';
import type { useTvEditor } from '../tv-context';
import { maximumSequenceClips } from '../tv-sequence';
import {
  absolutePosition,
  arrangeGeometry,
  canConnect,
  makeNode,
  materialFor,
  nodeGap,
  nodeSize,
  openTvPosition,
  removeElements,
  tvCoordinateLimit,
  wrapTvGroup,
} from '../tv-graph';
import { alignmentSelection, alignTvGraph, arrangeTvGraph, tvLayoutSpacing } from '../tv-layout';

type Command = CanvasEdit['commands'][number];
type Goal = CanvasEdit['expected'][number];
type Editor = Pick<
  ReturnType<typeof useTvEditor>,
  | 'canRemove'
  | 'generated'
  | 'data'
  | 'graph'
  | 'changeGraph'
  | 'flush'
  | 'editable'
  | 'displayedSize'
  | 'measureText'
  | 'visibleArea'
>;
export const product = z.object({
  id: z.string(),
  source: z.string().nullable(),
  slot: z.string(),
  index: z.number(),
  run: z.string(),
  placement: z.string().optional(),
  render: z
    .object({
      key: z.string(),
      asset: z.string(),
      mix: z
        .object({
          timeline: z.string(),
          videoFrameCount: z.number().int().positive().optional(),
          videoEndMs: z.number().optional(),
          audioEndMs: z.number().nullable().optional(),
          gain: z.number(),
          speed: z.number(),
          fps: z.number(),
          fadeMs: z.number(),
          dissolveMs: z.number(),
          captions: z.number(),
          overlays: z.number(),
          tracks: z.array(
            z.object({
              node: z.string(),
              asset: z.string(),
              gain: z.number(),
              startMs: z.number(),
              atMs: z.number(),
              durationMs: z.number(),
            }),
          ),
        })
        .optional(),
      cuts: z.array(z.number().int().positive()).max(maximumSequenceClips).optional(),
    })
    .optional(),
});
export type Product = z.infer<typeof product>;
export const effect = z.object({
  video: z.string().optional(),
  op: z.string(),
  objects: z.array(z.object({ id: z.string(), name: z.string() })),
  group: z.string().optional(),
});
export type Effect = z.infer<typeof effect>;
type Geometry = Pick<
  Editor,
  'visibleArea' | 'measureText' | 'displayedSize' | 'generated' | 'canRemove'
> &
  Partial<Pick<Editor, 'data'>>;
export class InvalidEdit extends Error {}

export function check(value: unknown, reason = 'invalid_target'): asserts value {
  if (!value) throw new InvalidEdit(reason);
}

export function resolve(graph: TvGraph, id?: string) {
  const node = graph.nodes.find((n) => n.id === id);
  check(node, 'missing_node');
  return node;
}

function objects(nodes: TvNode[]) {
  return nodes.map(({ id, name, kind }) => ({ id, name: name ?? kind }));
}

// 每页只限制发给模型的描述量。编辑与布局始终使用完整画布，节点和连线分别按 1:4 翻页。
const scenePageSize = 128;

// 一轮内编号只追加，不重排。负数仅在一批命令内部引用刚创建的节点。
export class References {
  readonly text = new Map<number, string>();
  readonly outputs = new Map<string, string>();
  readonly filmCuts = new Map<string, number[]>();
  readonly ids: string[] = [];
  private readonly numbers = new Map<string, number>();
  readonly selected: string[];
  constructor(graph: TvGraph, selected: string[]) {
    for (const node of graph.nodes) this.ref(node.id);
    this.selected = [...selected];
  }
  ref(id: string) {
    const existing = this.numbers.get(id);
    if (existing) return existing;
    const ref = this.ids.push(id);
    this.numbers.set(id, ref);
    return ref;
  }
  scene(
    editor: Pick<Editor, 'graph' | 'data' | 'visibleArea' | 'displayedSize' | 'measureText'>,
    products: Product[],
    read?: Extract<ToolInput, { tool: 'inspect_canvas' }>,
  ) {
    const { graph, data } = editor;
    const space = canvasSpace(graph, editor);
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    const target = (ref: number) => {
      const id = this.ids[ref - 1];
      check(byId.has(id), 'missing_node');
      return id;
    };
    const focus = read?.focus ? new Set(read.focus.map(target)) : undefined;
    const offset = read?.offset ?? 0;
    const end = offset + scenePageSize;
    const page = new Set(graph.nodes.slice(offset, end).map((n) => n.id));
    // 首轮保留用户选区和刚生成的目标。按编号查询时，即使在后续页也能直接定位。
    if (!read) {
      for (const id of this.selected.slice(0, 32)) page.add(id);
      for (const p of products.slice(-16)) page.add(p.id);
    }
    if (focus) for (const id of focus) page.add(id);
    const edges = focus
      ? graph.edges.filter((e) => focus.has(e.source) || focus.has(e.target))
      : graph.edges;
    const more = end < graph.nodes.length || end * 4 < edges.length;
    const { movable, assessment } = space.inspect(products, (id) => this.ref(id), focus, page);
    const room = read?.room;
    const near = room?.near ? space.byId.get(target(room.near)) : undefined;
    // 回执属于导出时选中的文件。编号按本轮重映射，换过素材的音源不再指向当前版本。
    const selected = (id: string, asset: string) => {
      const node = byId.get(id);
      const media = node && materialFor(node, data);
      return media && 'item' in media && media.item.id === asset;
    };
    const exported = (p: Product) => {
      if (!p.render?.mix || !selected(p.id, p.render.asset)) return;
      const { timeline, tracks, ...settings } = p.render.mix;
      return {
        ...settings,
        timeline: space.byId.has(timeline) ? this.ref(timeline) : null,
        tracks: tracks.map(({ node, asset, ...track }) => ({
          ...track,
          source: selected(node, asset) ? this.ref(node) : null,
        })),
      };
    };
    const members = new Map<string, number>();
    const names = new Map<string, number>();
    for (const n of graph.nodes) {
      if (n.parentId) members.set(n.parentId, (members.get(n.parentId) ?? 0) + 1);
      if (n.name) names.set(n.name, (names.get(n.name) ?? 0) + 1);
    }
    const byEdge = new Map(graph.edges.map((edge) => [edge.id, edge]));
    const nodes = graph.nodes
      .filter((n) => page.has(n.id))
      .map((node) => {
        const { id, name, kind, parentId, workflow } = node;
        const { x, y, width, height } = space.byId.get(id)!;
        return {
          name,
          ref: this.ref(id),
          kind,
          hasContent: kind === 'text' ? !!materialFor(node, data) : undefined,
          nameCount: name ? names.get(name) : undefined,
          members: kind === 'group' ? (members.get(id) ?? 0) : undefined,
          parent: parentId && this.ref(parentId),
          x,
          y,
          width,
          height,
          movable: movable.has(id) || undefined,
          fitHeight:
            read?.focus?.includes(this.ref(id)) &&
            movable.has(id) &&
            node.text &&
            'text' in (materialFor(node, data) ?? {})
              ? Math.max(80, editor.measureText(node.text, width).height)
              : undefined,
          bound: !!workflow,
          workflow: workflow && data.workflows[workflow.versionId]?.name,
          task: data.tasks[id]?.status,
          timeline:
            node.kind === 'sequence'
              ? node.sequenceClips?.map((c) => {
                  const edge = byEdge.get(c.edgeId);
                  return {
                    source: edge && this.ref(edge.source),
                    startMs: c.inMs,
                    durationMs: c.outMs == null ? undefined : c.outMs - c.inMs,
                  };
                })
              : undefined,
          versions: data.resultVersions[id]?.length || undefined,
        };
      });
    let remainingText = 64000;
    return {
      nodeCount: graph.nodes.length,
      edgeCount: graph.edges.length,
      selectionCount: this.selected.length,
      offset,
      nextOffset: more ? end : undefined,
      nodes,
      space: {
        ...assessment,
        room: room
          ? (space.place(
              room,
              near
                ? { x: near.x + near.width + nodeGap, y: near.y }
                : { x: assessment.view.x + nodeGap, y: assessment.view.y + nodeGap },
              near?.id,
            ) ?? null)
          : undefined,
      },
      edges: edges
        .slice(offset * 4, end * 4)
        .map(({ source, target }) => [this.ref(source), this.ref(target)]),
      selection: this.selected
        .filter((id) => page.has(id))
        .map((id) => {
          const item = byId.get(id);
          const material = item && materialFor(item, data);
          const text = material && 'text' in material ? material.text : this.text.get(this.ref(id));
          const length = text ? JSON.stringify(text).length : 0;
          const deferred = length > remainingText;
          if (!deferred) remainingText -= length;
          return {
            ref: this.ref(id),
            missing: !item,
            text: deferred ? undefined : text,
            textDeferred: deferred || undefined,
          };
        }),
      products: products
        .filter((p) => page.has(p.id) && byId.has(p.id))
        .map((p) => ({
          ref: this.ref(p.id),
          slot: p.slot,
          exported: exported(p),
          index: p.index,
          source: p.source && this.ref(p.source),
          connected:
            !p.source || graph.edges.some((e) => e.source === p.source && e.target === p.id),
        })),
    };
  }
}

function prepareLayout(
  graph: TvGraph,
  targets: TvNode[],
  command: Extract<Command, { op: 'arrange' }>,
  geometry: Geometry,
  products: Product[],
) {
  const ids = new Set(targets.map((n) => n.id));
  const sizeOf = measureNode(geometry);
  if (command.fitText) {
    graph = {
      ...graph,
      nodes: graph.nodes.map((n) => {
        if (!ids.has(n.id) || n.kind !== 'text' || !n.text) return n;
        const size = geometry.measureText(n.text, sizeOf(n).width);
        check(size.height <= 6000, 'text_overflow');
        return { ...n, ...size, height: Math.max(80, size.height) };
      }),
    };
  }
  if (command.mode !== 'column') {
    const branchOrder = new Map<string, number>();
    if (command.mode === 'branches') {
      for (const p of products) if (p.slot === 'shot') branchOrder.set(p.id, p.index);
      for (const p of products) {
        const shot = p.source && branchOrder.get(p.source);
        if (shot && (p.slot === 'first' || p.slot === 'last'))
          branchOrder.set(p.id, shot * 2 + Number(p.slot === 'last'));
      }
    }
    const next = arrangeTvGraph(
      graph,
      {
        mode: command.mode,
        branchOrder,
        spacing: command.spacing,
        columns: command.columns ?? undefined,
        scope: command.targets === 'all' ? 'all' : 'selection',
      },
      sizeOf,
      arrangeGeometry,
      ids,
    );
    check(next, 'layout_limit');
    return next;
  }
  const parent = targets[0].parentId;
  check(
    targets.every((n) => n.parentId === parent && n.kind !== 'group'),
    'different_parents',
  );
  const gap = nodeGap * tvLayoutSpacing[command.spacing];
  const x = parent ? nodeGap : Math.min(...targets.map((n) => n.x));
  let y = parent ? nodeGap : Math.min(...targets.map((n) => n.y));
  const positions = new Map<string, number>();
  for (const target of targets) {
    positions.set(target.id, y);
    y += sizeOf(resolve(graph, target.id)).height + gap;
  }
  let next = {
    ...graph,
    nodes: graph.nodes.map((n) => (positions.has(n.id) ? { ...n, x, y: positions.get(n.id)! } : n)),
  };
  if (parent) {
    const members = next.nodes.filter((n) => n.parentId === parent);
    next = wrapTvGroup(next, resolve(graph, parent), members, sizeOf);
  }
  return next;
}

type Delivery = Pick<Product, 'slot' | 'source' | 'index'> & { run?: string };

export function matchesDelivery(p: Product, goal: Delivery) {
  return (
    (!goal.run || goal.run === p.run) &&
    goal.source === p.source &&
    goal.slot === p.slot &&
    goal.index === p.index
  );
}

export function verifyProduct(graph: TvGraph, p: Product) {
  const node = graph.nodes.find((n) => n.id === p.id);
  return (
    !!node &&
    (node.kind !== 'text' || !!node.text?.trim() || !!node.workflow) &&
    (!p.source || graph.edges.some((e) => e.source === p.source && e.target === p.id))
  );
}

type Storyboard = Extract<ToolInput, { tool: 'write_storyboard' }>;

// 先将有序镜头展开成同一批普通画布命令。负编号、连线和交付目标由同一份关系生成。
export function storyboardEdit(input: Storyboard): CanvasEdit {
  const commands: CanvasEdit['commands'] = [];
  const expected: Goal[] = [];
  const targets = [input.source];
  function add(source: number, slot: Goal['slot'], index: number, name: string, text: string) {
    const ref = -targets.length;
    const goal = { source, slot, index };
    targets.push(ref);
    expected.push(goal);
    commands.push({ ...goal, op: 'add', kind: 'text', ref, name, text });
    return ref;
  }
  input.shots.forEach(({ name: title, text, first, last }, i) => {
    const name = title ?? Array.from(text.trim()).slice(0, 28).join('');
    const shot = add(input.source, 'shot', i + 1, name, text);
    if (first) add(shot, 'first', 1, name + ' · ' + t('mediaEdit.firstFrame'), first);
    if (last) add(shot, 'last', 1, name + ' · ' + t('mediaEdit.lastFrame'), last);
  });
  if (input.layout)
    commands.push({
      op: 'arrange',
      targets: input.scope === 'all' ? 'all' : targets,
      ...input.layout,
    });
  return { tool: 'edit_canvas', relation: input.relation, expected, commands };
}

export function checkGraphLimits(graph: TvGraph) {
  check(
    graph.nodes.every((n) => Math.max(Math.abs(n.x), Math.abs(n.y)) <= tvCoordinateLimit),
    'canvas_limit',
  );
}

export function newCanvasNode(
  graph: TvGraph,
  geometry: Geometry,
  source: TvNode | null,
  kind: TvNode['kind'],
  name: string,
  text: string | null,
  roots = 1,
  arranging = false,
) {
  const size = measureNode(geometry);
  const view = geometry.visibleArea();
  const origin = source
    ? absolutePosition(source, graph.nodes)
    : { x: view.x + nodeGap, y: view.y + nodeGap };
  if (source) origin.x += size(source).width + nodeGap;
  const node = { ...makeNode(kind, origin), name, text };
  const { width } = nodeSize(node);
  // 同批独立卡片共享可视列宽。连线下游沿用来源右侧的落点，保留分支对应。
  const columns = source
    ? 1
    : Math.max(1, Math.min(roots, Math.floor((view.width - nodeGap) / (width + nodeGap))));
  const stride = Math.max(
    width + nodeGap,
    Math.min(width * 2 + nodeGap, Math.floor((view.width - nodeGap) / columns)),
  );
  // 同批显式排版会验证最终占位，中间落点只需提供锚点，避免无意义的两次排版。
  if (arranging) return node;
  if (source) {
    const position = canvasSpace(graph, geometry).place(nodeSize(node), origin, source.id);
    check(position, 'layout_limit');
    return Object.assign(node, position);
  }
  let position = openTvPosition(graph, origin, nodeSize(node), size);
  for (let i = 1; i < columns && position.y > origin.y; i++) {
    const next = openTvPosition(
      graph,
      { x: origin.x + i * stride, y: origin.y },
      nodeSize(node),
      size,
    );
    if (next.y < position.y) position = next;
  }
  Object.assign(node, position);
  return node;
}

export function previewEdit(
  before: TvGraph,
  edit: CanvasEdit,
  refs: References,
  prior: Product[],
  run: string,
  geometry: Geometry,
  history: Effect[] = [],
) {
  let graph = before;
  const products = prior.filter((p) => before.nodes.some((n) => n.id === p.id));
  const originalCount = products.length;
  const effects: Effect[] = [];
  const local = new Map<number, string>();
  const slots = new Set<string>();
  const find = (ref: number | string) => {
    if (typeof ref === 'number')
      return resolve(graph, ref < 0 ? local.get(ref) : refs.ids[ref - 1]);
    const matches = graph.nodes.filter((node) => node.name === ref);
    check(matches.length === 1, 'use_ref_for_missing_or_ambiguous_name');
    return matches[0];
  };
  // 一个请求内的用途序号是幂等标识。跨请求只有补缺与修正可引用以前的成果。
  const delivery = (goal: Goal, source: string | null) => {
    const item = { source, slot: goal.slot, index: goal.index };
    const previous =
      edit.relation === 'resume' || edit.relation === 'correct'
        ? (products.findLast((p) => matchesDelivery(p, { ...item, run })) ??
          products.findLast((p) => matchesDelivery(p, item)))
        : undefined;
    return { ...item, run: previous?.run ?? run };
  };
  const size = measureNode(geometry);
  const record = (op: Command['op'], nodes: TvNode[], extra: Partial<Effect> = {}) =>
    effects.push({ op, objects: objects(nodes), ...extra });
  const link = (source: TvNode, target: TvNode) => {
    const pair = { source: source.id, target: target.id };
    if (graph.edges.some((e) => e.source === source.id && e.target === target.id)) return;
    check(canConnect(graph, pair), 'invalid_edge');
    graph = { ...graph, edges: [...graph.edges, { id: createRequestId(), ...pair }] };
    record('connect', [source, target]);
  };
  let roots = edit.commands.filter((c) => c.op === 'add' && c.source === null).length;
  if (roots) {
    const view = geometry.visibleArea();
    // 视野内已有的首行节点也会占用列，避免在右侧仍有空间时把新卡挤到原卡下方。
    roots += before.nodes.filter((n) => {
      if (n.parentId) return false;
      const { width, height } = size(n);
      return (
        n.x < view.x + view.width &&
        n.x + width > view.x &&
        n.y < view.y + view.height &&
        n.y + height > view.y
      );
    }).length;
  }
  const last = edit.commands.at(-1);
  const branches = edit.commands.some((c) => c.op === 'add' && c.source != null && c.source < 0);
  for (const command of edit.commands) {
    const { op } = command;
    if (op === 'add') {
      check(!local.has(command.ref), 'duplicate_ref');
      const source = command.source === null ? null : find(command.source);
      const sourceId = source?.id ?? null;
      const key = JSON.stringify([sourceId, command.slot, command.index]);
      check(!slots.has(key), 'duplicate_slot_use_distinct_index');
      slots.add(key);
      const goal = delivery(command, sourceId);
      const existing = products.findLast((p) => matchesDelivery(p, goal));
      if (existing) {
        check(resolve(graph, existing.id).kind === command.kind, 'delivery_kind_conflict');
        local.set(command.ref, existing.id);
        if (source) link(source, resolve(graph, existing.id));
        continue;
      }
      const { slot, kind } = command;
      if (kind === 'text') check(command.text?.trim(), 'text_node_requires_content ' + command.ref);
      else check(!command.text, 'media_node_has_no_text_field ' + command.ref + ' ' + kind);
      const node = newCanvasNode(
        graph,
        geometry,
        source,
        kind,
        command.name,
        command.text,
        branches ? 1 : roots,
        last?.op === 'arrange' &&
          (last.targets === 'all' ||
            (Array.isArray(last.targets) && last.targets.some((ref) => ref === command.ref))),
      );
      graph = { ...graph, nodes: [...graph.nodes, node] };
      local.set(command.ref, node.id);
      products.push({ id: node.id, slot, index: command.index, source: sourceId, run });
      record(op, [node]);
      if (source) link(source, node);
    } else if (op === 'select_output') {
      const node = find(command.ref);
      const activeOutput = refs.outputs.get(
        JSON.stringify([command.ref, command.version, command.output]),
      );
      check(
        activeOutput &&
          geometry.data?.outputs[node.id]?.some(
            (r) => r.id === activeOutput && r.media.kind === node.kind,
          ),
        'inspect_output_first',
      );
      if (node.activeOutput === activeOutput) continue;
      graph = {
        ...graph,
        nodes: graph.nodes.map((n) => (n.id === node.id ? { ...n, activeOutput } : n)),
      };
      record('change', [node]);
    } else if (op === 'move' || op === 'change') {
      const node = find(command.ref);
      let next: TvNode;
      if (op === 'move') {
        const parent = node.parentId ? resolve(graph, node.parentId) : null;
        next = { ...node, x: command.x - (parent?.x ?? 0), y: command.y - (parent?.y ?? 0) };
      } else {
        check(command.name || command.text?.trim(), 'empty_edit');
        check(!command.text || node.kind === 'text', 'not_text');
        let text = command.text ?? node.text;
        const { oldText } = command;
        if (oldText) {
          check(node.text && command.text?.trim(), 'missing_replacement');
          const start = node.text.indexOf(oldText);
          check(start >= 0 && start === node.text.lastIndexOf(oldText), 'use_unique_original_text');
          text = node.text.slice(0, start) + command.text + node.text.slice(start + oldText.length);
          check(text.length <= maxTextLength, 'text_overflow');
        }
        next = { ...node, name: command.name ?? node.name, text };
        if (command.text) next.activeOutput = 'input';
      }
      if (JSON.stringify(node) === JSON.stringify(next)) continue;
      graph = { ...graph, nodes: graph.nodes.map((n) => (n.id === node.id ? next : n)) };
      record(op, [next]);
    } else if (op === 'connect' || op === 'disconnect') {
      const from = find(command.source),
        to = find(command.target);
      if (op === 'connect') link(from, to);
      else {
        const edge = graph.edges.find((e) => e.source === from.id && e.target === to.id);
        if (edge) {
          graph = removeElements(graph, new Set(), new Set([edge.id]), []);
          record(op, [from, to]);
        }
      }
    } else if ('targets' in command) {
      let targets =
        command.targets === 'selection'
          ? refs.selected.map((id) => resolve(graph, id))
          : command.targets === 'all'
            ? graph.nodes
            : command.targets.map(find);
      const ids = new Set(targets.map((n) => n.id));
      check(ids.size && ids.size === targets.length, 'empty_or_repeated_targets');
      if (op === 'remove' || op === 'ungroup') {
        if (op === 'ungroup')
          check(
            targets.every((n) => n.kind === 'group'),
            'not_group',
          );
        check(
          targets.every((n) => geometry.canRemove(n.id)),
          'running_task',
        );
        graph = removeElements(graph, ids, new Set(), geometry.generated);
      } else if (op === 'group') {
        check(
          targets.every((n) => n.kind !== 'group'),
          'nested_group',
        );
        if (edit.relation === 'correct') {
          // 按目标的实际父组查原回执，并逐项核对，避免拆错后续新建的其他组。
          const records = [...history, ...effects];
          for (const parent of new Set(targets.map((n) => n.parentId).filter(Boolean))) {
            const previous = records.findLast((e) => e.op === 'group' && e.group === parent);
            if (!previous?.group) continue;
            const current = graph.nodes.filter((n) => n.parentId === previous.group);
            const original = new Set(previous.objects.map((n) => n.id));
            check(
              current.length === original.size && current.every((n) => original.has(n.id)),
              'group_changed',
            );
            if (current.length !== ids.size || current.some((n) => !ids.has(n.id))) {
              const old = resolve(graph, previous.group);
              check(old.kind === 'group' && geometry.canRemove(old.id), 'group_changed');
              graph = removeElements(graph, new Set([old.id]), new Set(), geometry.generated);
              record('ungroup', [old]);
              targets = targets.map((n) => resolve(graph, n.id));
            }
          }
        }
        const parent = targets[0].parentId;
        if (
          parent &&
          targets.every((n) => n.parentId === parent) &&
          graph.nodes.filter((n) => n.parentId === parent).length === targets.length
        )
          continue;
        check(
          targets.every((n) => !n.parentId),
          'already_grouped',
        );
        const group = { ...makeNode('group', { x: 0, y: 0 }), name: command.name };
        graph = wrapTvGroup(graph, group, targets, size);
        record(op, targets, { group: group.id });
        continue;
      } else if (command.op === 'tidy') {
        const changed: TvNode[] = [];
        for (const n of targets) {
          const old = before.nodes.find((other) => other.id === n.id);
          if (
            n.kind === 'group' ||
            (old && !products.some((p) => p.id === n.id && p.placement === placement(old, before)))
          )
            continue;
          const space = canvasSpace(graph, geometry);
          const current = space.byId.get(n.id)!;
          const next = { ...n };
          if (
            command.fitText &&
            n.kind === 'text' &&
            n.text?.trim() &&
            (!geometry.data || 'text' in (materialFor(n, geometry.data) ?? {}))
          ) {
            const measured = geometry.measureText(n.text, current.width);
            check(measured.height <= 6000, 'text_overflow');
            next.height = Math.max(80, measured.height);
          }
          const point = space.place(
            {
              width: current.width + command.reserveRight,
              height:
                (n.kind === 'text' ? (next.height ?? current.height) : current.height) +
                command.reserveBelow,
            },
            current,
            undefined,
            n.id,
          );
          check(point, 'layout_limit');
          next.x += point.x - current.x;
          next.y += point.y - current.y;
          if (next.x === n.x && next.y === n.y && next.height === n.height) continue;
          graph = { ...graph, nodes: graph.nodes.map((item) => (item.id === n.id ? next : item)) };
          changed.push(next);
        }
        if (changed.length) record('arrange', changed);
        continue;
      } else if (command.op === 'align') {
        const spacing =
          command.alignment === 'horizontalSpacing' || command.alignment === 'verticalSpacing';
        check(alignmentSelection(targets).length >= (spacing ? 3 : 2), 'invalid_alignment');
        const aligned = alignTvGraph(graph, ids, command.alignment, size, tvCoordinateLimit);
        check(aligned, 'layout_limit');
        if (aligned === graph) continue;
        graph = aligned;
      } else if (command.op === 'arrange') {
        const next = prepareLayout(graph, targets, command, geometry, products);
        const placed = next.nodes.filter((n) => ids.has(n.id));
        for (const n of placed) {
          const bounds = size(n);
          for (const other of next.nodes) {
            if (
              other.id === n.id ||
              other.parentId !== n.parentId ||
              n.kind === 'group' ||
              other.kind === 'group'
            )
              continue;
            check(
              n.x + bounds.width <= other.x ||
                n.y + bounds.height <= other.y ||
                other.x + size(other).width <= n.x ||
                other.y + size(other).height <= n.y,
              'layout_collision',
            );
          }
        }
        if (next === graph) continue;
        graph = next;
      }
      record(op, targets);
    }
  }
  checkGraphLimits(graph);
  // expected 只描述建节点的交付目标。修改已有节点时，工作机成品由独立的任务回执核验。
  const expected = (local.size ? edit.expected : []).map((goal) =>
    delivery(goal, goal.source === null ? null : find(goal.source).id),
  );
  // 预期和实际编号冲突时，要求模型先改正整批参数，避免半批重放。
  for (const item of products.slice(originalCount)) {
    if (!expected.length) break;
    check(
      expected.some((goal) => matchesDelivery(item, goal)),
      'add_must_match_expected_source_slot_index',
    );
  }
  const missing = expected.filter(
    (goal) => !products.some((p) => matchesDelivery(p, goal) && verifyProduct(graph, p)),
  );
  const changed = !sameGraph(graph, before);
  return {
    graph: changed ? graph : before,
    products,
    effects: changed ? effects : [],
    expected,
    missing,
  };
}

// 只比较可编辑内容，用户平移视口不会改变命令的含义。
function stable(value: unknown) {
  return JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

export function digest(value: unknown) {
  return bytesToHex(sha256(new TextEncoder().encode(stable(value))));
}

// 只跟踪本轮引用、操作对象和直接输入。平移、缩放和其他分支的变化不使其失效。
export function contextDigest(graph: TvGraph, ids: string[]) {
  const targets = new Set(ids);
  const edges = graph.edges.filter((e) => targets.has(e.target));
  const relevant = new Set([...ids, ...edges.map((e) => e.source)]);
  return digest([graph.nodes.filter((n) => relevant.has(n.id)), edges]);
}

export function sameGraph(a: TvGraph, b: TvGraph) {
  return (
    a === b || stable([a.nodes, a.edges, a.dismissed]) === stable([b.nodes, b.edges, b.dismissed])
  );
}

export type Preview = ReturnType<typeof previewEdit>;
export async function commitEdit(
  get: () => Editor,
  before: TvGraph,
  preview: Preview,
  batch: symbol,
  signal: AbortSignal,
  authorize: (effects: Effect[]) => Promise<boolean>,
) {
  signal.throwIfAborted();
  if (preview.graph === before) return false;
  if (!(await authorize(preview.effects))) throw new InvalidEdit('cancelled');
  signal.throwIfAborted();
  const editor = get();
  check(editor.editable, 'read_only');
  check(
    preview.effects.every(
      (item) => item.op !== 'remove' || item.objects.every((n) => editor.canRemove(n.id)),
    ),
    'running_task',
  );
  editor.changeGraph((current) => {
    check(sameGraph(before, current), 'canvas_changed');
    return {
      ...current,
      nodes: preview.graph.nodes,
      edges: preview.graph.edges,
      dismissed: preview.graph.dismissed,
    };
  }, batch);
  const saved = await editor.flush();
  check(sameGraph(saved.graph, preview.graph), 'save_mismatch');
  // 只延续能由本会话上一次保存证明的排版归属。手动调整过的卡片不会因改文重新归入。
  preview.products = preview.products.map((p) => {
    const old = before.nodes.find((n) => n.id === p.id);
    const node = saved.graph.nodes.find((n) => n.id === p.id);
    return node && (!old || p.placement === placement(old, before))
      ? { ...p, placement: placement(node, saved.graph) }
      : p;
  });
  return true;
}
