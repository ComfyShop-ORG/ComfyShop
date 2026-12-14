import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorkflowFormData, WorkflowInput } from '@comfyshop/api-client';
import { t } from '../../app/i18n.ts';
import { applyFormLabels, readWorkflowGraph } from './workflow-graph.ts';

void test('从原生输入区分连线与数组参数，保留种子精度', () => {
  const graph = readWorkflowGraph(`{
    "5:1":{"class_type":"CustomNode","inputs":{"seed":18446744073709551615,"size":[128,64]}},
    "9":{"class_type":"SaveImage","inputs":{"images":["5:1",0]}}
  }`);
  assert.equal(graph.edges.length, 1);
  assert.deepEqual(graph.nodes.find(({ data }) => data.sourceId === '5:1')?.data.parameters, [
    { key: 'seed', label: 'seed', value: '18446744073709551615' },
    { key: 'size', label: 'size', value: '[\n  128,\n  64\n]' },
  ]);
});

void test('图区分双输出节点的两个提示词，并保留作者设置的字段名', () => {
  const graph = readWorkflowGraph(`{
    "1":{"class_type":"TextEncoder","inputs":{"prompt":"主体","negative_prompt":""}}
  }`);
  const form: WorkflowFormData = {
    versionId: 'v1',
    schemaHash: 'hash',
    catalogLimited: false,
    costEstimate: null,
    fields: ['prompt', 'negative_prompt'].map((inputName): WorkflowInput => ({
      id: `1:${inputName}`,
      nodeId: '1',
      nodeTitle: 'TextEncoder',
      inputName,
      kind: 'string',
      label: '负向提示词',
      default: null,
      choices: [],
      minimum: null,
      maximum: null,
      step: null,
      multiline: true,
      primary: false,
      named: true,
      integerAsString: false,
      optional: true,
      acceptedContentTypes: [],
    })),
    issues: [],
    parameterLayout: [],
    parameterControls: {},
    originalDefaults: {},
    parameterPresentation: {},
    sharedAssets: [],
    maxAssetBytes: null,
  };
  const [prompt, negative] = applyFormLabels(graph, form).nodes[0].data.parameters;
  assert.equal(prompt.label, t('common.prompt'));
  assert.equal(negative.label, '负向提示词');
  assert.equal(negative.value, '');
  form.parameterLayout = [
    {
      fieldId: '1:prompt',
      section: 'default',
      displayName: '画面内容',
      help: null,
      control: null,
      defaultValue: null,
    },
  ];
  assert.equal(applyFormLabels(graph, form).nodes[0].data.parameters[0].label, '画面内容');
});

void test('长依赖链仍可显示全部节点与连线', () => {
  const count = 5000;
  const source = JSON.stringify(
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        String(index),
        { class_type: 'CustomNode', inputs: index ? { source: [String(index - 1), 0] } : {} },
      ]),
    ),
  );
  const { nodes, edges } = readWorkflowGraph(source);
  assert.equal(nodes.length, count);
  assert.equal(edges.length, count - 1);
  assert.equal(new Set(nodes.map(({ position: { x, y } }) => `${x},${y}`)).size, count);
  assert.ok(nodes.every(({ position: { x, y } }) => Number.isFinite(x) && Number.isFinite(y)));
});
