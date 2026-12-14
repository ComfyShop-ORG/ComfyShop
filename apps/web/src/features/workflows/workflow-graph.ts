/** 把保存的 ComfyUI JSON 转成只读画布数据。API 格式的输入以原始节点编号关联。 */
import { graphlib, layout } from '@dagrejs/dagre';
import type { WorkflowFormData } from '@comfyshop/api-client';
import { getNodesBounds } from '@xyflow/react';
import type { Edge, Node, XYPosition } from '@xyflow/react';
import { LosslessNumber, parse, stringify } from 'lossless-json';
import { t } from '../../app/i18n.ts';
import { groupParameters } from './parameter-layout.ts';
import type { ParameterRow } from './parameter-layout';

type Port = { key: string; id: string; label: string };
type Parameter = { key: string; label: string; value: string; original?: string };
type NodeData = {
  sourceId: string;
  title: string;
  kind: string;
  inputs: Port[];
  outputs: Port[];
  parameters: Parameter[];
};
export type GraphNode = Node<NodeData, 'workflow'>;
export type GraphEdge = Edge<{ lanes: XYPosition[]; detourY?: number }, 'workflow'>;
export type WorkflowGraph = { nodes: GraphNode[]; edges: GraphEdge[] };

const nodeWidth = 264;
const columnGap = 76;
const rowGap = 36;
export const nodeHeader = 52;
export const rowHeight = 22;
export const blockPadding = 8;
export const previewRows = 3;

function record(value: unknown) {
  return value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof LosslessNumber)
    ? (value as Record<string, unknown>)
    : undefined;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : [];
}

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function displayValue(value: unknown) {
  return typeof value === 'string' ? value : (stringify(value, null, 2) ?? '');
}

function nodeId(value: unknown) {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (value instanceof LosslessNumber && /^-?\d+$/.test(value.value)) return value.value;
}

function newNode(index: number, sourceId: string, kind: string, title: string): GraphNode {
  return {
    id: `workflow-node-${index}`,
    type: 'workflow',
    ariaRole: 'button',
    ariaLabel: `${title} · #${sourceId}`,
    position: { x: 0, y: 0 },
    data: { sourceId, title, kind, inputs: [], outputs: [], parameters: [] },
  };
}

function port(ports: Port[], key: string, label: string) {
  const existing = ports.find((item) => item.key === key);
  if (existing) return existing.id;
  const id = `port-${ports.length}`;
  ports.push({ id, key, label });
  return id;
}

function connect(
  graph: WorkflowGraph,
  source: GraphNode,
  target: GraphNode,
  output: [string, string],
  input: [string, string],
) {
  graph.edges.push({
    id: `workflow-edge-${graph.edges.length}`,
    type: 'workflow',
    source: source.id,
    sourceHandle: port(source.data.outputs, ...output),
    target: target.id,
    targetHandle: port(target.data.inputs, ...input),
    ariaLabel: `${source.data.title} · ${output[1]} → ${target.data.title} · ${input[1]}`,
  });
}

function apiGraph(raw: Record<string, unknown>): WorkflowGraph {
  const entries = Object.entries(raw).flatMap(([id, value]) => {
    const node = record(value);
    const kind = text(node?.class_type);
    const inputs = record(node?.inputs);
    return kind && inputs
      ? [{ id, kind, inputs, title: text(record(node?._meta)?.title) || kind }]
      : [];
  });
  const nodes = new Map(
    entries.map(({ id, kind, title }, index) => [id, newNode(index, id, kind, title)]),
  );
  const graph: WorkflowGraph = { nodes: [...nodes.values()], edges: [] };
  for (const { id, inputs } of entries) {
    const target = nodes.get(id)!;
    for (const [key, value] of Object.entries(inputs)) {
      const pair = array(value);
      const [from, slot] = pair;
      const source = pair.length === 2 && typeof from === 'string' ? nodes.get(from) : undefined;
      if (source && typeof slot === 'number' && Number.isSafeInteger(slot) && slot >= 0) {
        connect(graph, source, target, [String(slot), t('workflowGraph.output', slot)], [key, key]);
      } else {
        target.data.parameters.push({ key, label: key, value: displayValue(value) });
      }
    }
  }
  for (const node of graph.nodes) node.data.outputs.sort((a, b) => Number(a.key) - Number(b.key));
  return graph;
}

