import { useLayoutEffect, useMemo } from 'react';
import type { Edge, InternalNode, useStoreApi, XYPosition } from '@xyflow/react';
import type { FlowNode } from './tv-graph';
import { gridOffset } from './tv-grid';

type CanvasStore = ReturnType<typeof useStoreApi<FlowNode, Edge>>;
type MovingNode = { id: string; position: XYPosition };

function createDrag(store: CanvasStore, onPaint: () => void) {
  const rawPositions = new Map<string, XYPosition>();
  let frame: number | undefined;
  let snapping = false;

  function snapPositions(positions: Map<string, XYPosition>) {
    const { nodeLookup } = store.getState();
    // 拖着组移动时，成员随组平移，成员的局部坐标无需再偏移。
    const roots = [...positions].filter(
      ([id]) => !positions.has(nodeLookup.get(id)?.parentId ?? ''),
    );
    const local = roots.map(([, point]) => point);
    const world = roots.map(([id, point]) => {
      const parent = nodeLookup.get(nodeLookup.get(id)?.parentId ?? '');
      const origin = parent?.internals.positionAbsolute;
      return { x: point.x + (origin?.x ?? 0), y: point.y + (origin?.y ?? 0) };
    });
    const delta = gridOffset(local, world);
    const result = new Map(positions);
    for (const [id, point] of roots) result.set(id, { x: point.x + delta.x, y: point.y + delta.y });
    return result;
  }

  function paint() {
    frame = undefined;
    const positions = snapping ? snapPositions(rawPositions) : rawPositions;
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
    if (rawPositions.size && frame === undefined) frame = requestAnimationFrame(paint);
  }

  function move(nodes: MovingNode[], snap: boolean) {
    const starting = rawPositions.size === 0;
    snapping = snap;
    for (const { id, position } of nodes) rawPositions.set(id, position);
    schedule();
    return starting && rawPositions.size > 0;
  }

  function setSnapping(snap: boolean) {
    if (snapping === snap) return;
    snapping = snap;
    schedule();
  }

  function stop() {
    const moving = rawPositions.size > 0;
    rawPositions.clear();
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    return moving;
  }

  function finish<T extends MovingNode>(nodes: T[], snap: boolean) {
    const moving = stop();
    if (!moving || !snap) return { nodes, moving };
    const positions = snapPositions(new Map(nodes.map(({ id, position }) => [id, position])));
    return {
      nodes: nodes.map((node) => ({ ...node, position: positions.get(node.id) ?? node.position })),
      moving,
    };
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

  return { move, setSnapping, finish, observe };
}

export function useTvDrag(store: CanvasStore, onPaint: () => void) {
  const drag = useMemo(() => createDrag(store, onPaint), [store, onPaint]);
  useLayoutEffect(() => drag.observe(), [drag]);
  return drag;
}
