import { expect, test } from 'vitest';
import { makeNode, swapBinding } from './tv-graph';
import type { FieldLink } from './tv-graph';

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
