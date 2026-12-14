import { test, expect, vi } from 'vitest';
import type { CanvasEdit, TvGraph, Tv, TvNode } from '@comfyshop/api-client';
import { canvasSpace, placement } from './space';
import { outputPosition, taskVersion } from './references';
import { makeNode, nodeSize } from '../tv-graph';
import { References, commitEdit, previewEdit, type Product } from './canvas';

const script = { ...makeNode('text', { x: 30, y: 40 }), text: '雨夜' };
const graph: TvGraph = {
  nodes: [script],
  edges: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  dismissed: [],
  savedViews: [],
};
const targets = (['character', 'prop', 'scene'] as const).map((slot) => ({
  source: 1,
  slot,
  index: 1,
}));
const commands = targets.map((goal, i) => ({
  ...goal,
  op: 'add' as const,
  kind: 'text' as const,
  name: goal.slot,
  text: '描述',
  ref: -1 - i,
}));
const create: CanvasEdit = { tool: 'edit_canvas', relation: 'new', commands, expected: targets };
const refs = new References(graph, [script.id]);
const geometry = {
  visibleArea: () => ({ x: 0, y: 0, width: 1150, height: 850 }),
  displayedSize: (n: TvNode) => nodeSize(n),
  measureText: (text: string, width: number) => ({ width, height: 80 + text.length }),
  generated: [],
  canRemove: () => true,
};
const preview = (g: TvGraph, input: CanvasEdit, products: Product[] = [], run = 'one') =>
  previewEdit(g, input, refs, products, run, geometry);

test('按原任务定位展开后的各版成品，未知任务和成品没有版号', () => {
  const data = {
    resultVersions: {
      role: [
        { taskId: 'first', artifactIds: ['a', 'b'] },
        { taskId: 'second', artifactIds: ['c', 'd'] },
      ],
      member: [{ taskId: 'second', artifactIds: ['d'] }],
    },
  };
  expect(taskVersion(data, 'role', 'second')).toBe(2);
  expect(taskVersion(data, 'role', 'unknown')).toBeUndefined();
  expect(outputPosition(data, 'role', 'd')).toEqual({ version: 2, output: 2 });
  expect(outputPosition(data, 'member', 'd')).toEqual({ version: 1, output: undefined });
  expect(outputPosition(data, 'role', 'unknown')).toEqual({});
});

test('同类成果按来源、类型与序号核对，续做只补缺项，变体不会在本轮重复写入', () => {
  const a = preview(graph, { ...create, commands: commands.slice(0, 1) });
  expect(a.missing).toHaveLength(2);
  const b = preview(a.graph, { ...create, relation: 'resume' }, a.products, 'two');
  expect(b.missing).toEqual([]);
  expect(b.graph.nodes).toHaveLength(4);
  expect(b.graph.edges.map((e) => [e.source, e.target])).toEqual(
    b.products.map((p) => [script.id, p.id]),
  );
  expect(b.graph.nodes[1].id).toBe(a.graph.nodes[1].id);
  const repeated = preview(
    b.graph,
    { ...create, commands: commands.map((c) => ({ ...c, text: '改写！' })) },
    b.products,
    'three',
  );
  expect(repeated.graph.nodes).toHaveLength(7);
  expect(repeated.graph.nodes.slice(-3).map((n) => n.text)).toEqual(Array(3).fill('改写！'));
  expect(preview(repeated.graph, create, repeated.products, 'three').graph).toBe(repeated.graph);
  expect(
    preview(b.graph, { ...create, commands: commands.slice(0, 1) }, b.products, 'new').missing,
  ).toHaveLength(2);
  const variant: CanvasEdit = { ...create, relation: 'variant' };
  const v = preview(b.graph, variant, b.products, 'four');
  expect(v.graph.nodes).toHaveLength(7);
  expect(preview(v.graph, variant, v.products, 'four').graph).toBe(v.graph);
  const lost = { ...b.graph, edges: b.graph.edges.slice(1) };
  const repair = preview(lost, { ...create, relation: 'resume' }, b.products);
  expect(repair.effects.map((e) => e.op)).toEqual(['connect']);
  expect(graph.nodes).toEqual([script]);
});