function editorGraph(raw: Record<string, unknown>): WorkflowGraph {
  const nodes = new Map<string, { node: GraphNode; definition: Record<string, unknown> }>();
  for (const value of array(raw.nodes)) {
    const definition = record(value);
    const id = nodeId(definition?.id);
    const kind = text(definition?.type);
    if (!definition || id === undefined || !kind) continue;
    const node = newNode(nodes.size, id, kind, text(definition.title) || kind);
    const widgets = definition.widgets_values;
    const entries: [string, unknown][] = Array.isArray(widgets)
      ? array(widgets).map((value, index) => [t('workflowGraph.widget', index + 1), value])
      : Object.entries(record(widgets) ?? {});
    node.data.parameters = entries.map(([key, value]) => ({
      key,
      label: key,
      value: displayValue(value),
    }));
    nodes.set(id, { node, definition });
  }
  const graph: WorkflowGraph = { nodes: [...nodes.values()].map(({ node }) => node), edges: [] };
  for (const value of array(raw.links)) {
    const link = record(value);
    const [from, out, to, into] = link
      ? [link.origin_id, link.origin_slot, link.target_id, link.target_slot]
      : array(value).slice(1, 5);
    const fromId = nodeId(from);
    const toId = nodeId(to);
    if (fromId === undefined || toId === undefined) continue;
    const source = nodes.get(fromId);
    const target = nodes.get(toId);
    const output = nodeId(out);
    const input = nodeId(into);
    if (!source || !target || output === undefined || input === undefined) continue;
    const outputName = text(record(array(source.definition.outputs)[Number(output)])?.name);
    const inputName = text(record(array(target.definition.inputs)[Number(input)])?.name);
    connect(
      graph,
      source.node,
      target.node,
      [output, outputName || t('workflowGraph.output', output)],
      [input, inputName || t('workflowGraph.input', input)],
    );
  }
  return graph;
}

