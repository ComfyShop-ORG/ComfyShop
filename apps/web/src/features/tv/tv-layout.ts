import type { TvGraph, TvNode } from '@comfyshop/api-client';

type Point = { x: number; y: number };
type Size = { width: number; height: number };
type LayoutNode = Size & { id: string; origin: Point; branchOrder?: number };
type LayoutEdge = Pick<TvGraph['edges'][number], 'source' | 'target'> & {
  sourcePort?: number;
  targetPort?: number;
};
type Vertex = LayoutNode & { order: number; rank: number; incoming: Link[]; outgoing: Link[] };
type Link = { from: Vertex; to: Vertex; sourcePort: number; targetPort: number };
type Layout = Size & { positions: Map<string, Point> };
type Anchor = { node: Vertex; y: number };

export const tvLayoutModes = [
  'horizontal',
  'branches',
  'rows',
  'comparison',
  'vertical',
  'grid',
] as const;
export type TvLayoutMode = (typeof tvLayoutModes)[number];
export const tvLayoutSpacing = { compact: 0.5, standard: 1, spacious: 1.5 } as const;
export type TvArrangeOptions = {
  mode: TvLayoutMode;
  spacing: keyof typeof tvLayoutSpacing;
  scope: 'all' | 'selection';
  rearrangeGroupMembers?: boolean;
  /** 结构化分镜同层保留序号，不将密集的首尾帧拆到不同列。 */
  branchOrder?: ReadonlyMap<string, number>;
  columns?: number;
};
type FlowMode = Exclude<TvLayoutMode, 'grid'>;

const alignments = {
  left: ['x', 'width', 0],
  horizontalCenter: ['x', 'width', 0.5],
  right: ['x', 'width', 1],
  top: ['y', 'height', 0],
  verticalCenter: ['y', 'height', 0.5],
  bottom: ['y', 'height', 1],
  horizontalSpacing: ['x', 'width', null],
  verticalSpacing: ['y', 'height', null],
} as const;

export type TvAlignment = keyof typeof alignments;

function topmostSelection(picked: readonly TvNode[]) {
  const ids = new Set(picked.map(({ id }) => id));
  // 选中组框时，成员随组移动。
  return picked.filter(({ parentId }) => !parentId || !ids.has(parentId));
}

export function arrangeableSelection(picked: readonly TvNode[]) {
  const nodes = topmostSelection(picked);
  const counts = new Map<string | null, number>();
  for (const { parentId } of nodes) counts.set(parentId, (counts.get(parentId) ?? 0) + 1);
  return new Set(nodes.filter(({ parentId }) => counts.get(parentId)! > 1).map(({ id }) => id));
}

export function alignmentSelection(picked: readonly TvNode[]) {
  if (picked.length < 2) return [];
  const nodes = topmostSelection(picked);
  return nodes.length > 1 && nodes.every(({ parentId }) => parentId === nodes[0].parentId)
    ? nodes
    : [];
}

export function alignTvGraph(
  graph: TvGraph,
  selected: ReadonlySet<string>,
  alignment: TvAlignment,
  sizeOf: (node: TvNode) => Size,
  coordinateLimit: number,
): TvGraph | undefined {
  const picked = alignmentSelection(graph.nodes.filter(({ id }) => selected.has(id)));
  const [axis, dimension, factor] = alignments[alignment];
  if (picked.length < (factor === null ? 3 : 2)) return graph;

  const items = picked.map((node) => ({
    id: node.id,
    start: node[axis],
    extent: sizeOf(node)[dimension],
  }));
  const start = Math.min(...items.map((item) => item.start));
  const end = Math.max(...items.map((item) => item.start + item.extent));
  const positions = new Map<string, number>();
  if (factor === null) {
    const totalSize = items.reduce((sum, item) => sum + item.extent, 0);
    const gap = Math.max(0, (end - start - totalSize) / (items.length - 1));
    let cursor = start;
    for (const item of items.sort((a, b) => a.start - b.start)) {
      positions.set(item.id, cursor);
      cursor += item.extent + gap;
    }
  } else {
    for (const item of items) positions.set(item.id, start + (end - start - item.extent) * factor);
  }

  // 越界时平移整个选区，保持相同的对齐线或间距。
  const min = Math.min(...positions.values());
  const max = Math.max(...positions.values());
  if (max - min > 2 * coordinateLimit) return;
  const offset = Math.max(-coordinateLimit - min, Math.min(0, coordinateLimit - max));
  const nodes = graph.nodes.map((node) => {
    const position = positions.get(node.id);
    if (position === undefined) return node;
    const next = position + offset;
    return Math.abs(node[axis] - next) < 1e-8 ? node : { ...node, [axis]: next };
  });
  return nodes.every((node, index) => node === graph.nodes[index]) ? graph : { ...graph, nodes };
}