test('批内依赖或选中对象失效时原图保持不变', () => {
  for (const extra of [
    { op: 'connect' as const, source: -99, target: 1 },
    { op: 'move' as const, ref: 404, x: 0, y: 1 },
    { op: 'connect' as const, source: 1, target: 1 },
    commands[0],
  ])
    expect(() => preview(graph, { ...create, commands: [...commands, extra] })).toThrow();
  expect(graph.nodes).toHaveLength(1);
  const state = preview(graph, create);
  const selection = state.graph.nodes.slice(1, 3).map((n) => n.id);
  const map = new References(state.graph, selection);
  const group: CanvasEdit = {
    ...create,
    expected: [],
    commands: [{ op: 'group', targets: 'selection', name: '选中项' }],
  };
  const reversed = { ...state.graph, nodes: state.graph.nodes.toReversed() };
  const result = previewEdit(reversed, group, map, state.products, 'test', geometry);
  expect(result.effects[0].objects.map((n) => n.id)).toEqual(selection);
  expect(
    new Set(
      result.graph.nodes.filter((n) => n.parentId === result.effects[0].group).map((n) => n.id),
    ),
  ).toEqual(new Set(selection));
  expect(result.graph.edges).toBe(state.graph.edges);
  expect(() => previewEdit(graph, group, map, [], 'test', geometry)).toThrow('missing_node');
});

test('授权前、停止后、目标变更和只读时不落笔，服务端结果不符不能签发成功回执', async () => {
  let actual = graph;
  const editor = {
    ...geometry,
    graph,
    data: { id: 'test', assets: {}, tasks: {}, outputs: {}, resultVersions: {}, workflows: {} },
    editable: true,
    changeGraph: vi.fn((change: (g: TvGraph) => TvGraph) => {
      actual = change(actual);
    }),
    flush: vi.fn(() => Promise.resolve({ graph: actual } as Tv)),
  };
  const proposal = preview(graph, create);
  const controller = new AbortController();
  const batch = Symbol();
  const commit = (yes: boolean) =>
    commitEdit(
      () => editor,
      graph,
      proposal,
      batch,
      controller.signal,
      () => Promise.resolve(yes),
    );
  await expect(commit(false)).rejects.toThrow('cancelled');
  editor.editable = false;
  await expect(commit(true)).rejects.toThrow('read_only');
  expect(editor.changeGraph).not.toHaveBeenCalled();
  editor.editable = true;
  actual = { ...graph, nodes: [{ ...script, text: '手工改动' }] };
  await expect(commit(true)).rejects.toThrow('canvas_changed');
  expect(actual.nodes[0].text).toBe('手工改动');
  actual = graph;
  await expect(commit(true)).resolves.toBe(true);
  expect(editor.changeGraph.mock.calls.at(-1)).toEqual([expect.any(Function), batch]);
  actual = graph;
  editor.flush.mockResolvedValueOnce({ graph } as Tv);
  await expect(commit(true)).rejects.toThrow('save_mismatch');
  controller.abort();
  await expect(commit(true)).rejects.toThrow();
  expect(editor.flush).toHaveBeenCalledTimes(2);
});

test('误组纠正仅解开本会话已核实的组，保留后来修改，成员变化后拒绝修复', () => {
  const created = preview(graph, create);
  const items = created.graph.nodes.slice(1);
  const input: CanvasEdit = {
    ...create,
    expected: [],
    commands: [{ op: 'group', targets: 'selection', name: '场记' }],
  };
  const wrong = previewEdit(
    created.graph,
    input,
    new References(
      created.graph,
      items.map((n) => n.id),
    ),
    created.products,
    'two',
    geometry,
  );
  const edited = {
    ...wrong.graph,
    nodes: wrong.graph.nodes.map((n) =>
      n.id === items[2].id ? { ...n, text: '手动修订', x: n.x + 44 } : n,
    ),
  };
  const correct = (state: TvGraph, history = wrong.effects) =>
    previewEdit(
      state,
      { ...input, relation: 'correct' },
      new References(
        state,
        items.slice(0, 2).map((n) => n.id),
      ),
      created.products,
      'three',
      geometry,
      history,
    );
  const result = correct(edited, [...wrong.effects, { op: 'group', objects: [], group: 'other' }]);
  expect(result.effects.map((e) => e.op)).toEqual(['ungroup', 'group']);
  expect(result.graph.nodes.filter((n) => n.parentId).map((n) => n.id)).toEqual(
    items.slice(0, 2).map((n) => n.id),
  );
  expect(result.graph.nodes.find((n) => n.id === items[2].id)).toMatchObject({
    text: '手动修订',
    x: items[2].x + 44,
    parentId: null,
  });
  expect(result.graph.edges).toEqual(created.graph.edges);
  expect(() => correct(edited, [])).toThrow('already_grouped');
  expect(() =>
    correct({ ...edited, nodes: edited.nodes.filter((n) => n.id !== items[2].id) }),
  ).toThrow('group_changed');
});

