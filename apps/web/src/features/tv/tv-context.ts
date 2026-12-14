import type { EditSource, MediaStart } from '../media-editor/media-edit';
import {
  createContext,
  useContext,
  type Dispatch,
  type DragEvent,
  type SetStateAction,
} from 'react';
import type {
  Asset,
  Tv,
  TvDefaultWorkflows,
  TvGraph,
  TvNode,
  TvOutput,
  Workflow,
} from '@comfyshop/api-client';
import type { ControlPosition, OnResize, OnResizeStart, XYPosition } from '@xyflow/react';
import type { TvMediaLoader } from './use-tv-media-loader';
import type { SequenceClip } from './tv-sequence';

export type NodePreview = { id: string; trigger: HTMLElement; editText?: boolean };
export type TvMediaTool =
  MediaStart | { kind: 'describe' } | { kind: 'describeVideo' } | { kind: 'shots' };
export type NodeMediaEdit = NodePreview & { source: EditSource; start?: TvMediaTool };
export type TvInsertOptions = { sourceId?: string; selectId?: string; snap?: boolean };
export type TvCanvasData = Pick<
  Tv,
  'id' | 'assets' | 'workflows' | 'tasks' | 'outputs' | 'resultVersions'
>;

export const TvMaterialContext = createContext<{
  data: TvCanvasData;
  errors: Record<string, string>;
  editable: boolean;
  mobile: boolean;
  loadMedia: TvMediaLoader;
  previewNode: (node: NodePreview) => void;
  beginResize: (
    id: string,
    corner: ControlPosition,
    aspectRatio: number | undefined,
    ...args: Parameters<OnResizeStart>
  ) => void;
  trackResize: OnResize;
} | null>(null);

export const TvSequenceContext = createContext<{
  activeSequenceId?: string;
  sequenceClips: ReadonlyMap<string, SequenceClip[]>;
  mountSequencePreview: (id: string, element: HTMLDivElement | null) => void;
} | null>(null);

export type TvSidePanel =
  'resources' | 'locator' | 'tools' | { id: string; trigger: HTMLButtonElement };
export type TvDragItem = { id: string; place: (position: XYPosition) => void };

export const TvEditorContext = createContext<{
  promptPanel: {
    owner?: string;
    host: HTMLDivElement | null;
    setPanel: Dispatch<SetStateAction<TvSidePanel | undefined>>;
    startDrag: (event: DragEvent, item: TvDragItem) => void;
  };
  graph: TvGraph;
  data: TvCanvasData;
  editable: boolean;
  defaultWorkflows?: TvDefaultWorkflows['defaults'];
  loadingDefaultWorkflows: boolean;
  previewNode: (node: NodePreview) => void;
  editMedia: (node: NodeMediaEdit) => void;
  locateNode: (id: string) => void;
  rememberAsset: (asset: Asset) => void;
  rememberWorkflow: (workflow: Workflow) => void;
  expandResults: (id: string, output: TvOutput) => Promise<void>;
  selectWorkflow: (id: string, workflow: Workflow, createTarget: boolean) => void;
  setNode: (id: string, update: (node: TvNode) => TvNode, record?: boolean) => void;
  insertNodes: (nodes: TvNode[], options?: TvInsertOptions) => void;
  canRemove: (id: string) => boolean;
  generated: string[];
  changeGraph: (update: (graph: TvGraph) => TvGraph, batch?: symbol) => void;
  displayedSize: (node: TvNode) => { width: number; height: number };
  visibleArea: () => { x: number; y: number; width: number; height: number };
  measureText: (text: string, width: number) => { width: number; height: number };
  receiveFiles: (files: File[], target?: TvNode) => Promise<void>;
  copyNode: (node: TvNode) => Promise<void>;
  deleteNodes: (ids: string[]) => void;
  deleteEdge: (id: string) => void;
  fitGroup: (id: string) => void;
  ungroupNodes: (ids: string[]) => void;
  flush: () => Promise<Tv>;
  refresh: () => Promise<Tv | undefined>;
  waitForTasks: (
    targets: { node: string; task: string }[],
    signal: AbortSignal,
    progress: (active: Tv['tasks'][string][]) => void,
  ) => Promise<Tv>;
  setError: (nodeId: string, message: string) => void;
} | null>(null);

export function useTvEditor() {
  const value = useContext(TvEditorContext);
  if (!value) throw new Error('TV editor context is required');
  return value;
}