function rankColumns(component: Vertex[]) {
  const visited = new Set<Vertex>();
  const order: Vertex[] = [];

  function visit(node: Vertex) {
    if (visited.has(node)) return;
    visited.add(node);
    for (const { to } of node.outgoing) visit(to);
    order.push(node);
  }

  for (const node of component) visit(node);
  for (const node of order.reverse()) {
    // 尚未分层的前驱表示反馈连线，沿用实际连线方向。
    node.rank = Math.max(0, ...node.incoming.map(({ from }) => from.rank + 1));
  }

  const columns: Vertex[][] = [];
  for (const node of component) {
    (columns[node.rank] ??= []).push(node);
  }
  return columns;
}

/** 选取最长的连续链，跨分组时按实际连接的端口判断。 */
function mainChain(columns: Vertex[][]) {
  const suffixes = new Map<Vertex, { length: number; next?: Link }>();
  for (const column of columns.toReversed()) {
    for (const node of column) {
      let length = 1;
      let next: Link | undefined;
      for (const link of node.outgoing) {
        if (link.to.rank !== node.rank + 1) continue;
        const candidate = suffixes.get(link.to)!.length + 1;
        if (
          candidate > length ||
          (candidate === length && link.to.order < (next?.to.order ?? Infinity))
        ) {
          length = candidate;
          next = link;
        }
      }
      suffixes.set(node, { length, next });
    }
  }
  let node = columns[0].reduce((best, candidate) => {
    const difference = suffixes.get(candidate)!.length - suffixes.get(best)!.length;
    return difference > 0 || (difference === 0 && candidate.order < best.order) ? candidate : best;
  });
  const anchors = new Map<number, Anchor>();
  let y = -node.height / 2;
  for (let link = suffixes.get(node)?.next; link; link = suffixes.get(node)?.next) {
    anchors.set(node.rank, { node, y });
    y += link.sourcePort - link.targetPort;
    node = link.to;
  }
  anchors.set(node.rank, { node, y });
  return anchors;
}

function preferredTop(node: Vertex, tops: Map<Vertex, number>, incoming: boolean) {
  const links = incoming ? node.incoming : node.outgoing;
  let sum = 0;
  let count = 0;
  for (const { from, to, sourcePort, targetPort } of links) {
    if (from.rank >= to.rank) continue;
    sum += incoming
      ? tops.get(from)! + sourcePort - targetPort
      : tops.get(to)! + targetPort - sourcePort;
    count += 1;
  }
  return count ? sum / count : tops.get(node)!;
}

function placeColumn(
  column: Vertex[],
  preferred: Map<Vertex, number>,
  tops: Map<Vertex, number>,
  gap: number,
  anchor?: Anchor,
) {
  if (anchor) {
    const index = column.indexOf(anchor.node);
    tops.set(anchor.node, anchor.y);
    for (let i = index - 1; i >= 0; i--) {
      const node = column[i];
      tops.set(node, Math.min(preferred.get(node)!, tops.get(column[i + 1])! - node.height - gap));
    }
    for (let i = index + 1; i < column.length; i++) {
      const previous = column[i - 1];
      tops.set(
        column[i],
        Math.max(preferred.get(column[i])!, tops.get(previous)! + previous.height + gap),
      );
    }
    return;
  }

  // 一同移动位置重叠的相邻节点，使分支和汇合点保持居中。
  const offsets: number[] = [];
  const blocks: { start: number; count: number; sum: number }[] = [];
  let offset = 0;
  column.forEach((node, start) => {
    offsets.push(offset);
    let block = { start, count: 1, sum: preferred.get(node)! - offset };
    for (
      let previous = blocks.at(-1);
      previous && previous.sum / previous.count > block.sum / block.count;
      previous = blocks.at(-1)
    ) {
      blocks.pop();
      block = {
        start: previous.start,
        count: previous.count + block.count,
        sum: previous.sum + block.sum,
      };
    }
    blocks.push(block);
    offset += node.height + gap;
  });
  for (const { start, count, sum } of blocks) {
    for (let i = start; i < start + count; i++) tops.set(column[i], offsets[i] + sum / count);
  }
}

