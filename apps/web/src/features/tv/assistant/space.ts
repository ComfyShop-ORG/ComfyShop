import { getBezierPath, Position } from '@xyflow/react';
import type { TvGraph, TvNode } from '@comfyshop/api-client';
import { absolutePosition, materialFor, nodeGap, nodeSize, tvCoordinateLimit } from '../tv-graph';
import type { useTvEditor } from '../tv-context';
import type { Product } from './canvas';

type Point = { x: number; y: number };
type Size = { width: number; height: number };
type Box = Point & Size;
type Geometry = Pick<ReturnType<typeof useTvEditor>, 'displayedSize' | 'visibleArea'> &
  Partial<Pick<ReturnType<typeof useTvEditor>, 'data'>>;
type Card = Box & { id: string; parent?: string | null };

// 只记录用户能编辑的几何属性。成品的固有宽高、平移和缩放均不代表手动排版。
export function placement(node: TvNode, graph: TvGraph) {
  const parent = node.parentId && graph.nodes.find((n) => n.id === node.parentId);
  const key = (n: TvNode) => [n.id, n.x, n.y, n.width, n.height];
  return JSON.stringify([key(node), parent ? key(parent) : null]);
}

export function measureNode(geometry: Geometry) {
  return (node: TvNode) => {
    // 成品回填或切换版本时 React Flow 的上一次测量可能仍是空节点的尺寸。
    if (geometry.data && (node.kind === 'image' || node.kind === 'video')) {
      const material = materialFor(node, geometry.data);
      if (material) return nodeSize(node, material);
    }
    return node.width && node.height
      ? { width: node.width, height: node.height }
      : geometry.displayedSize(node);
  };
}

const right = (a: Box) => a.x + a.width;
const bottom = (a: Box) => a.y + a.height;
const clearance = (a: Box, b: Box) =>
  Math.max(a.x - right(b), b.x - right(a), a.y - bottom(b), b.y - bottom(a));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const port = (n: Box, out: boolean) => ({ x: out ? right(n) : n.x, y: n.y + n.height / 2 });
function side(a: Point, b: Point, p: Point) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

