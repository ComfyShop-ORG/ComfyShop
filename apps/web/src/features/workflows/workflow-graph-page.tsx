import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Link, useParams, useSearchParams } from 'react-router';
import {
  ArrowLeftIcon,
  Cross2Icon,
  MagnifyingGlassIcon,
  QuestionMarkCircledIcon,
} from '@radix-ui/react-icons';
import { Button, IconButton, Popover, SearchField } from '@comfyshop/ui';
import type { Workflow } from '@comfyshop/api-client';
import {
  BaseEdge,
  getNodesBounds,
  getViewportForBounds,
  Handle,
  MarkerType,
  NodeToolbar,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStore,
  useStoreApi,
  useViewport,
} from '@xyflow/react';
import type { DefaultEdgeOptions, EdgeProps, NodeProps, OnNodesChange, Rect } from '@xyflow/react';
import {
  CanvasGrid,
  CanvasMiniMap,
  CanvasMiniMapToggle,
  canvasProOptions,
  CanvasZoomControls,
  FitCanvasButton,
} from '../../components/canvas-navigation';
import { t } from '../../app/i18n';
import { useMediaQuery } from '../../app/use-media-query';
import { useWorkflowDetail, useWorkspace } from '../../app/use-workspace';
import { scopedWorkflowPath, workflowPath } from '../../app/workflow-route';
import { workspaceKey } from '../../app/workspace-scope';
import { missingComfyCatalog } from '../../data/machine-option';
import { useRunMachines } from './use-run-machines';
import { workflowFormKey, workflowFormQuery } from './workflow-form-query';
import {
  applyFormLabels,
  blockPadding,
  nodeHeader,
  previewRows,
  readWorkflowGraph,
  rowHeight,
  workflowGraphBounds,
  workflowWirePath,
} from './workflow-graph';
import type { GraphEdge, GraphNode, WorkflowGraph } from './workflow-graph';
import '@xyflow/react/dist/base.css';
import '../../styles/tv.css';
import '../../styles/workflow-graph.css';

const normalMinZoom = 0.02;
const maxZoom = 4;
const arrow = { type: MarkerType.ArrowClosed, width: 12, height: 12 };
const selectedArrow = { ...arrow, color: 'var(--color-accent-ink)' };
const edgeOptions: DefaultEdgeOptions = {
  selectable: false,
  markerEnd: { ...arrow, color: 'var(--color-muted)' },
};
const blockSpacing = { paddingBlock: blockPadding };
const rowSize = { height: rowHeight };
type Selection = { nodeId: string; field?: string };

function fitPadding({ top, bottom }: { top: number; bottom: number }) {
  return { x: 0.16, top: `${top + 12}px`, bottom: `${bottom + 12}px` } as const;
}