function forwardLinks(node: Vertex) {
  return node.outgoing.filter(({ to }) => to.rank > node.rank);
}

function comparisonBranches(columns: Vertex[][]) {
  let best: { source: Vertex; branches: Vertex[][] } | undefined;
  for (const source of columns.flat()) {
    const starts = [...new Set(forwardLinks(source).map(({ to }) => to))].sort(
      (a, b) => a.order - b.order,
    );
    if (starts.length <= (best?.branches.length ?? 1)) continue;
    const seen = new Set<Vertex>();
    const shared = new Set<Vertex>();
    const candidates = starts.map((start) => {
      const branch = [start];
      const visited = new Set(branch);
      let terminals = 0;
      for (const node of branch) {
        if (seen.has(node)) shared.add(node);
        seen.add(node);
        const links = forwardLinks(node);
        if (!links.length) terminals++;
        for (const { to } of links) {
          if (visited.has(to)) continue;
          visited.add(to);
          branch.push(to);
        }
      }
      return { branch, terminals };
    });
    // 下游汇合处相连的分支归入同一条流程。
    const branches = candidates
      .filter(
        ({ branch, terminals }) => terminals === 1 && !branch.some((node) => shared.has(node)),
      )
      .map(({ branch }) => branch.sort((a, b) => a.rank - b.rank || a.order - b.order));
    if (branches.length > (best?.branches.length ?? 1)) best = { source, branches };
  }
  return best;
}

function placeComparison(
  { source, branches }: NonNullable<ReturnType<typeof comparisonBranches>>,
  columns: Vertex[][],
  tops: Map<Vertex, number>,
  gap: number,
) {
  const versions = new Set(branches.flat());
  const result = columns.map((column) => column.filter((node) => !versions.has(node)));
  const ranks = branches.map((branch) => {
    let previous = source.rank;
    return branch.map((node) => (previous = Math.max(node.rank, previous + 1)));
  });
  const lastRank = Math.max(columns.length - 1, ...ranks.map((ranks) => ranks.at(-1)!));
  let nextRow = 0;
  let sourceTop = 0;
  for (const [version, branch] of branches.entries()) {
    const offsets = [0];
    for (let i = 1; i < branch.length; i++) {
      const previous = branch[i - 1];
      const node = branch[i];
      const link = previous.outgoing.find(({ to }) => to === node);
      offsets.push(
        offsets[i - 1] +
          (link?.sourcePort ?? previous.height / 2) -
          (link?.targetPort ?? node.height / 2),
      );
    }
    const rowOrigin = nextRow - Math.min(...offsets);
    branch.forEach((node, index) => {
      const rank = index === branch.length - 1 ? lastRank : ranks[version][index];
      (result[rank] ??= []).push(node);
      tops.set(node, rowOrigin + offsets[index]);
    });
    nextRow = rowOrigin + Math.max(...branch.map((node, i) => offsets[i] + node.height)) + gap;
    const start = branch[0];
    const link = source.outgoing.find(({ to }) => to === start)!;
    sourceTop += tops.get(start)! + link.targetPort - link.sourcePort;
  }
  const shift = sourceTop / branches.length - tops.get(source)!;
  const remaining = result
    .slice(source.rank + 1)
    .flat()
    .filter((node) => !versions.has(node));
  const remainingTop = Math.min(...remaining.map((node) => tops.get(node)!));
  for (const node of remaining) tops.set(node, nextRow + tops.get(node)! - remainingTop);
  for (const node of result.slice(0, source.rank + 1).flat()) {
    tops.set(node, tops.get(node)! + shift);
  }
  return result.filter((column) => column.length);
}

