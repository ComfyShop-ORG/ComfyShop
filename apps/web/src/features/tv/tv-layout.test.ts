import assert from 'node:assert/strict';
import test from 'node:test';
import type { TvGraph, TvNode } from '@comfyshop/api-client';
import { arrangeTvGraph } from './tv-layout.ts';
import type { TvArrangeOptions, TvLayoutMode } from './tv-layout.ts';

function card(id: string, overrides: Partial<TvNode> = {}): TvNode {
  return {
    id,
    kind: 'image',
    x: 120,
    y: 80,
    width: 140,
    height: 100,
    name: null,
    color: null,
    parentId: null,
    text: null,
    assetId: null,
    activeOutput: null,
    workflow: null,
    ...overrides,
  };
}

function graph(nodes: TvNode[], links: [string, string][] = []): TvGraph {
  return {
    nodes,
    edges: links.map(([source, target]) => ({ id: `${source}-${target}`, source, target })),
    dismissed: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    gridStyle: 'dots',
  };
}

const geometry = { standardGap: 24, coordinateLimit: 10_000_000 };
const cardSize = (node: TvNode) => ({ width: node.width!, height: node.height! });

function arrange(
  input: TvGraph,
  mode: TvLayoutMode,
  options: Partial<TvArrangeOptions> = {},
  selected?: Set<string>,
) {
  const result = arrangeTvGraph(
    input,
    { mode, scope: 'all', spacing: 'standard', ...options },
    cardSize,
    geometry,
    selected,
  );
  assert.ok(result);
  return result;
}

const centerY = (node: TvNode) => node.y + node.height! / 2;
const centerX = (node: TvNode) => node.x + node.width! / 2;

await test('horizontal flow aligns the primary port chain and leaves both sides for branches', () => {
  const input = graph(
    ['start', 'primary', 'alternate-1', 'alternate-2', 'merge'].map((id) => card(id)),
    [
      ['start', 'primary'],
      ['start', 'alternate-1'],
      ['start', 'alternate-2'],
      ['alternate-2', 'merge'],
      ['alternate-1', 'merge'],
      ['primary', 'merge'],
    ],
  );
  const result = arrange(input, 'horizontal');
  const [start, primary, alternate1, alternate2, merge] = result.nodes;
  assert.equal(centerY(start), centerY(primary));
  assert.equal(centerY(primary), centerY(merge));
  assert.equal(primary.x, alternate1.x);
  assert.equal(primary.x, alternate2.x);
  assert.ok(
    Math.min(alternate1.y, alternate2.y) < primary.y &&
      primary.y < Math.max(alternate1.y, alternate2.y),
  );
  assert.equal(arrange(result, 'horizontal'), result);
});

await test('horizontal and vertical branch ordering keep matched pairs together and center the join', () => {
  const input = graph(
    ['start', 'a', 'b', 'c', 'd', 'join'].map((id) => card(id)),
    [
      ['start', 'a'],
      ['start', 'b'],
      ['a', 'd'],
      ['b', 'c'],
      ['c', 'join'],
      ['d', 'join'],
    ],
  );
  for (const mode of ['branches', 'vertical'] as const) {
    const result = arrange(input, mode);
    const [start, a, b, c, d, join] = result.nodes;
    const layer = (node: TvNode) => (mode === 'vertical' ? node.y : node.x);
    const center = mode === 'vertical' ? centerX : centerY;
    assert.ok(layer(start) < layer(a) && layer(a) < layer(d) && layer(d) < layer(join));
    assert.ok((center(a) - center(b)) * (center(d) - center(c)) > 0);
    assert.equal(center(join), (center(c) + center(d)) / 2);
    assert.equal(arrange(result, mode), result);
  }
});

await test('flow rows align independent starts and put unconnected media below the flows', () => {
  const input = graph(
    ['isolate', 'a', 'b', 'c', 'd'].map((id) => card(id)),
    [
      ['a', 'b'],
      ['c', 'd'],
    ],
  );
  const [isolate, a, b, c, d] = arrange(input, 'rows').nodes;
  assert.equal(a.x, c.x);
  assert.equal(centerY(a), centerY(b));
  assert.equal(centerY(c), centerY(d));
  assert.ok(a.y + a.height! < c.y && c.y + c.height! < isolate.y);
});

await test('comparison only aligns versions that do not share downstream nodes', () => {
  const links: [string, string][] = [
    ['source', 'a'],
    ['source', 'b'],
    ['a', 'merged'],
    ['b', 'merged'],
    ['source', 'long-start'],
    ['long-start', 'long-step'],
    ['long-step', 'long-output'],
  ];
  const input = graph(
    ['source', 'a', 'b', 'merged', 'long-start', 'long-step', 'long-output'].map((id) => card(id)),
    links,
  );
  assert.deepEqual(arrange(input, 'comparison'), arrange(input, 'horizontal'));

  const withTwoVersions = graph(
    [...input.nodes, card('short-output')],
    [...links, ['source', 'short-output']],
  );
  const result = arrange(withTwoVersions, 'comparison');
  const [, , , merged, , , longOutput, shortOutput] = result.nodes;
  assert.equal(longOutput.x, shortOutput.x);
  assert.ok(merged.x < longOutput.x);
  assert.equal(result.edges, withTwoVersions.edges);
  assert.equal(arrange(result, 'comparison'), result);
});

