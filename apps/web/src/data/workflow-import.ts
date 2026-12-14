import { t } from '../app/i18n.ts';
import type { Workflow, WorkflowCreate } from '@comfyshop/api-client';

type Graph = Record<string, unknown>;

/**
 * 读取 ComfyUI 导出的 JSON 文件。
 * @throws {Error} 文件超过 5 MB、不是 JSON 或根节点不是对象。
 */
export async function readGraph(file: File): Promise<{ graph: Graph; source: string }> {
  if (file.size > 5 * 1024 * 1024) throw new Error(t('workflowImport.theFileCannotExceedMb'));
  let graph: unknown;
  let source: string;
  try {
    source = await file.text();
    graph = JSON.parse(source);
  } catch {
    throw new Error(t('workflowImport.couldNotReadTheJson'));
  }
  if (!graph || typeof graph !== 'object' || Array.isArray(graph))
    throw new Error(t('workflowImport.invalidWorkflow'));
  // 浏览器解析结果只用于格式提示。上传原始文本可保留大整数等参数。
  return { graph: graph as Graph, source };
}

/** 编辑器保存的图以 `nodes` 数组列出节点，API 格式以节点 ID 为键。 */
export function isEditorGraph(graph: Graph) {
  return Array.isArray(graph.nodes);
}

/** 原生文件以文件名为工作流名称，分类由导入表单提供。 */
export async function readWorkflow(file: File) {
  const { graph, source } = await readGraph(file);
  const fileName = file.name.replace(/\.json$/i, '').slice(0, 120);
  const editorFormat = isEditorGraph(graph);
  const manifest = !editorFormat && graph.format === 'service';
  const body: WorkflowCreate = {
    name: manifest && typeof graph.name === 'string' ? graph.name : fileName,
    category:
      manifest && typeof graph.category === 'string'
        ? (graph.category as Workflow['category'])
        : 'image',
    graph: source,
  };
  return { body, manifest, editorFormat };
}
