import assert from 'node:assert/strict';
import test from 'node:test';
import type { InputValue, WorkflowForm, WorkflowInput } from '@comfyshop/api-client';
import { applyInputPatch } from './form-values.ts';
import { runParameterState, sameInputValue } from './run-parameter-state.ts';

function field(id: string, kind: WorkflowInput['kind'], value: InputValue): WorkflowInput {
  return {
    id,
    kind,
    default: value,
    label: id,
    nodeId: id,
    nodeTitle: id,
    inputName: id,
    choices: [],
    acceptedContentTypes: [],
    minimum: null,
    maximum: null,
    step: null,
    multiline: false,
    named: true,
    primary: false,
    integerAsString: false,
    optional: false,
  };
}

function form(fields: WorkflowInput[], hidden: string[] = []): WorkflowForm {
  return {
    catalogLimited: false,
    costEstimate: null,
    machineId: 'machine',
    versionId: 'version',
    schemaHash: 'hash',
    fields,
    issues: [],
    parameterLayout: hidden.map((fieldId) => ({
      fieldId,
      section: 'hidden',
      displayName: '隐藏选项',
      help: null,
      control: null,
      defaultValue: null,
    })),
    parameterControls: {},
    parameterPresentation: {},
    originalDefaults: {},
    sharedAssets: [],
    maxAssetBytes: null,
  };
}

const defaultSection = {
  section: 'default',
  displayName: null,
  help: null,
  control: null,
  defaultValue: null,
} as const;

await test('conditional fields follow the draft and keep their previous input', () => {
  const layout = form([
    { ...field('mode', 'choice', 'follow'), choices: ['follow', 'custom'] },
    field('width', 'integer', 1024),
    field('cfg', 'number', 1),
    field('negative', 'string', ''),
  ]);
  layout.parameterLayout = [
    {
      fieldId: 'width',
      section: 'default',
      displayName: null,
      help: null,
      control: null,
      defaultValue: null,
      showWhen: { fieldId: 'mode', value: 'custom', negate: false },
    },
    {
      fieldId: 'negative',
      section: 'advanced',
      displayName: null,
      help: null,
      control: null,
      defaultValue: null,
      showWhen: { fieldId: 'cfg', value: 1, negate: true },
    },
  ];
  const draft = { width: 1920, negative: '重影' };
  const following = runParameterState(layout, draft);
  assert.deepEqual([...following.inactive], ['width', 'negative']);
  assert.equal(following.values.width, 1920);
  assert.equal(following.values.negative, '重影');

  const custom = runParameterState(layout, { ...draft, mode: 'custom', cfg: 2 });
  assert.equal(custom.inactive.size, 0);
  assert(custom.visibleRows.has('width'));
  assert(custom.visibleRows.has('negative'));

  layout.fields = layout.fields.filter(({ id }) => id !== 'mode');
  const otherMachine = runParameterState(layout, draft);
  assert(otherMachine.visibleRows.has('width'));
});

await test('an empty optional controller disables the whole chain and uses its defaults', () => {
  const layout = form([
    { ...field('manual', 'boolean', null), optional: true },
    { ...field('quality', 'choice', 'standard'), choices: ['standard', 'fine'] },
    field('width', 'integer', 1024),
    field('preset', 'string', '初始提示词'),
  ]);
  layout.parameterLayout = [
    {
      ...defaultSection,
      fieldId: 'quality',
      showWhen: { fieldId: 'manual', value: true, negate: false },
    },
    {
      ...defaultSection,
      fieldId: 'width',
      showWhen: { fieldId: 'quality', value: 'fine', negate: false },
    },
    {
      ...defaultSection,
      fieldId: 'preset',
      showWhen: { fieldId: 'manual', value: true, negate: true },
    },
  ];
  const draft = { quality: 'unavailable', width: 2048 };
  const preset = runParameterState(layout, draft);
  assert.deepEqual([...preset.inactive], ['quality', 'width']);
  assert.equal(preset.values.quality, 'unavailable');
  assert.equal(preset.values.width, 2048);
  assert.equal(preset.effectiveValues.quality, 'standard');
  assert.equal(preset.effectiveValues.width, 1024);
  assert.equal(preset.issues.size, 0);

  const manual = runParameterState(layout, { ...draft, manual: true });
  assert(manual.visibleRows.has('quality'));
  assert.equal(manual.issues.get('quality')?.kind, 'choice');
  assert(manual.inactive.has('preset'));
});

