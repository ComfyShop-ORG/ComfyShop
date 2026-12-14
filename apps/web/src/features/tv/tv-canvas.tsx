import { maxTextLength, readTextMaterial } from '../../data/read-text-material';
import { MediaEditContent } from '../media-editor/media-edit-action';
import { pauseMedia, type EditedFile, type EditSaveMode } from '../media-editor/media-edit';
import { useAssetLibraryActions } from '../assets/asset-queries';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode, SyntheticEvent } from 'react';
import { flushSync } from 'react-dom';
import { ReloadIcon } from '@radix-ui/react-icons';
import {
  useClosingContent,
  Button,
  Collapsible,
  Dialog,
  DialogPresence,
  Popover,
} from '@comfyshop/ui';
import {
  ConnectionLineType,
  getBezierPath,
  getNodesBounds,
  getViewportForBounds,
  NodeToolbar,
  Position,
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
  ControlPosition,
  Edge,
  EdgeChange,
  NodeChange,
  NodePositionChange,
  OnConnectEnd,
  OnResize,
  ResizeDragEvent,
  ResizeParams,
  Viewport,
  XYPosition,
} from '@xyflow/react';
import type { Asset, Tv, TvGraph, TvNode, TvOutput, Workflow } from '@comfyshop/api-client';
import { size } from '@comfyshop/tokens';
import { t } from '../../app/i18n';
import { useMediaQuery } from '../../app/use-media-query';
import { useWorkspace } from '../../app/use-workspace';
import { CanvasGrid, canvasProOptions } from '../../components/canvas-navigation';
import { createRequestId } from '../../data/request-id';
import { isTaskActive } from '../../domain/types';
import { TvEditorContext, TvMaterialContext, TvSequenceContext } from './tv-context';
import type {
  NodeMediaEdit,
  NodePreview,
  TvDragItem,
  TvInsertOptions,
  TvSidePanel,
} from './tv-context';
import { TvArrangementFlow } from './tv-arrangement-flow';
import { TvArrangePanel } from './tv-arrange-panel';
import type { TvArrangeView } from './tv-arrange-panel';
import { TvCanvasNavigation } from './tv-canvas-navigation';
import { AssistantFrame } from './assistant/frame';
import type { AssistantComposer } from './assistant/panel';
import { minTvZoom, maxTvZoom, tvZoomShortcut, type TvZoomAction } from './tv-canvas-zoom';
import { GroupNode, MaterialNode, NodeActions, NodeEditActions, NodeTextEditor } from './tv-node';
import { TvResources, type TvResource } from './tv-resources';
import { TvMediaTools } from './tv-media-tools';
import { TvMediaPrompt } from './tv-media-prompt';
import { TvNodeLocator } from './tv-node-locator';
import { TvPreviewDialog } from './tv-preview-dialog';
import { NodeGenerationPanel } from './tv-run';
import { TvEditorToolbar, TvSelectionActions } from './tv-editor-toolbar';
import {
  absolutePosition,
  expandedTiles,
  canConnectKinds,
  canConnect,
  nodeGap,
  arrangeGeometry,
  wrapTvGroup,
  openTvPosition,
  clampPoint,
  fileKind,
  isMaterialKind,
  insertTvNodes,
  placeNode,
  kindIcons,
  kindLabel,
  kinds,
  makeNode,
  materialFor,
  materialLabel,
  materialNodeSize,
  mediaAspectRatio,
  nodeSize,
  removeElements,
  tvCoordinateLimit,
  selectTvWorkflow,
  tvWorkflowChoice,
  wiresForSelection,
} from './tv-graph';
import type { FlowNode, NodeKind, NodeMaterial } from './tv-graph';
import { gridOffset, snapResize, tvGridStep } from './tv-grid';
import {
  alignmentSelection,
  alignTvGraph,
  arrangeableSelection,
  arrangeTvGraph,
} from './tv-layout';
import type { TvAlignment, TvArrangeOptions } from './tv-layout';
import { useTvDefaultWorkflows } from './tv-queries';
import { TvWire } from './tv-wire';
import { useTvCanvasPreferences } from './use-tv-canvas-preferences';
import type { useTvDocument } from './use-tv-document';
import { useTvDrag } from './use-tv-drag';
import { useTvMediaLoader } from './use-tv-media-loader';
import { sequenceClipsByNode } from './tv-sequence';