function splitLayer(column: Vertex[], count: number, gap: number) {
  let rest = column.reduce((sum, node) => sum + node.height + gap, 0);
  let start = 0;
  const strips: Vertex[][] = [];
  for (let left = count; left > 0; left--) {
    const ideal = rest / left;
    let height = 0;
    let end = start;
    while (end < column.length - left + 1) {
      const next = column[end].height + gap;
      if (end > start && Math.abs(height - ideal) < Math.abs(height + next - ideal)) break;
      height += next;
      end++;
    }
    strips.push(column.slice(start, end));
    start = end;
    rest -= height;
  }
  return strips;
}

function spaceDenseLayers(
  columns: Vertex[][],
  tops: Map<Vertex, number>,
  anchors: Map<number, Anchor> | undefined,
  gap: number,
  mode: FlowMode,
  comparisonSource?: Vertex,
) {
  const nodes = columns.flat();
  const area = nodes.reduce((sum, node) => sum + (node.width + 2 * gap) * (node.height + gap), 0);
  const limit = Math.max(
    Math.sqrt(area * (mode === 'vertical' ? 1.3 : 0.68)),
    ...nodes.map((node) => node.height + gap),
  );
  const depths = columns.map((column) =>
    column.reduce((sum, node) => sum + node.height + gap, -gap),
  );
  const counts = columns.map((column, index) =>
    column.length >= 6 &&
    !column.some((n) => n.branchOrder !== undefined) &&
    (!comparisonSource || index <= comparisonSource.rank)
      ? Math.min(column.length, Math.ceil(depths[index] / limit))
      : 1,
  );
  if (counts.every((count) => count === 1)) return columns.map((column) => [column]);

  const contraction = limit / Math.max(limit, ...depths);
  return columns.map((column, index) => {
    const count = counts[index];
    const order = new Map(column.map((node, index) => [node, index]));
    const traffic = (node: Vertex) =>
      forwardLinks(node).length - node.incoming.filter(({ from }) => from.rank < node.rank).length;
    // 常用输出端靠近后一层，常用输入端靠近前一层。
    const bands =
      count > 1 ? column.toSorted((left, right) => traffic(left) - traffic(right)) : column;
    const strips = splitLayer(bands, count, gap);
    for (const strip of strips) strip.sort((left, right) => order.get(left)! - order.get(right)!);
    if (comparisonSource && index > comparisonSource.rank) return strips;
    const anchor =
      comparisonSource && index === comparisonSource.rank
        ? { node: comparisonSource, y: tops.get(comparisonSource)! }
        : anchors?.get(index);
    const centerOf = (node: Vertex) => tops.get(node)! + node.height / 2;
    const center = anchor ? centerOf(anchor.node) : 0;
    for (const strip of strips) {
      const pinned =
        anchor && strip.includes(anchor.node)
          ? { node: anchor.node, y: tops.get(anchor.node)! }
          : undefined;
      const stripCenter =
        strips.length > 1
          ? strip.reduce((sum, node) => sum + centerOf(node), 0) / strip.length
          : center;
      const preferred = new Map(
        strip.map((node) => [
          node,
          center + (centerOf(node) - stripCenter) * contraction - node.height / 2,
        ]),
      );
      placeColumn(strip, preferred, tops, gap, pinned);
    }
    return strips;
  });
}

