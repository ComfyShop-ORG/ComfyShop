import { expect, test } from 'vitest';
import type { TvGraph } from '@comfyshop/api-client';
import {
  insertTvNodes,
  makeNode,
  materialFor,
  moveReferenceBinding,
  swapBinding,
} from './tv-graph';
import type { FieldLink } from './tv-graph';

test('a tool connects each new result directly to its source across material types', () => {
  const origin = { x: 0, y: 0 };
  const data = { assets: {}, outputs: {} };
  const script = makeNode('text', origin);
  const audio = makeNode('audio', { x: 400, y: 0 });
  const video = makeNode('video', { x: 400, y: 320 });
  const graph: TvGraph = {
    nodes: [script],
    edges: [],
    dismissed: [],
    savedViews: [],
    viewport: { ...origin, zoom: 1 },
  };
  const results = insertTvNodes(graph, [audio, video], data, origin, script.id);
  expect(results.nodes.map((n) => n.id)).toEqual([script.id, audio.id, video.id]);
  expect(results.edges).toMatchObject(
    [audio, video].map((node) => ({
      source: script.id,
      target: node.id,
    })),
  );
  expect(new Set(results.edges.map((edge) => edge.id)).size).toBe(2);
  expect(graph.nodes).toEqual([script]);
  expect(graph.edges).toEqual([]);

  const sequence = makeNode('sequence', { x: 800, y: 320 });
  const poster = makeNode('image', { x: 800, y: 0 });
  const withPoster = insertTvNodes(results, [poster], data, origin, audio.id);
  expect(withPoster.edges.at(-1)).toMatchObject({ source: audio.id, target: poster.id });
  const withSequence = insertTvNodes(withPoster, [sequence], data, origin, video.id);
  expect(withSequence.edges.slice(0, -1)).toEqual(withPoster.edges);
  expect(withSequence.edges.at(-1)).toMatchObject({ source: video.id, target: sequence.id });

  // 一批结果中即使只有一个端口不兼容，也不留下孤立节点或部分连线。
  expect(insertTvNodes(results, [poster, sequence], data, origin, audio.id)).toBe(results);
  expect(insertTvNodes(results, [poster], data, origin, 'removed')).toBe(results);
  expect(insertTvNodes(results, [poster, poster], data, origin, audio.id)).toBe(results);
  expect(insertTvNodes(results, [audio], data, origin, script.id)).toBe(results);
});

test('an unavailable expanded result uses source content only after the user selects it', () => {
  const node = {
    ...makeNode('text', { x: 0, y: 0 }),
    text: '原文',
    resultArtifactId: 'expanded-artifact',
  };
  const data = { assets: {}, outputs: {} };
  expect(materialFor(node, data)).toBeUndefined();
  expect(materialFor({ ...node, activeOutput: 'input' }, data)).toEqual({ text: '原文' });
});

test('removing a reference cannot automatically move it to another group of the same kind', () => {
  const first = { id: 'first', source: makeNode('image', { x: 0, y: 0 }) };
  const removed = { id: 'removed', source: makeNode('image', { x: 0, y: 0 }) };
  const last = { id: 'last', source: makeNode('image', { x: 0, y: 0 }) };
  const options = [first, removed, last];
  const links = new Map<string, FieldLink>([
    ['reference_1', { options, selected: first }],
    ['reference_2', { options, selected: removed }],
    ['reference_3', { options, selected: last }],
    ['middle_frame_1', { options }],
  ]);

  expect(
    swapBinding(links, {}, 'reference_2', null, ['reference_1', 'reference_2', 'reference_3']),
  ).toEqual({
    reference_1: first.id,
    reference_2: last.id,
    reference_3: null,
    middle_frame_1: null,
  });
});

test('moving a reference requires every displaced edge to fit its new field', () => {
  const makeEdge = (id: string) => ({ id, source: makeNode('image', { x: 0, y: 0 }) });
  const [portrait, car, scene] = ['portrait', 'car', 'scene'].map(makeEdge);
  const group = ['first', 'second', 'third'];
  const slots = group.map((id) => ({
    field: { id, kind: 'image' as const, acceptedContentTypes: ['image/png'] },
    group,
  }));
  const options = [portrait, car, scene];
  const links = new Map<string, FieldLink>([
    ['first', { options: [portrait], selected: portrait }],
    ['second', { options, selected: car }],
    ['third', { options, selected: scene }],
  ]);
  const data = { assets: {}, outputs: {} };
  expect(moveReferenceBinding(slots, links, {}, data, 'first', 'third')).toBeUndefined();
  links.set('first', { options, selected: portrait });
  const move = moveReferenceBinding(slots, links, {}, data, 'first', 'third');
  expect(move).toEqual({
    first: 'car',
    second: 'scene',
    third: 'portrait',
  });
  expect(links.get('first')?.selected).toBe(portrait);
});
