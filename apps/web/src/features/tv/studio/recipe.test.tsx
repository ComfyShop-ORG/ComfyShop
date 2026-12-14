import { expect, test } from 'vitest';
import type { TvWorkflow, Workflow, WorkflowFormData } from '@comfyshop/api-client';
import { canReusePortrait, portraitInputs, recipeName, studioResultGroup } from './recipe';

const form = {
  fields: [
    { nodeId: 'sample-hero', inputName: 'seed', id: 'seed' },
    { nodeId: 'idea', inputName: 'value', id: 'description' },
    { nodeId: 'detail', inputName: 'value', id: 'extra' },
    { nodeId: 'look', inputName: 'choice', id: 'style', choices: ['手绘'] },
    { nodeId: 'quality', inputName: 'choice', id: 'steps', choices: ['精制'] },
  ],
  referenceGroups: [{ fieldIds: ['first', 'second'], minimum: 0, label: '参考图' }],
} as WorkflowFormData;

const parameters = {
  description: '修伞匠',
  extra: '保留眼镜',
  style: '手绘',
  steps: '精制',
  seed: '18446744073709551615',
  bundle: '只看定妆',
  take: '望向左边',
};

test('仅造型室的实际整套选择启用自动分组，默认整套和显式整套一致', () => {
  const workflow = { name: recipeName, format: 'api' } as Workflow;
  const configuration = {
    fields: [{ id: 'mode', nodeId: 'bundle', inputName: 'choice', default: '整套角色' }],
  } as WorkflowFormData;
  const settings = { values: {}, hiddenValues: {} } as TvWorkflow;
  const name = studioResultGroup(workflow, configuration, settings);
  expect(name).toBeTruthy();
  expect(
    studioResultGroup({ ...workflow, name: '其他工作流' }, configuration, settings),
  ).toBeUndefined();
  expect(studioResultGroup(workflow, form, settings)).toBeUndefined();
  for (const mode of ['只看定妆', '补拍表情', '自由组合']) {
    expect(
      studioResultGroup(workflow, configuration, { ...settings, values: { mode } }),
    ).toBeUndefined();
  }
  configuration.fields[0].default = '只看定妆';
  expect(
    studioResultGroup(workflow, configuration, { ...settings, values: { mode: '整套角色' } }),
  ).toBe(name);
});

test('只允许沿用当前工作流当前版本的成功定妆', () => {
  const current = { id: 'character', versionId: 'v2' };
  const run = { workflowId: 'character', versionId: 'v2', status: 'succeeded' } as const;
  expect(canReusePortrait(current, run)).toBe(true);
  expect(canReusePortrait(current, { ...run, versionId: 'v1' })).toBe(false);
  expect(canReusePortrait(current, { ...run, workflowId: 'other' })).toBe(false);
  expect(canReusePortrait(current, { ...run, status: 'failed' })).toBe(false);
  expect(canReusePortrait(undefined, run)).toBe(false);
});

test('沿用定妆保留人物种子和参考图顺序，不复制输出选择或表演指令', () => {
  const result = portraitInputs(form, {
    ...parameters,
    second: { assetId: 'costume' },
    first: { assetId: 'person' },
  });
  expect(result).toEqual({
    idea: '修伞匠',
    values: { extra: '保留眼镜', style: '手绘', steps: '精制', seed: parameters.seed },
    assets: ['person', 'costume'],
  });
  expect(portraitInputs(form, parameters).assets).toEqual([]);
});

test('旧版的画风、人物种子或参考端口无法对应时停止恢复', () => {
  expect(() => portraitInputs(form, { ...parameters, style: '旧选项' })).toThrow();
  expect(() => portraitInputs(form, { ...parameters, seed: null })).toThrow();
  expect(() => portraitInputs(form, { ...parameters, removed: { assetId: 'person' } })).toThrow();
});