function layoutComponent(component: Vertex[], gap: number, mode: FlowMode): Layout {
  const columns = rankColumns(component);
  for (const column of columns) {
    const ordered = column
      .filter((n) => n.branchOrder !== undefined)
      .sort((a, b) => a.branchOrder! - b.branchOrder!);
    if (!ordered.length) continue;
    let position = 0;
    column.forEach((node, i) => {
      if (node.branchOrder !== undefined) column[i] = ordered[position++];
    });
  }
  const rowGap = 2 * gap;
  const columnGap = 4 * gap;
  const anchors =
    mode === 'horizontal' || mode === 'rows' || mode === 'comparison'
      ? mainChain(columns)
      : undefined;
  const tops = new Map<Vertex, number>();
  columns.forEach((column, rank) => {
    const anchor = anchors?.get(rank);
    if (anchor) {
      column.splice(column.indexOf(anchor.node), 1);
      column.splice(Math.floor(column.length / 2), 0, anchor.node);
    }
    const height =
      column.reduce((total, node) => total + node.height, 0) + rowGap * (column.length - 1);
    let y = -height / 2;
    for (const node of column) {
      tops.set(node, y);
      y += node.height + rowGap;
    }
    if (anchor) {
      const shift = anchor.y - tops.get(anchor.node)!;
      for (const node of column) tops.set(node, tops.get(node)! + shift);
    }
  });

  function sweep(incoming: boolean) {
    for (const column of incoming ? columns : columns.toReversed()) {
      const anchor = anchors?.get(column[0].rank);
      const preferred = new Map(
        column.map((node) => [
          node,
          node === anchor?.node ? anchor.y : preferredTop(node, tops, incoming),
        ]),
      );
      column.sort(
        (left, right) =>
          preferred.get(left)! + left.height / 2 - preferred.get(right)! - right.height / 2,
      );
      placeColumn(column, preferred, tops, rowGap, anchor);
    }
  }
  // 按最新的上下游位置双向调整顺序。
  for (let pass = 0; pass < 3; pass++) {
    sweep(true);
    sweep(false);
  }
  // 分镜以首尾帧的中心定位所属镜头，其他布局仍以上游为准。
  if (!component.some((node) => node.branchOrder !== undefined)) sweep(true);

  const comparison = mode === 'comparison' ? comparisonBranches(columns) : undefined;
  const arrangedColumns = comparison ? placeComparison(comparison, columns, tops, rowGap) : columns;
  const layers = spaceDenseLayers(arrangedColumns, tops, anchors, rowGap, mode, comparison?.source);
  const layerOf = new Map(
    arrangedColumns.flatMap((column, index) => column.map((node) => [node, index] as const)),
  );
  const traffic = Array<number>(layers.length + 1).fill(0);
  for (const node of component) {
    for (const { to } of node.outgoing) {
      const fromLayer = layerOf.get(node)!;
      const toLayer = layerOf.get(to)!;
      if (fromLayer >= toLayer) continue;
      traffic[fromLayer]++;
      traffic[toLayer]--;
    }
  }

  const top = Math.min(...component.map((node) => tops.get(node)!));
  const bottom = Math.max(...component.map((node) => tops.get(node)! + node.height));
  const positions = new Map<string, Point>();
  let x = 0;
  let crossing = 0;
  layers.forEach((strips, index) => {
    strips.forEach((strip, position) => {
      for (const node of strip) positions.set(node.id, { x, y: tops.get(node)! - top });
      x += Math.max(...strip.map((node) => node.width));
      if (position < strips.length - 1) x += columnGap;
    });
    crossing += traffic[index];
    if (index < layers.length - 1)
      x += columnGap + Math.min(8 * gap, (Math.max(0, crossing - 4) * gap) / 2);
  });
  return { positions, width: x, height: bottom - top };
}

