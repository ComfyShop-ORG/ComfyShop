import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { ReloadIcon } from '@radix-ui/react-icons';
import { Button, Collapsible, Popover } from '@comfyshop/ui';
import {
  Background,
  BackgroundVariant,
  ConnectionLineType,
  getBezierPath,
  getNodesBounds,
  getViewportForBounds,
  NodeToolbar,
  Position,
  ReactFlow,
  SelectionMode,
  ViewportPortal,
  useInternalNode,
  useReactFlow,
  useStore,
  useStoreApi,
  useViewport,
} from '@xyflow/react';
import type {
  Connection,
  Edge,
  EdgeChange,
  NodeChange,
  NodePositionChange,
  OnConnectEnd,
  Viewport,
  XYPosition,
} from '@xyflow/react';
import type { Asset, Tv, TvGraph, TvNode, Workflow } from '@comfyshop/api-client';
import { size } from '@comfyshop/tokens';
import { t } from '../../app/i18n';
import { useMediaQuery } from '../../app/use-media-query';
import { useWorkspace } from '../../app/use-workspace';
import { createRequestId } from '../../data/request-id';
import { isTaskActive } from '../../domain/types';
import { TvEditorContext, TvMaterialContext } from './tv-context';
import type { NodePreview } from './tv-context';
import { TvArrangePanel } from './tv-arrange-panel';
import type { TvArrangeView } from './tv-arrange-panel';
import { maxTvZoom, minTvZoom, TvCanvasNavigation } from './tv-canvas-navigation';
import { GroupNode, MaterialNode, NodeActions } from './tv-node';
import { TvNodeLocator } from './tv-node-locator';
import { TvPreviewDialog } from './tv-preview-dialog';
import { NodeGenerationPanel } from './tv-run';
import { TvEditorToolbar, TvSelectionActions } from './tv-editor-toolbar';
import {
  absolutePosition,
  fileKind,
  kindIcons,
  kindLabel,
  kinds,
  makeNode,
  materialFor,
  materialLabel,
  materialNodeSize,
  nodeSize,
  readTextMaterial,
  removeElements,
  tvCoordinateLimit,
} from './tv-graph';
import type { FlowNode, NodeKind, NodeMaterial } from './tv-graph';
import { arrangeTvGraph } from './tv-layout';
import type { TvArrangeOptions } from './tv-layout';
import { TvWire } from './tv-wire';
import type { useTvDocument } from './use-tv-document';
import { useTvDrag } from './use-tv-drag';
import { useTvMediaLoader } from './use-tv-media-loader';

const nodeTypes = { material: MaterialNode, group: GroupNode };
const edgeTypes = { wire: TvWire };
const edgeOptions = { type: 'wire', reconnectable: false };
const moveKeys = ['Shift', 'Meta'];
const nodeGap = 24;
const arrangeGeometry = { standardGap: nodeGap, coordinateLimit: tvCoordinateLimit };
const gridSpacing = 48;
const toolbarGap = 10;
const captionHeight = 34;
const groupTitleHeight = Number.parseFloat(size.touch);
const nodeCreationDragDistance = 12;
const nodeClipboardType = 'application/x-comfyshop-tv-nodes';
const clampPoint = ({ x, y }: XYPosition) => ({
  x: Math.max(-tvCoordinateLimit, Math.min(tvCoordinateLimit, x)),
  y: Math.max(-tvCoordinateLimit, Math.min(tvCoordinateLimit, y)),
});

type EditorDocument = ReturnType<typeof useTvDocument>;
type OverlayInsets = {
  top: number;
  bottom: number;
  topPanels: { left: number; right: number; bottom: number }[];
};
type ArrangeFrame = typeof materialNodeSize & { top: number; bottom: number };
type ArrangeSnapshot = {
  graph: TvGraph;
  viewport: Viewport;
  frame: ArrangeFrame;
  sizes: Map<string, typeof materialNodeSize>;
  selected: ReadonlySet<string>;
};
type Arrangement = {
  snapshot: ArrangeSnapshot;
  options: TvArrangeOptions;
  view: TvArrangeView;
};
type ResizeShape = Partial<Pick<FlowNode, 'position' | 'width' | 'height'>>;
type ResizeGesture = { id: string; shapes: Record<string, ResizeShape> };
type Insertion = {
  position: XYPosition;
  anchor: XYPosition;
  centerNode: boolean;
  sourceId?: string;
  workflow?: Workflow;
};
type FileMaterial = Partial<Pick<TvNode, 'assetId' | 'text'>>;
type NodeClipboard = {
  marker: string;
  nodes: {
    node: TvNode;
    origin: XYPosition;
    size: typeof materialNodeSize;
    material?: NodeMaterial;
  }[];
  edges: TvGraph['edges'];
};

function updateSelection(
  selected: ReadonlySet<string>,
  changes: (NodeChange<FlowNode> | EdgeChange)[],
) {
  if (!changes.some((change) => change.type === 'select')) return selected;
  const next = new Set(selected);
  for (const change of changes) {
    if (change.type !== 'select') continue;
    if (change.selected) next.add(change.id);
    else next.delete(change.id);
  }
  return next;
}

function isMoving(
  change: NodeChange<FlowNode>,
): change is NodePositionChange & { position: XYPosition } {
  return change.type === 'position' && change.dragging === true && !!change.position;
}

function arrangeableSelection(nodes: TvNode[]) {
  const groups = new Map<string | null, number>();
  for (const { parentId } of nodes) groups.set(parentId, (groups.get(parentId) ?? 0) + 1);
  return new Set(nodes.filter(({ parentId }) => groups.get(parentId)! > 1).map(({ id }) => id));
}

function sameViewport(left: Viewport, right: Viewport) {
  return left.x === right.x && left.y === right.y && left.zoom === right.zoom;
}

function fitPadding(insets: { top: number; bottom: number }, nodes: TvNode[]) {
  const titleSpace = nodes.some(({ kind }) => kind === 'group') ? groupTitleHeight : 0;
  return {
    x: 0.22,
    top: `${insets.top + toolbarGap + titleSpace}px`,
    bottom: `${insets.bottom + toolbarGap}px`,
  } as const;
}

function fitArrangement(
  graph: TvGraph,
  frame: ArrangeFrame,
  sizeOf: (node: TvNode) => typeof materialNodeSize,
  selected?: ReadonlySet<string>,
) {
  const nodes = graph.nodes.filter(({ id }) => !selected || selected.has(id));
  if (!nodes.length || !frame.width || !frame.height) return;
  const bounds = getNodesBounds(
    nodes.map((node) => ({
      id: node.id,
      position: absolutePosition(node, graph.nodes),
      ...sizeOf(node),
      data: {},
    })),
  );
  const viewport = getViewportForBounds(
    bounds,
    frame.width,
    frame.height,
    minTvZoom,
    maxTvZoom,
    fitPadding(frame, nodes),
  );
  return { ...clampPoint(viewport), zoom: viewport.zoom };
}

function placeNode(
  node: TvNode,
  pos: XYPosition,
  graph: TvGraph,
  size: { width?: number; height?: number } = {},
): TvNode {
  if (node.kind === 'group') return { ...node, ...clampPoint(pos) };
  const x = pos.x + (size.width ?? 0) / 2;
  const y = pos.y + (size.height ?? 0) / 2;
  const parent = graph.nodes.findLast(
    (group) =>
      group.kind === 'group' &&
      x >= group.x &&
      x <= group.x + (group.width ?? 0) &&
      y >= group.y &&
      y <= group.y + (group.height ?? 0),
  );
  return {
    ...node,
    ...clampPoint({ x: pos.x - (parent?.x ?? 0), y: pos.y - (parent?.y ?? 0) }),
    parentId: parent?.id ?? null,
  };
}

function hasDialog() {
  return !!window.document.querySelector(
    '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
  );
}

function acceptsTyping(event: Event) {
  return (
    event.target instanceof Element &&
    !!event.target.closest('input,textarea,select,[contenteditable="true"]')
  );
}

function blankCanvas(target: EventTarget | null) {
  return (
    target instanceof Element &&
    !!target.closest('.react-flow__pane') &&
    !target.closest(
      '.react-flow__node, .react-flow__edge, .react-flow__panel, .react-flow__nodesselection-rect, .tv-floating-node-panel, .tv-wire-actions',
    )
  );
}