function NodeCard({ data }: NodeProps<GraphNode>) {
  return (
    <article className="workflow-graph-node" data-node-id={data.sourceId}>
      <header style={{ height: nodeHeader }}>
        <div>
          <strong title={data.title}>{data.title}</strong>
          <code title={data.sourceId}>#{data.sourceId}</code>
        </div>
        {data.title !== data.kind && <small title={data.kind}>{data.kind}</small>}
      </header>
      {(data.inputs.length > 0 || data.outputs.length > 0) && (
        <div className="workflow-graph-ports" style={blockSpacing}>
          {(['inputs', 'outputs'] as const).map((side) => {
            const output = side === 'outputs';
            return (
              <div key={side} data-output={output}>
                {data[side].map(({ id, label }, index) => (
                  <div key={id} style={rowSize}>
                    <Handle
                      className="workflow-graph-handle"
                      id={id}
                      type={output ? 'source' : 'target'}
                      position={output ? Position.Right : Position.Left}
                      isConnectable={false}
                      style={{ top: nodeHeader + blockPadding + (index + 0.5) * rowHeight }}
                      aria-hidden="true"
                    />
                    <span title={label}>{label}</span>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}
      {data.parameters.length > 0 && (
        <dl className="workflow-graph-preview-values" style={blockSpacing}>
          {data.parameters.slice(0, previewRows).map(({ key, label, value }) => (
            <div key={key} style={rowSize}>
              <dt title={label}>{label}</dt>
              <dd>{value.slice(0, 160) || t('recordedInputs.emptyText')}</dd>
            </div>
          ))}
        </dl>
      )}
    </article>
  );
}

const nodeTypes = { workflow: NodeCard };

function WorkflowWire({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  data,
  markerEnd,
  style,
}: EdgeProps<GraphEdge>) {
  const path = workflowWirePath({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, data);
  return <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />;
}

const edgeTypes = { workflow: WorkflowWire };

function GraphToolbar({
  title,
  version,
  graph,
  back,
  children,
}: {
  title: string;
  version?: number;
  graph?: WorkflowGraph;
  back: string;
  children?: ReactNode;
}) {
  return (
    <header className="workflow-graph-toolbar ui-toolbar">
      <div className="tv-editor-identity ui-glass ui-floating">
        <IconButton asChild label={t('workflowGraph.back')}>
          <Link to={back}>
            <ArrowLeftIcon aria-hidden="true" />
          </Link>
        </IconButton>
        <div className="workflow-graph-identity">
          <h1 title={title}>{title}</h1>
          {version !== undefined && <span className="workflow-graph-version">v{version}</span>}
          {graph && (
            <span className="workflow-graph-count">
              {t('workflowGraph.summary', graph.nodes.length, graph.edges.length)}
            </span>
          )}
        </div>
      </div>
      {children && <div className="tv-editor-tools ui-glass ui-floating">{children}</div>}
    </header>
  );
}

function GraphLocator({
  graph,
  trigger,
  onLocate,
}: {
  graph: WorkflowGraph;
  trigger: RefObject<HTMLButtonElement | null>;
  onLocate: (value: Selection) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const closingAfterLocate = useRef(false);
  const resultLimit = 50;
  const query = search.trim().toLocaleLowerCase();
  const matches = useMemo(() => {
    const found: (Selection & { label: string; title: string; number: string })[] = [];
    if (!open) return found;
    for (const { id, data } of graph.nodes) {
      const number = `#${data.sourceId}`;
      const fields = data.parameters.length
        ? data.parameters
        : [{ key: undefined, label: data.title }];
      for (const { key, label } of fields) {
        if (
          query &&
          !`${label} ${key ?? ''} ${data.title} ${number}`.toLocaleLowerCase().includes(query)
        )
          continue;
        found.push({ nodeId: id, field: key, label, title: data.title, number });
        // 多读一项用于提示还有匹配结果，大图无需为不可见的行分配内存。
        if (found.length > resultLimit) return found;
      }
    }
    return found;
  }, [graph.nodes, open, query]);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton
          ref={trigger}
          label={t('workflowGraph.locate')}
          responsiveLabel
          size="small"
          variant="ghost"
        >
          <MagnifyingGlassIcon aria-hidden="true" />
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="workflow-graph-locator ui-glass ui-floating"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          aria-label={t('workflowGraph.locate')}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            input.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            if (!closingAfterLocate.current) return;
            event.preventDefault();
            closingAfterLocate.current = false;
          }}
        >
          <SearchField
            ref={input}
            aria-label={t('workflowGraph.search')}
            placeholder={t('workflowGraph.search')}
            clearLabel={t('app.clearSearch')}
            value={search}
            onValueChange={setSearch}
          />
          {matches.length > 0 ? (
            <ul className="workflow-graph-locator-list">
              {matches.slice(0, resultLimit).map(({ nodeId, field, label, title, number }) => (
                <li key={JSON.stringify([nodeId, field])}>
                  <Button
                    size="large"
                    variant="ghost"
                    onClick={() => {
                      closingAfterLocate.current = true;
                      setOpen(false);
                      onLocate({ nodeId, field });
                    }}
                  >
                    <span className="workflow-graph-match-labels">
                      <span title={label}>{label}</span>
                      {title !== label && <small title={title}>{title}</small>}
                    </span>
                    <code title={number}>{number}</code>
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="workflow-graph-locator-note muted" role="status">
              {t('workflowGraph.noMatches')}
            </p>
          )}
          {matches.length > resultLimit && (
            <p className="workflow-graph-locator-note muted">
              {t('workflowGraph.partialResults', resultLimit)}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function CanvasNavigation({ onFit, minZoom }: { onFit: () => void; minZoom: number }) {
  const [mapOpen, setMapOpen] = useState(false);
  return (
    <nav
      className="tv-canvas-navigation workflow-graph-navigation"
      aria-label={t('tv.canvasNavigation')}
    >
      {mapOpen && <CanvasMiniMap nodeColor="var(--color-muted)" />}
      <div className="tv-navigation-controls ui-glass ui-floating">
        <div className="tv-navigation-start">
          <CanvasMiniMapToggle open={mapOpen} onToggle={() => setMapOpen(!mapOpen)} />
          <FitCanvasButton onFit={onFit} />
        </div>
        <div className="tv-navigation-end">
          <CanvasZoomControls minZoom={minZoom} maxZoom={maxZoom} />
          <Popover.Root>
            <Popover.Trigger asChild>
              <IconButton label={t('tv.shortcuts')}>
                <QuestionMarkCircledIcon aria-hidden="true" />
              </IconButton>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                className="workflow-graph-help ui-glass ui-floating"
                aria-label={t('tv.shortcuts')}
                side="top"
                align="end"
                sideOffset={8}
                collisionPadding={8}
              >
                {t('workflowGraph.gestures')}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </div>
    </nav>
  );
}

function Inspector({
  node,
  field,
  onClose,
  focusPanel,
}: {
  node: GraphNode;
  field?: string;
  onClose: () => void;
  focusPanel: (panel: HTMLElement | null) => void;
}) {
  const { title, kind, sourceId, parameters } = node.data;
  const chosen = parameters.find((row) => row.key === field);
  const rows = chosen ? [chosen, ...parameters.filter((row) => row !== chosen)] : parameters;
  return (
    <aside
      ref={focusPanel}
      tabIndex={-1}
      aria-label={t('workflowGraph.parameters')}
      className="workflow-graph-inspector ui-glass ui-floating nopan nowheel"
    >
      <header>
        <div className="workflow-graph-inspector-heading">
          <h2 title={title}>{title}</h2>
          <p title={`${kind} · #${sourceId}`}>
            {title === kind ? `#${sourceId}` : `${kind} · #${sourceId}`}
          </p>
        </div>
        <IconButton label={t('common.close')} tabIndex={0} onClick={onClose}>
          <Cross2Icon aria-hidden="true" />
        </IconButton>
      </header>
      <div className="workflow-graph-inspector-body" key={JSON.stringify([node.id, field])}>
        {rows.length ? (
          <dl className="workflow-graph-parameters">
            {rows.map(({ key, label, value, original }) => {
              const expanded = value.length > 48 || /[\r\n]/.test(value) || original !== undefined;
              return (
                <div
                  key={key}
                  data-expanded={expanded || undefined}
                  data-focused={key === field || undefined}
                >
                  <dt>
                    <span>{label}</span>
                    {key !== label && <code>{key}</code>}
                  </dt>
                  <dd>
                    <span className="workflow-graph-value" data-empty={!value || undefined}>
                      {value || t('recordedInputs.emptyText')}
                    </span>
                    {original !== undefined && (
                      <div className="workflow-graph-original">
                        <small>{t('workflowGraph.original')}</small>
                        <span className="workflow-graph-value" data-empty={!original || undefined}>
                          {original || t('recordedInputs.emptyText')}
                        </span>
                      </div>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
        ) : (
          <p className="muted">{t('workflowGraph.noParameters')}</p>
        )}
      </div>
    </aside>
  );
}

function FloatingInspector({
  node,
  field,
  onClose,
  focusPanel,
  top,
  bottom,
}: {
  node: GraphNode;
  field?: string;
  onClose: () => void;
  focusPanel: (panel: HTMLElement | null) => void;
  top: number;
  bottom: number;
}) {
  const viewport = useViewport();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const panel = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const x = viewport.x + node.position.x * viewport.zoom;
  const y = viewport.y + node.position.y * viewport.zoom;
  const right = x + (node.width ?? 0) * viewport.zoom;
  const lower = y + (node.height ?? 0) * viewport.zoom;
  const visible = right > 0 && x < width && lower > 0 && y < height;
  useLayoutEffect(() => {
    const content = panel.current;
    if (!visible || !content) return;
    const measure = () => setSize({ width: content.offsetWidth, height: content.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [visible]);
  const gap = 16;
  const leftLimit = width - size.width - gap;
  const topLimit = top + gap;
  const bottomLimit = height - bottom - gap - size.height;
  const beside = [right + gap, x - gap - size.width].find(
    (left) => left >= gap && left <= leftLimit,
  );
  const centered = (x + right - size.width) / 2;
  const left = Math.max(gap, Math.min(beside ?? centered, leftLimit));
  const below = lower + gap;
  const above = y - gap - size.height;
  const preferBelow =
    below <= bottomLimit || (above < topLimit && height - bottom - lower >= y - top);
  const vertical = Math.max(
    topLimit,
    Math.min(beside !== undefined ? y : preferBelow ? below : above, bottomLimit),
  );
  return (
    <NodeToolbar
      nodeId={node.id}
      isVisible={visible}
      className="tv-floating-node-panel"
      style={{ transform: `translate(${left}px, ${vertical}px)`, zIndex: 5 }}
    >
      <div ref={panel}>
        <Inspector node={node} field={field} onClose={onClose} focusPanel={focusPanel} />
      </div>
    </NodeToolbar>
  );
}

function GraphCanvas({
  graph,
  title,
  version,
  back,
}: {
  graph: WorkflowGraph;
  title: string;
  version: number;
  back: string;
}) {
  const flow = useReactFlow<GraphNode, GraphEdge>();
  const store = useStoreApi();
  const mobile = useMediaQuery('(max-width: 700px)');
  const duration = useMediaQuery('(prefers-reduced-motion: reduce)') ? 0 : 180;
  const [selection, setSelection] = useState<Selection | null>(null);
  const scene = useRef<HTMLElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const locator = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const focusedSelection = useRef<Selection | null>(null);
  const [insets, setInsets] = useState({ top: 52, bottom: 52 });
  const bounds = useMemo(() => workflowGraphBounds(graph), [graph]);
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const minZoom =
    width && height && graph.nodes.length
      ? Math.min(
          normalMinZoom,
          getViewportForBounds(bounds, width, height, Number.EPSILON, 1, fitPadding(insets)).zoom,
        )
      : normalMinZoom;

  useLayoutEffect(() => {
    const canvas = scene.current;
    if (!canvas) return;
    const update = (zoom: number) => canvas.style.setProperty('--tv-canvas-zoom', String(zoom));
    update(store.getState().transform[2]);
    return store.subscribe((state, previous) => {
      if (state.transform[2] !== previous.transform[2]) update(state.transform[2]);
    });
  }, [store]);
  useLayoutEffect(() => {
    const upper = top.current;
    const lower = bottom.current;
    if (!upper || !lower) return;
    const measure = () => setInsets({ top: upper.offsetHeight, bottom: lower.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(upper);
    observer.observe(lower);
    return () => observer.disconnect();
  }, []);

  const id = selection?.nodeId;
  const active = graph.nodes.find((node) => node.id === id);
  const nodes = useMemo(
    () => graph.nodes.map((node) => (node.id === id ? { ...node, selected: true } : node)),
    [graph.nodes, id],
  );
  const edges = useMemo(
    () =>
      graph.edges.map((edge) =>
        edge.source === id || edge.target === id
          ? { ...edge, className: 'workflow-graph-connected', markerEnd: selectedArrow }
          : edge,
      ),
    [graph.edges, id],
  );
  const onNodesChange = useCallback<OnNodesChange<GraphNode>>((changes) => {
    const picked = changes.find((change) => change.type === 'select' && change.selected);
    if (picked?.type === 'select')
      setSelection((previous) =>
        previous?.nodeId === picked.id ? previous : { nodeId: picked.id },
      );
    else if (changes.some((change) => change.type === 'select')) setSelection(null);
  }, []);

  function viewportFor(area: Rect, ceiling = 1.1) {
    const canvas = scene.current;
    if (!graph.nodes.length || !canvas?.clientWidth || !canvas.clientHeight) return;
    const padding = fitPadding({
      top: top.current?.offsetHeight ?? insets.top,
      bottom: bottom.current?.offsetHeight ?? insets.bottom,
    });
    return getViewportForBounds(
      area,
      canvas.clientWidth,
      canvas.clientHeight,
      Number.EPSILON,
      ceiling,
      padding,
    );
  }
  function fit(area = bounds) {
    const viewport = viewportFor(area);
    if (viewport) void flow.setViewport(viewport, { duration, interpolate: 'linear' });
  }
  function openView() {
    const overview = viewportFor(bounds);
    if (!overview) return;
    // 整图会让标题小于约 12 px 时，从第一个节点开始阅读。全图仍由「适合画布」打开。
    if (overview.zoom >= 0.85) {
      void flow.setViewport(overview);
      return;
    }
    const first = graph.nodes.reduce((a, b) =>
      a.position.x < b.position.x || (a.position.x === b.position.x && a.position.y <= b.position.y)
        ? a
        : b,
    );
    const canvas = scene.current;
    if (!canvas) return;
    const area = getNodesBounds([first]);
    const availableHeight = canvas.clientHeight - insets.top - insets.bottom - 24;
    area.height = Math.min(area.height, Math.max(nodeHeader, availableHeight));
    const viewport = viewportFor(area, 1);
    if (!viewport) return;
    const margin = Math.min(24, (canvas.clientWidth - area.width * viewport.zoom) / 2);
    void flow.setViewport({ ...viewport, x: margin - first.position.x * viewport.zoom });
  }
  function focusNode(next: Selection) {
    const node = graph.nodes.find(({ id }) => id === next.nodeId);
    if (!node) return;
    trigger.current = locator.current;
    flushSync(() => setSelection(next));
    fit(getNodesBounds([node]));
  }
  const focusPanel = useCallback(
    (panel: HTMLElement | null) => {
      if (!panel || !selection || focusedSelection.current === selection) return;
      focusedSelection.current = selection;
      panel.focus({ preventScroll: true });
    },
    [selection],
  );
  const closeInspector = useCallback(() => {
    setSelection(null);
    const target = trigger.current?.isConnected ? trigger.current : locator.current;
    target?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!id) return;
    function onEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (event.target instanceof HTMLElement && event.target.closest('[role=dialog]')) return;
      event.preventDefault();
      event.stopPropagation();
      closeInspector();
    }
    window.addEventListener('keydown', onEscape, true);
    return () => window.removeEventListener('keydown', onEscape, true);
  }, [id, closeInspector]);
  return (
    <>
      <div className="tv-editor-top" ref={top}>
        <GraphToolbar title={title} version={version} graph={graph} back={back}>
          {graph.nodes.length > 0 && (
            <GraphLocator graph={graph} trigger={locator} onLocate={focusNode} />
          )}
        </GraphToolbar>
      </div>
      <section
        className="tv-scene"
        aria-label={t('workflowGraph.title')}
        ref={scene}
        onKeyDownCapture={(event) => {
          if (
            (event.key === 'Enter' || event.key === ' ') &&
            event.target instanceof HTMLElement &&
            event.target.classList.contains('react-flow__node')
          )
            trigger.current = event.target;
        }}
      >
        <ReactFlow
          className="tv-flow"
          data-grid-style="dots"
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          defaultEdgeOptions={edgeOptions}
          onNodesChange={onNodesChange}
          onPaneClick={() => setSelection(null)}
          onNodeClick={(event) => {
            if (event.currentTarget instanceof HTMLElement) trigger.current = event.currentTarget;
          }}
          panOnDrag={[0, 1]}
          zoomOnScroll
          zoomOnPinch
          zoomOnDoubleClick={false}
          panActivationKeyCode={null}
          deleteKeyCode={null}
          multiSelectionKeyCode={null}
          nodesDraggable={false}
          nodesConnectable={false}
          edgesReconnectable={false}
          edgesFocusable={false}
          minZoom={minZoom}
          maxZoom={maxZoom}
          onInit={openView}
          proOptions={canvasProOptions}
          ariaLabelConfig={{ 'node.a11yDescription.default': t('workflowGraph.nodeHint') }}
        >
          <CanvasGrid />
          {active && !mobile && (
            <FloatingInspector
              node={active}
              field={selection?.field}
              onClose={closeInspector}
              focusPanel={focusPanel}
              {...insets}
            />
          )}
        </ReactFlow>
        {!graph.nodes.length && (
          <p className="tv-empty-canvas" role="status">
            {t('workflowGraph.empty')}
          </p>
        )}
      </section>
      <div className="tv-editor-bottom" ref={bottom}>
        {active && mobile && (
          <div className="tv-docked-node-panel">
            <Inspector
              node={active}
              field={selection?.field}
              onClose={closeInspector}
              focusPanel={focusPanel}
            />
          </div>
        )}
        {!!graph.nodes.length && <CanvasNavigation onFit={() => fit()} minZoom={minZoom} />}
      </div>
    </>
  );
}

function GraphWithLabels({
  workflow,
  graph,
  back,
}: {
  workflow: Workflow;
  graph: WorkflowGraph;
  back: string;
}) {
  const { api, state, workspaceScope } = useWorkspace();
  const { machine, available } = useRunMachines(workflow);
  const catalog =
    machine && !missingComfyCatalog(machine)
      ? machine
      : available.find((item) => !missingComfyCatalog(item));
  const form = useQuery({
    ...workflowFormQuery(
      api,
      workflowFormKey(state.userId, workflow.id, workflow.versionId, workspaceScope),
      catalog,
    ),
    // 表单只补充字段名和保存的默认值。原生图不依赖工作机目录。
    enabled: !!catalog && workspaceScope?.kind !== 'shared',
  });
  const labelled = useMemo(() => applyFormLabels(graph, form.data), [graph, form.data]);
  return (
    <GraphCanvas graph={labelled} title={workflow.name} version={workflow.version} back={back} />
  );
}

export default function WorkflowGraphPage() {
  const { workflowId = '' } = useParams();
  const [params] = useSearchParams();
  const { api, state, workspaceScope } = useWorkspace();
  const requested = params.get('version') || undefined;
  const workflow = useWorkflowDetail(workflowId, requested);
  const { versionId, name, format } = workflow.data ?? {};
  const graph = useQuery({
    queryKey: [
      'workflows',
      'graph',
      state.userId,
      workflowId,
      versionId,
      ...workspaceKey(workspaceScope),
    ],
    enabled: !!versionId && format !== 'service' && !workflow.isError,
    queryFn: async ({ signal }) =>
      readWorkflowGraph(await (await api.graphFile(workflowId, versionId, signal)).text()),
    retry: false,
    gcTime: 0,
  });
  const back = scopedWorkflowPath(workflowPath(workflowId, versionId ?? requested), workspaceScope);
  useEffect(() => {
    if (!name) return;
    const previous = document.title;
    document.title = `${name} · ${t('workflowGraph.title')} · ComfyShop`;
    return () => {
      document.title = previous;
    };
  }, [name]);
  const error = workflow.error ?? graph.error;
  return (
    <main className="tv-editor workflow-graph-page">
      {workflow.data && graph.data && !error ? (
        <ReactFlowProvider key={versionId}>
          {format === 'ui' ? (
            <GraphCanvas
              graph={graph.data}
              title={workflow.data.name}
              version={workflow.data.version}
              back={back}
            />
          ) : (
            <GraphWithLabels workflow={workflow.data} graph={graph.data} back={back} />
          )}
        </ReactFlowProvider>
      ) : (
        <div className="tv-editor-top">
          <GraphToolbar title={name ?? t('workflowGraph.title')} back={back} />
          <div className="ui-floating tv-banner" role={error ? 'alert' : 'status'}>
            {error?.message ??
              t(format === 'service' ? 'workflowGraph.unavailable' : 'common.loading')}
            {error && (
              <Button
                size="small"
                onClick={() => void (workflow.error ? workflow.refetch() : graph.refetch())}
              >
                {t('app.retry')}
              </Button>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