function layoutSiblings(
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  gap: number,
  mode: FlowMode,
): Layout {
  const connected =
    mode === 'rows' ? new Set(edges.flatMap(({ source, target }) => [source, target])) : undefined;
  const vertices = new Map<string, Vertex>(
    nodes.map((node, order) => [node.id, { ...node, order, rank: -1, incoming: [], outgoing: [] }]),
  );
  for (const edge of edges) {
    const from = vertices.get(edge.source);
    const to = vertices.get(edge.target);
    if (!from || !to || from === to) continue;
    const link = {
      from,
      to,
      sourcePort: edge.sourcePort ?? from.height / 2,
      targetPort: edge.targetPort ?? to.height / 2,
    };
    from.outgoing.push(link);
    to.incoming.push(link);
  }

  const visited = new Set<Vertex>();
  const layouts: Layout[] = [];
  const isolated: Vertex[] = [];
  for (const vertex of vertices.values()) {
    if (visited.has(vertex)) continue;
    const component = [vertex];
    visited.add(vertex);
    for (const node of component) {
      for (const neighbor of [
        ...node.incoming.map(({ from }) => from),
        ...node.outgoing.map(({ to }) => to),
      ]) {
        if (visited.has(neighbor)) continue;
        visited.add(neighbor);
        component.push(neighbor);
      }
    }
    if (connected && component.length === 1 && !connected.has(vertex.id)) isolated.push(vertex);
    else layouts.push(layoutComponent(component, gap, mode));
  }
  if (isolated.length) layouts.push(layoutGrid(isolated, gap));

  const componentGap = 4 * gap;
  const area = layouts.reduce(
    (sum, layout) => sum + (layout.width + componentGap) * (layout.height + componentGap),
    0,
  );
  const rowWidth = mode === 'rows' ? 0 : Math.ceil(Math.sqrt(area * 1.5));
  const positions = new Map<string, Point>();
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  let width = 0;
  for (const layout of layouts) {
    if (x > 0 && x + layout.width > rowWidth) {
      x = 0;
      y += rowHeight + componentGap;
      rowHeight = 0;
    }
    for (const [id, position] of layout.positions) {
      positions.set(id, { x: x + position.x, y: y + position.y });
    }
    width = Math.max(width, x + layout.width);
    rowHeight = Math.max(rowHeight, layout.height);
    x += layout.width + componentGap;
  }
  return { positions, width, height: y + rowHeight };
}

function layoutGrid(nodes: LayoutNode[], gap: number, manualColumns?: number): Layout {
  const positions = new Map<string, Point>();
  if (nodes.length === 0) return { positions, width: 0, height: 0 };
  const totalWidth = nodes.reduce((sum, node) => sum + node.width + gap, 0);
  const totalHeight = nodes.reduce((sum, node) => sum + node.height + gap, 0);
  const preferredColumns = Math.round(Math.sqrt((nodes.length * totalHeight * 1.5) / totalWidth));
  const columnCount = Math.max(1, Math.min(nodes.length, manualColumns ?? preferredColumns));
  const minimumHeight = totalHeight / columnCount - gap;
  const targetHeight = Math.max(
    minimumHeight + Math.max(gap, minimumHeight / 8),
    ...nodes.map((node) => node.height),
  );
  const columns = Array.from({ length: columnCount }, () => ({
    nodes: [] as LayoutNode[],
    width: 0,
    height: 0,
  }));
  let used = 0;
  let width = (columnCount - 1) * gap;
  let height = 0;
  const ordered = nodes.toSorted((a, b) => b.width * b.height - a.width * a.height);
  ordered.forEach((node, index) => {
    const requireEmpty = ordered.length - index === columnCount - used;
    let best = columns[0];
    let bestArea = Infinity;
    let bestHeight = Infinity;
    let bestOverflow = Infinity;
    for (const column of columns) {
      if (requireEmpty && column.nodes.length) continue;
      const nextHeight = column.height + (column.nodes.length ? gap : 0) + node.height;
      const nextWidth = width + Math.max(0, node.width - column.width);
      const area = nextWidth * Math.max(minimumHeight, height, nextHeight);
      const overflow = Math.max(0, nextHeight - targetHeight);
      if (
        overflow < bestOverflow ||
        (overflow === bestOverflow &&
          (area < bestArea || (area === bestArea && nextHeight < bestHeight)))
      ) {
        best = column;
        bestArea = area;
        bestHeight = nextHeight;
        bestOverflow = overflow;
      }
    }
    if (!best.nodes.length) used += 1;
    width += Math.max(0, node.width - best.width);
    height = Math.max(height, bestHeight);
    best.width = Math.max(best.width, node.width);
    best.height = bestHeight;
    best.nodes.push(node);
  });

  let x = 0;
  for (const column of columns) {
    let y = 0;
    for (const node of column.nodes) {
      positions.set(node.id, { x, y });
      y += node.height + gap;
    }
    x += column.width + gap;
  }
  return { positions, width, height };
}

function layoutNodes(
  mode: TvLayoutMode,
  nodes: LayoutNode[],
  edges: LayoutEdge[],
  gap: number,
  columns?: number,
): Layout {
  if (mode === 'grid') return layoutGrid(nodes, gap, columns);
  if (mode !== 'vertical') return layoutSiblings(nodes, edges, gap, mode);

  const rotated = layoutSiblings(
    nodes.map((node) => ({ ...node, width: node.height, height: node.width })),
    edges,
    gap,
    mode,
  );
  return {
    width: rotated.height,
    height: rotated.width,
    positions: new Map(Array.from(rotated.positions, ([id, { x, y }]) => [id, { x: y, y: x }])),
  };
}