function arrange(graph: WorkflowGraph) {
  const diagram = new graphlib.Graph({ multigraph: true });
  diagram.setGraph({ rankdir: 'LR', nodesep: rowGap, ranksep: columnGap, ranker: 'tight-tree' });
  for (const node of graph.nodes) {
    const ports = Math.max(node.data.inputs.length, node.data.outputs.length);
    const parameters = Math.min(node.data.parameters.length, previewRows);
    const height =
      nodeHeader +
      (ports ? 2 * blockPadding + ports * rowHeight : 0) +
      (parameters ? 2 * blockPadding + parameters * rowHeight : 0);
    node.width = nodeWidth;
    node.height = height;
    diagram.setNode(node.id, { width: nodeWidth, height });
  }
  for (const edge of graph.edges) diagram.setEdge(edge.source, edge.target, {}, edge.id);
  if (!graph.nodes.length) return graph;
  let routed = true;
  try {
    layout(diagram);
    for (const node of graph.nodes) {
      const position = diagram.node(node.id) as { x: number; y: number };
      node.position = { x: position.x - nodeWidth / 2, y: position.y - node.height! / 2 };
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    routed = false;
    // 极长依赖链可能超出布局库递归深度。用网格保留所有节点及连线。
    const columns = Math.ceil(Math.sqrt(graph.nodes.length));
    let y = 0;
    for (let i = 0; i < graph.nodes.length; i += columns) {
      const row = graph.nodes.slice(i, i + columns);
      row.forEach((node, index) => {
        node.position = { x: index * (nodeWidth + columnGap), y };
      });
      y += Math.max(...row.map((node) => node.height!)) + rowGap;
    }
  }
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const columns = new Set(graph.nodes.map((node) => node.position.x + nodeWidth / 2));
  const detourY = Math.min(...graph.nodes.map((node) => node.position.y)) - rowGap / 2;
  for (const edge of graph.edges) {
    const from = byId.get(edge.source)!.position.x;
    const to = byId.get(edge.target)!.position.x;
    // 回边、自环以及网格退化后的跨列连线从外沿绕行。
    if (from >= to || (!routed && to - from > nodeWidth + columnGap)) {
      edge.data = { lanes: [], detourY };
    } else if (routed) {
      const { points } = diagram.edge({ v: edge.source, w: edge.target, name: edge.id }) as {
        points: XYPosition[];
      };
      // 长边只在列间转向，穿过中间列时沿 Dagre 给它分配的空位水平绘制。
      edge.data = { lanes: points.slice(1, -1).filter((point) => columns.has(point.x)) };
    }
  }
  return graph;
}

export function workflowWirePath(source: XYPosition, target: XYPosition, route: GraphEdge['data']) {
  let path = `M ${source.x} ${source.y}`;
  if (route?.detourY !== undefined) {
    const gap = columnGap / 2;
    return `${path} H ${source.x + gap} V ${route.detourY} H ${target.x - gap} V ${target.y} H ${target.x}`;
  }
  let previous = source;
  function curveTo(x: number, y: number) {
    const middle = (previous.x + x) / 2;
    path += ` C ${middle} ${previous.y}, ${middle} ${y}, ${x} ${y}`;
  }
  for (const lane of route?.lanes ?? []) {
    curveTo(lane.x - nodeWidth / 2, lane.y);
    previous = { x: lane.x + nodeWidth / 2, y: lane.y };
    path += ` H ${previous.x}`;
  }
  curveTo(target.x, target.y);
  return path;
}

/** 适合画布时把绕到外沿的连线也计入显示范围。 */
export function workflowGraphBounds(graph: WorkflowGraph) {
  const bounds = getNodesBounds(graph.nodes);
  let top = bounds.y;
  let bottom = bounds.y + bounds.height;
  let side = 0;
  for (const { data } of graph.edges) {
    if (data?.detourY !== undefined) {
      top = Math.min(top, data.detourY);
      side = columnGap / 2 + blockPadding;
    }
    for (const point of data?.lanes ?? []) {
      top = Math.min(top, point.y);
      bottom = Math.max(bottom, point.y);
    }
  }
  return { x: bounds.x - side, y: top, width: bounds.width + 2 * side, height: bottom - top };
}

export function readWorkflowGraph(source: string): WorkflowGraph {
  let raw: Record<string, unknown> | undefined;
  try {
    raw = record(
      parse(source, null, {
        parseNumber(token) {
          const number = Number(token);
          return Number.isSafeInteger(number) && String(number) === token
            ? number
            : new LosslessNumber(token);
        },
      }),
    );
  } catch {
    throw new Error(t('workflowImport.couldNotReadTheJson'));
  }
  if (!raw) throw new Error(t('workflowImport.invalidWorkflow'));
  return arrange(Array.isArray(raw.nodes) ? editorGraph(raw) : apiGraph(raw));
}

export function applyFormLabels(graph: WorkflowGraph, form?: WorkflowFormData): WorkflowGraph {
  if (!form) return graph;
  const groups = groupParameters(
    form.fields,
    form.parameterLayout,
    form.parameterControls,
    form.originalDefaults,
    form.parameterPresentation,
    form.referenceGroups,
  );
  const rows = new Map<string, ParameterRow[]>();
  for (const row of [...groups.default, ...groups.advanced, ...groups.hidden]) {
    const entries = rows.get(row.nodeId);
    if (entries) entries.push(row);
    else rows.set(row.nodeId, [row]);
  }
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const fields = rows.get(node.data.sourceId);
      if (!fields?.length) return node;
      const negativeLabel = fields.find(({ inputName }) => inputName === 'negative_prompt')?.label;
      const remaining = new Map(
        node.data.parameters.map((parameter) => [parameter.key, parameter]),
      );
      const parameters = fields.flatMap<Parameter>((field) => {
        const parameter = remaining.get(field.inputName);
        if (!parameter) return [];
        remaining.delete(field.inputName);
        const value = field.defaultValue == null ? parameter.value : displayValue(field.default);
        // 双输出节点的自动标签可能把两个提示词都标为负向。作者设置的名称优先。
        const inferredLabel =
          parameter.key === 'prompt' && negativeLabel && field.label === negativeLabel
            ? t('common.prompt')
            : field.label;
        return [
          {
            ...parameter,
            label: field.displayName?.trim() || inferredLabel || parameter.label,
            value,
            original: value !== parameter.value ? parameter.value : undefined,
          },
        ];
      });
      parameters.push(...remaining.values());
      const [first] = parameters;
      const title =
        node.data.title === node.data.kind && parameters.length === 1 && first.label !== first.key
          ? first.label
          : node.data.title;
      return {
        ...node,
        data: { ...node.data, title, parameters },
        ariaLabel: `${title} · #${node.data.sourceId}`,
      };
    }),
  };
}