// 搜索大量候选空位时先按端口连段计分。试排和落图检查使用画布的贝塞尔路径。
function crosses(a: Point, b: Point, c: Point, d: Point) {
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

// 与 TvWire 复用同一个 M…C… 路径。左右端口的控制点与各自端点等高。
function wire(a: Point, b: Point) {
  const [path] = getBezierPath({
    sourceX: a.x,
    sourceY: a.y,
    sourcePosition: Position.Right,
    targetX: b.x,
    targetY: b.y,
    targetPosition: Position.Left,
  });
  const [, , x1, , x2] = path
    .slice(1)
    .split(/[ ,C]+/)
    .map(Number);
  const points = [a];
  // 奇数段避免对称交叉点恰好落在两个采样线段的公共端点。
  const segments = 49;
  for (let i = 1; i < segments; i++) {
    const t = i / segments,
      u = 1 - t;
    points.push({
      x: u ** 3 * a.x + 3 * u * t * (u * x1 + t * x2) + t ** 3 * b.x,
      y: a.y + (b.y - a.y) * t * t * (3 - 2 * t),
    });
  }
  points.push(b);
  return a.y <= b.y ? points : points.reverse();
}

// 左右端口让曲线在 y 方向单调，两个游标即可检查相遇的线段。
function intersects(a: Point[], b: Point[]) {
  if (a[0].y > b[b.length - 1].y || b[0].y > a[a.length - 1].y) return false;
  let i = 1,
    j = 1;
  while (i < a.length && j < b.length) {
    if (crosses(a[i - 1], a[i], b[j - 1], b[j])) return true;
    if (a[i].y < b[j].y) i++;
    else j++;
  }
  return false;
}

export function canvasSpace(graph: TvGraph, geometry: Geometry) {
  const measure = measureNode(geometry);
  const groups = graph.nodes.filter((n) => n.kind === 'group');
  const cards = graph.nodes.map((n): Card => ({
    id: n.id,
    parent: n.parentId,
    ...absolutePosition(n, groups),
    ...measure(n),
  }));
  const byId = new Map(cards.map((c) => [c.id, c]));
  const links = graph.edges.flatMap((e) => {
    const a = byId.get(e.source),
      b = byId.get(e.target);
    return a && b ? [{ a, b, start: port(a, true), end: port(b, false) }] : [];
  });
  const view = geometry.visibleArea();

  // 从真实边界寻找空隙。代价按距离、反向连线、交叉和越出视口的程度计算，不移动障碍物。
  function place(size: Size, origin: Point, source?: string, current?: string, gap = nodeGap) {
    const self = current ? byId.get(current) : undefined;
    const parent = self?.parent ? byId.get(self.parent) : undefined;
    const fixed = cards.filter(
      (c) => c.id !== current && (c.parent ?? null) === (self?.parent ?? null),
    );
    const incoming = source
      ? [byId.get(source)!]
      : links.filter((l) => l.b.id === current).map((l) => l.a);
    const outgoing = current ? links.filter((l) => l.a.id === current).map((l) => l.b) : [];
    const anchors = [
      ...incoming.map((n) => ({ x: right(n) + gap, y: n.y })),
      ...outgoing.map((n) => ({ x: n.x - size.width - gap, y: n.y })),
    ];
    const near = fixed.toSorted((a, b) => distance(a, origin) - distance(b, origin)).slice(0, 12);
    const xs = new Set([
      origin.x,
      ...anchors.map((p) => p.x),
      ...near.flatMap((c) => [right(c) + gap, c.x - size.width - gap]),
    ]);
    let best: Point | undefined,
      score = Infinity;
    const consider = (x: number, y: number) => {
      const area = { width: size.width, height: size.height, x, y };
      if (
        Math.max(Math.abs(x), Math.abs(y)) > tvCoordinateLimit ||
        (parent &&
          (x < parent.x + gap ||
            y < parent.y + gap ||
            right(area) > right(parent) - gap ||
            bottom(area) > bottom(parent) - gap))
      )
        return;
      const movement = distance(area, origin);
      let cost = movement * (self ? 0.65 : 1);
      if (!self && !source)
        cost +=
          Math.max(
            0,
            view.x - x,
            view.y - y,
            right(area) - right(view),
            bottom(area) - bottom(view),
          ) * 3;
      for (const p of anchors) cost += distance(p, area);
      if (cost >= score) return;
      for (const other of [...incoming, ...outgoing]) {
        const forward = incoming.includes(other);
        const a = port(forward ? other : area, true),
          b = port(forward ? area : other, false);
        if (b.x < a.x) cost += size.width + Math.abs(b.x - a.x);
        for (const line of links) {
          if (line.a === self || line.b === self) continue;
          if (crosses(a, b, line.start, line.end)) cost += size.width;
        }
      }
      if (cost < score) {
        best = { x, y };
        score = cost;
      }
    };
    for (const x of xs) {
      const obstacles = fixed
        .filter((c) => x < right(c) + gap && x + size.width + gap > c.x)
        .sort((a, b) => a.y - b.y);
      let min = parent ? parent.y + gap : -tvCoordinateLimit;
      for (const c of [...obstacles, undefined]) {
        const max = c
          ? c.y - size.height - gap
          : parent
            ? bottom(parent) - size.height - gap
            : tvCoordinateLimit;
        if (max >= min)
          for (const p of [origin, ...anchors]) consider(x, Math.max(min, Math.min(max, p.y)));
        if (c) min = Math.max(min, bottom(c) + gap);
      }
    }
    return best;
  }

  function inspect(
    products: Product[],
    ref: (id: string) => number,
    focus?: Set<string>,
    page?: Set<string>,
  ) {
    const positions = new Map(products.map((p) => [p.id, p.placement]));
    const conflicts: { pair: number[]; gap: number }[] = [];
    const crossings: number[][] = [];
    const movable = new Set<string>();
    for (const n of graph.nodes)
      if (positions.has(n.id) && positions.get(n.id) === placement(n, graph)) movable.add(n.id);
    const relevant = (c: Card) => !focus || focus.has(c.id);
    // 只枚举当前页或焦点与全图的冲突，页外的障碍物仍参与碰撞检查。
    const local = focus ?? page;
    for (const [i, c] of cards.entries()) {
      if (local && !local.has(c.id)) continue;
      for (let j = local ? 0 : i + 1; j < cards.length; j++) {
        const d = cards[j];
        if ((j <= i && local?.has(d.id)) || (c.parent ?? null) !== (d.parent ?? null)) continue;
        const gap = clearance(c, d);
        if (gap < nodeGap) conflicts.push({ pair: [ref(c.id), ref(d.id)], gap: Math.floor(gap) });
        if (conflicts.length >= 24) break;
      }
      if (conflicts.length >= 24) break;
    }
    // 大图仅精查指定局部，避免在每次模型请求上扫描所有边对。
    let wireLength: number | undefined;
    if (focus || links.length <= 128) {
      const paths = links.map(({ start, end }) => wire(start, end));
      let total = 0;
      for (const points of paths)
        for (let i = 1; i < points.length; i++) total += distance(points[i - 1], points[i]);
      wireLength = Math.round(total);
      for (const [i, l] of links.entries()) {
        if (!relevant(l.a) && !relevant(l.b)) continue;
        for (const [j, r] of links.entries()) {
          if ((relevant(r.a) || relevant(r.b)) && j <= i) continue;
          if (l.a === r.a || l.a === r.b || l.b === r.a || l.b === r.b) continue;
          if (intersects(paths[i], paths[j]))
            crossings.push([ref(l.a.id), ref(l.b.id), ref(r.a.id), ref(r.b.id)]);
          if (crossings.length >= 12) break;
        }
        if (crossings.length >= 12) break;
      }
    }
    return {
      movable,
      assessment: {
        truncated:
          (!focus && (links.length > 128 || (!!page && page.size < cards.length))) ||
          conflicts.length >= 24 ||
          crossings.length >= 12 ||
          undefined,
        view: { x: view.x, y: view.y, width: view.width, height: view.height },
        gap: nodeGap,
        conflicts,
        crossings,
        wireLength,
      },
    };
  }
  return { byId, inspect, place };
}