await test('reference groups keep their position in the authored layout', () => {
  const layout = form([field('image', 'image', null), field('prompt', 'string', '')]);
  layout.referenceGroups = [{ label: '参考图', fieldIds: ['image'], minimum: 1 }];
  layout.parameterLayout = ['prompt', 'image'].map((fieldId) => ({ ...defaultSection, fieldId }));
  assert.deepEqual([...runParameterState(layout, null).visibleRows.keys()], ['prompt', 'image']);
});

await test('hidden choices can be repaired only when their initial choice is unavailable', () => {
  const layout = form(
    [
      { ...field('choice', 'choice', 'template'), choices: ['other'] },
      field('internal', 'integer', 10),
    ],
    ['choice', 'internal'],
  );
  const unresolved = runParameterState(layout, null);
  assert.equal(unresolved.issues.get('choice')?.kind, 'choice');
  assert.equal(unresolved.locked.has('choice'), false);

  const draft = { choice: 'other', internal: 100 };
  const repaired = runParameterState(layout, draft);
  assert.equal(repaired.values.choice, 'other');
  assert.equal(repaired.values.internal, 10);
  assert.equal(repaired.issues.size, 0);
  assert.deepEqual(
    repaired.groups.hidden.map(({ id }) => id),
    ['choice', 'internal'],
  );

  layout.fields[0].choices = ['template', 'other'];
  const compatible = runParameterState(layout, draft);
  assert.equal(compatible.values.choice, 'template');
  assert.equal(compatible.locked.has('choice'), true);

  layout.fields[0].choices = [];
  const missing = runParameterState(layout, draft);
  assert(missing.locked.has('choice'));
  assert.match(missing.issues.get('choice')?.message ?? '', /切换工作机/);
});

await test('a native workflow retains an unlisted model value for worker preflight', () => {
  const layout = form([
    {
      ...field('model', 'choice', 'custom.safetensors'),
      choices: ['available.safetensors'],
      runtimeChoice: true,
    },
    field('source', 'image', null),
  ]);
  const incomplete = runParameterState(layout, null);
  assert.equal(incomplete.issues.get('source')?.kind, 'asset');
  assert.equal(incomplete.issues.has('model'), false);
  const ready = runParameterState(layout, { source: { assetId: 'asset' } });
  assert.equal(ready.issues.size, 0);
  assert.equal(ready.values.model, 'custom.safetensors');
  assert(sameInputValue(ready.values.source, { assetId: 'asset' }));
});

await test('explicit overrides keep their values when editing is locked again', () => {
  const layout = form(
    [
      field('internal', 'integer', 32),
      { ...field('option', 'choice', 'original'), choices: ['original', 'different'] },
      field('prompt', 'string', 'original prompt'),
    ],
    ['internal', 'option'],
  );
  const draft = { internal: 123, prompt: 'user prompt' };
  // 重跑时字段初始值来自执行记录，和作者原始默认值可能不同。
  layout.originalDefaults.internal = 24;
  const unlocked = runParameterState(layout, draft, { editHidden: true });
  assert.equal(unlocked.locked.size, 0);
  assert.equal(unlocked.values.internal, 32);

  const hiddenValues = { internal: 40, option: 'different' };
  const relocked = runParameterState(layout, draft, { hiddenValues });
  assert(relocked.locked.has('internal') && relocked.locked.has('option'));
  assert.deepEqual([...relocked.changedHidden], ['internal', 'option']);
  assert.deepEqual(relocked.values, { internal: 40, option: 'different', prompt: 'user prompt' });

  const reset = { internal: undefined, option: undefined };
  const restored = runParameterState(layout, applyInputPatch(draft, reset), {
    hiddenValues: applyInputPatch(hiddenValues, reset),
  });
  assert.deepEqual(restored.values, { internal: 32, option: 'original', prompt: 'user prompt' });
  assert.equal(restored.changedHidden.size, 0);
});

await test('a hidden override incompatible with the selected work machine remains repairable', () => {
  const layout = form(
    [{ ...field('option', 'choice', 'original'), choices: ['original', 'alternative'] }],
    ['option'],
  );
  const hiddenValues = { option: 'different' };
  const incompatible = runParameterState(layout, null, { hiddenValues });
  assert.equal(incompatible.values.option, 'different');
  assert(!incompatible.locked.has('option'));
  assert.equal(incompatible.issues.get('option')?.kind, 'choice');
  const repaired = runParameterState(layout, null, { hiddenValues: { option: 'alternative' } });
  assert(repaired.locked.has('option'));
  assert.equal(repaired.issues.size, 0);
  layout.fields[0].choices = [];
  assert(runParameterState(layout, null, { hiddenValues, editHidden: true }).locked.has('option'));
});