const ScriptSetup = lazy(() => import('./script/script-setup'));
const CharacterStudio = lazy(() => import('./studio/character-studio'));
const TvShotAnalysis = lazy(() => import('./tv-shot-analysis'));
const Assistant = lazy(() => import('./assistant/panel'));
const TvSequenceTimeline = lazy(() => import('./tv-sequence-timeline'));
const nodeTypes = { material: MaterialNode, group: GroupNode };
const edgeTypes = { wire: TvWire };
const edgeOptions = { type: 'wire', reconnectable: false };
const moveKeys = ['Shift', 'Meta'];
const toolbarGap = 10;
const captionHeight = Number.parseFloat(size['control-sm']);
const groupTitleHeight = Number.parseFloat(size.touch);
const resultCaptionHeight = Number.parseFloat(size.touch);
const nodeCreationDragDistance = 12;
const nodeClipboardType = 'application/x-comfyshop-tv-nodes';
const resourceDragType = 'application/x-comfyshop-tv-resource';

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
type ResizeOrigin = {
  id: string;
  kind: NodeKind;
  corner: ControlPosition;
  aspectRatio?: number;
  bounds: ResizeParams;
  pointer: XYPosition;
  delta: XYPosition;
  parent: XYPosition;
  children: { id: string; position: XYPosition }[];
};
type Insertion = {
  position: XYPosition;
  anchor: XYPosition;
  centerNode: boolean;
  freePlacement: boolean;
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

function sameViewport(left: Viewport, right: Viewport) {
  return left.x === right.x && left.y === right.y && left.zoom === right.zoom;
}

function fitPadding(insets: { top: number; bottom: number }, nodes: TvNode[]) {
  const titleSpace = Math.max(
    captionHeight,
    ...nodes.map((node) =>
      node.kind === 'group' ? groupTitleHeight : node.resultArtifactId ? resultCaptionHeight : 0,
    ),
  );
  return {
    x: 0.22,
    top: `${insets.top + toolbarGap + titleSpace}px`,
    bottom: `${insets.bottom + toolbarGap}px`,
  } as const;
}

function fitGraphViewport(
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

/** 仅在明确要求适应全文时测量，创建和编辑正文都沿用节点尺寸。 */
function promptNodeSize(text: string, width: number, scene: HTMLElement) {
  const sample = document.createElement('p');
  sample.className = 'tv-text-measure';
  sample.style.width = width + 'px';
  sample.textContent = text;
  scene.append(sample);
  const height = Math.max(sample.offsetHeight, sample.scrollHeight);
  sample.remove();
  return { width, height };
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
  resultIds,
  hasCaption,
  isMaterialNode,
  actions: actionContent,
  generation: generationContent,
  insets,
}: {
  nodeIds: string[];
  resultIds: string[];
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
  const resultRange = useStore(
    (state) => {
      if (resultIds.length < 2) return undefined;
      const group = getNodesBounds(resultIds, { nodeLookup: state.nodeLookup });
      return [group.y, group.y + group.height] as const;
    },
    (a, b) => a?.[0] === b?.[0] && a?.[1] === b?.[1],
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
  const generationLeft = panelLeft(generation.width);
  const generationMinTop = panelMinTop(generationLeft, generation.width);
  const sceneBottom = height - insets.bottom - toolbarGap;
  const resultTop = resultRange && y + (resultRange[0] - resultCaptionHeight) * zoom - toolbarGap;
  const resultBottom = resultRange && y + resultRange[1] * zoom + toolbarGap;
  const below =
    resultBottom != null && resultBottom + generation.height <= sceneBottom
      ? resultBottom
      : bottomY + toolbarGap;
  const captionSpace = resultRange
    ? resultCaptionHeight * zoom
    : isMaterialNode
      ? captionHeight
      : groupTitleHeight;
  const aboveNode = topY - toolbarGap - (hasCaption ? captionSpace : 0);
  const preferredTop = aboveNode - actions.height;
  const centeredLeft = panelLeft(actions.width);
  let actionsLeft = centeredLeft;
  if (
    isMaterialNode &&
    preferredTop >= toolbarGap &&
    preferredTop < panelMinTop(centeredLeft, actions.width)
  ) {
    // 顶部工具旁有空位时，就近横移操作栏，保持它在节点标题上方。
    const candidates = insets.topPanels
      .flatMap(({ left, right }) => [left - toolbarGap - actions.width, right + toolbarGap])
      .filter((left) => {
        const right = left + actions.width;
        return (
          left >= toolbarGap &&
          right <= width - toolbarGap &&
          left < rightX &&
          right > leftX &&
          preferredTop >= panelMinTop(left, actions.width)
        );
      });
    actionsLeft =
      candidates.sort((a, b) => Math.abs(a - centeredLeft) - Math.abs(b - centeredLeft))[0] ??
      centeredLeft;
  }
  const actionsMinTop = panelMinTop(actionsLeft, actions.width);
  const above =
    resultTop != null && resultTop - actions.height >= actionsMinTop ? resultTop : aboveNode;
  let actionsTop = above - actions.height;
  let generationTop = below;
  const belowActionsTop = Math.max(below, actionsMinTop);
  if (
    actionsTop < actionsMinTop &&
    belowActionsTop + actions.height + (showGeneration ? toolbarGap + generation.height : 0) <=
      sceneBottom
  ) {
    actionsTop = belowActionsTop;
    if (showGeneration) generationTop = actionsTop + actions.height + toolbarGap;
  } else if (
    showGeneration &&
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
  // 百分比使用浮层此刻的宽度，按钮增减时也能在 ResizeObserver 回调前保持锚点。
  const centerAnchor = `${centerX}px - 50%`;
  const actionsAnchor =
    actionsLeft === centeredLeft
      ? centerAnchor
      : actionsLeft < centeredLeft
        ? `${actionsLeft + actions.width}px - 100%`
        : `${actionsLeft}px`;
  const panelTransform = (anchor: string, top: number) =>
    `translate(clamp(${toolbarGap}px, ${anchor}, ${width - toolbarGap}px - 100%), ${top}px)`;

  return (
    <>
      <NodeToolbar
        nodeId={nodeIds}
        isVisible={visible}
        className="tv-floating-node-panel"
        style={{
          ...panelStyle,
          transform: panelTransform(actionsAnchor, actionsTop),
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
            transform: panelTransform(centerAnchor, generationTop),
          }}
        >
          <div ref={generationElement}>{generationContent}</div>
        </NodeToolbar>
      )}
    </>
  );
}

export function TvCanvasEditor({ document, data }: { document: EditorDocument; data: Tv }) {
  const { api, canCancelTask, state } = useWorkspace();
  const library = useAssetLibraryActions();
  const { editable } = document;
  const defaultWorkflows = useTvDefaultWorkflows(editable);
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
  const resourceButton = useRef<HTMLButtonElement>(null);
  const toolsButton = useRef<HTMLButtonElement>(null);
  const videoPositions = useRef(new Map<string, { src: string; time: number }>());
  const draggedResource = useRef<TvDragItem | null>(null);
  const locatorButton = useRef<HTMLButtonElement>(null);
  const assistantTrigger = useRef<HTMLButtonElement>(null);
  const [preferences, setPreference] = useTvCanvasPreferences(data.id);
  const [assistantHeading, setAssistantHeading] = useState<HTMLHeadingElement | null>(null);
  const [locatingFromAssistant, setLocatingFromAssistant] = useState(false);
  const focusAssistantOnOpen = useRef(false);
  const assistantAvailable = editable && state.canUseTvAssistant;
  const assistantOpen = assistantAvailable && preferences.assistantOpen && !locatingFromAssistant;
  function openAssistant() {
    focusAssistantOnOpen.current = true;
    setLocatingFromAssistant(false);
    setPreference('assistantOpen', true);
  }
  function closeAssistant() {
    focusAssistantOnOpen.current = false;
    flushSync(() => {
      setPreference('assistantOpen', false);
      setLocatingFromAssistant(false);
    });
    assistantTrigger.current?.focus({ preventScroll: true });
  }
  const locatorPanel = useRef<HTMLDivElement>(null);
  const revealOnSelection = useRef<string | undefined>(undefined);
  const studioFocus = useRef<string | undefined>(undefined);
  const revealResults = useRef<{ executionId?: string; taskId?: string } | undefined>(undefined);
  const activeResultTasks = useRef(new Set<string>());
  const expanding = useRef(false);
  const [expansionPending, setExpansionPending] = useState(false);
  const revealedSequence = useRef<{ id: string; viewport?: Viewport } | undefined>(undefined);
  const openingViewport = useRef<Viewport | undefined>(undefined);
  const mousePoint = useRef<XYPosition | undefined>(undefined);
  const wireStart = useRef<XYPosition | undefined>(undefined);
  const cancelledWire = useRef(false);
  const clipboard = useRef<NodeClipboard | undefined>(undefined);
  const altPressed = useRef(false);
  const resizeOrigin = useRef<ResizeOrigin | undefined>(undefined);
  const activeResize = useRef<ResizeGesture | undefined>(undefined);
  const arrangeCamera = useRef<{ active: boolean; restored?: Viewport }>({ active: false });
  const graph = document.document?.graph ?? data.graph;
  const { gridStyle, snapToGrid, showSelectedWiresOnly, showNodeCaptions } = preferences;
  const [tool, setTool] = useState<'pan' | 'select'>('pan');
  const [held, setHeld] = useState({ ctrl: false, space: false });
  const [insertion, setInsertion] = useState<Insertion>();
  const [pickerInsertion, clearPickerInsertion] = useClosingContent(insertion);
  const [pickerKey, setPickerKey] = useState(0);
  const [preview, setPreview] = useState<NodePreview>();
  const [scriptSetupOpen, setScriptSetupOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [mediaEdit, setMediaEdit] = useState<NodeMediaEdit>();
  const [arrangement, setArrangement] = useState<Arrangement>();
  const [sidePanel, setSidePanel] = useState<TvSidePanel>();
  const [promptHost, setPromptHost] = useState<HTMLDivElement | null>(null);
  const promptPanel = typeof sidePanel === 'object' ? sidePanel : undefined;
  const locatorOpen = !!sidePanel && !(mobile && promptPanel);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedEdges, setSelectedEdges] = useState<ReadonlySet<string>>(() => new Set());
  const [sequencePreview, setSequencePreview] = useState<{ id: string; element: HTMLDivElement }>();
  const mountSequencePreview = useCallback((id: string, element: HTMLDivElement | null) => {
    setSequencePreview((prior) =>
      element ? { id, element } : prior?.id === id ? undefined : prior,
    );
  }, []);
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
      resultVersions: data.resultVersions,
    }),
    [
      assets,
      workflows,
      data.id,
      data.assets,
      data.workflows,
      data.tasks,
      data.outputs,
      data.resultVersions,
    ],
  );
  const arranging = !!arrangement;
  const canvasEditable = editable && !arranging && !expansionPending;
  const sequenceClips = useMemo(
    () => sequenceClipsByNode(graph.nodes, graph.edges, currentData),
    [graph.nodes, graph.edges, currentData],
  );
  const sizeForNode = useCallback(
    (node: TvNode, material = materialFor(node, currentData)) =>
      nodeSize(node, material, sequenceClips.get(node.id)?.[0]?.media),
    [currentData, sequenceClips],
  );
  const snapshot = arrangement?.snapshot;
  const arrangeOptions = arrangement?.options;
  const arrangementSize = useCallback(
    (node: TvNode) => snapshot?.sizes.get(node.id) ?? sizeForNode(node),
    [snapshot, sizeForNode],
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
  const beginResize = useCallback(
    (
      id: string,
      corner: ControlPosition,
      aspectRatio: number | undefined,
      event: ResizeDragEvent,
      bounds: ResizeParams,
    ) => {
      const source = event.sourceEvent as MouseEvent | TouchEvent;
      const point = eventPoint(source);
      const { nodeLookup, parentLookup } = flowStore.getState();
      const node = nodeLookup.get(id);
      resizeOrigin.current = undefined;
      if (!point || !node) return;
      altPressed.current = source.altKey;
      const parent = nodeLookup.get(node.parentId ?? '');
      resizeOrigin.current = {
        id,
        kind: node.data.node.kind,
        corner,
        aspectRatio,
        bounds: {
          ...bounds,
          width: node.width ?? bounds.width,
          height: node.height ?? bounds.height,
        },
        pointer: flow.screenToFlowPosition(point),
        delta: { x: 0, y: 0 },
        parent: parent?.internals.positionAbsolute ?? { x: 0, y: 0 },
        children: [...(parentLookup.get(id)?.values() ?? [])].map(({ id, position }) => ({
          id,
          position,
        })),
      };
    },
    [flow, flowStore],
  );
  const trackResize = useCallback<OnResize>(
    (event) => {
      const start = resizeOrigin.current;
      const source = event.sourceEvent as MouseEvent | TouchEvent;
      const point = eventPoint(source);
      if (!start || !point) return;
      altPressed.current = source.altKey;
      const current = flow.screenToFlowPosition(point);
      start.delta = { x: current.x - start.pointer.x, y: current.y - start.pointer.y };
    },
    [flow],
  );
  const selecting = !arranging && (tool === 'select') !== (held.ctrl || held.space);
  const picked = graph.nodes.filter(({ id }) => selected.has(id));
  const canFocusSelection = !arranging && picked.length > 0;
  const focused = picked.length === 1 ? picked[0] : undefined;
  const pinnedOutput =
    focused?.resultArtifactId && focused.activeOutput === focused.resultArtifactId
      ? data.outputs[focused.id]?.find((output) => output.id === focused.resultArtifactId)
      : undefined;
  const resultPeers = pinnedOutput?.executionId
    ? expandedTiles(
        graph.nodes,
        data.outputs,
        (output) => output.executionId === pinnedOutput.executionId,
      )
    : [];
  const visibleWireIds = useMemo(
    () => (showSelectedWiresOnly ? wiresForSelection(displayedGraph, selected) : undefined),
    [displayedGraph, selected, showSelectedWiresOnly],
  );
  const filteredWireSelected =
    !!visibleWireIds && [...selectedEdges].some((id) => visibleWireIds.has(id));
  const activeSequence =
    !arranging && !(mobile && locatorOpen) && !filteredWireSelected && focused?.kind === 'sequence'
      ? focused
      : undefined;
  const activeSequenceId = activeSequence?.id;
  const compactSequence = mobile && !!activeSequenceId;
  const materials = useMemo(
    () => ({
      data: currentData,
      errors,
      editable: canvasEditable,
      mobile,
      loadMedia,
      previewNode: openPreview,
      beginResize,
      trackResize,
    }),
    [currentData, errors, canvasEditable, mobile, loadMedia, openPreview, beginResize, trackResize],
  );
  const showGeneration =
    canvasEditable && !filteredWireSelected && !!focused && isMaterialKind(focused.kind);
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
        const size = sizeForNode(node);
        return {
          id: node.id,
          type: node.kind === 'group' ? 'group' : 'material',
          parentId: node.parentId ?? undefined,
          position: { x: node.x, y: node.y },
          width: size.width,
          height: size.height,
          dragHandle: node.kind === 'group' ? '.tv-group-drag' : undefined,
          ariaLabel: node.name ?? kindLabel(node.kind),
          zIndex: node.kind === 'group' ? -1 : 0,
          style: node.kind === 'group' ? { pointerEvents: 'none' } : undefined,
          data: {
            node,
            memberCount: memberCounts.get(node.id),
            sequenceAspectRatio: mediaAspectRatio(sequenceClips.get(node.id)?.[0]?.media),
          },
        };
      });
  }, [displayedGraph.nodes, sequenceClips, sizeForNode]);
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
  const selectFilteredWire = useCallback((id: string, additive: boolean) => {
    setSelectedEdges((prior) =>
      additive
        ? updateSelection(prior, [{ type: 'select', id, selected: !prior.has(id) }])
        : new Set([id]),
    );
  }, []);
  const edges = useMemo<Edge[]>(
    () =>
      displayedGraph.edges.map((edge) => {
        const hidden = visibleWireIds?.has(edge.id) === false;
        return {
          ...edge,
          hidden,
          selected: !arranging && !hidden && selectedEdges.has(edge.id),
          deletable: canvasEditable,
          // 筛选时保留作为显示依据的节点选区，单独选中连线。
          domAttributes:
            showSelectedWiresOnly && !hidden && !arranging
              ? {
                  onClick: (event) => selectFilteredWire(edge.id, event.shiftKey || event.metaKey),
                  onKeyDown: (event) => {
                    const { key } = event;
                    if (key === 'Enter' || key === ' ') {
                      event.preventDefault();
                      selectFilteredWire(edge.id, event.shiftKey || event.metaKey);
                    } else if (!selectedEdges.size && (key === 'Delete' || key === 'Backspace')) {
                      // 焦点在线上时，等待选中连线后再删除。
                      event.preventDefault();
                    }
                  },
                }
              : undefined,
        };
      }),
    [
      arranging,
      canvasEditable,
      displayedGraph.edges,
      selectFilteredWire,
      selectedEdges,
      showSelectedWiresOnly,
      visibleWireIds,
    ],
  );
  const previewNode = preview && graph.nodes.find(({ id }) => id === preview.id);
  const previewMaterial = previewNode && materialFor(previewNode, currentData);
  const editingText = preview?.editText && canvasEditable && previewNode?.kind === 'text';
  function restorePreviewFocus() {
    if (preview?.trigger.isConnected) preview.trigger.focus({ preventScroll: true });
  }
  const editSource =
    mediaEdit && canvasEditable && graph.nodes.find((node) => node.id === mediaEdit.id);
  function restoreMediaFocus() {
    const target = mediaEdit?.trigger.isConnected ? mediaEdit.trigger : scene.current;
    target?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (assistantOpen && assistantHeading && (mobile || focusAssistantOnOpen.current)) {
      assistantHeading.focus({ preventScroll: true });
      focusAssistantOnOpen.current = false;
    }
  }, [assistantOpen, assistantHeading, mobile]);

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
    const headerPanels = '.tv-document-layout > *, .tv-banner';
    const measure = () => {
      const topBounds = top.getBoundingClientRect();
      const bottomHeight = bottom.offsetHeight;
      const sidebar = locatorPanel.current?.getBoundingClientRect();
      if (sidebar?.width) {
        // 左栏只为与其横向重叠的底部工具留位，小地图和导航条各自按实宽计算。
        const floor = bottom.getBoundingClientRect().bottom;
        let availableBottom = floor;
        for (const tool of bottom.querySelectorAll(':scope > :not(nav), :scope > nav > *')) {
          const bounds = tool.getBoundingClientRect();
          if (bounds.height && bounds.left < sidebar.right && bounds.right > sidebar.left)
            availableBottom = Math.min(availableBottom, bounds.top);
        }
        top.style.setProperty('--tv-sidebar-clearance', floor - availableBottom + 'px');
      }
      const topPanels = [...top.querySelectorAll(headerPanels)]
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
    if (locatorPanel.current) observer.observe(locatorPanel.current);
    top.querySelectorAll(headerPanels).forEach((panel) => {
      observer.observe(panel);
    });
    measure();
    return () => observer.disconnect();
  }, [compactSequence, editable, locatorOpen, sidePanel, mobile]);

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
      const viewport = fitGraphViewport(displayedGraph, frame, arrangementSize, arrangeSelection);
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

  async function expandResults(id: string, output: TvOutput) {
    if (!canvasEditable || expanding.current) return;
    expanding.current = true;
    setExpansionPending(true);
    setError(id, '');
    try {
      await document.expandResults(id, output.id);
      if (output.executionId) revealResults.current = { executionId: output.executionId };
    } catch (error) {
      setError(id, error instanceof Error ? error.message : t('tv.expandFailed'));
    } finally {
      expanding.current = false;
      setExpansionPending(false);
    }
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

  function rememberWorkflow(workflow: Workflow) {
    setWorkflows((prior) =>
      prior[workflow.versionId] === workflow ? prior : { ...prior, [workflow.versionId]: workflow },
    );
  }

  // 移向工具侧栏时，悬停播放器已卸载。仅保留当前节点最近预览的那份素材的位置。
  function rememberVideoPosition({ target }: SyntheticEvent) {
    if (!(target instanceof HTMLVideoElement) || !target.currentSrc) return;
    const id = target.closest('.tv-preview')
      ? previewNode?.id
      : target
          .closest('.tv-material-body[data-kind="video"]')
          ?.closest<HTMLElement>('.react-flow__node')?.dataset.id;
    if (id) videoPositions.current.set(id, { src: target.currentSrc, time: target.currentTime });
  }

  function openMediaEdit(edit: NodeMediaEdit) {
    const element = scene.current?.querySelector(
      `.react-flow__node[data-id="${CSS.escape(edit.id)}"]`,
    );
    pauseMedia(edit.trigger.closest('[role="dialog"]'));
    pauseMedia(element);
    if (
      edit.start?.kind === 'frame' &&
      edit.start.at === 'current' &&
      edit.source.kind === 'video'
    ) {
      const saved = videoPositions.current.get(edit.id);
      if (saved?.src === new URL(edit.source.src, window.location.href).href) {
        setMediaEdit({ ...edit, start: { ...edit.start, time: saved.time } });
        return;
      }
    }
    setMediaEdit(edit);
  }

  async function saveMediaEdit(source: TvNode, files: EditedFile[], mode: EditSaveMode) {
    const kind = files[0] && fileKind(files[0].file);
    // 顺序预览没有输出端口，导出的成片独立放在时间轴节点旁。
    const sourceId = source.kind === 'sequence' ? undefined : source.id;
    if (!kind || (mode === 'replace' && (kind !== source.kind || files.length !== 1)))
      throw new Error(t('mediaEdit.saveFailed'));
    const texts =
      kind === 'text' ? await Promise.all(files.map(({ file }) => file.text())) : undefined;
    if (texts?.some((text) => text.length > maxTextLength)) throw new Error(t('tv.textTooLong'));
    // 文本节点直接保存正文，其余媒体引用当前空间中上传的素材。
    const assets = texts ? [] : await library.saveEdited(files);
    if (!texts && assets.length !== files.length) return;
    assets.forEach(rememberAsset);
    const contents = files.map((_, i) =>
      texts ? { text: texts[i], assetId: null } : { assetId: assets[i].id },
    );
    if (mode === 'replace') {
      setNode(source.id, (node) => ({ ...node, ...contents[0], activeOutput: 'input' }));
      selectNode(source.id);
    } else {
      const pos = absolutePosition(source, graph.nodes);
      const nodes = contents.map((content) => ({
        ...makeNode(kind, pos),
        ...content,
        activeOutput: 'input' as const,
      }));
      const sizes = nodes.map((node, i) =>
        nodeSize(node, texts ? { text: texts[i] } : { item: assets[i], output: false }),
      );
      const cellWidth = Math.max(...sizes.map((s) => s.width)) + nodeGap;
      const cellHeight = Math.max(...sizes.map((s) => s.height)) + nodeGap;
      const left = Math.min(...files.map((f) => f.column));
      const top = Math.min(...files.map((f) => f.row));
      const origin = openNodePosition(
        { x: pos.x + displayedSize(source).width + nodeGap, y: pos.y },
        {
          width: cellWidth * (1 + Math.max(...files.map((f) => f.column)) - left) - nodeGap,
          height: cellHeight * (1 + Math.max(...files.map((f) => f.row)) - top) - nodeGap,
        },
      );
      const placed = nodes.map((node, i) => ({
        ...node,
        x: origin.x + (files[i].column - left) * cellWidth,
        y: origin.y + (files[i].row - top) * cellHeight,
      }));
      revealOnSelection.current = placed[0].id;
      insertNodes(placed, { sourceId });
    }
    setPreview(undefined);
  }

  function selectNode(id: string) {
    setSelected(new Set([id]));
    clearWireSelection();
  }

  function clearWireSelection() {
    setSelectedEdges((prior) => (prior.size ? new Set() : prior));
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
    clearWireSelection();
  }

  function deselectNode(id: string) {
    setSelected((current) => new Set([...current].filter((value) => value !== id)));
  }

  function shouldSnap() {
    return snapToGrid && !altPressed.current;
  }

  function insertNodes(
    nodes: TvNode[],
    {
      sourceId,
      successor,
      selectId = successor?.id ?? nodes[0]?.id,
      snap = shouldSnap(),
    }: TvInsertOptions & { successor?: TvNode } = {},
  ) {
    if (!canvasEditable || !nodes.length) return;
    const offset = snap ? gridOffset(nodes) : { x: 0, y: 0 };
    let inserted = false;
    document.changeGraph((graph) => {
      const next = insertTvNodes(graph, nodes, currentData, offset, sourceId);
      if (next === graph) return graph;
      // 反推文本和下游视频一起插入，撤销时也一起移除。
      const result = successor
        ? insertTvNodes(next, [successor], currentData, offset, nodes[0].id)
        : next;
      if (successor && result === next) return graph;
      inserted = true;
      return result;
    });
    if (inserted && selectId) selectNode(selectId);
  }

  function visibleArea() {
    const frame = scene.current?.getBoundingClientRect();
    if (!frame) throw new Error(t('tv.notFound'));
    const top = topOverlay.current?.offsetHeight ?? 0;
    const bottom = bottomOverlay.current?.offsetHeight ?? 0;
    const zoom = flow.getZoom();
    return {
      top,
      bottom,
      ...flow.screenToFlowPosition({ x: frame.left, y: frame.top + top }),
      width: frame.width / zoom,
      height: (frame.height - top - bottom) / zoom,
    };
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
    // 重新打开时隔离上个菜单退场期间记录的外部点击，避免松开拖线又关掉新菜单。
    setPickerKey((key) => key + 1);
    setInsertion({
      position: flow.screenToFlowPosition(point),
      anchor: { x: point.x - sceneRect.left, y: point.y - sceneRect.top },
      centerNode,
      freePlacement: altPressed.current,
      sourceId,
      workflow,
    });
  }

  function displayedSize(node: TvNode) {
    const current = flow.getInternalNode(node.id);
    const size = sizeForNode(node);
    return {
      width: current?.width ?? current?.measured.width ?? size.width,
      height: current?.height ?? current?.measured.height ?? size.height,
    };
  }

  function alignSelection(alignment: TvAlignment) {
    if (!canvasEditable) return;
    let outsideBounds = false;
    document.changeGraph((current) => {
      const aligned = alignTvGraph(current, selected, alignment, displayedSize, tvCoordinateLimit);
      outsideBounds = !aligned;
      return aligned ?? current;
    });
    setSceneError(outsideBounds ? t('tv.alignmentLimit') : '');
  }

  function restoreCanvas() {
    const canvas = scene.current;
    if (!canvas || !graph.nodes.length || !sameViewport(graph.viewport, flow.getViewport())) return;
    const { top, bottom, ...area } = visibleArea();
    if (area.width <= 0 || area.height <= 0 || flow.getIntersectingNodes(area).length) return;
    // 保存的视角在另一块屏幕上可能看不到任何节点。只适配这次打开，不改原构图。
    const viewport = fitGraphViewport(
      graph,
      { width: canvas.clientWidth, height: canvas.clientHeight, top, bottom },
      displayedSize,
    );
    if (!viewport) return;
    openingViewport.current = viewport;
    void flow.setViewport(viewport);
  }

  function fitCanvas() {
    if (arranging) {
      const frame = visibleArrangeFrame();
      const viewport =
        frame && fitGraphViewport(displayedGraph, frame, arrangementSize, arrangeSelection);
      if (viewport) void flow.setViewport(viewport);
      return;
    }
    void flow.fitView({
      duration: viewportDuration,
      padding: fitPadding(insets, graph.nodes),
    });
  }

  function zoomCanvas(action: TvZoomAction) {
    if (action === 'focusSelection') {
      if (!canFocusSelection) return false;
      fitNodes([...pickedGroups, ...memberNodes]);
    } else if (action === 'fit') {
      if (!nodes.length) return false;
      fitCanvas();
    } else {
      void flow[action]();
    }
    return true;
  }

  function fitNodes(targets: TvNode[]) {
    const panelHeight = (selector: string) =>
      mobile ? 0 : (scene.current?.querySelector<HTMLElement>(selector)?.offsetHeight ?? 0);
    void flow.fitView({
      nodes: targets,
      duration: viewportDuration,
      padding: fitPadding(
        {
          top: insets.top + panelHeight('.tv-node-actions'),
          bottom: insets.bottom + panelHeight('.tv-node-generation'),
        },
        targets,
      ),
    });
  }

  function openArrangement() {
    const canvas = scene.current;
    if (!editable || arranging || !canvas) return;
    arrangeCamera.current = { active: true };
    clearCanvasGesture();
    setSidePanel(undefined);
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
      viewport = fitGraphViewport(layout, frame, arrangementSize) ?? viewport;
      return { ...layout, viewport };
    });
    if (!applied) return;
    if (options.scope === 'all') clearSelection();
    closeArrangement(viewport);
  }

  function openNodePosition(point: XYPosition, size: typeof materialNodeSize) {
    return openTvPosition(graph, point, size, displayedSize);
  }

  function revealNode(target: TvNode, { center = false, nodeCaptionHeight = 0 } = {}) {
    const frame = scene.current?.getBoundingClientRect();
    if (!frame) return;
    const { x, y } = absolutePosition(target, graph.nodes);
    const { width, height } = displayedSize(target);
    const topLeft = flow.flowToScreenPosition({ x, y });
    const zoom = flow.getZoom();
    const locator = locatorPanel.current?.getBoundingClientRect();
    const gap =
      mobile && (target.kind === 'sequence' || nodeCaptionHeight > 0) ? toolbarGap : nodeGap;
    const leftSpace = (locator?.width && !mobile ? locator.right - frame.left : 0) + gap;
    const titleSpace =
      target.kind === 'group'
        ? groupTitleHeight
        : mobile && target.kind === 'sequence'
          ? captionHeight - gap
          : nodeCaptionHeight;
    const topSpace = (topOverlay.current?.offsetHeight ?? 0) + gap + titleSpace;
    // 定位时为触屏标题对称留白，防止标题与工具栏相撞后再次平移。
    const bottomSpace =
      (bottomOverlay.current?.offsetHeight ?? 0) + gap + (center && mobile ? titleSpace : 0);
    if (
      !center &&
      topLeft.x >= frame.left + leftSpace &&
      topLeft.y >= frame.top + topSpace &&
      topLeft.x + width * zoom <= frame.right - gap &&
      topLeft.y + height * zoom <= frame.bottom - bottomSpace
    )
      return;
    const nextZoom = Math.max(
      minTvZoom,
      Math.min(
        center ? Math.max(1, zoom) : zoom,
        (frame.width - leftSpace - gap) / width,
        (frame.height - topSpace - bottomSpace) / height,
      ),
    );
    const next = {
      x: (frame.width + leftSpace - gap) / 2 - (x + width / 2) * nextZoom,
      y: (frame.height + topSpace - bottomSpace) / 2 - (y + height / 2) * nextZoom,
      zoom: nextZoom,
    };
    void flow.setViewport(next, { duration: viewportDuration });
    return next;
  }

  function closeLocator() {
    setSidePanel(undefined);
    const trigger =
      promptPanel?.trigger ??
      (sidePanel === 'resources'
        ? resourceButton
        : sidePanel === 'tools'
          ? toolsButton
          : locatorButton
      ).current;
    trigger?.focus({ preventScroll: true });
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
    const caption = scene.current?.querySelector<HTMLElement>(
      '.react-flow__node.selected .tv-node-caption',
    );
    revealNode(node, { center: true, nodeCaptionHeight: mobile ? caption?.offsetHeight : 0 });
  }

  const revealSelectedNode = useEffectEvent(() => {
    if (!focused) return;
    if (revealOnSelection.current === focused.id) {
      revealOnSelection.current = undefined;
      if (focused.kind !== 'sequence') revealNode(focused);
      return;
    }
    if (!mobile || !showGeneration || locatorOpen || dragging || resizing) return;
    const card = scene.current?.querySelector('.react-flow__node.selected');
    const caption = card?.querySelector<HTMLElement>('.tv-node-caption');
    const panel = bottomOverlay.current?.querySelector('.tv-node-generation');
    if (!card || !caption || !panel || getComputedStyle(panel).visibility !== 'visible') return;
    const nodeBox = card.getBoundingClientRect();
    const panelBox = panel.getBoundingClientRect();
    const toolbar = topOverlay.current?.querySelector('.tv-node-actions');
    const underToolbar =
      toolbar &&
      nodeBox.top - caption.offsetHeight - toolbarGap < toolbar.getBoundingClientRect().bottom;
    if (
      underToolbar ||
      (nodeBox.right > panelBox.left &&
        nodeBox.left < panelBox.right &&
        nodeBox.top < panelBox.bottom &&
        nodeBox.bottom + toolbarGap > panelBox.top)
    ) {
      // 触屏点开素材时，避免把原来可点的相邻卡片推到下方控件背后。
      if (scene.current && panel.getAttribute('data-configured') === 'false') {
        const { top, bottom, ...area } = visibleArea();
        const zoom = flow.getZoom();
        const visible = flow
          .getIntersectingNodes(area, false)
          .filter(({ id, type }) => id !== focused.id && type !== 'group');
        if (visible.length) {
          void flow.fitView({
            nodes: [focused, ...visible],
            maxZoom: zoom,
            padding: {
              top: `${top + caption.offsetHeight + toolbarGap}px`,
              bottom: `${bottom + toolbarGap}px`,
              x: `${toolbarGap}px`,
            },
            duration: viewportDuration,
          });
          return;
        }
      }
      revealNode(focused, { nodeCaptionHeight: caption.offsetHeight });
    }
  });
  const revealSequence = useEffectEvent(() => {
    const bottom = bottomOverlay.current;
    if (!activeSequence) {
      const preview = revealedSequence.current?.viewport;
      revealedSequence.current = undefined;
      if (preview && sameViewport(preview, flow.getViewport()))
        void flow.setViewport(openingViewport.current ?? graph.viewport);
    } else if (
      revealedSequence.current?.id !== activeSequence.id &&
      topOverlay.current?.offsetHeight === insets.top &&
      bottom?.offsetHeight === insets.bottom &&
      bottom.querySelector('.tv-sequence-rail .timeline-editor')
    ) {
      const viewport = revealNode(activeSequence);
      revealedSequence.current = { id: activeSequence.id, viewport: mobile ? viewport : undefined };
    }
  });

  const fitExpandedResults = useEffectEvent(() => {
    if (studioFocus.current !== focused?.id) studioFocus.current = undefined;
    // 助手新建的生成节点未必被选中。只在本页看到任务从运行到成功时定位，重开画布沿用已存视野。
    const previous = activeResultTasks.current;
    activeResultTasks.current = new Set();
    for (const [id, task] of Object.entries(data.tasks)) {
      if (isTaskActive(task.status)) activeResultTasks.current.add(task.id);
      else if (
        task.status === 'succeeded' &&
        previous.has(task.id) &&
        (focused?.id === id ||
          graph.nodes.some((n) => n.id === id && n.parentId && n.resultArtifactId))
      )
        revealResults.current = { taskId: task.id };
    }
    const request = revealResults.current;
    if (!request || expansionPending || arranging || dragging || resizing) return;
    const tiles = expandedTiles(graph.nodes, data.outputs, (output) =>
      request.executionId
        ? output.executionId === request.executionId
        : output.taskId === request.taskId,
    );
    revealResults.current = undefined;
    if (tiles.length > 1) {
      const parent = tiles[0].parentId;
      const group = parent && graph.nodes.find((n) => n.id === parent);
      if (group && tiles.every((tile) => tile.parentId === parent)) {
        // 造型室关闭时自动定位的临时节点随整套结果切到组。用户自己选择的节点保持不变。
        if (studioFocus.current && tiles.some((tile) => tile.id === studioFocus.current)) {
          studioFocus.current = undefined;
          revealOnSelection.current = group.id;
          selectNode(group.id);
        } else fitNodes([group]);
        return;
      }
      const ids = new Set(tiles.map(({ id }) => id));
      const sources = graph.edges
        .filter(({ target }) => ids.has(target))
        .map(({ source }) => source);
      const visible = new Set([...ids, ...sources]);
      fitNodes(graph.nodes.filter(({ id }) => visible.has(id)));
    }
  });

  useLayoutEffect(() => {
    fitExpandedResults();
  }, [
    focused?.id,
    data.tasks,
    data.outputs,
    graph.nodes,
    expansionPending,
    arranging,
    dragging,
    resizing,
  ]);

  useLayoutEffect(() => {
    revealSelectedNode();
  }, [focused?.id, insets.top, insets.bottom]);
  useLayoutEffect(() => {
    revealSequence();
  }, [activeSequenceId, insets.top, insets.bottom]);

  function insertPrompt(
    text: string,
    name: string,
    drop?: XYPosition,
    source?: TvNode,
    forVideo = false,
  ) {
    if (text.length > maxTextLength) throw new Error(t('tv.textTooLong'));
    const position = source
      ? absolutePosition(source, graph.nodes)
      : (drop ?? flow.screenToFlowPosition(centerPoint()));
    if (source) position.x += displayedSize(source).width + nodeGap;
    chooseNode(
      'text',
      { position, sourceId: source?.id, centerNode: !source, freePlacement: !!drop },
      { text, name: Array.from(name).slice(0, 80).join('').trim(), forVideo },
    );
  }

  function chooseNode(
    kind: NodeKind,
    { position, centerNode, freePlacement, sourceId, workflow }: Omit<Insertion, 'anchor'>,
    preset?: { name: string; text: string; forVideo: boolean },
  ) {
    setInsertion(undefined);
    const source = sourceId && graph.nodes.find(({ id }) => id === sourceId);
    if (sourceId && (!source || !canConnectKinds(source.kind, kind))) return;
    const snap = shouldSnap() && !freePlacement;
    if (workflow && sourceId) {
      selectWorkflow(sourceId, workflow, true, kind, snap);
      return;
    }
    let node = makeNode(kind, position);
    if (preset) node = { ...node, name: preset.name, text: preset.text };
    const size = nodeSize(
      node,
      kind === 'sequence' && source ? materialFor(source, currentData) : undefined,
    );
    if (preset?.forVideo && sourceId) {
      const successor = makeNode('video', position);
      const targetSize = nodeSize(successor);
      const start = openNodePosition(position, {
        width: size.width + nodeGap + targetSize.width,
        height: Math.max(size.height, targetSize.height),
      });
      successor.x = start.x + size.width + nodeGap;
      successor.y = start.y;
      revealOnSelection.current = successor.id;
      insertNodes([{ ...node, ...start }], { sourceId, snap, successor });
      return;
    }
    if (centerNode) {
      const centered = { x: position.x - size.width / 2, y: position.y - size.height / 2 };
      node = { ...node, ...(sourceId ? clampPoint(centered) : openNodePosition(centered, size)) };
      if (!preset || !freePlacement) revealOnSelection.current = node.id;
    } else if (preset && sourceId) {
      node = { ...node, ...openNodePosition(position, size) };
      revealOnSelection.current = node.id;
    }
    insertNodes([node], { sourceId, snap });
  }

  function canRemove(id: string) {
    const task = data.tasks[id];
    return !task || !isTaskActive(task.status) || canCancelTask(task);
  }
  function deleteNodes(ids: string[], edgeIds: string[] = []) {
    if (!editable) return;
    if (!ids.every(canRemove)) {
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
    document.changeGraph((graph) =>
      wrapTvGroup(graph, group, members, displayedSize, mergedGroups),
    );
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
    snap = shouldSnap(),
  ) {
    const source = graph.nodes.find((node) => node.id === id);
    if (!source || !editable) return;
    const kind = createTarget ? (targetKind ?? workflow.outputKinds?.[0]) : source.kind;
    if (!kind) {
      showPicker(centerPoint(), true, id, workflow);
      return;
    }
    if (!isMaterialKind(source.kind) || kind === '3d' || !isMaterialKind(kind)) return;
    rememberWorkflow(workflow);
    if (!createTarget) {
      setNode(id, (node) =>
        node.workflow?.versionId === workflow.versionId
          ? node
          : { ...node, workflow: selectTvWorkflow(node, workflow) },
      );
      setError(id, '');
      return;
    }
    const origin = absolutePosition(source, graph.nodes);
    const sourceWidth = displayedSize(source).width;
    const target = makeNode(kind, { x: origin.x + sourceWidth + 104, y: origin.y });
    const size = nodeSize(target);
    const node = {
      ...target,
      ...openNodePosition(target, size),
      workflow: tvWorkflowChoice(workflow),
    };
    revealOnSelection.current = node.id;
    insertNodes([node], { sourceId: id, snap });
  }

  async function receiveFiles(
    files: File[],
    target?: TvNode,
    point = centerPoint(),
    snap = shouldSnap(),
  ) {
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
          material = { text: await readTextMaterial(file), assetId: null };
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
    if (added.length) insertNodes(added, { selectId: added.at(-1)?.id, snap });
  }

  function receiveText(text: string, position: XYPosition, target?: TvNode, snap = shouldSnap()) {
    if (!text.trim()) return;
    if (text.length > maxTextLength) {
      setSceneError(t('tv.textTooLong'));
    } else if (target?.kind === 'text') {
      setNode(target.id, (node) => ({ ...node, text, assetId: null, activeOutput: 'input' }));
    } else {
      const node = { ...makeNode('text', flow.screenToFlowPosition(position)), text };
      insertNodes([node], { snap });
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

  function startResourceDrag(event: React.DragEvent, item: TvDragItem) {
    event.dataTransfer.setData(resourceDragType, item.id);
    event.dataTransfer.effectAllowed = 'copy';
    draggedResource.current = item;
  }

  async function placeResource(item: TvResource, drop?: XYPosition) {
    const kind = item.media.kind;
    if (!canvasEditable || kind === '3d') return;
    const position = drop ?? flow.screenToFlowPosition(centerPoint());
    const node = makeNode(kind, position);
    if (kind === 'text') node.text = await readTextMaterial(item.media.src);
    else {
      const asset = 'taskId' in item ? await api.useArtifactInput(item.id) : item;
      rememberAsset(asset);
      node.assetId = asset.id;
    }
    const size = nodeSize(node, { item, output: 'taskId' in item });
    Object.assign(
      node,
      openNodePosition({ x: position.x - size.width / 2, y: position.y - size.height / 2 }, size),
    );
    if (mobile) closeLocator();
    if (!drop) revealOnSelection.current = node.id;
    insertNodes([node]);
    return node;
  }

  async function copyNode(source: TvNode) {
    const { x, y } = absolutePosition(source, graph.nodes);
    const snap = shouldSnap();
    try {
      const destination: TvNode = {
        ...source,
        ...clampPoint({ x: x + 32, y: y + 32 }),
        ...(await copyMaterial(source, materialFor(source, currentData))),
        id: createRequestId(),
        parentId: null,
        resultArtifactId: null,
        activeOutput: source.kind === 'sequence' ? null : 'input',
        workflow: source.workflow && { ...source.workflow, bindings: {} },
        sequenceClips: null,
      };
      insertNodes([destination], { snap });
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
    const destination = (origin: XYPosition) => ({
      x: origin.x + dx + offset,
      y: origin.y + dy + offset,
    });
    const correction = shouldSnap()
      ? gridOffset(
          nodes
            .filter(({ node }) => !ids.has(node.parentId ?? ''))
            .map(({ origin }) => destination(origin)),
        )
      : { x: 0, y: 0 };
    try {
      const copies = await Promise.all(
        nodes.map(async ({ node, origin, material }): Promise<TvNode> => {
          const parentId = ids.get(node.parentId ?? '') ?? null;
          const next = destination(origin);
          return {
            ...node,
            ...(parentId
              ? node
              : clampPoint({ x: next.x + correction.x, y: next.y + correction.y })),
            ...(await copyMaterial(node, material)),
            id: ids.get(node.id)!,
            parentId,
            resultArtifactId: null,
            activeOutput: node.kind === 'sequence' ? null : 'input',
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
              if (node.sequenceClips) {
                return {
                  ...node,
                  sequenceClips: node.sequenceClips.flatMap((clip) => {
                    const edge = edges.get(clip.edgeId);
                    return edge
                      ? [
                          {
                            ...clip,
                            id: clip.id === clip.edgeId ? edge.id : createRequestId(),
                            edgeId: edge.id,
                          },
                        ]
                      : [];
                  }),
                };
              }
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
              const promptReferences = Object.fromEntries(
                Object.entries(workflow.promptReferences ?? {}).map(([field, references]) => [
                  field,
                  Object.fromEntries(
                    Object.entries(references).map(([name, edge]) => [
                      name,
                      edges.get(edge)?.id ?? edge,
                    ]),
                  ),
                ]),
              );
              return { ...node, workflow: { ...workflow, bindings, promptReferences } };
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

  function resizeForGrid(gesture: ResizeGesture): ResizeGesture {
    const origin = resizeOrigin.current;
    const proposed = gesture.shapes[gesture.id];
    if (
      !shouldSnap() ||
      origin?.id !== gesture.id ||
      proposed?.width == null ||
      proposed.height == null
    )
      return gesture;
    const { x, y, width, height } = snapResize(
      origin.bounds,
      { ...(proposed.position ?? origin.bounds), width: proposed.width, height: proposed.height },
      origin.parent,
      origin.delta,
      origin.corner,
      origin.kind,
      origin.aspectRatio,
    );
    const dx = origin.bounds.x - x;
    const dy = origin.bounds.y - y;
    // 调整组边框时补偿成员的局部坐标，使画布上的成员保持原位。
    const children =
      dx || dy
        ? origin.children.map(
            ({ id, position }) =>
              [id, { position: { x: position.x + dx, y: position.y + dy } }] as const,
          )
        : [];
    return {
      id: gesture.id,
      shapes: {
        ...Object.fromEntries(children),
        [gesture.id]: { position: { x, y }, width, height },
      },
    };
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
      setResizing(resizeForGrid(next));
      if (!previous) selectNode(size.id);
      return true;
    }

    const end = changes.find((change) => change.type === 'dimensions' && change.resizing === false);
    if (end?.type !== 'dimensions') return false;
    const raw = activeResize.current;
    const gesture = raw && raw.id === end.id ? resizeForGrid(raw) : undefined;
    if (resizeOrigin.current?.id === end.id) resizeOrigin.current = undefined;
    if (!gesture) return false;

    activeResize.current = undefined;
    setResizing(undefined);
    document.changeGraph((graph) => {
      const nodes = graph.nodes.map((node) => {
        const shape = gesture.shapes[node.id];
        if (!shape) return node;
        const { x, y } = clampPoint(shape.position ?? node);
        const currentSize = sizeForNode(node);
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
      if (!arrangeCamera.current.active && drag.move(changes, shouldSnap())) setDragging(true);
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
    if (showSelectedWiresOnly && selectionChanges.some((change) => change.type === 'select'))
      clearWireSelection();
    if (updateResize(changes)) return;
    if (drag.move(changes.filter(isMoving), shouldSnap())) setDragging(true);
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
      const result = drag.finish(placed, shouldSnap());
      if (result.moving) setDragging(false);
      if (!moved(result.nodes) && result.moving) {
        const state = flowStore.getState();
        state.setNodes(state.nodes);
      }
    }
  }

  function connect(connection: Connection) {
    if (!canvasEditable || cancelledWire.current || !canConnect(graph, connection)) return;
    document.changeGraph((graph) => {
      if (!canConnect(graph, connection)) return graph;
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
    // 窄屏时间轴会临时收起工具栏。只跳过自动居中，手动平移和缩放照常保存。
    const preview = revealedSequence.current;
    if (preview?.viewport && sameViewport(next, preview.viewport)) return;
    if (preview) preview.viewport = undefined;
    if (openingViewport.current && sameViewport(next, openingViewport.current)) return;
    const { active, restored } = arrangeCamera.current;
    if (
      !editable ||
      active ||
      (restored && (sameViewport(next, restored) || !sameViewport(next, flow.getViewport())))
    )
      return;
    if (restored) arrangeCamera.current = { active: false };
    openingViewport.current = undefined;
    const position = clampPoint(next);
    // 定位大分组时动画插值可能略过缩放下限，避免连带阻止本次画布保存。
    const viewport = { ...position, zoom: Math.max(minTvZoom, Math.min(maxTvZoom, next.zoom)) };
    document.changeViewport((current) => (sameViewport(current, viewport) ? current : viewport));
  }

  function fromAssistant(event: Event) {
    return (
      assistantOpen &&
      (mobile ||
        event.target === assistantTrigger.current ||
        (event.target instanceof Element && !!event.target.closest('.tv-assistant')))
    );
  }

  function fromLocator(event: Event) {
    return event.target instanceof Node && locatorPanel.current?.contains(event.target);
  }

  const press = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || hasDialog()) return;
    if (fromAssistant(event)) {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        closeAssistant();
      }
      return;
    }
    const shortcut = (event.metaKey || event.ctrlKey) && !event.altKey;
    const typing = acceptsTyping(event);
    const zoomAction = tvZoomShortcut(event);
    if (
      zoomAction &&
      !typing &&
      !event.isComposing &&
      (event.target === window.document.body ||
        (event.target instanceof Element &&
          event.target.closest('.tv-editor-top, .tv-scene, .tv-canvas-navigation')))
    ) {
      if (zoomCanvas(zoomAction)) event.preventDefault();
      return;
    }
    if (arrangement) {
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        closeArrangement(arrangement.snapshot.viewport);
      }
      return;
    }
    const inLocator = fromLocator(event);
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
    if (event.key === 'Delete' || event.key === 'Backspace') {
      const wires = [...selectedEdges].filter((id) => visibleWireIds?.has(id) ?? true);
      const nodes = showSelectedWiresOnly && selectedEdges.size ? [] : [...selected];
      if (!nodes.length && !wires.length) {
        clearWireSelection();
        return;
      }
      event.preventDefault();
      deleteNodes(nodes, wires);
    }
  });
  const copy = useEffectEvent((event: ClipboardEvent) => {
    if (
      event.defaultPrevented ||
      !canvasEditable ||
      !picked.length ||
      !event.clipboardData ||
      fromAssistant(event) ||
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
      fromAssistant(event) ||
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

  const updateSnapOverride = useEffectEvent((alt: boolean) => {
    if (altPressed.current === alt) return;
    altPressed.current = alt;
    if (!snapToGrid) return;
    drag.setSnapping(!alt);
    const resize = activeResize.current;
    if (resize) setResizing(resizeForGrid(resize));
  });

  useEffect(() => {
    function release(event: KeyboardEvent) {
      if (event.key === 'Control') setHeld((prior) => ({ ...prior, ctrl: false }));
      if (event.code === 'Space') setHeld((prior) => ({ ...prior, space: false }));
    }
    const watchAlt = (event: KeyboardEvent) => updateSnapOverride(event.altKey);
    const clear = () => {
      setHeld({ ctrl: false, space: false });
      updateSnapOverride(false);
    };
    window.addEventListener('keydown', watchAlt, true);
    window.addEventListener('keyup', watchAlt, true);
    window.addEventListener('keydown', press);
    window.addEventListener('keyup', release);
    window.addEventListener('blur', clear);
    window.addEventListener('copy', copy);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('keydown', watchAlt, true);
      window.removeEventListener('keyup', watchAlt, true);
      window.removeEventListener('keydown', press);
      window.removeEventListener('keyup', release);
      window.removeEventListener('blur', clear);
      window.removeEventListener('copy', copy);
      window.removeEventListener('paste', paste);
    };
  }, []);

  const actions =
    arranging || filteredWireSelected ? null : focused ? (
      <NodeActions key={focused.id} node={focused} members={memberNodes} />
    ) : editable && picked.length > 1 ? (
      <TvSelectionActions
        members={memberNodes}
        onGroup={canGroup ? groupSelection : undefined}
        onUngroup={pickedGroups.length ? ungroupSelection : undefined}
        alignmentCount={alignmentSelection(picked).length}
        onAlign={alignSelection}
        onDelete={() => deleteNodes(picked.map(({ id }) => id))}
      />
    ) : null;
  const pickerTitle = t(
    pickerInsertion?.workflow
      ? 'tv.chooseOutputNode'
      : pickerInsertion?.sourceId
        ? 'tv.chooseConnectedNode'
        : 'tv.chooseNode',
  );
  const pickerSource = pickerInsertion?.sourceId
    ? graph.nodes.find(({ id }) => id === pickerInsertion.sourceId)
    : undefined;
  const scriptSetup =
    scriptSetupOpen && canvasEditable
      ? (assistant: AssistantComposer) => (
          <Suspense fallback={null}>
            <ScriptSetup
              key={data.id}
              assistant={assistant}
              close={(sent) => {
                setScriptSetupOpen(false);
                if (sent) openAssistant();
              }}
              restoreFocus={(sent) =>
                (sent ? assistantHeading : (toolsButton.current ?? scene.current))?.focus({
                  preventScroll: true,
                })
              }
            />
          </Suspense>
        )
      : undefined;

  return (
    <TvEditorContext.Provider
      value={{
        promptPanel: {
          owner: promptPanel?.id,
          host: promptHost,
          setPanel: setSidePanel,
          startDrag: startResourceDrag,
        },
        graph,
        data: currentData,
        editable: canvasEditable,
        defaultWorkflows: defaultWorkflows.data?.defaults,
        loadingDefaultWorkflows: defaultWorkflows.isLoading,
        previewNode: openPreview,
        editMedia: openMediaEdit,
        locateNode,
        rememberAsset,
        rememberWorkflow,
        expandResults,
        selectWorkflow,
        setNode,
        insertNodes,
        changeGraph: document.changeGraph,
        canRemove,
        generated: data.generated,
        displayedSize,
        visibleArea,
        measureText: (text, width) => {
          if (!scene.current) throw new Error(t('tv.notFound'));
          return promptNodeSize(text, width, scene.current);
        },
        receiveFiles,
        copyNode,
        deleteNodes,
        deleteEdge: (id) => deleteNodes([], [id]),
        fitGroup,
        ungroupNodes,
        flush: document.flush,
        refresh: async () => (await document.query.refetch()).data,
        waitForTasks: document.waitForTasks,
        setError,
      }}
    >
      <main
        inert={mobile && assistantOpen}
        className="tv-editor"
        onTimeUpdateCapture={rememberVideoPosition}
        onPauseCapture={rememberVideoPosition}
        onDragEnd={() => {
          draggedResource.current = null;
          setDropping(false);
        }}
        data-arranging={arranging}
        data-resizing={!!resizing}
        data-dragging={dragging || undefined}
        data-pending-connection={!!insertion?.sourceId}
      >
        <Collapsible.Root open={locatorOpen} asChild>
          <div className="tv-editor-top" ref={topOverlay}>
            <TvEditorToolbar
              tv={data}
              document={document}
              selecting={selecting}
              canArrange={graph.nodes.length > 1 && !resizing && !dragging}
              arranging={arranging}
              onDismissSequence={
                compactSequence
                  ? () => {
                      clearSelection();
                      scene.current?.focus({ preventScroll: true });
                    }
                  : undefined
              }
              addButton={addButton}
              arrangeButton={arrangeButton}
              locatorButton={locatorButton}
              resourceButton={resourceButton}
              toolsButton={toolsButton}
              panel={typeof sidePanel === 'string' ? sidePanel : undefined}
              onPanel={setSidePanel}
              onAdd={() => showPicker(centerPoint(), true)}
              assistantTrigger={assistantTrigger}
              assistant={
                assistantAvailable
                  ? {
                      open: assistantOpen,
                      toggle: assistantOpen ? closeAssistant : openAssistant,
                    }
                  : undefined
              }
              onPrompt={canvasEditable ? insertPrompt : undefined}
              onArrange={openArrangement}
              onTool={(tool) => {
                setTool(tool);
                scene.current?.focus({ preventScroll: true });
              }}
            />
            {(document.failure || sceneError || document.query.error) && (
              <div className="ui-floating tv-banner form-error" role="alert">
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
            {mobile && actions && !activeSequence && (
              <div className="tv-docked-node-panel ui-toolbar" hidden={locatorOpen}>
                {actions}
              </div>
            )}
            {promptPanel && !mobile ? (
              <Collapsible.Content
                ref={locatorPanel}
                className="tv-locator ui-floating tv-prompt-panel"
              >
                <div ref={setPromptHost} />
              </Collapsible.Content>
            ) : sidePanel === 'tools' && canvasEditable ? (
              <TvMediaTools
                onScript={() => setScriptSetupOpen(true)}
                onStudio={() => setStudioOpen(true)}
                panelRef={locatorPanel}
                trigger={toolsButton}
                selection={picked}
                onRemove={deselectNode}
                mobile={mobile}
                onClose={closeLocator}
                addAsset={placeResource}
              />
            ) : sidePanel === 'resources' ? (
              <TvResources
                onStudio={() => {
                  closeLocator();
                  setStudioOpen(true);
                }}
                panelRef={locatorPanel}
                onClose={closeLocator}
                onAdd={
                  canvasEditable
                    ? async (item) => {
                        await placeResource(item);
                      }
                    : undefined
                }
                onDrag={(event, item) =>
                  startResourceDrag(event, {
                    id: item.id,
                    place: (position) =>
                      void placeResource(item, position).catch((error: unknown) =>
                        setSceneError(
                          error instanceof Error ? error.message : t('tv.uploadFailed'),
                        ),
                      ),
                  })
                }
              />
            ) : (
              <TvNodeLocator
                data={currentData}
                nodes={graph.nodes}
                selected={selected}
                open={locatorOpen}
                mobile={mobile}
                panelRef={locatorPanel}
                onLocate={locateNode}
                onClose={closeLocator}
              />
            )}
          </div>
        </Collapsible.Root>
        <section
          className="tv-scene"
          aria-label={t('canvasView.label')}
          ref={scene}
          tabIndex={-1}
          data-drop={dropping}
          data-multi-selection={!arranging && picked.length > 1}
          onPointerDownCapture={(event) => {
            altPressed.current = event.altKey;
          }}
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
              !event.dataTransfer.types.some(
                (type) => type === 'Files' || type === 'text/plain' || type === resourceDragType,
              )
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
            if (event.dataTransfer.types.includes(resourceDragType)) {
              event.preventDefault();
              const item = draggedResource.current;
              draggedResource.current = null;
              if (item && item.id === event.dataTransfer.getData(resourceDragType))
                item.place(flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
              return;
            }
            const files = Array.from(event.dataTransfer.files);
            const text = event.dataTransfer.getData('text/plain');
            if (!files.length && !text.trim()) return;
            event.preventDefault();
            const id =
              event.target instanceof Element
                ? event.target.closest('.react-flow__node')?.getAttribute('data-id')
                : undefined;
            const target = graph.nodes.find((node) => node.id === id && isMaterialKind(node.kind));
            const point = { x: event.clientX, y: event.clientY };
            const snap = snapToGrid && !event.altKey;
            if (files.length) void receiveFiles(files, target, point, snap);
            else receiveText(text, point, target, snap);
          }}
        >
          <TvSequenceContext.Provider
            value={{ activeSequenceId, sequenceClips, mountSequencePreview }}
          >
            <TvMaterialContext.Provider value={materials}>
              <TvArrangementFlow
                previewLayout={
                  arrangeSelection && viewportDuration ? displayedGraph.nodes : undefined
                }
                className="tv-flow"
                data-grid-style={gridStyle}
                data-snap-to-grid={snapToGrid}
                data-show-node-captions={showNodeCaptions}
                nodes={nodes}
                edges={edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                proOptions={canvasProOptions}
                defaultEdgeOptions={edgeOptions}
                defaultViewport={graph.viewport}
                onInit={restoreCanvas}
                minZoom={minTvZoom}
                maxZoom={maxTvZoom}
                onNodesChange={nodesChanged}
                onNodeClick={showSelectedWiresOnly ? clearWireSelection : undefined}
                onNodeDrag={
                  mobile
                    ? (_, node) => {
                        // 窄屏点按在松手时选中，拖动则在首次移动时沿用画布的选区规则。
                        const store = flowStore.getState();
                        if (!store.nodeLookup.get(node.id)?.selected)
                          store.addSelectedNodes([node.id]);
                      }
                    : undefined
                }
                onSelectionStart={clearWireSelection}
                onEdgesChange={(changes) => {
                  if (!arrangeCamera.current.active && !flowStore.getState().userSelectionRect)
                    setSelectedEdges((prior) => updateSelection(prior, changes));
                }}
                onMoveEnd={saveViewport}
                onPaneClick={() => setInsertion(undefined)}
                onConnect={connect}
                onClickConnectStart={() => {
                  cancelledWire.current = false;
                }}
                onConnectStart={(event, { handleType }) => {
                  cancelledWire.current = false;
                  wireStart.current = handleType === 'source' ? eventPoint(event) : undefined;
                }}
                onConnectEnd={finishConnection}
                isValidConnection={(edge) => canConnect(graph, edge)}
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
                selectNodesOnDrag={!mobile}
                nodeDragThreshold={0}
                connectionLineType={ConnectionLineType.Bezier}
                elevateNodesOnSelect={false}
                autoPanOnNodeDrag={false}
                autoPanOnNodeFocus={false}
              >
                {gridStyle !== 'blank' && (
                  <CanvasGrid gridStyle={gridStyle} gap={snapToGrid ? tvGridStep : undefined} />
                )}
                {insertion?.sourceId && (
                  <PendingConnection sourceId={insertion.sourceId} position={insertion.position} />
                )}
                {!mobile && actions && (
                  <DesktopNodePanels
                    key={focused?.id ?? 'selection'}
                    nodeIds={picked.map(({ id }) => id)}
                    resultIds={resultPeers.map(({ id }) => id)}
                    hasCaption={!!focused || pickedGroups.length > 0}
                    isMaterialNode={!!focused && focused.kind !== 'group'}
                    actions={actions}
                    generation={showGeneration && <NodeGenerationPanel node={focused} />}
                    insets={insets}
                  />
                )}
              </TvArrangementFlow>
            </TvMaterialContext.Provider>
          </TvSequenceContext.Provider>
          {!nodes.length && editable && (
            <div className="tv-empty-canvas">{t(mobile ? 'tv.emptyMobile' : 'tv.emptyCanvas')}</div>
          )}
          <Popover.Root
            key={pickerKey}
            open={!!insertion}
            onOpenChange={(open) => {
              if (!open) setInsertion(undefined);
            }}
          >
            <Popover.Anchor asChild>
              <span
                aria-hidden="true"
                className="tv-add-anchor"
                style={{ left: pickerInsertion?.anchor.x, top: pickerInsertion?.anchor.y }}
              />
            </Popover.Anchor>
            <Popover.Portal>
              <Popover.Content
                className="ui-menu tv-node-menu"
                inert={!insertion}
                aria-label={pickerTitle}
                side="bottom"
                align="start"
                onEscapeKeyDown={clearSelection}
                sideOffset={4}
                collisionPadding={12}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  clearPickerInsertion();
                  const page = window.document;
                  if (page.activeElement === page.body && !page.querySelector('.tv-node-menu')) {
                    addButton.current?.focus({ preventScroll: true });
                  }
                }}
              >
                <h2>{pickerTitle}</h2>
                {kinds
                  .filter((kind) =>
                    pickerInsertion?.workflow
                      ? isMaterialKind(kind)
                      : !pickerInsertion?.sourceId ||
                        (pickerSource && canConnectKinds(pickerSource.kind, kind)),
                  )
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
          {preview && !preview.editText && previewNode && previewMaterial && (
            <TvPreviewDialog
              download={'item' in previewMaterial}
              {...('text' in previewMaterial
                ? { text: previewMaterial.text }
                : { item: previewMaterial.item })}
              title={materialLabel(previewNode, previewMaterial)}
              actions={
                canvasEditable && (
                  <NodeEditActions
                    node={previewNode}
                    material={previewMaterial}
                    previewTrigger={preview.trigger}
                  />
                )
              }
              restoreFocus={restorePreviewFocus}
              onClose={() => setPreview(undefined)}
            />
          )}
          <Dialog.Root
            open={!!editingText}
            onOpenChange={(open) => {
              if (!open) setPreview(undefined);
            }}
          >
            <DialogPresence>
              {editingText && previewNode && (
                <NodeTextEditor
                  key={previewNode.id}
                  node={previewNode}
                  material={previewMaterial}
                  mobile={mobile}
                  close={() => setPreview(undefined)}
                  restoreFocus={restorePreviewFocus}
                />
              )}
            </DialogPresence>
          </Dialog.Root>
          <Dialog.Root
            open={!!mediaEdit && !!editSource}
            onOpenChange={(open) => {
              if (!open) setMediaEdit(undefined);
            }}
          >
            <DialogPresence>
              {mediaEdit &&
                editSource &&
                (mediaEdit.start?.kind === 'describe' ||
                mediaEdit.start?.kind === 'describeVideo' ? (
                  <TvMediaPrompt
                    key={mediaEdit.id}
                    edit={mediaEdit}
                    restoreFocus={restoreMediaFocus}
                    save={(text, name, forVideo) => {
                      insertPrompt(text, name, undefined, editSource, forVideo);
                      setMediaEdit(undefined);
                    }}
                  />
                ) : (
                  <MediaEditContent
                    key={mediaEdit.id}
                    source={mediaEdit.source}
                    mediaStart={mediaEdit.start?.kind === 'shots' ? undefined : mediaEdit.start}
                    videoTool={
                      mediaEdit.start?.kind === 'shots'
                        ? {
                            title: t('tv.shots'),
                            component: TvShotAnalysis,
                            props: {
                              sourceId: editSource.id,
                              reveal: (id: string) => {
                                revealOnSelection.current = id;
                                selectNode(id);
                              },
                            },
                          }
                        : undefined
                    }
                    canvasTarget={async () => ({
                      tvId: (await document.flush()).id,
                      nodeId: editSource.id,
                    })}
                    onSave={(files, mode) => saveMediaEdit(editSource, files, mode)}
                    close={() => setMediaEdit(undefined)}
                    restoreFocus={restoreMediaFocus}
                  />
                ))}
            </DialogPresence>
          </Dialog.Root>
        </section>
        <div className="tv-editor-bottom" ref={bottomOverlay}>
          {activeSequence && (
            <Suspense fallback={null}>
              <TvSequenceTimeline
                key={activeSequence.id}
                node={activeSequence}
                onSave={(file) => saveMediaEdit(activeSequence, [file], 'create')}
                mobile={mobile}
                clips={sequenceClips.get(activeSequence.id)}
                preview={
                  sequencePreview?.id === activeSequence.id ? sequencePreview.element : undefined
                }
              />
            </Suspense>
          )}
          {mobile && focused && showGeneration && (
            <div className="tv-docked-node-panel" hidden={locatorOpen}>
              <NodeGenerationPanel key={focused.id} node={focused} />
            </div>
          )}
          <TvCanvasNavigation
            document={document}
            hasNodes={nodes.length > 0}
            canFocusSelection={canFocusSelection}
            editable={canvasEditable}
            compact={compactSequence}
            viewportDuration={arranging ? 0 : viewportDuration}
            onZoomCommand={zoomCanvas}
            onRevealMap={mobile && locatorOpen ? () => setSidePanel(undefined) : undefined}
            onEscape={arranging || activeSequence ? undefined : clearSelection}
            settings={
              arranging
                ? undefined
                : {
                    ...preferences,
                    onChange: (key, value) => {
                      setPreference(key, value);
                      if (key === 'showSelectedWiresOnly') clearWireSelection();
                    },
                  }
            }
          />
        </div>
        {arrangement && (
          <TvArrangePanel
            options={arrangement.options}
            view={arrangement.view}
            total={graph.nodes.length}
            selectionCount={arrangement.snapshot.selected.size}
            canRearrangeGroupMembers={baseNodes.some(({ data }) => (data.memberCount ?? 0) > 1)}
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
      {studioOpen && canvasEditable && (
        <Suspense fallback={null}>
          <CharacterStudio
            key={data.id}
            selection={picked}
            place={placeResource}
            close={(id) => {
              setStudioOpen(false);
              if (id) {
                studioFocus.current = id;
                revealOnSelection.current = id;
                selectNode(id);
              }
            }}
          />
        </Suspense>
      )}
      {!assistantAvailable && scriptSetup?.({ error: t('tv.describeUnavailable') })}
      {assistantAvailable && (preferences.assistantOpen || scriptSetup) && (
        <Suspense fallback={<AssistantFrame hidden={!assistantOpen} close={closeAssistant} />}>
          <Assistant
            compose={scriptSetup}
            hidden={!assistantOpen}
            headingRef={setAssistantHeading}
            selection={picked}
            close={closeAssistant}
            remove={deselectNode}
            locate={(id) => {
              const target = picked.find((item) => item.id === id);
              if (!target) return;
              if (mobile) {
                flushSync(() => setLocatingFromAssistant(true));
                assistantTrigger.current?.focus({ preventScroll: true });
              }
              revealNode(target, { center: true });
            }}
          />
        </Suspense>
      )}
    </TvEditorContext.Provider>
  );
}
