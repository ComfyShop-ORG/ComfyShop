import { useState } from 'react';
import { LinkBreak2Icon } from '@radix-ui/react-icons';
import { BaseEdge, EdgeToolbar, getBezierPath } from '@xyflow/react';
import type { EdgeProps, XYPosition } from '@xyflow/react';
import { IconButton } from '@comfyshop/ui';
import { t } from '../../app/i18n';
import { useTvEditor } from './tv-context';

function WireDelete({ id, point }: { id: string; point: XYPosition }) {
  const { deleteEdge } = useTvEditor();
  return (
    <EdgeToolbar
      edgeId={id}
      x={point.x}
      y={point.y}
      alignY="bottom"
      isVisible
      className="tv-wire-actions nodrag nopan"
    >
      <IconButton
        label={t('tv.deleteEdge')}
        onClick={(event) => {
          event.stopPropagation();
          deleteEdge(id);
        }}
      >
        <LinkBreak2Icon className="tv-wire-delete-icon" aria-hidden="true" />
      </IconButton>
    </EdgeToolbar>
  );
}

export function TvWire(props: EdgeProps) {
  const { id, selected, deletable, style, interactionWidth, markerStart, markerEnd } = props;
  const [path, centerX, centerY] = getBezierPath(props);
  const [hovered, setHovered] = useState(false);

  return (
    <g
      className="tv-wire"
      data-hovered={hovered}
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch' && !event.buttons) setHovered(true);
      }}
      onPointerLeave={() => setHovered(false)}
    >
      <BaseEdge
        id={id}
        path={path}
        style={style}
        interactionWidth={interactionWidth}
        markerStart={markerStart}
        markerEnd={markerEnd}
      />
      {deletable && (selected || hovered) && (
        <WireDelete id={id} point={{ x: centerX, y: centerY }} />
      )}
    </g>
  );
}