function layoutOrigin(
  layout: Layout,
  gap: number,
  coordinateLimit: number,
  insideGroup: boolean,
  selection?: { picked: LayoutNode[]; fixed: LayoutNode[] },
) {
  const min = insideGroup ? gap : -coordinateLimit;
  const maxX =
    coordinateLimit -
    (insideGroup
      ? layout.width + gap
      : Math.max(0, ...Array.from(layout.positions.values(), ({ x }) => x)));
  const maxY =
    coordinateLimit -
    (insideGroup
      ? layout.height + gap
      : Math.max(0, ...Array.from(layout.positions.values(), ({ y }) => y)));
  if (maxX < min || maxY < min) return;

  const fallback = insideGroup ? gap : 0;
  const x = Math.max(
    min,
    Math.min(
      maxX,
      selection ? Math.min(...selection.picked.map(({ origin }) => origin.x)) : fallback,
    ),
  );
  const initialY = Math.max(
    min,
    Math.min(
      maxY,
      selection ? Math.min(...selection.picked.map(({ origin }) => origin.y)) : fallback,
    ),
  );
  if (!selection) return { x, y: initialY };

  // 让选区靠近原位，同时避开未移动的同级节点。
  const obstacles = selection.fixed.filter(
    ({ origin, width }) => x < origin.x + width + gap && x + layout.width + gap > origin.x,
  );
  let y = initialY;
  for (const { origin, height } of obstacles.toSorted((a, b) => a.origin.y - b.origin.y)) {
    if (y + layout.height + gap <= origin.y) break;
    y = Math.max(y, origin.y + height + gap);
  }
  if (y <= maxY) return { x, y };

  y = initialY;
  for (const { origin, height } of obstacles.toSorted(
    (a, b) => b.origin.y + b.height - a.origin.y - a.height,
  )) {
    if (y >= origin.y + height + gap) break;
    y = Math.min(y, origin.y - layout.height - gap);
  }
  return y >= min ? { x, y } : undefined;
}

