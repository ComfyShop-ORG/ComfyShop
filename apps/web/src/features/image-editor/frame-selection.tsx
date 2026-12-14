import { useRef } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode } from 'react';
import 'konva/lib/shapes/Image.js';
import { Layer, Stage } from 'react-konva/lib/ReactKonvaCore.js';
import { size as tokens } from '@comfyshop/tokens';
import { t } from '../../app/i18n';
import {
  CanvasZoom,
  canvasPoint,
  fitCanvas,
  transformCanvas,
  useCanvasViewport,
} from './canvas-viewport';
import type { CanvasPoint, CanvasView } from './canvas-viewport';
import { FrameHandles, frameHandleAt } from './frame-handles';
import type { FrameHandle } from './frame-handles';
import type { Box, ImageSize } from './image-edits';

/** 编辑统一计算相对于按下位置的位移，缩放时也使用原图像素。 */
export default function FrameSelection({
  scene,
  box,
  shade,
  movable = true,
  onDrag,
  onCancel,
  onPick,
  viewStatus,
  keyStep = 1,
  frameLabel = t('frame.selection'),
}: {
  keyStep?: number;
  frameLabel?: string;
  scene: {
    size: ImageSize;
    paper: Box;
    content: ReactNode;
    overlay?: (view: CanvasView) => ReactNode;
    input?: {
      start: (point: CanvasPoint, target: EventTarget) => boolean;
      move: (point: CanvasPoint, end: boolean) => void;
    };
  };
  box?: Box;
  shade?: boolean;
  movable?: boolean;
  onDrag: (handle: FrameHandle | undefined, delta: CanvasPoint, commit: boolean) => void;
  onCancel: () => void;
  onPick?: (point: CanvasPoint) => boolean;
  viewStatus: ReactNode;
}) {
  const element = useRef<HTMLDivElement>(null);
  const gesture = useRef<{
    id: number;
    start: CanvasPoint;
    handle?: FrameHandle;
    custom?: boolean;
  } | null>(null);
  function cancel() {
    if (gesture.current) {
      gesture.current = null;
      onCancel();
    }
  }
  const viewport = useCanvasViewport(element, cancel);
  const { size } = viewport;
  const imageSize = scene.size;
  const view = transformCanvas(fitCanvas(size, imageSize), viewport.camera);
  const point = (event: PointerEvent<HTMLDivElement>) =>
    canvasPoint(view, viewport.localPoint(event));
  function start(event: PointerEvent<HTMLDivElement>) {
    event.currentTarget.focus({ preventScroll: true });
    if (viewport.start(event) || !event.isPrimary || event.button !== 0 || !view.scale) return;
    const p = point(event);
    if (scene.input?.start(p, event.target)) {
      event.currentTarget.setPointerCapture(event.pointerId);
      gesture.current = { id: event.pointerId, start: p, custom: true };
      return;
    }
    if (!box) return;
    const handle = frameHandleAt(event);
    if (!handle && !movable) return;
    const picked = !handle && onPick?.(p);
    if (
      !handle &&
      !picked &&
      (p.x < box.x || p.x > box.x + box.width || p.y < box.y || p.y > box.y + box.height)
    )
      return;
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { id: event.pointerId, start: p, handle };
  }
  function drag(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const edit = gesture.current;
    if ((commit ? viewport.end(event) : viewport.move(event)) || edit?.id !== event.pointerId)
      return;
    const p = point(event);
    if (commit) gesture.current = null;
    if (edit.custom) scene.input?.move(p, commit);
    else onDrag(edit.handle, { x: p.x - edit.start.x, y: p.y - edit.start.y }, commit);
  }
  function release(event: PointerEvent<HTMLDivElement>) {
    viewport.end(event);
    if (gesture.current?.id === event.pointerId) cancel();
  }
  function nudge(event: KeyboardEvent, handle?: FrameHandle) {
    const keys: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const delta = keys[event.key];
    if (!box || (!handle && !movable) || !delta || gesture.current) return;
    event.preventDefault();
    event.stopPropagation();
    const step = keyStep * (event.shiftKey ? 10 : 1);
    onDrag(handle, { x: delta[0] * step, y: delta[1] * step }, true);
  }
  const compact =
    !!box && Math.min(box.width, box.height) * view.scale < 2 * Number.parseFloat(tokens.touch);
  const screenBox = (rect: Box): CSSProperties => ({
    left: view.x + rect.x * view.scale,
    top: view.y + rect.y * view.scale,
    width: rect.width * view.scale,
    height: rect.height * view.scale,
  });
  const frame = box && screenBox(box);
  return (
    <>
      <div
        className="canvas-editor-viewport"
        tabIndex={0}
        role="group"
        aria-label={t('canvasView.label')}
        ref={element}
        data-panning={viewport.panning}
        {...viewport.keys}
        onKeyDown={(event) => {
          viewport.keys.onKeyDown(event);
          if (event.target === event.currentTarget) nudge(event);
        }}
        onPointerDown={start}
        onPointerMove={(event) => drag(event, false)}
        onPointerUp={(event) => drag(event, true)}
        onPointerCancel={release}
        onLostPointerCapture={release}
      >
        {view.scale > 0 && (
          <>
            <div className="canvas-editor-stage" aria-hidden="true">
              <div className="canvas-transparency" style={screenBox(scene.paper)} />
              <Stage width={size.width} height={size.height}>
                <Layer
                  listening={false}
                  x={view.x}
                  y={view.y}
                  scaleX={view.scale}
                  scaleY={view.scale}
                  clipX={0}
                  clipY={0}
                  clipWidth={imageSize.width}
                  clipHeight={imageSize.height}
                >
                  {scene.content}
                </Layer>
              </Stage>
            </div>
            {box && shade && (
              <div
                className="crop-shade"
                aria-hidden="true"
                style={{
                  left: view.x,
                  top: view.y,
                  width: imageSize.width * view.scale,
                  height: imageSize.height * view.scale,
                }}
              >
                <span style={{ ...frame, left: box.x * view.scale, top: box.y * view.scale }} />
              </div>
            )}
            {box && movable && <div className="image-frame-hit" aria-hidden="true" style={frame} />}
            {box && (
              <div className="image-frame" role="group" aria-label={frameLabel} style={frame}>
                <FrameHandles compact={compact && movable && keyStep === 1} onKeyDown={nudge} />
              </div>
            )}
            {scene.overlay?.(view)}
          </>
        )}
      </div>
      <CanvasZoom view={viewport} status={viewStatus} />
    </>
  );
}
