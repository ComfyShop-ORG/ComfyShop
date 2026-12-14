import assert from 'node:assert/strict';
import test from 'node:test';
import type { TvGraph, TvNode } from '@comfyshop/api-client';
import { alignTvGraph, arrangeTvGraph, tvLayoutModes } from './tv-layout.ts';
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
    sequenceClips: null,
    ...overrides,
  };
}

function graph(nodes: TvNode[], links: [string, string][] = []): TvGraph {
  return {
    nodes,
    edges: links.map(([source, target]) => ({ id: `${source}-${target}`, source, target })),
    dismissed: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    savedViews: [],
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

await test('all canvas layouts move entire groups and keep their original member layout', () => {
  const source = card('source', { kind: 'group', x: 900, y: 420, width: 400, height: 320 });
  const target = card('target', { kind: 'group', x: 60, y: 140, width: 330, height: 325 });
  const members = Array.from({ length: 9 }, (_, index) =>
    card(`shot-${index}`, {
      parentId: source.id,
      x: 20 + (index % 3) * 120,
      y: 20 + Math.floor(index / 3) * 94,
      width: 100,
      height: 80,
    }),
  );
  const result = card('result', { parentId: target.id });
  const input = graph([source, target, ...members, result], [['shot-4', result.id]]);
  for (const mode of tvLayoutModes) {
    const arranged = arrange(input, mode);
    const [first, last] = arranged.nodes;
    assert.deepEqual(first, { ...source, x: first.x, y: first.y });
    assert.deepEqual(last, { ...target, x: last.x, y: last.y });
    arranged.nodes.slice(2).forEach((node, index) => assert.equal(node, input.nodes[index + 2]));
    assert.equal(arranged.edges, input.edges);
    assert.notEqual(arranged, input);
    if (mode === 'vertical') assert.ok(first.y + first.height! < last.y);
    else if (mode !== 'grid') assert.ok(first.x + first.width! < last.x);
  }

  const selected = new Set(input.nodes.map(({ id }) => id));
  const options = { scope: 'selection', rearrangeGroupMembers: true } as const;
  const arranged = arrange(input, 'grid', options, selected);
  arranged.nodes.slice(2).forEach((node, index) => assert.equal(node, input.nodes[index + 2]));
});

await test('explicit group layout is independent of wires that cross the group boundary', () => {
  const frame = card('group', { kind: 'group', width: 540, height: 510 });
  const a = card('a', { parentId: frame.id, x: 36, y: 52 });
  const b = card('b', { parentId: frame.id, x: 62, y: 228 });
  const c = card('c', { parentId: frame.id, x: 235, y: 152 });
  const fixed = card('fixed', { parentId: frame.id, x: 375, y: 38 });
  const outside = card('outside', { x: 850, y: 245 });
  const nodes = [frame, a, b, c, fixed, outside];
  const internal = graph(nodes, [['a', 'b']]);
  const related = graph(nodes, [
    ['a', 'b'],
    ['c', 'outside'],
    ['outside', 'b'],
  ]);
  for (const mode of tvLayoutModes) {
    const options = { rearrangeGroupMembers: true };
    const before = arrange(internal, mode, options);
    const after = arrange(related, mode, options);
    assert.deepEqual(after.nodes.slice(1, 5), before.nodes.slice(1, 5));
    assert.notDeepEqual(after.nodes.slice(1, 5), nodes.slice(1, 5));
  }

  const selected = arrange(related, 'horizontal', { scope: 'selection' }, new Set(['a', 'b']));
  assert.notDeepEqual(selected.nodes[1], a);
  assert.notDeepEqual(selected.nodes[2], b);
  assert.equal(selected.nodes[3], c);
  assert.equal(selected.nodes[4], fixed);
  assert.equal(selected.nodes[5], outside);
  assert.equal(selected.nodes[0].x, frame.x);
  assert.equal(selected.nodes[0].y, frame.y);
});

await test('group members outside an existing frame still have room after whole-canvas layout', () => {
  const frame = card('group', { kind: 'group', width: 160, height: 160 });
  const overflow = card('wide', {
    parentId: frame.id,
    x: -140,
    y: -140,
    width: 400,
    height: 260,
  });
  const outside = card('outside', { x: 235, y: 277 });
  const input = graph([frame, overflow, outside], [[overflow.id, outside.id]]);
  const arranged = arrange(input, 'horizontal');
  const [group, member, target] = arranged.nodes;
  assert.deepEqual(group, { ...frame, x: group.x, y: group.y });
  assert.equal(member, overflow);
  assert.ok(target.x > group.x + overflow.x + overflow.width!);
  assert.equal(centerY(target), group.y + centerY(overflow));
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

await test('alignment uses displayed edges and centers and changes only the chosen axis', () => {
  const a = card('a', { x: 0, y: 30, width: 100, height: 90 });
  const b = card('b', { x: 188, y: 240, width: 200, height: 130 });
  const fixed = card('fixed');
  const input = graph(
    [a, b, fixed],
    [
      ['a', 'b'],
      ['b', 'fixed'],
    ],
  );
  const selected = new Set(['a', 'b']);
  const sizeOf = (node: TvNode) => (node === b ? { width: 200, height: 100 } : cardSize(node));
  const cases = [
    ['left', 'x', [0, 0]],
    ['horizontalCenter', 'x', [144, 94]],
    ['right', 'x', [288, 188]],
    ['top', 'y', [30, 30]],
    ['verticalCenter', 'y', [140, 135]],
    ['bottom', 'y', [250, 240]],
  ] as const;
  for (const [mode, axis, [first, second]] of cases) {
    const result = alignTvGraph(input, selected, mode, sizeOf, geometry.coordinateLimit);
    assert.ok(result);
    assert.deepEqual(result.nodes.slice(0, 2), [
      { ...a, [axis]: first },
      { ...b, [axis]: second },
    ]);
    assert.equal(result.nodes[2], fixed);
    assert.equal(result.edges, input.edges);
  }
  assert.equal(
    alignTvGraph(input, selected, 'horizontalSpacing', sizeOf, geometry.coordinateLimit),
    input,
  );
});

await test('spacing gives mixed-size nodes equal gaps and avoids a new edit when repeated', () => {
  const a = card('a', { x: 0, y: 30, width: 100, height: 90 });
  const b = card('b', { x: 188, y: 240, width: 200, height: 100 });
  const c = card('c', { x: 420, y: 500, width: 170, height: 110 });
  const input = graph([a, b, c]);
  const selected = new Set(['a', 'b', 'c']);
  for (const [mode, axis, middle] of [
    ['horizontalSpacing', 'x', 160],
    ['verticalSpacing', 'y', 260],
  ] as const) {
    const result = alignTvGraph(input, selected, mode, cardSize, geometry.coordinateLimit);
    assert.ok(result);
    assert.equal(result.nodes[0], a);
    assert.deepEqual(result.nodes[1], { ...b, [axis]: middle });
    assert.equal(result.nodes[2], c);
    assert.equal(alignTvGraph(result, selected, mode, cardSize, geometry.coordinateLimit), result);
  }
});

await test('group frames and their members align within their respective coordinate systems', () => {
  const firstGroup = card('firstGroup', { kind: 'group', x: 30, width: 300 });
  const secondGroup = card('secondGroup', { kind: 'group', x: 400, width: 420 });
  const a = card('a', { parentId: firstGroup.id, x: 25 });
  const b = card('b', { parentId: firstGroup.id, x: 120 });
  const c = card('c', { parentId: secondGroup.id });
  const input = graph([firstGroup, secondGroup, a, b, c]);
  const align = (ids: string[], mode: 'left' | 'right') =>
    alignTvGraph(input, new Set(ids), mode, cardSize, geometry.coordinateLimit);

  const groups = align([firstGroup.id, secondGroup.id, a.id], 'right');
  assert.deepEqual(groups?.nodes[0], { ...firstGroup, x: 520 });
  assert.deepEqual(groups?.nodes.slice(1), [secondGroup, a, b, c]);
  const members = align([a.id, b.id], 'left');
  assert.deepEqual(members?.nodes, [firstGroup, secondGroup, a, { ...b, x: 25 }, c]);
  assert.equal(align([a.id, b.id, c.id], 'left'), input);
});

await test('alignment near the coordinate limit preserves a shared edge', () => {
  const limit = geometry.coordinateLimit;
  const a = card('a', { x: limit - 100, width: 1000 });
  const b = card('b', { x: limit - 10, width: 100 });
  const input = graph([a, b]);
  const result = alignTvGraph(input, new Set(['a', 'b']), 'right', cardSize, limit);
  assert.deepEqual(
    result?.nodes.map(({ x }) => x),
    [limit - 900, limit],
  );

  const largeGroups = Array.from({ length: 4 }, (_, index) =>
    card(String(index), { kind: 'group', width: limit }),
  );
  assert.equal(
    alignTvGraph(
      graph(largeGroups),
      new Set(largeGroups.map(({ id }) => id)),
      'horizontalSpacing',
      cardSize,
      limit,
    ),
    undefined,
  );
});