test('短文、超长正文和空白文本节点等大，落图和扩写不按全文改尺寸', () => {
  const measureText = vi.fn(geometry.measureText);
  const long = '霜落在檐角。\n'.repeat(1600);
  const createTwo = commands.slice(0, 2).map((cmd, i) => ({ ...cmd, text: i ? long : '灯' }));
  const added = previewEdit(
    graph,
    { ...create, expected: [], commands: createTwo },
    refs,
    [],
    'fixed',
    { ...geometry, measureText },
  );
  const changed = previewEdit(
    added.graph,
    {
      ...create,
      expected: [],
      commands: [{ op: 'change', ref: 2, text: long, name: null, oldText: null }],
    },
    new References(added.graph, []),
    added.products,
    'revise',
    { ...geometry, measureText },
  );
  const size = nodeSize(makeNode('text', { x: 0, y: 0 }));
  for (const card of [...added.graph.nodes, ...changed.graph.nodes])
    expect(card).toMatchObject(size);
  expect(changed.graph.nodes.slice(1).map((n) => n.text)).toEqual([long, long]);
  expect(measureText).not.toHaveBeenCalled();
});

test('平移后避开原卡，独立长文优先并排，新分支仍在各自来源右方', () => {
  const view = { x: 900, y: 520, width: 1120, height: 780 };
  const fixed = { ...script, x: 920, y: 540, width: 280, height: 140 };
  const before = { ...graph, nodes: [fixed] };
  const cards = commands.slice(0, 2).map((c) => ({ ...c, source: null, text: '文字'.repeat(330) }));
  const port = { ...geometry, visibleArea: () => view };
  const preview = (batch: CanvasEdit['commands']) =>
    previewEdit(before, { ...create, expected: [], commands: batch }, refs, [], 'cards', port)
      .graph;
  const [kept, a, b] = preview(cards).nodes;
  expect(kept).toBe(fixed);
  expect(a.x).toBeGreaterThan(fixed.x + fixed.width);
  expect(a.y).toBeGreaterThan(view.y);
  expect(b.y).toBe(a.y);
  expect(b.x).toBeGreaterThan(a.x + a.width!);
  expect(b.x + b.width!).toBeLessThan(view.x + view.width);

  const links = cards.map((card, i) => ({
    ...card,
    ref: -i - 3,
    source: card.ref,
    slot: '服装方案',
    kind: 'image' as const,
    text: null,
  }));
  const { nodes, edges } = preview([...cards, ...links]);
  expect(nodes[0]).toBe(fixed);
  for (const i of [1, 2]) {
    const from = nodes[i],
      to = nodes[i + 2];
    expect(to.y).toBe(from.y);
    expect(to.x).toBeGreaterThan(from.x + from.width!);
    expect(edges[i - 1]).toMatchObject({ source: from.id, target: to.id });
  }
});

test('局部修改只替换唯一原文，普通修改不会把成品版号记成待新增节点', () => {
  const node = { ...script, text: '深色木窗，视线偏右，柔光，木窗映出树影。' };
  const apply = (oldText: string) =>
    preview(
      { ...graph, nodes: [node] },
      {
        ...create,
        relation: 'correct',
        expected: [{ source: 1, slot: 'image', index: 6 }],
        commands: [{ op: 'change', ref: 1, name: null, oldText, text: '视线下移 $&' }],
      },
    );
  for (const fragment of ['木窗', '正文已改'])
    expect(() => apply(fragment)).toThrow('use_unique_original_text');
  const result = apply('视线偏右');
  expect(result.graph.nodes[0].text).toBe('深色木窗，视线下移 $&，柔光，木窗映出树影。');
  expect(result.expected).toEqual([]);
  expect(result.missing).toEqual([]);
});

