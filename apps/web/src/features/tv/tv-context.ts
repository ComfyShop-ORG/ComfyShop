import { createContext, useContext } from 'react';
import type { Asset, Tv, TvGraph, TvNode, Workflow } from '@comfyshop/api-client';
import type { TvMediaLoader } from './use-tv-media-loader';

export type NodePreview = { id: string; trigger: HTMLElement };
export type TvCanvasData = Pick<Tv, 'id' | 'assets' | 'workflows' | 'tasks' | 'outputs'>;

export const TvMaterialContext = createContext<{
  data: TvCanvasData;
  errors: Record<string, string>;
  editable: boolean;
  mobile: boolean;
  loadMedia: TvMediaLoader;
  previewNode: (node: NodePreview) => void;
} | null>(null);

export const TvEditorContext = createContext<{
  graph: TvGraph;
  data: TvCanvasData;
  editable: boolean;
  previewNode: (node: NodePreview) => void;
  rememberAsset: (asset: Asset) => void;
  selectWorkflow: (id: string, workflow: Workflow, createTarget: boolean) => void;
  setNode: (id: string, update: (node: TvNode) => TvNode, record?: boolean) => void;
  changeGraph: (update: (graph: TvGraph) => TvGraph) => void;
  receiveFiles: (files: File[], target?: TvNode) => Promise<void>;
  copyNode: (node: TvNode) => Promise<void>;
  deleteNodes: (ids: string[]) => void;
  deleteEdge: (id: string) => void;
  fitGroup: (id: string) => void;
  ungroupNodes: (ids: string[]) => void;
  flush: () => Promise<Tv>;
  refresh: () => Promise<Tv | undefined>;
  setError: (nodeId: string, message: string) => void;
} | null>(null);

export function useTvEditor() {
  const value = useContext(TvEditorContext);
  if (!value) throw new Error('TV editor context is required');
  return value;
}
