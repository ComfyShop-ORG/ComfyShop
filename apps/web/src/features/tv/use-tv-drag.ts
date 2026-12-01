import { useLayoutEffect, useMemo } from 'react';
import type { Edge, InternalNode, useStoreApi, XYPosition } from '@xyflow/react';
import type { FlowNode } from './tv-graph';

type CanvasStore = ReturnType<typeof useStoreApi<FlowNode, Edge>>;
type MovingNode = { id: string; position: XYPosition };

function createDrag(store: CanvasStore, onPaint: () => void) {
  const positions = new Map<string, XYPosition>();
  let frame: number | undefined;

  function paint() {
    frame = undefined;
    const { nodeLookup, parentLookup } = store.getState();
    let changed = false;

    function update(node: InternalNode<FlowNode>, absolute: XYPosition, position?: XYPosition) {
      const current = node.internals.positionAbsolute;
      const sameAbsolute = current.x === absolute.x && current.y === absolute.y;
      const sameDrag =
        !position ||
        (node.dragging && node.position.x === position.x && node.position.y === position.y);
      if (sameAbsolute && sameDrag) return;
      const zIndex = position && node.type === 'material' ? 1 : node.zIndex;
      const next = {
        ...node,
        zIndex,
        ...(position && { position, dragging: true }),
        internals: {
          ...node.internals,
          positionAbsolute: sameAbsolute ? current : absolute,
          z: Math.max(node.internals.z, zIndex ?? 0),
          // 受控状态更新需要能覆盖这些临时坐标。
          userNode: position ? { ...node.internals.userNode, position } : node.internals.userNode,
        },
      };
      nodeLookup.set(node.id, next);
      if (node.parentId) parentLookup.get(node.parentId)?.set(node.id, next);
      changed = true;
    }

    for (const [id, position] of positions) {
      const group = nodeLookup.get(id);
      if (group?.type !== 'group') continue;
      update(group, position, position);
      for (const childId of parentLookup.get(id)?.keys() ?? []) {
        if (positions.has(childId)) continue;
        const child = nodeLookup.get(childId);
        if (child)
          update(child, { x: position.x + child.position.x, y: position.y + child.position.y });
      }
    }

    for (const [id, position] of positions) {
      const node = nodeLookup.get(id);
      if (!node || node.type === 'group') continue;
      const parent = node.parentId ? nodeLookup.get(node.parentId) : undefined;
      const origin = parent?.internals.positionAbsolute;
      update(
        node,
        { x: position.x + (origin?.x ?? 0), y: position.y + (origin?.y ?? 0) },
        position,
      );
    }

    if (changed) {
      store.setState({});
      onPaint();
    }
  }

  function schedule() {
    if (positions.size && frame === undefined) frame = requestAnimationFrame(paint);
  }

  function move(nodes: MovingNode[]) {
    const starting = positions.size === 0;
    for (const { id, position } of nodes) positions.set(id, position);
    schedule();
    return starting && positions.size > 0;
  }

  function stop() {
    const moving = positions.size > 0;
    positions.clear();
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    return moving;
  }

  function observe() {
    const unsubscribe = store.subscribe((state, previous) => {
      if (state.nodes !== previous.nodes) schedule();
    });
    return () => {
      unsubscribe();
      stop();
    };
  }

  return { move, stop, observe };
}

export function useTvDrag(store: CanvasStore, onPaint: () => void) {
  const drag = useMemo(() => createDrag(store, onPaint), [store, onPaint]);
  useLayoutEffect(() => drag.observe(), [drag]);
  return drag;
}