await test('dense tiers stay ordered while mixed-size grid columns stay balanced', () => {
  const inputs = Array.from({ length: 16 }, (_, i) =>
    card(`input-${i}`, { width: 820, height: 350 }),
  );
  const outputs = Array.from({ length: 12 }, (_, i) =>
    card(`output-${i}`, { width: 620, height: 350 }),
  );
  const links = inputs.flatMap((node, i): [string, string][] => [
    [node.id, outputs[i % outputs.length].id],
    [node.id, outputs[(i + 1) % outputs.length].id],
  ]);
  const input = graph([...inputs, ...outputs], links);
  const flow = arrange(input, 'branches');
  const first = flow.nodes.slice(0, inputs.length);
  const last = flow.nodes.slice(inputs.length);
  assert.ok(new Set(first.map((node) => node.x)).size > 1);
  assert.ok(
    Math.max(...first.map((node) => node.x + node.width!)) <
      Math.min(...last.map((node) => node.x)),
  );
  assert.ok(Math.max(...flow.nodes.map((node) => node.y + node.height!)) < 4600);
  assert.equal(arrange(flow, 'branches'), flow);

  const grid = arrange(input, 'grid');
  const columnBottoms = new Map<number, number>();
  for (const node of grid.nodes)
    columnBottoms.set(node.x, Math.max(columnBottoms.get(node.x) ?? 0, node.y + node.height!));
  assert.ok(Math.max(...columnBottoms.values()) - Math.min(...columnBottoms.values()) < 900);
  assert.equal(arrange(grid, 'grid'), grid);
});

await test('grid packs mixed card sizes into the selected columns and keeps stationary group members', () => {
  const mixed = [
    card('a', { width: 260, height: 100 }),
    card('b', { width: 110, height: 220 }),
    card('c', { width: 240, height: 110 }),
    card('d', { width: 96, height: 110 }),
  ];
  const layout = arrange(graph(mixed), 'grid', { columns: 2 });
  const packed = layout.nodes;
  assert.equal(new Set(packed.map((node) => node.x)).size, 2);
  const width = Math.max(...packed.map((node) => node.x + node.width!));
  const height = Math.max(...packed.map((node) => node.y + node.height!));
  const equalRowArea = (260 + 24 + 110) * (220 + 48 + 110);
  assert.ok(width * height < equalRowArea);
  for (const [index, node] of packed.entries()) {
    for (const other of packed.slice(index + 1)) {
      assert.ok(
        node.x + node.width! <= other.x ||
          other.x + other.width! <= node.x ||
          node.y + node.height! <= other.y ||
          other.y + other.height! <= node.y,
      );
    }
  }

  const group = card('group', { kind: 'group', width: 400, height: 330 });
  const input = graph([
    group,
    ...mixed.map((node, index) => ({ ...node, parentId: group.id, x: 24, y: 24 + 90 * index })),
  ]);
  const selection = new Set(['a', 'c']);
  const options = { scope: 'selection', columns: 1 } as const;
  const result = arrange(input, 'grid', options, selection);
  assert.equal(result.nodes[2], input.nodes[2]);
  assert.equal(result.nodes[4], input.nodes[4]);
  assert.equal(result.nodes[1].parentId, group.id);
  assert.equal(result.nodes[3].parentId, group.id);
  assert.equal(result.nodes[0].x, group.x);
  assert.equal(result.nodes[0].y, group.y);
  assert.ok(result.nodes[0].height! > result.nodes[3].y + result.nodes[3].height!);
  assert.equal(arrange(result, 'grid', options, selection), result);
});

await test('a vertical skip link keeps its endpoints and all three dependency layers', () => {
  const input = graph(
    ['first', 'middle', 'last'].map((id) => card(id)),
    [
      ['first', 'middle'],
      ['middle', 'last'],
      ['first', 'last'],
    ],
  );
  const arranged = arrange(input, 'vertical');
  const [first, middle, last] = arranged.nodes;
  assert.ok(first.y + first.height! < middle.y && middle.y + middle.height! < last.y);
  assert.equal(arranged.edges, input.edges);
});

await test('arranging a selection near the canvas edge keeps the whole edit saveable', () => {
  const limit = geometry.coordinateLimit;
  const a = card('a', { x: limit - 10, y: limit - 10 });
  const b = card('b', { x: limit - 10, y: limit - 10 });
  const fixed = card('fixed', { x: limit - 600, y: limit - 200, width: 600, height: 450 });
  const input = graph([a, b, fixed], [['a', 'b']]);
  const selection = new Set(['a', 'b']);
  const options = { scope: 'selection' } as const;
  const result = arrange(input, 'horizontal', options, selection);
  const [left, right, stationary] = result.nodes;
  assert.ok(left.x + left.width! < right.x && right.x <= limit);
  assert.equal(left.y, right.y);
  assert.ok(right.y + right.height! < fixed.y);
  assert.equal(stationary, fixed);
  assert.equal(arrange(result, 'horizontal', options, selection), result);
});

await test('a layout that cannot fit is rejected before changing the graph', () => {
  const nodes = Array.from({ length: 4 }, (_, index) =>
    card(String(index), { kind: 'group', width: geometry.coordinateLimit }),
  );
  const input = graph(nodes);
  assert.equal(
    arrangeTvGraph(
      input,
      { mode: 'grid', scope: 'all', spacing: 'standard', columns: 4 },
      cardSize,
      geometry,
    ),
    undefined,
  );
  assert.ok(input.nodes.every((node) => node.x === 120 && node.y === 80));
});
