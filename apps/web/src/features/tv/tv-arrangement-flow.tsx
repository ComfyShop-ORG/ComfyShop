import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { ReactFlow } from '@xyflow/react';
import type { Edge, ReactFlowProps } from '@xyflow/react';
import type { TvGraph } from '@comfyshop/api-client';
import { animate, layoutTransition } from '../../motion';
import type { FlowNode } from './tv-graph';

type Layout = TvGraph['nodes'];
type Shape = Pick<FlowNode, 'position' | 'width' | 'height'>;

function between(start: number, end: number, progress: number) {
  return start + (end - start) * progress;
}

/** 选区试排时把中间坐标交给 React Flow，同一帧的节点和连线使用同一组端点。 */
export function TvArrangementFlow({
  nodes,
  previewLayout,
  ...props
}: ReactFlowProps<FlowNode, Edge> & { nodes: FlowNode[]; previewLayout?: Layout }) {
  const [frame, setFrame] = useState<{ layout: Layout; shapes: Map<string, Shape> }>();
  const rendered =
    frame && frame.layout === previewLayout
      ? nodes.map((node) => {
          const shape = frame.shapes.get(node.id);
          return shape ? { ...node, ...shape } : node;
        })
      : nodes;
  const painted = useRef(nodes);
  const readTarget = useEffectEvent(() => nodes);
  useLayoutEffect(() => {
    if (!previewLayout) return;
    const previous = new Map(painted.current.map((node) => [node.id, node]));
    const moving = readTarget().flatMap((to) => {
      const from = previous.get(to.id);
      if (
        !from ||
        from.parentId !== to.parentId ||
        (from.position.x === to.position.x &&
          from.position.y === to.position.y &&
          from.width === to.width &&
          from.height === to.height)
      )
        return [];
      return [{ from, to }];
    });
    if (!moving.length) return;
    const paint = (progress: number) => {
      const shapes = new Map<string, Shape>();
      for (const { from, to } of moving) {
        shapes.set(to.id, {
          position: {
            x: between(from.position.x, to.position.x, progress),
            y: between(from.position.y, to.position.y, progress),
          },
          width:
            from.width != null && to.width != null
              ? between(from.width, to.width, progress)
              : to.width,
          height:
            from.height != null && to.height != null
              ? between(from.height, to.height, progress)
              : to.height,
        });
      }
      setFrame({ layout: previewLayout, shapes });
    };
    paint(0);
    const playback = animate(0, 1, {
      ...layoutTransition,
      onUpdate: paint,
      onComplete: () => setFrame(undefined),
    });
    return () => {
      playback.stop();
      setFrame(undefined);
    };
  }, [previewLayout]);
  useLayoutEffect(() => {
    painted.current = rendered;
  }, [rendered]);
  return <ReactFlow {...props} nodes={rendered} />;
}