export function arrangeTvGraph(
  graph: TvGraph,
  options: TvArrangeOptions,
  sizeOf: (node: TvNode) => Size,
  { standardGap, coordinateLimit }: { standardGap: number; coordinateLimit: number },
  selected?: ReadonlySet<string>,
): TvGraph | undefined {
  if (graph.nodes.length < 2) return graph;
  const { mode, spacing, scope, columns, rearrangeGroupMembers } = options;
  const gap = standardGap * tvLayoutSpacing[spacing];
  const selection =
    scope === 'selection'
      ? arrangeableSelection(graph.nodes.filter(({ id }) => selected?.has(id)))
      : undefined;
  if (selection && !selection.size) return graph;

  const parentIds = new Map<string, string>();
  const members = new Map<string, LayoutNode[]>();
  const nodesById = new Map<string, LayoutNode>();
  const roots: LayoutNode[] = [];
  for (const node of graph.nodes) {
    const item = {
      id: node.id,
      ...sizeOf(node),
      branchOrder: mode === 'branches' ? options.branchOrder?.get(node.id) : undefined,
      origin: { x: node.x, y: node.y },
    };
    nodesById.set(node.id, item);
    if (node.parentId) {
      parentIds.set(node.id, node.parentId);
      const siblings = members.get(node.parentId);
      if (siblings) siblings.push(item);
      else members.set(node.parentId, [item]);
    } else {
      roots.push(item);
    }
  }

  const groupEdges = new Map<string, LayoutEdge[]>();
  const externalEdges: LayoutEdge[] = [];
  for (const edge of mode === 'grid' ? [] : graph.edges) {
    const sourceGroup = parentIds.get(edge.source);
    const targetGroup = parentIds.get(edge.target);
    if (sourceGroup && sourceGroup === targetGroup) {
      const links = groupEdges.get(sourceGroup);
      if (links) links.push(edge);
      else groupEdges.set(sourceGroup, [edge]);
    } else {
      externalEdges.push(edge);
    }
  }

  const childPositions = new Map<string, Point>();
  const groupSizes = new Map<string, Size>();
  for (const root of roots) {
    const children = members.get(root.id);
    if (!children || (!selection && !rearrangeGroupMembers)) continue;
    const picked = selection ? children.filter(({ id }) => selection.has(id)) : children;
    if (picked.length < 2) continue;
    const layout = layoutNodes(mode, picked, groupEdges.get(root.id) ?? [], gap, columns);
    const origin = layoutOrigin(
      layout,
      gap,
      coordinateLimit,
      true,
      selection ? { picked, fixed: children.filter(({ id }) => !selection.has(id)) } : undefined,
    );
    if (!origin) return;
    for (const [id, position] of layout.positions) {
      childPositions.set(id, { x: position.x + origin.x, y: position.y + origin.y });
    }
    root.width = Math.min(
      coordinateLimit,
      Math.ceil(Math.max(selection ? root.width : 0, origin.x + layout.width + gap)),
    );
    root.height = Math.min(
      coordinateLimit,
      Math.ceil(Math.max(selection ? root.height : 0, origin.y + layout.height + gap)),
    );
    groupSizes.set(root.id, { width: root.width, height: root.height });
  }

  // 组框和超出组框的成员一起预留空间，保存时仍使用原来的组框坐标和尺寸。
  const groupInsets = new Map<string, Point>();
  const blocks = roots.map((root) => {
    const children = members.get(root.id);
    if (!children) return root;
    let left = 0;
    let top = 0;
    let right = root.width;
    let bottom = root.height;
    for (const child of children) {
      const { x, y } = childPositions.get(child.id) ?? child.origin;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + child.width);
      bottom = Math.max(bottom, y + child.height);
    }
    if (left || top) groupInsets.set(root.id, { x: -left, y: -top });
    return {
      ...root,
      origin: { x: root.origin.x + left, y: root.origin.y + top },
      width: right - left,
      height: bottom - top,
    };
  });

  function memberPort(id: string) {
    const parent = parentIds.get(id);
    if (!parent) return undefined;
    const node = nodesById.get(id)!;
    const position = childPositions.get(id) ?? node.origin;
    const inset = groupInsets.get(parent);
    return mode === 'vertical'
      ? position.x + node.width / 2 + (inset?.x ?? 0)
      : position.y + node.height / 2 + (inset?.y ?? 0);
  }

  const rootEdges = externalEdges.map(({ source, target }) => ({
    source: parentIds.get(source) ?? source,
    target: parentIds.get(target) ?? target,
    sourcePort: memberPort(source),
    targetPort: memberPort(target),
  }));
  const pickedRoots = selection ? blocks.filter(({ id }) => selection.has(id)) : blocks;
  const rootLayout = layoutNodes(
    mode,
    pickedRoots.length < 2 ? [] : pickedRoots,
    rootEdges,
    gap,
    columns,
  );
  for (const [id, inset] of groupInsets) {
    const position = rootLayout.positions.get(id);
    if (position)
      rootLayout.positions.set(id, { x: position.x + inset.x, y: position.y + inset.y });
  }
  const origin = layoutOrigin(
    rootLayout,
    gap,
    coordinateLimit,
    false,
    selection && pickedRoots.length >= 2
      ? { picked: pickedRoots, fixed: blocks.filter(({ id }) => !selection.has(id)) }
      : undefined,
  );
  if (!origin) return;
  const nodes = graph.nodes.map((node) => {
    const relative = rootLayout.positions.get(node.id);
    const position =
      childPositions.get(node.id) ??
      (relative ? { x: relative.x + origin.x, y: relative.y + origin.y } : node);
    const size = groupSizes.get(node.id);
    if (
      node.x === position.x &&
      node.y === position.y &&
      (!size || (node.width === size.width && node.height === size.height))
    )
      return node;
    return { ...node, x: position.x, y: position.y, ...size };
  });
  return nodes.every((node, index) => node === graph.nodes[index]) ? graph : { ...graph, nodes };
}