function eventPoint(event: MouseEvent | TouchEvent) {
  const pointer = 'changedTouches' in event ? event.changedTouches[0] : event;
  return pointer && { x: pointer.clientX, y: pointer.clientY };
}

function PendingConnection({ sourceId, position }: { sourceId: string; position: XYPosition }) {
  const source = useInternalNode<FlowNode>(sourceId);
  const handle = source?.internals.handleBounds?.source?.[0];
  if (!source || !handle) return null;
  const { x, y } = source.internals.positionAbsolute;
  const [path] = getBezierPath({
    sourceX: x + handle.x + handle.width,
    sourceY: y + handle.y + handle.height / 2,
    sourcePosition: Position.Right,
    targetX: position.x,
    targetY: position.y,
    targetPosition: Position.Left,
  });
  return (
    <ViewportPortal>
      <svg className="tv-pending-connection" aria-hidden="true">
        <path d={path} />
      </svg>
    </ViewportPortal>
  );
}

function DesktopNodePanels({
  nodeIds,
  hasCaption,
  isMaterialNode,
  actions: actionContent,
  generation: generationContent,
  insets,
}: {
  nodeIds: string[];
  hasCaption: boolean;
  isMaterialNode: boolean;
  actions: ReactNode;
  generation?: ReactNode;
  insets: OverlayInsets;
}) {
  const bounds = useStore(
    (state) => getNodesBounds(nodeIds, { nodeLookup: state.nodeLookup }),
    (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height,
  );
  const { x, y, zoom } = useViewport();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const actionsElement = useRef<HTMLDivElement>(null);
  const generationElement = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState({
    actions: { width: 0, height: 0 },
    generation: { width: 0, height: 0 },
  });
  const showGeneration = !!generationContent;
  const leftX = x + bounds.x * zoom;
  const rightX = leftX + bounds.width * zoom;
  const topY = y + bounds.y * zoom;
  const bottomY = topY + bounds.height * zoom;
  const visible = bounds.width > 0 && rightX > 0 && leftX < width && bottomY > 0 && topY < height;

  useLayoutEffect(() => {
    const actions = actionsElement.current;
    const generation = generationElement.current;
    if (!actions) return;
    const measure = () =>
      setSizes({
        actions: { width: actions.offsetWidth, height: actions.offsetHeight },
        generation: { width: generation?.offsetWidth ?? 0, height: generation?.offsetHeight ?? 0 },
      });
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(actions);
    if (generation) observer.observe(generation);
    return () => observer.disconnect();
  }, [visible, showGeneration]);

  const centerX = (leftX + rightX) / 2;
  const panelLeft = (panelWidth: number) =>
    Math.max(toolbarGap, Math.min(centerX - panelWidth / 2, width - panelWidth - toolbarGap));
  const panelMinTop = (left: number, panelWidth: number) => {
    if (!isMaterialNode) return insets.top + toolbarGap;
    const right = left + panelWidth;
    const blockedHeight = insets.topPanels.reduce((bottom, panel) => {
      if (right + toolbarGap <= panel.left || left - toolbarGap >= panel.right) return bottom;
      return Math.max(bottom, panel.bottom);
    }, 0);
    return blockedHeight + toolbarGap;
  };
  const { actions, generation } = sizes;
  const actionsLeft = panelLeft(actions.width);
  const generationLeft = panelLeft(generation.width);
  const actionsMinTop = panelMinTop(actionsLeft, actions.width);
  const generationMinTop = panelMinTop(generationLeft, generation.width);
  const sceneBottom = height - insets.bottom - toolbarGap;
  const below = bottomY + toolbarGap;
  const captionSpace = isMaterialNode ? captionHeight * zoom : groupTitleHeight;
  const above = topY - toolbarGap - (hasCaption ? captionSpace : 0);
  let actionsTop = above - actions.height;
  let generationTop = below;
  if (!showGeneration) {
    if (!isMaterialNode && actionsTop < actionsMinTop && below + actions.height <= sceneBottom)
      actionsTop = below;
  } else if (
    generationTop + generation.height > sceneBottom &&
    actionsTop - generation.height - toolbarGap >= actionsMinTop &&
    above - generation.height >= generationMinTop
  ) {
    generationTop = above - generation.height;
    actionsTop = generationTop - toolbarGap - actions.height;
  }

  const maxGenerationTop = sceneBottom - generation.height;
  const firstGenerationTop = Math.max(
    generationMinTop,
    actionsMinTop + actions.height + toolbarGap,
  );
  generationTop = Math.max(
    Math.min(firstGenerationTop, maxGenerationTop),
    Math.min(generationTop, maxGenerationTop),
  );
  const actionsBottom = showGeneration ? generationTop - toolbarGap : sceneBottom;
  actionsTop = Math.max(actionsMinTop, Math.min(actionsTop, actionsBottom - actions.height));
  const panelStyle = { maxWidth: Math.max(0, width - 2 * toolbarGap), zIndex: 5 };

  return (
    <>
      <NodeToolbar
        nodeId={nodeIds}
        isVisible={visible}
        className="tv-floating-node-panel"
        style={{
          ...panelStyle,
          transform: `translate(${actionsLeft}px, ${actionsTop}px)`,
        }}
      >
        <div ref={actionsElement}>{actionContent}</div>
      </NodeToolbar>
      {showGeneration && (
        <NodeToolbar
          nodeId={nodeIds}
          isVisible={visible}
          className="tv-floating-node-panel"
          style={{
            ...panelStyle,
            transform: `translate(${generationLeft}px, ${generationTop}px)`,
          }}
        >
          <div ref={generationElement}>{generationContent}</div>
        </NodeToolbar>
      )}
    </>
  );
}

export function TvCanvasEditor({ document, data }: { document: EditorDocument; data: Tv }) {
  const { api, canEditWorkspace, canCancelTask } = useWorkspace();
  const editable = canEditWorkspace && data.archivedAt === null;
  const flow = useReactFlow<FlowNode, Edge>();
  const flowStore = useStoreApi<FlowNode, Edge>();
  const { register: loadMedia, schedule: scheduleMedia } = useTvMediaLoader();
  const drag = useTvDrag(flowStore, scheduleMedia);
  const mobile = useMediaQuery('(max-width: 700px)');
  const viewportDuration = useMediaQuery('(prefers-reduced-motion: reduce)') ? 0 : 180;
  const scene = useRef<HTMLDivElement>(null);
  const topOverlay = useRef<HTMLDivElement>(null);
  const bottomOverlay = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const arrangeButton = useRef<HTMLButtonElement>(null);
  const arrangePanel = useRef<HTMLElement>(null);
  const locatorButton = useRef<HTMLButtonElement>(null);
  const locatorPanel = useRef<HTMLDivElement>(null);
  const revealOnSelection = useRef<string | undefined>(undefined);
  const mousePoint = useRef<XYPosition | undefined>(undefined);
  const wireStart = useRef<XYPosition | undefined>(undefined);
  const cancelledWire = useRef(false);
  const clipboard = useRef<NodeClipboard | undefined>(undefined);
  const activeResize = useRef<ResizeGesture | undefined>(undefined);
  const arrangeCamera = useRef<{ active: boolean; restored?: Viewport }>({ active: false });
  const graph = document.document?.graph ?? data.graph;
  const gridStyle = graph.gridStyle;
  const title = document.document?.name ?? data.name;
  const [tool, setTool] = useState<'pan' | 'select'>('pan');
  const [held, setHeld] = useState({ ctrl: false, space: false });
  const [insertion, setInsertion] = useState<Insertion>();
  const [preview, setPreview] = useState<NodePreview>();
  const [arrangement, setArrangement] = useState<Arrangement>();
  const [locatorOpen, setLocatorOpen] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedEdges, setSelectedEdges] = useState<ReadonlySet<string>>(() => new Set());
  const [dragging, setDragging] = useState(false);
  const [resizing, setResizing] = useState<ResizeGesture>();
  const [measurements, setMeasurements] = useState<
    Record<string, NonNullable<FlowNode['measured']>>
  >({});
  const [assets, setAssets] = useState<Record<string, Asset>>({});
  const [workflows, setWorkflows] = useState<Record<string, Workflow>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [sceneError, setSceneError] = useState('');
  const [dropping, setDropping] = useState(false);
  const [insets, setInsets] = useState<OverlayInsets>({ top: 0, bottom: 0, topPanels: [] });
  const currentData = useMemo(
    () => ({
      id: data.id,
      assets: { ...assets, ...data.assets },
      workflows: { ...workflows, ...data.workflows },
      tasks: data.tasks,
      outputs: data.outputs,
    }),
    [assets, workflows, data.id, data.assets, data.workflows, data.tasks, data.outputs],
  );
  const arranging = !!arrangement;
  const canvasEditable = editable && !arranging;
  const snapshot = arrangement?.snapshot;
  const arrangeOptions = arrangement?.options;
  const arrangementSize = useCallback(
    (node: TvNode) =>
      snapshot?.sizes.get(node.id) ?? nodeSize(node, materialFor(node, currentData)),
    [snapshot, currentData],
  );
  const arranged = useMemo(
    () =>
      snapshot &&
      arrangeOptions &&
      arrangeTvGraph(graph, arrangeOptions, arrangementSize, arrangeGeometry, snapshot.selected),
    [graph, arrangeOptions, arrangementSize, snapshot],
  );
  const displayedGraph = arrangement
    ? ((arrangement.view === 'preview' ? arranged : undefined) ?? arrangement.snapshot.graph)
    : graph;
  const arrangeSelection = arrangeOptions?.scope === 'selection' ? snapshot?.selected : undefined;
  const visibleArrangeFrame = useCallback(() => {
    const canvas = scene.current?.getBoundingClientRect();
    const panel = arrangePanel.current?.getBoundingClientRect();
    if (!canvas || !panel) return;
    return {
      width: mobile ? canvas.width : Math.max(0, Math.min(canvas.width, panel.left - canvas.left)),
      height: mobile ? Math.max(0, Math.min(canvas.height, panel.top - canvas.top)) : canvas.height,
      top: topOverlay.current?.offsetHeight ?? 0,
      bottom: bottomOverlay.current?.offsetHeight ?? 0,
    };
  }, [mobile]);
  const openPreview = useCallback(
    (target: NodePreview) => {
      if (arrangeCamera.current.active) return;
      // 在本次打开预览的操作内挂载视频，让播放器可以直接有声播放。
      flushSync(() => setPreview(target));
    },
    [setPreview],
  );
  const materials = useMemo(
    () => ({
      data: currentData,
      errors,
      editable: canvasEditable,
      mobile,
      loadMedia,
      previewNode: openPreview,
    }),
    [currentData, errors, canvasEditable, mobile, loadMedia, openPreview],
  );
  const selecting = !arranging && (tool === 'select') !== (held.ctrl || held.space);
  const picked = graph.nodes.filter(({ id }) => selected.has(id));
  const focused = picked.length === 1 ? picked[0] : undefined;
  const showGeneration = canvasEditable && !!focused && focused.kind !== 'group';
  const pickedGroups = picked.filter((node) => node.kind === 'group');
  const memberNodes = graph.nodes.filter(
    (node) => node.kind !== 'group' && (selected.has(node.id) || selected.has(node.parentId ?? '')),
  );
  const groupTarget = pickedGroups[0];
  const canGroup = groupTarget
    ? memberNodes.some((node) => node.parentId !== groupTarget.id)
    : memberNodes.length > 1 &&
      memberNodes.some((node) => !node.parentId || node.parentId !== memberNodes[0].parentId);
  const baseNodes = useMemo<FlowNode[]>(() => {
    const memberCounts = new Map<string, number>();
    for (const node of displayedGraph.nodes) {
      if (node.parentId)
        memberCounts.set(node.parentId, (memberCounts.get(node.parentId) ?? 0) + 1);
    }
    return displayedGraph.nodes
      .toSorted((left, right) => Number(right.kind === 'group') - Number(left.kind === 'group'))
      .map((node) => {
        const material = materialFor(node, currentData);
        const size = nodeSize(node, material);
        const fitText = node.kind === 'text' && node.height == null && !!material;
        return {
          id: node.id,
          type: node.kind === 'group' ? 'group' : 'material',
          parentId: node.parentId ?? undefined,
          position: { x: node.x, y: node.y },
          width: size.width,
          height: fitText ? undefined : size.height,
          className: fitText ? 'tv-auto-text' : undefined,
          dragHandle: node.kind === 'group' ? '.tv-group-drag' : undefined,
          ariaLabel: node.name ?? kindLabel(node.kind),
          zIndex: node.kind === 'group' ? -1 : 0,
          style: node.kind === 'group' ? { pointerEvents: 'none' } : undefined,
          data: { node, memberCount: memberCounts.get(node.id) },
        };
      });
  }, [displayedGraph.nodes, currentData]);
  const measuredNodes = useMemo(
    () => baseNodes.map((node) => ({ ...node, measured: measurements[node.id] })),
    [baseNodes, measurements],
  );
  const nodes = useMemo(
    () =>
      measuredNodes.map((node) => {
        const resizingNode = resizing?.shapes[node.id];
        const chosen = !arranging && selected.has(node.id);
        if (!resizingNode && !chosen) return node;
        return {
          ...node,
          ...resizingNode,
          className: resizingNode?.height == null ? node.className : undefined,
          selected: chosen,
          zIndex: node.type === 'material' && chosen ? 1 : node.zIndex,
        };
      }),
    [measuredNodes, resizing, selected, arranging],
  );
  const edges = useMemo<Edge[]>(
    () =>
      displayedGraph.edges.map((edge) => ({
        ...edge,
        selected: !arranging && selectedEdges.has(edge.id),
        deletable: canvasEditable,
      })),
    [arranging, canvasEditable, displayedGraph.edges, selectedEdges],
  );
  const previewNode = preview && graph.nodes.find(({ id }) => id === preview.id);
  const previewMaterial = previewNode && materialFor(previewNode, currentData);

  useLayoutEffect(() => {
    const canvas = scene.current;
    if (!canvas) return;
    // 分组标题、边框和连线的点击区域统一按屏幕像素定尺寸。
    const update = (zoom: number) => canvas.style.setProperty('--tv-canvas-zoom', String(zoom));
    update(flowStore.getState().transform[2]);
    return flowStore.subscribe(({ transform }, previous) => {
      if (transform[2] !== previous.transform[2]) update(transform[2]);
    });
  }, [flowStore]);

  useLayoutEffect(() => {
    const top = topOverlay.current;
    const bottom = bottomOverlay.current;
    if (!top || !bottom) return;
    const measure = () => {
      const topBounds = top.getBoundingClientRect();
      const bottomHeight = bottom.offsetHeight;
      const topPanels = [
        ...top.querySelectorAll('.tv-editor-identity, .tv-editor-tools, .tv-banner'),
      ]
        .map((panel) => panel.getBoundingClientRect())
        .filter(({ width, height }) => width > 0 && height > 0)
        .map((panel) => ({
          left: panel.left - topBounds.left,
          right: panel.right - topBounds.left,
          bottom: panel.bottom - topBounds.top,
        }));
      setInsets((prior) =>
        prior.top === topBounds.height &&
        prior.bottom === bottomHeight &&
        prior.topPanels.length === topPanels.length &&
        prior.topPanels.every(({ left, right, bottom }, index) => {
          const next = topPanels[index];
          return left === next.left && right === next.right && bottom === next.bottom;
        })
          ? prior
          : { top: topBounds.height, bottom: bottomHeight, topPanels },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(top);
    observer.observe(bottom);
    top.querySelectorAll('.tv-editor-identity, .tv-editor-tools').forEach((panel) => {
      observer.observe(panel);
    });
    measure();
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const canvas = scene.current;
    const panel = arrangePanel.current;
    const top = topOverlay.current;
    const bottom = bottomOverlay.current;
    if (!arranging || !canvas || !panel || !top || !bottom) return;

    let previous: ArrangeFrame | undefined;
    const fit = () => {
      const frame = visibleArrangeFrame();
      if (!frame) return;
      if (
        previous &&
        frame.width === previous.width &&
        frame.height === previous.height &&
        frame.top === previous.top &&
        frame.bottom === previous.bottom
      )
        return;
      previous = frame;
      const viewport = fitArrangement(displayedGraph, frame, arrangementSize, arrangeSelection);
      if (viewport) void flow.setViewport(viewport);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(canvas);
    observer.observe(panel);
    observer.observe(top);
    observer.observe(bottom);
    fit();
    return () => observer.disconnect();
  }, [arranging, displayedGraph, arrangementSize, arrangeSelection, flow, visibleArrangeFrame]);

  useLayoutEffect(() => {
    if (!arranging && arrangeCamera.current.restored)
      arrangeButton.current?.focus({ preventScroll: true });
  }, [arranging]);

  function setError(nodeId: string, message: string) {
    setErrors((prior) => ({ ...prior, [nodeId]: message }));
  }

  function setNode(id: string, update: (node: TvNode) => TvNode, record = true) {
    document.changeGraph((graph) => {
      const before = graph.nodes.find((node) => node.id === id);
      if (!before) return graph;
      const next = update(before);
      if (next === before) return graph;
      return { ...graph, nodes: graph.nodes.map((node) => (node === before ? next : node)) };
    }, record);
    const affected = [
      id,
      ...graph.edges.flatMap((edge) => (edge.source === id ? [edge.target] : [])),
    ];
    setErrors((prior) => {
      if (!affected.some((id) => prior[id])) return prior;
      const next = { ...prior };
      for (const id of affected) delete next[id];
      return next;
    });
  }

  function rememberAsset(asset: Asset) {
    setAssets((prior) => ({ ...prior, [asset.id]: asset }));
  }

  function selectNode(id: string) {
    setSelected(new Set([id]));
    setSelectedEdges(new Set());
  }

  function clearCanvasGesture() {
    const state = flowStore.getState();
    if (state.connection.inProgress) {
      cancelledWire.current = true;
      state.cancelConnection();
    }
    wireStart.current = undefined;
    flowStore.setState({
      connectionClickStartHandle: null,
      nodesSelectionActive: false,
      userSelectionActive: false,
      userSelectionRect: null,
    });
    setInsertion(undefined);
  }

  function clearSelection() {
    clearCanvasGesture();
    setSelected(new Set());
    setSelectedEdges(new Set());
  }

  function insert(nodes: TvNode[], target?: string, edge?: TvGraph['edges'][number]) {
    document.changeGraph((graph) => {
      if (edge && !graph.nodes.some((node) => node.id === edge.source && node.kind !== 'group'))
        return graph;
      return {
        ...graph,
        nodes: [
          ...graph.nodes,
          ...nodes.map((node) =>
            placeNode(node, node, graph, nodeSize(node, materialFor(node, currentData))),
          ),
        ],
        edges: edge ? [...graph.edges, edge] : graph.edges,
      };
    });
    if (target) selectNode(target);
  }

  function centerPoint() {
    const { x = 0, y = 0, width = 0, height = 0 } = scene.current?.getBoundingClientRect() ?? {};
    return { x: x + width / 2, y: y + (height + insets.top - insets.bottom) / 2 };
  }

  function showPicker(
    point: XYPosition,
    centerNode = false,
    sourceId?: string,
    workflow?: Workflow,
  ) {
    const sceneRect = scene.current?.getBoundingClientRect();
    if (!sceneRect) return;
    setInsertion({
      position: flow.screenToFlowPosition(point),
      anchor: { x: point.x - sceneRect.left, y: point.y - sceneRect.top },
      centerNode,
      sourceId,
      workflow,
    });
  }

  function displayedSize(node: TvNode) {
    const current = flow.getInternalNode(node.id);
    const size = nodeSize(node, materialFor(node, currentData));
    return {
      width: current?.width ?? current?.measured.width ?? size.width,
      height: current?.height ?? current?.measured.height ?? size.height,
    };
  }

  function fitCanvas() {
    if (arranging) {
      const frame = visibleArrangeFrame();
      const viewport =
        frame && fitArrangement(displayedGraph, frame, arrangementSize, arrangeSelection);
      if (viewport) void flow.setViewport(viewport);
      return;
    }
    void flow.fitView({
      duration: viewportDuration,
      padding: fitPadding(insets, graph.nodes),
    });
  }

  function openArrangement() {
    const canvas = scene.current;
    if (!editable || arranging || !canvas) return;
    arrangeCamera.current = { active: true };
    clearCanvasGesture();
    setLocatorOpen(false);
    setArrangement({
      snapshot: {
        graph,
        viewport: flow.getViewport(),
        frame: {
          width: canvas.clientWidth,
          height: canvas.clientHeight,
          top: topOverlay.current?.offsetHeight ?? 0,
          bottom: bottomOverlay.current?.offsetHeight ?? 0,
        },
        sizes: new Map(
          graph.nodes
            .filter(({ kind }) => kind !== 'group')
            .map((node) => [node.id, displayedSize(node)]),
        ),
        selected: arrangeableSelection(picked),
      },
      options: { mode: 'horizontal', spacing: 'standard', scope: 'all' },
      view: 'preview',
    });
  }

  function closeArrangement(viewport: Viewport) {
    // 面板关闭后仍可能收到平移结束事件。恢复视口单独处理，跳过画布内容的编辑流程。
    arrangeCamera.current = { active: false, restored: viewport };
    void flow.setViewport(viewport);
    setArrangement(undefined);
  }

  function applyArrangement() {
    if (!editable || !arrangement || !arranged) return;
    const { snapshot, options } = arrangement;
    let viewport = snapshot.viewport;
    let applied = false;
    document.changeGraph((current) => {
      const layout =
        current === graph
          ? arranged
          : arrangeTvGraph(current, options, arrangementSize, arrangeGeometry, snapshot.selected);
      if (!layout) return current;
      applied = true;
      if (layout === current || options.scope === 'selection') return layout;
      const frame = {
        ...snapshot.frame,
        width: scene.current?.clientWidth ?? snapshot.frame.width,
        height: scene.current?.clientHeight ?? snapshot.frame.height,
      };
      viewport = fitArrangement(layout, frame, arrangementSize) ?? viewport;
      return { ...layout, viewport };
    });
    if (!applied) return;
    if (options.scope === 'all') clearSelection();
    closeArrangement(viewport);
  }

  function openNodePosition({ x, y }: XYPosition, { width, height }: typeof materialNodeSize) {
    const occupied = graph.nodes
      .map((node) => ({ ...absolutePosition(node, graph.nodes), ...displayedSize(node) }))
      .filter((node) => x + width + nodeGap > node.x && x < node.x + node.width + nodeGap)
      .toSorted((left, right) => left.y - right.y);
    for (const node of occupied) {
      if (y + height + nodeGap <= node.y) break;
      y = Math.max(y, node.y + node.height + nodeGap);
    }
    return clampPoint({ x, y });
  }

  function revealNode(target: TvNode, center = false) {
    const frame = scene.current?.getBoundingClientRect();
    if (!frame) return;
    const node = absolutePosition(target, graph.nodes);
    const { width, height } = displayedSize(target);
    const topLeft = flow.flowToScreenPosition(node);
    const zoom = flow.getZoom();
    const locator = locatorPanel.current?.getBoundingClientRect();
    const leftSpace = (locator?.width && !mobile ? locator.right - frame.left : 0) + nodeGap;
    const titleSpace = target.kind === 'group' ? groupTitleHeight : 0;
    const topSpace = (topOverlay.current?.offsetHeight ?? 0) + nodeGap + titleSpace;
    const bottomSpace = (bottomOverlay.current?.offsetHeight ?? 0) + nodeGap;
    if (
      !center &&
      topLeft.x >= frame.left + leftSpace &&
      topLeft.y >= frame.top + topSpace &&
      topLeft.x + width * zoom <= frame.right - nodeGap &&
      topLeft.y + height * zoom <= frame.bottom - bottomSpace
    )
      return;
    const nextZoom = Math.max(
      minTvZoom,
      Math.min(
        center ? Math.max(1, zoom) : zoom,
        (frame.width - leftSpace - nodeGap) / width,
        (frame.height - topSpace - bottomSpace) / height,
      ),
    );
    const offsetX = (leftSpace - nodeGap) / 2;
    const offsetY = (topSpace - bottomSpace) / 2;
    void flow.setCenter(
      node.x + width / 2 - offsetX / nextZoom,
      node.y + height / 2 - offsetY / nextZoom,
      { zoom: nextZoom, duration: viewportDuration },
    );
  }

  function closeLocator() {
    setLocatorOpen(false);
    locatorButton.current?.focus({ preventScroll: true });
  }

  function locateNode(id: string) {
    const node = graph.nodes.find((node) => node.id === id);
    if (!node) return;
    // 选区更新移动端工具栏后，再读取浮层尺寸。
    flushSync(() => {
      clearSelection();
      selectNode(id);
      if (mobile) closeLocator();
    });
    revealNode(node, true);
  }

  const revealSelectedNode = useEffectEvent(() => {
    if (!focused || revealOnSelection.current !== focused.id) return;
    revealOnSelection.current = undefined;
    revealNode(focused);
  });

  useLayoutEffect(() => {
    revealSelectedNode();
  }, [focused?.id]);

  function chooseNode(kind: NodeKind, { position, centerNode, sourceId, workflow }: Insertion) {
    setInsertion(undefined);
    if (sourceId && (kind === 'group' || !graph.nodes.some(({ id }) => id === sourceId))) return;
    if (workflow && sourceId) {
      selectWorkflow(sourceId, workflow, true, kind);
      return;
    }
    let node = makeNode(kind, position);
    const size = nodeSize(node);
    if (centerNode) {
      const centered = { x: position.x - size.width / 2, y: position.y - size.height / 2 };
      node = { ...node, ...(sourceId ? clampPoint(centered) : openNodePosition(centered, size)) };
      revealOnSelection.current = node.id;
    }
    const edge = sourceId
      ? { id: createRequestId(), source: sourceId, target: node.id }
      : undefined;
    insert([node], node.id, edge);
  }

  function deleteNodes(ids: string[], edgeIds: string[] = []) {
    if (!editable) return;
    const disallowed = ids.some((id) => {
      const task = data.tasks[id];
      return task && isTaskActive(task.status) && !canCancelTask(task);
    });
    if (disallowed) {
      setSceneError(t('tv.cannotRemoveRunning'));
      return;
    }
    setSceneError('');
    document.changeGraph((graph) =>
      removeElements(graph, new Set(ids), new Set(edgeIds), data.generated),
    );
    setSelected((prior) => new Set([...prior].filter((id) => !ids.includes(id))));
    setSelectedEdges(new Set());
    if (ids.some((id) => isTaskActive(data.tasks[id]?.status)))
      void document.flush().catch(() => undefined);
  }

  function wrapGroup(group: TvNode, members: TvNode[], mergedGroups: string[] = []) {
    const positions = members.map((node) => {
      const position = absolutePosition(node, graph.nodes);
      const size = displayedSize(node);
      return {
        id: node.id,
        ...position,
        right: position.x + size.width,
        bottom: position.y + size.height,
      };
    });
    const { x, y } = clampPoint({
      x: Math.min(...positions.map((pos) => pos.x)) - nodeGap,
      y: Math.min(...positions.map((pos) => pos.y)) - nodeGap,
    });
    const width = Math.min(
      tvCoordinateLimit,
      Math.max(...positions.map((pos) => pos.right)) - x + nodeGap,
    );
    const height = Math.min(
      tvCoordinateLimit,
      Math.max(...positions.map((pos) => pos.bottom)) - y + nodeGap,
    );
    const positionsById = new Map(positions.map((position) => [position.id, position]));
    const removed = new Set(mergedGroups);
    document.changeGraph((graph) => {
      const nodes = graph.nodes.flatMap((node) => {
        if (node.id === group.id) {
          return node.x === x && node.y === y && node.width === width && node.height === height
            ? node
            : { ...node, x, y, width, height };
        }
        if (removed.has(node.id)) return [];
        const position = positionsById.get(node.id);
        if (!position) return node;
        const relative = clampPoint({ x: position.x - x, y: position.y - y });
        return node.parentId === group.id && node.x === relative.x && node.y === relative.y
          ? node
          : { ...node, ...relative, parentId: group.id };
      });
      if (!nodes.some((node) => node.id === group.id))
        nodes.push({ ...group, x, y, width, height });
      return nodes.length === graph.nodes.length &&
        nodes.every((node, i) => node === graph.nodes[i])
        ? graph
        : { ...graph, nodes };
    });
  }

  function groupSelection() {
    if (!editable || !canGroup) return;
    const group = groupTarget ?? makeNode('group', { x: 0, y: 0 });
    wrapGroup(
      group,
      memberNodes,
      pickedGroups.slice(1).map(({ id }) => id),
    );
    selectNode(group.id);
  }

  function fitGroup(id: string) {
    if (!editable) return;
    const group = graph.nodes.find((node) => node.kind === 'group' && node.id === id);
    const members = graph.nodes.filter((node) => node.parentId === id);
    if (group && members.length) wrapGroup(group, members);
  }

  function ungroupNodes(ids: string[]) {
    if (!editable) return;
    const groups = new Set(
      graph.nodes
        .filter((node) => node.kind === 'group' && ids.includes(node.id))
        .map(({ id }) => id),
    );
    if (!groups.size) return;
    document.changeGraph((graph) => removeElements(graph, groups, new Set(), []));
    setSelected(
      new Set(
        graph.nodes
          .filter(
            (node) =>
              !groups.has(node.id) && (selected.has(node.id) || groups.has(node.parentId ?? '')),
          )
          .map(({ id }) => id),
      ),
    );
    setSelectedEdges(new Set());
  }

  function ungroupSelection() {
    ungroupNodes(pickedGroups.map(({ id }) => id));
  }

  function selectWorkflow(
    id: string,
    workflow: Workflow,
    createTarget: boolean,
    targetKind?: NodeKind,
  ) {
    const source = graph.nodes.find((node) => node.id === id);
    if (!source || !editable) return;
    const kind = createTarget ? (targetKind ?? workflow.outputKinds?.[0]) : source.kind;
    if (!kind) {
      showPicker(centerPoint(), true, id, workflow);
      return;
    }
    if (kind === '3d' || kind === 'group') return;
    setWorkflows((prior) => ({ ...prior, [workflow.versionId]: workflow }));
    const choice = {
      workflowId: workflow.id,
      versionId: workflow.versionId,
      machineId: null,
      values: {},
      hiddenValues: {},
      bindings: {},
    };
    if (!createTarget) {
      setNode(id, (node) => ({ ...node, workflow: choice }));
      setError(id, '');
      return;
    }
    const origin = absolutePosition(source, graph.nodes);
    const sourceWidth = displayedSize(source).width;
    const target = makeNode(kind, { x: origin.x + sourceWidth + 104, y: origin.y });
    const size = nodeSize(target);
    const node = { ...target, ...openNodePosition(target, size), workflow: choice };
    const edge = { id: createRequestId(), source: id, target: node.id };
    revealOnSelection.current = node.id;
    insert([node], node.id, edge);
  }

  async function receiveFiles(files: File[], target?: TvNode, point = centerPoint()) {
    if (!editable) return;
    if (target) setError(target.id, '');
    else setSceneError('');
    const position = flow.screenToFlowPosition(point);
    const incoming = target ? files.slice(0, 1) : files;
    const outcomes = await Promise.allSettled(
      incoming.map(async (file) => {
        const kind = fileKind(file);
        if (!kind || (target && kind !== target.kind)) throw new Error(t('tv.assetMismatch'));
        let material: FileMaterial;
        if (kind === 'text') {
          const text = await file.text();
          if (text.length > 65536) throw new Error(t('tv.textTooLong'));
          material = { text };
        } else {
          const asset = await api.uploadAsset(file, createRequestId());
          if (
            asset.media.kind === '3d' ||
            asset.media.kind === 'text' ||
            (target && asset.media.kind !== target.kind)
          )
            throw new Error(t('tv.assetMismatch'));
          rememberAsset(asset);
          material = { assetId: asset.id };
          return { kind: asset.media.kind, material };
        }
        return { kind, material };
      }),
    );
    const added: TvNode[] = [];
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'rejected') {
        const message =
          outcome.reason instanceof Error ? outcome.reason.message : t('tv.uploadFailed');
        if (target) setError(target.id, message);
        else setSceneError(message);
        return;
      }
      const { kind, material } = outcome.value;
      if (target) setNode(target.id, (node) => ({ ...node, ...material, activeOutput: 'input' }));
      else
        added.push({
          ...makeNode(kind, { x: position.x + index * 32, y: position.y + index * 32 }),
          ...material,
          activeOutput: 'input',
        });
    });
    if (added.length) insert(added, added.at(-1)?.id);
  }

  function receiveText(text: string, position: XYPosition, target?: TvNode) {
    if (!text.trim()) return;
    if (text.length > 65536) {
      setSceneError(t('tv.textTooLong'));
    } else if (target?.kind === 'text') {
      setNode(target.id, (node) => ({ ...node, text, activeOutput: 'input' }));
    } else {
      const node = { ...makeNode('text', flow.screenToFlowPosition(position)), text };
      insert([node], node.id);
    }
  }

  async function copyMaterial(source: TvNode, content?: NodeMaterial) {
    if (!content || !('item' in content) || !content.output)
      return { text: source.text, assetId: source.assetId };
    if (source.kind === 'text') {
      return { text: await readTextMaterial(content.item.media.src), assetId: null };
    }
    const asset = await api.useArtifactInput(content.item.id);
    rememberAsset(asset);
    return { text: null, assetId: asset.id };
  }

  async function copyNode(source: TvNode) {
    const { x, y } = absolutePosition(source, graph.nodes);
    try {
      const destination: TvNode = {
        ...source,
        ...clampPoint({ x: x + 32, y: y + 32 }),
        ...(await copyMaterial(source, materialFor(source, currentData))),
        id: createRequestId(),
        parentId: null,
        activeOutput: 'input',
        workflow: source.workflow && { ...source.workflow, bindings: {} },
      };
      insert([destination], destination.id);
    } catch (error) {
      setError(source.id, error instanceof Error ? error.message : t('tv.copyFailed'));
    }
  }

  async function pasteNodes(fragment: NodeClipboard, point: XYPosition) {
    const position = flow.screenToFlowPosition(point);
    const { nodes } = fragment;
    const left = Math.min(...nodes.map(({ origin }) => origin.x));
    const right = Math.max(...nodes.map(({ origin, size }) => origin.x + size.width));
    const top = Math.min(...nodes.map(({ origin }) => origin.y));
    const bottom = Math.max(...nodes.map(({ origin, size }) => origin.y + size.height));
    const dx = position.x - (left + right) / 2;
    const dy = position.y - (top + bottom) / 2;
    const offset = Math.hypot(dx, dy) < nodeGap ? 32 : 0;
    const ids = new Map(nodes.map(({ node }) => [node.id, createRequestId()]));
    try {
      const copies = await Promise.all(
        nodes.map(async ({ node, origin, material }): Promise<TvNode> => {
          const parentId = ids.get(node.parentId ?? '') ?? null;
          return {
            ...node,
            ...(parentId
              ? node
              : clampPoint({ x: origin.x + dx + offset, y: origin.y + dy + offset })),
            ...(await copyMaterial(node, material)),
            id: ids.get(node.id)!,
            parentId,
            activeOutput: 'input',
          };
        }),
      );
      document.changeGraph((graph) => {
        const existing = new Set(graph.nodes.map(({ id }) => id));
        const edges = new Map<string, TvGraph['edges'][number]>();
        for (const edge of fragment.edges) {
          const source =
            ids.get(edge.source) ?? (existing.has(edge.source) ? edge.source : undefined);
          const target = ids.get(edge.target);
          if (source && target) edges.set(edge.id, { id: createRequestId(), source, target });
        }
        return {
          ...graph,
          nodes: [
            ...graph.nodes,
            ...copies.map((node) => {
              const workflow = node.workflow;
              if (!workflow) return node;
              const bindings = Object.fromEntries(
                Object.entries(workflow.bindings).flatMap<[string, string | null]>(
                  ([field, edge]) => {
                    if (edge === null) return [[field, null]];
                    const match = edges.get(edge);
                    return match ? [[field, match.id]] : [];
                  },
                ),
              );
              return { ...node, workflow: { ...workflow, bindings } };
            }),
          ],
          edges: [...graph.edges, ...edges.values()],
        };
      });
      setSceneError('');
      setSelected(new Set(ids.values()));
      setSelectedEdges(new Set());
    } catch (error) {
      setSceneError(error instanceof Error ? error.message : t('tv.copyFailed'));
    }
  }

  function moved(next: { id: string; position: XYPosition; width?: number; height?: number }[]) {
    if (!editable) return false;
    let changed = false;
    const changes = new Map(next.map((item) => [item.id, item]));
    document.changeGraph((graph) => {
      const shifting = graph.nodes.map((node) => {
        const change = changes.get(node.id);
        return change ? { ...node, ...clampPoint(change.position) } : node;
      });
      const view = { ...graph, nodes: shifting };
      const nodes = shifting.map((node) => {
        const changed = changes.get(node.id);
        return changed && node.kind !== 'group' && (!node.parentId || !changes.has(node.parentId))
          ? placeNode(node, absolutePosition(node, shifting), view, changed)
          : node;
      });
      if (
        nodes.every(
          (node, index) =>
            node.x === graph.nodes[index].x &&
            node.y === graph.nodes[index].y &&
            node.parentId === graph.nodes[index].parentId,
        )
      )
        return graph;
      changed = true;
      return { ...graph, nodes };
    });
    return changed;
  }

  function updateResize(changes: NodeChange<FlowNode>[]) {
    const size = changes.find((change) => change.type === 'dimensions' && change.resizing === true);
    if (size?.type === 'dimensions' && size.dimensions) {
      const previous = activeResize.current;
      const shapes = previous?.id === size.id ? { ...previous.shapes } : {};
      for (const change of changes) {
        if (change.type === 'position' && change.position) {
          shapes[change.id] = { ...shapes[change.id], position: change.position };
        }
      }
      shapes[size.id] = { ...shapes[size.id], ...size.dimensions };
      const next = { id: size.id, shapes };
      activeResize.current = next;
      setResizing(next);
      if (!previous) selectNode(size.id);
      return true;
    }

    const gesture = activeResize.current;
    if (
      !gesture ||
      !changes.some(
        (change) =>
          change.type === 'dimensions' && change.id === gesture.id && change.resizing === false,
      )
    )
      return false;

    activeResize.current = undefined;
    setResizing(undefined);
    document.changeGraph((graph) => {
      const nodes = graph.nodes.map((node) => {
        const shape = gesture.shapes[node.id];
        if (!shape) return node;
        const { x, y } = clampPoint(shape.position ?? node);
        const currentSize = nodeSize(node, materialFor(node, currentData));
        const width = shape.width ?? currentSize.width;
        const height = shape.height ?? currentSize.height;
        if (
          x === node.x &&
          y === node.y &&
          width === currentSize.width &&
          height === currentSize.height
        )
          return node;
        return {
          ...node,
          x,
          y,
          width: shape.width ?? node.width,
          height: shape.height ?? node.height,
        };
      });
      return nodes.some((node, index) => node !== graph.nodes[index]) ? { ...graph, nodes } : graph;
    });
    return true;
  }

  function nodesChanged(changes: NodeChange<FlowNode>[]) {
    if (changes.every(isMoving)) {
      if (!arrangeCamera.current.active && drag.move(changes)) setDragging(true);
      return;
    }
    // 受控更新若丢失节点的测量尺寸，React Flow 会隐藏该节点。
    const measured = changes.flatMap((change) =>
      change.type === 'dimensions' && change.resizing === undefined && change.dimensions
        ? [[change.id, change.dimensions] as const]
        : [],
    );
    if (measured.length)
      setMeasurements((prior) => ({ ...prior, ...Object.fromEntries(measured) }));
    if (arrangeCamera.current.active) return;
    const selectionChanges = flowStore.getState().userSelectionRect
      ? changes.filter(
          (change) =>
            change.type !== 'select' ||
            !change.selected ||
            flow.getInternalNode(change.id)?.type !== 'group',
        )
      : changes;
    setSelected((prior) => updateSelection(prior, selectionChanges));
    if (updateResize(changes)) return;
    if (drag.move(changes.filter(isMoving))) setDragging(true);
    const placed = changes.flatMap((change) =>
      change.type === 'position' && change.position && !change.dragging
        ? [
            {
              id: change.id,
              position: change.position,
              ...flow.getInternalNode(change.id)?.measured,
            },
          ]
        : [],
    );
    if (placed.length) {
      const wasDragging = drag.stop();
      if (wasDragging) setDragging(false);
      if (!moved(placed) && wasDragging) {
        const state = flowStore.getState();
        state.setNodes(state.nodes);
      }
    }
  }

  function connect(connection: Connection) {
    if (!canvasEditable || cancelledWire.current || connection.source === connection.target) return;
    document.changeGraph((graph) => {
      if (
        graph.edges.some(
          (edge) => edge.source === connection.source && edge.target === connection.target,
        )
      )
        return graph;
      return {
        ...graph,
        edges: [
          ...graph.edges,
          { id: createRequestId(), source: connection.source, target: connection.target },
        ],
      };
    });
    setError(connection.target, '');
  }

  const finishConnection: OnConnectEnd = (event, connection) => {
    const start = wireStart.current;
    wireStart.current = undefined;
    const point = eventPoint(event);
    if (
      !canvasEditable ||
      !start ||
      !point ||
      connection.fromHandle?.type !== 'source' ||
      connection.isValid !== null ||
      Math.hypot(start.x - point.x, start.y - point.y) < nodeCreationDragDistance
    )
      return;
    const hit = window.document.elementFromPoint(point.x, point.y);
    if (scene.current?.contains(hit) && blankCanvas(hit)) {
      showPicker(point, true, connection.fromHandle.nodeId);
    }
  };

  function saveViewport(_event: MouseEvent | TouchEvent | null, next: Viewport) {
    const { active, restored } = arrangeCamera.current;
    if (
      !editable ||
      active ||
      (restored && (sameViewport(next, restored) || !sameViewport(next, flow.getViewport())))
    )
      return;
    if (restored) arrangeCamera.current = { active: false };
    const position = clampPoint(next);
    const viewport = { ...position, zoom: next.zoom };
    document.changeViewport((current) => (sameViewport(current, viewport) ? current : viewport));
  }

  function fromLocator(event: Event) {
    return event.target instanceof Node && locatorPanel.current?.contains(event.target);
  }

  const press = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || hasDialog()) return;
    if (arrangement) {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        closeArrangement(arrangement.snapshot.viewport);
      }
      return;
    }
    const inLocator = fromLocator(event);
    const typing = acceptsTyping(event);
    if (locatorOpen && event.key === 'Escape' && !event.isComposing && (inLocator || !typing)) {
      event.preventDefault();
      closeLocator();
      return;
    }
    if (inLocator || typing) return;
    if (event.key === 'Escape') {
      clearSelection();
      return;
    }
    if (event.key === 'Control' || event.code === 'Space') {
      if (
        event.code === 'Space' &&
        event.target instanceof Element &&
        event.target.closest('button,a,[role="slider"]')
      )
        return;
      setHeld({ ctrl: event.ctrlKey, space: event.code === 'Space' || held.space });
      if (event.code === 'Space') event.preventDefault();
    }
    const shortcut = (event.metaKey || event.ctrlKey) && !event.altKey;
    const key = event.key.toLowerCase();
    if (shortcut && key === 'a') {
      event.preventDefault();
      setSelected(new Set(graph.nodes.map(({ id }) => id)));
      setSelectedEdges(new Set());
      return;
    }
    if (!editable) return;
    if (shortcut && key === 'g') {
      event.preventDefault();
      if (event.shiftKey) ungroupSelection();
      else groupSelection();
      return;
    }
    if (shortcut && (key === 'z' || key === 'y')) {
      event.preventDefault();
      if (event.shiftKey || key === 'y') document.redo();
      else document.undo();
      return;
    }
    if (
      (event.key === 'Delete' || event.key === 'Backspace') &&
      (selected.size || selectedEdges.size)
    ) {
      event.preventDefault();
      deleteNodes([...selected], [...selectedEdges]);
    }
  });
  const copy = useEffectEvent((event: ClipboardEvent) => {
    if (
      event.defaultPrevented ||
      !canvasEditable ||
      !picked.length ||
      !event.clipboardData ||
      fromLocator(event) ||
      acceptsTyping(event) ||
      hasDialog() ||
      window.getSelection()?.toString()
    )
      return;
    const nodes = graph.nodes
      .filter((node) => selected.has(node.id) || selected.has(node.parentId ?? ''))
      .map((node) => ({
        node,
        origin: absolutePosition(node, graph.nodes),
        size: displayedSize(node),
        material: materialFor(node, currentData),
      }));
    const ids = new Set(nodes.map(({ node }) => node.id));
    const marker = createRequestId();
    clipboard.current = {
      marker,
      nodes,
      edges: graph.edges.filter((edge) => ids.has(edge.target)),
    };
    event.clipboardData.setData(nodeClipboardType, marker);
    event.preventDefault();
  });
  const paste = useEffectEvent((event: ClipboardEvent) => {
    if (
      event.defaultPrevented ||
      !canvasEditable ||
      fromLocator(event) ||
      acceptsTyping(event) ||
      hasDialog()
    )
      return;
    const position = mousePoint.current ?? centerPoint();
    const marker = event.clipboardData?.getData(nodeClipboardType);
    if (marker && clipboard.current?.marker === marker) {
      event.preventDefault();
      void pasteNodes(clipboard.current, position);
      return;
    }
    const files = Array.from(event.clipboardData?.files ?? []);
    const text = event.clipboardData?.getData('text/plain');
    if (!files.length && !text?.trim()) return;
    event.preventDefault();
    if (files.length) {
      void receiveFiles(
        files,
        focused && files.length === 1 && fileKind(files[0]) === focused.kind ? focused : undefined,
        position,
      );
      return;
    }
    if (text) receiveText(text, position, focused);
  });

  useEffect(() => {
    function release(event: KeyboardEvent) {
      if (event.key === 'Control') setHeld((prior) => ({ ...prior, ctrl: false }));
      if (event.code === 'Space') setHeld((prior) => ({ ...prior, space: false }));
    }
    const clear = () => setHeld({ ctrl: false, space: false });
    window.addEventListener('keydown', press);
    window.addEventListener('keyup', release);
    window.addEventListener('blur', clear);
    window.addEventListener('copy', copy);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('keydown', press);
      window.removeEventListener('keyup', release);
      window.removeEventListener('blur', clear);
      window.removeEventListener('copy', copy);
      window.removeEventListener('paste', paste);
    };
  }, []);

  const actions = arranging ? null : focused ? (
    <NodeActions key={focused.id} node={focused} />
  ) : editable && picked.length > 1 ? (
    <TvSelectionActions
      onGroup={canGroup ? groupSelection : undefined}
      onUngroup={pickedGroups.length ? ungroupSelection : undefined}
      onDelete={() => deleteNodes(picked.map(({ id }) => id))}
    />
  ) : null;
  const pickerTitle = t(
    insertion?.workflow
      ? 'tv.chooseOutputNode'
      : insertion?.sourceId
        ? 'tv.chooseConnectedNode'
        : 'tv.chooseNode',
  );

  return (
    <TvEditorContext.Provider
      value={{
        graph,
        data: currentData,
        editable: canvasEditable,
        previewNode: openPreview,
        rememberAsset,
        selectWorkflow,
        setNode,
        changeGraph: document.changeGraph,
        receiveFiles,
        copyNode,
        deleteNodes,
        deleteEdge: (id) => deleteNodes([], [id]),
        fitGroup,
        ungroupNodes,
        flush: document.flush,
        refresh: async () => (await document.query.refetch()).data,
        setError,
      }}
    >
      <main
        className="tv-editor"
        data-arranging={arranging}
        data-resizing={!!resizing}
        data-dragging={dragging || undefined}
        data-pending-connection={!!insertion?.sourceId}
      >
        <Collapsible.Root open={locatorOpen} onOpenChange={setLocatorOpen} asChild>
          <div className="tv-editor-top" ref={topOverlay}>
            <TvEditorToolbar
              tvId={data.id}
              document={document}
              title={title}
              editable={editable}
              selecting={selecting}
              canArrange={graph.nodes.length > 1 && !resizing && !dragging}
              arranging={arranging}
              addButton={addButton}
              arrangeButton={arrangeButton}
              locatorButton={locatorButton}
              onAdd={() => showPicker(centerPoint(), true)}
              onArrange={openArrangement}
              onTool={(tool) => {
                setTool(tool);
                scene.current?.focus({ preventScroll: true });
              }}
            />
            {(document.failure || sceneError || document.query.error) && (
              <div className="tv-banner form-error" role="alert">
                {document.failure?.message || sceneError || document.query.error?.message}
                {document.failure ? (
                  <Button
                    size="small"
                    onClick={() =>
                      void (document.failure?.conflict
                        ? document.reload()
                        : document.flush().catch(() => undefined))
                    }
                  >
                    <ReloadIcon />
                    {t(document.failure.conflict ? 'tv.reload' : 'app.retry')}
                  </Button>
                ) : sceneError ? (
                  <Button size="small" onClick={() => setSceneError('')}>
                    {t('common.close')}
                  </Button>
                ) : (
                  <Button size="small" onClick={() => void document.query.refetch()}>
                    {t('app.retry')}
                  </Button>
                )}
              </div>
            )}
            {mobile && actions && (
              <div className="tv-docked-node-panel" hidden={locatorOpen}>
                {actions}
              </div>
            )}
            <TvNodeLocator
              data={currentData}
              nodes={graph.nodes}
              selected={selected}
              open={locatorOpen}
              mobile={mobile}
              overlayHeight={insets.top + insets.bottom}
              panelRef={locatorPanel}
              onLocate={locateNode}
              onClose={closeLocator}
            />
          </div>
        </Collapsible.Root>
        <section
          className="tv-scene"
          aria-label={t('canvasView.label')}
          ref={scene}
          tabIndex={-1}
          data-drop={dropping}
          data-multi-selection={!arranging && picked.length > 1}
          onPointerMove={(event) => {
            mousePoint.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerLeave={() => {
            mousePoint.current = undefined;
          }}
          onDoubleClick={(event) => {
            if (canvasEditable && blankCanvas(event.target)) {
              showPicker({ x: event.clientX, y: event.clientY });
            }
          }}
          onDragOver={(event) => {
            if (
              !canvasEditable ||
              !event.dataTransfer.types.some((type) => type === 'Files' || type === 'text/plain')
            )
              return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setDropping(true);
          }}
          onDragLeave={(event) => {
            if (!(
              event.relatedTarget instanceof Node &&
              event.currentTarget.contains(event.relatedTarget)
            ))
              setDropping(false);
          }}
          onDrop={(event) => {
            setDropping(false);
            if (!canvasEditable) return;
            const files = Array.from(event.dataTransfer.files);
            const text = event.dataTransfer.getData('text/plain');
            if (!files.length && !text.trim()) return;
            event.preventDefault();
            const id =
              event.target instanceof Element
                ? event.target.closest('.react-flow__node')?.getAttribute('data-id')
                : undefined;
            const target = graph.nodes.find((node) => node.id === id && node.kind !== 'group');
            const point = { x: event.clientX, y: event.clientY };
            if (files.length) void receiveFiles(files, target, point);
            else receiveText(text, point, target);
          }}
        >
          <TvMaterialContext.Provider value={materials}>
            <ReactFlow
              className="tv-flow"
              data-grid-style={gridStyle}
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              attributionPosition="bottom-left"
              defaultEdgeOptions={edgeOptions}
              defaultViewport={graph.viewport}
              minZoom={minTvZoom}
              maxZoom={maxTvZoom}
              onNodesChange={nodesChanged}
              onSelectionStart={() => setSelectedEdges(new Set())}
              onEdgesChange={(changes) => {
                if (!arrangeCamera.current.active && !flowStore.getState().userSelectionRect)
                  setSelectedEdges((prior) => updateSelection(prior, changes));
              }}
              onMoveEnd={saveViewport}
              onConnect={connect}
              onClickConnectStart={() => {
                cancelledWire.current = false;
              }}
              onConnectStart={(event, { handleType }) => {
                cancelledWire.current = false;
                wireStart.current = handleType === 'source' ? eventPoint(event) : undefined;
              }}
              onConnectEnd={finishConnection}
              isValidConnection={(edge) =>
                edge.source !== edge.target &&
                !graph.edges.some(
                  (prior) => prior.source === edge.source && prior.target === edge.target,
                )
              }
              panOnDrag={selecting ? (mobile ? false : [1]) : [0, 1]}
              selectionOnDrag={selecting}
              selectionKeyCode={null}
              multiSelectionKeyCode={moveKeys}
              selectionMode={SelectionMode.Partial}
              zoomOnDoubleClick={false}
              zoomOnScroll
              zoomOnPinch
              panActivationKeyCode={null}
              nodesDraggable={canvasEditable}
              nodesConnectable={canvasEditable}
              nodesFocusable={!arranging}
              edgesFocusable={!arranging}
              elementsSelectable={!arranging}
              edgesReconnectable={false}
              deleteKeyCode={null}
              connectionRadius={24}
              connectionDragThreshold={0}
              nodeDragThreshold={0}
              connectionLineType={ConnectionLineType.Bezier}
              elevateNodesOnSelect={false}
              autoPanOnNodeDrag={false}
              autoPanOnNodeFocus={false}
            >
              {gridStyle !== 'blank' && (
                <Background
                  variant={gridStyle === 'lines' ? BackgroundVariant.Lines : BackgroundVariant.Dots}
                  gap={gridSpacing}
                  size={1.2}
                />
              )}
              {insertion?.sourceId && (
                <PendingConnection sourceId={insertion.sourceId} position={insertion.position} />
              )}
              {!mobile && actions && (
                <DesktopNodePanels
                  key={focused?.id ?? 'selection'}
                  nodeIds={picked.map(({ id }) => id)}
                  hasCaption={!!focused || pickedGroups.length > 0}
                  isMaterialNode={!!focused && focused.kind !== 'group'}
                  actions={actions}
                  generation={showGeneration && <NodeGenerationPanel node={focused} />}
                  insets={insets}
                />
              )}
            </ReactFlow>
          </TvMaterialContext.Provider>
          {!nodes.length && editable && (
            <div className="tv-empty-canvas">{t(mobile ? 'tv.emptyMobile' : 'tv.emptyCanvas')}</div>
          )}
          <Popover.Root
            open={!!insertion}
            onOpenChange={(open) => {
              if (!open) setInsertion(undefined);
            }}
          >
            <Popover.Anchor asChild>
              <span
                aria-hidden="true"
                className="tv-add-anchor"
                style={{ left: insertion?.anchor.x, top: insertion?.anchor.y }}
              />
            </Popover.Anchor>
            <Popover.Portal>
              <Popover.Content
                className="ui-menu tv-node-menu"
                aria-label={pickerTitle}
                side="bottom"
                align="start"
                onEscapeKeyDown={clearSelection}
                sideOffset={4}
                collisionPadding={12}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  const page = window.document;
                  if (page.activeElement === page.body && !page.querySelector('.tv-node-menu')) {
                    addButton.current?.focus({ preventScroll: true });
                  }
                }}
              >
                <h2>{pickerTitle}</h2>
                {kinds
                  .filter((kind) => !insertion?.sourceId || kind !== 'group')
                  .map((kind) => {
                    const Icon = kindIcons[kind];
                    return (
                      <Button
                        key={kind}
                        variant="ghost"
                        onClick={() => insertion && chooseNode(kind, insertion)}
                      >
                        <Icon />
                        {kindLabel(kind)}
                      </Button>
                    );
                  })}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          {preview && previewNode && previewMaterial && (
            <TvPreviewDialog
              {...('text' in previewMaterial
                ? { text: previewMaterial.text }
                : { item: previewMaterial.item })}
              title={materialLabel(previewNode, previewMaterial)}
              restoreFocus={() => {
                if (preview.trigger.isConnected) preview.trigger.focus({ preventScroll: true });
              }}
              onClose={() => setPreview(undefined)}
            />
          )}
        </section>
        <div className="tv-editor-bottom" ref={bottomOverlay}>
          {mobile && focused && showGeneration && (
            <div className="tv-docked-node-panel" hidden={locatorOpen}>
              <NodeGenerationPanel key={focused.id} node={focused} />
            </div>
          )}
          <TvCanvasNavigation
            hasNodes={nodes.length > 0}
            editable={canvasEditable}
            gridStyle={gridStyle}
            viewportDuration={arranging ? 0 : viewportDuration}
            onFit={fitCanvas}
            onGridStyle={(style) =>
              document.changeGraph(
                (graph) => (graph.gridStyle === style ? graph : { ...graph, gridStyle: style }),
                false,
              )
            }
            onEscape={() => !arranging && clearSelection()}
          />
        </div>
        {arrangement && (
          <TvArrangePanel
            options={arrangement.options}
            view={arrangement.view}
            total={graph.nodes.length}
            selectionCount={arrangement.snapshot.selected.size}
            mobile={mobile}
            panelRef={arrangePanel}
            canApply={editable && !!arranged}
            error={!arranged ? t('tv.arrangeLimit') : undefined}
            onOptionsChange={(options) =>
              setArrangement({ ...arrangement, options, view: 'preview' })
            }
            onViewChange={(view) => setArrangement({ ...arrangement, view })}
            onCancel={() => closeArrangement(arrangement.snapshot.viewport)}
            onApply={applyArrangement}
          />
        )}
      </main>
    </TvEditorContext.Provider>
  );
}