test('组内节点按绝对位置检查，移动父组后不再自动调整成员，局部查询仍比较外部连线', () => {
  const parent = { ...makeNode('group', { x: 500, y: 100 }), width: 850, height: 700 };
  const cards = [
    [30, 30],
    [30, 350],
    [450, 30],
    [450, 350],
  ].map(([x, y]) => ({
    ...makeNode('text', { x, y }),
    width: 200,
    height: 90,
    parentId: parent.id,
  }));
  const doc = {
    ...graph,
    nodes: [parent, ...cards],
    edges: [
      { id: 'a', source: cards[0].id, target: cards[3].id },
      { id: 'b', source: cards[1].id, target: cards[2].id },
    ],
  };
  const item = {
    id: cards[0].id,
    source: null,
    slot: 'note',
    run: 'one',
    index: 1,
    placement: placement(cards[0], doc),
  };
  const refs = new References(doc, []);
  const assess = (g: TvGraph) =>
    canvasSpace(g, geometry).inspect([item], (id) => refs.ref(id), new Set([cards[0].id]));
  const state = assess(doc);
  expect(canvasSpace(doc, geometry).byId.get(item.id)).toMatchObject({ x: 530, y: 130 });
  expect(state.movable.has(item.id)).toBe(true);
  expect(state.assessment.conflicts).toEqual([]);
  expect(state.assessment.crossings).toEqual([[2, 5, 3, 4]]);
  expect(assess({ ...doc, nodes: [{ ...parent, x: 123 }, ...cards] }).movable.size).toBe(0);
});

test('成品回填以实际宽高检查。局部整理为下游留空，保留障碍物和无关节点', () => {
  const media = { ...makeNode('image', { x: 200, y: 20 }), width: 220, height: 80 };
  const obstacle = { ...script, x: 200, y: 220, width: 200, height: 80 };
  const distant = { ...makeNode('text', { x: 800, y: 900 }), text: '不动' };
  const doc = { ...graph, nodes: [media, obstacle, distant] };
  const result = {
    id: 'v1',
    taskId: 't',
    media: { kind: 'image', width: 720, height: 1280 },
  } as Tv['outputs'][string][number];
  const editor = {
    ...geometry,
    data: {
      id: 'doc',
      assets: {},
      tasks: {},
      outputs: { [media.id]: [result] },
      resultVersions: { [media.id]: [{ taskId: 't', artifactIds: ['v1'] }] },
      workflows: {},
    },
  };
  const map = new References(doc, []);
  const owned = [
    {
      id: media.id,
      source: null,
      slot: 'photo',
      run: 'edit',
      index: 1,
      placement: placement(media, doc),
    },
  ];
  const inspect = (g: TvGraph) =>
    canvasSpace(g, editor).inspect(owned, (id) => map.ref(id)).assessment;
  expect(inspect(doc).conflicts[0].gap).toBeLessThan(0);
  const { graph: next, effects } = previewEdit(
    doc,
    {
      ...create,
      expected: [],
      commands: [
        { op: 'tidy', targets: [1, 2, 3], fitText: true, reserveRight: 0, reserveBelow: 120 },
      ],
    },
    map,
    owned,
    'fix',
    editor,
  );
  expect(inspect(next).conflicts).toEqual([]);
  expect(next.nodes.slice(1)).toEqual([obstacle, distant]);
  expect(effects[0].objects.map((n) => n.id)).toEqual([media.id]);
  const box = canvasSpace(next, editor).byId.get(media.id)!;
  expect(box.height).toBe(391);
  expect(
    box.y + box.height + 120 <= obstacle.y ||
      box.x + box.width <= obstacle.x ||
      box.x >= obstacle.x + obstacle.width ||
      box.y >= obstacle.y + obstacle.height,
  ).toBe(true);
});

test('端口直线相交时核对实际曲线，试排可比较连线总长', () => {
  const nodes = [
    [0, 0],
    [360, 580],
    [240, 500],
    [1040, 610],
  ].map(([x, y]) => ({
    ...makeNode('text', { x, y }),
    width: 80,
    height: 80,
  }));
  const g = {
    ...graph,
    nodes,
    edges: [
      { id: 'a', source: nodes[0].id, target: nodes[1].id },
      { id: 'b', source: nodes[2].id, target: nodes[3].id },
    ],
  };
  const ids = new References(g, []);
  const assess = () => canvasSpace(g, geometry).inspect([], (id) => ids.ref(id)).assessment;
  expect(assess()).toMatchObject({ crossings: [], wireLength: 1407 });
  nodes[2].x = 160;
  expect(assess().crossings).toEqual([[1, 2, 3, 4]]);
  g.edges[1].source = nodes[0].id;
  expect(assess().crossings).toEqual([]);
});
