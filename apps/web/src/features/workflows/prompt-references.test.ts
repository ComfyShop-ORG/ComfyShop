import assert from 'node:assert/strict';
import test from 'node:test';
import {
  displayPrompt,
  editPromptDisplay,
  promptOptions,
  promptMentionText,
  recordPromptEdit,
  replacePromptSelection,
  resolvePromptText,
} from './prompt-references.ts';
import type { PromptOption } from './prompt-references.ts';

const group = {
  promptFieldId: 'prompt',
  fieldIds: ['first', 'second'],
  prefix: '<Picture ',
  suffix: '>',
};
const portrait: PromptOption = {
  sourceId: 'portrait/second',
  fieldId: 'second',
  assetId: 'portrait',
  name: 'long-portrait.png',
  label: '参考图 2',
  token: '<Picture 2>',
  group,
};
const scene: PromptOption = {
  sourceId: 'scene/first',
  fieldId: 'first',
  assetId: 'scene',
  name: 'scene.png',
  label: '参考图 1',
  token: '<Picture 1>',
  group,
};
const bindings = { 'long-portrait.png': 'portrait/first', 'scene.png': 'scene/second' };
const visible = (text: string) => text.replace(/[\u2060\u202f]/gu, '').replace(/\u00a0/gu, ' ');

await test('provider numbering counts earlier assets, external source lines and voice IDs', () => {
  const form = {
    catalogLimited: false,
    versionId: 'v1',
    schemaHash: 'hash',
    fields: [],
    issues: [],
    parameterLayout: [],
    parameterControls: {},
    parameterPresentation: {},
    originalDefaults: {},
    sharedAssets: [],
    maxAssetBytes: null,
    costEstimate: null,
    promptReferences: [
      {
        ...group,
        fieldIds: ['second'],
        precedingFieldIds: ['first', 'speaker'],
        precedingLineFieldIds: ['urls'],
        startIndex: 0 as const,
      },
    ],
  };
  const options = (values: Record<string, string | undefined>) =>
    promptOptions(form, 'prompt', [portrait, scene], values);
  assert.equal(options({ speaker: 'voice', urls: 'one\r\ntwo\n  ' })[0].token, '<Picture 4>');
  assert.equal(options({})[0].token, '<Picture 1>');
  assert.equal(options({ urls: undefined })[0].token, undefined);
});

await test('existing references display the current parameter after reordering', () => {
  const value = 'Keep @[long-portrait.png] in @[scene.png].';
  const resolved = resolvePromptText(value, bindings, [scene, portrait]);
  const display = displayPrompt(value, resolved.mentions);
  assert.equal(visible(display.text), 'Keep @参考图 2 in @参考图 1.');
  assert.equal(
    promptMentionText('scene.png', scene),
    '\u202f@\u2060参\u2060考\u2060图\u00a01\u202f',
  );
  assert.equal(resolved.text, 'Keep <Picture 2> in <Picture 1>.');
  assert.equal(resolved.found.get('long-portrait.png')?.fieldId, 'second');
  const end = display.mentions[0].displayEnd;
  assert.equal(
    replacePromptSelection(display, end, end, ' here'),
    'Keep @[long-portrait.png] here in @[scene.png].',
  );
});

await test('editing at equal labels keeps the other material reference', () => {
  const value = '@[long-portrait.png]@[scene.png]';
  const resolved = resolvePromptText(value, bindings, [scene, { ...portrait, label: scene.label }]);
  const display = displayPrompt(value, resolved.mentions);
  const label = promptMentionText('scene.png', scene);
  assert.equal(display.text, label + label);
  assert.equal(editPromptDisplay(display, label, 0), '@[scene.png]');
  assert.equal(editPromptDisplay(display, label, label.length), '@[long-portrait.png]');
});

await test('editing inside one displayed mention keeps visible text and other bindings', () => {
  const value = '@[long-portrait.png] and @[scene.png]';
  const display = displayPrompt(
    value,
    resolvePromptText(value, bindings, [scene, portrait]).mentions,
  );
  const at = display.text.indexOf('2');
  const edited = display.text.slice(0, at) + 'A' + display.text.slice(at);
  assert.equal(editPromptDisplay(display, edited, at + 1), '@参考图 A2 and @[scene.png]');
});

await test('undo and redo keep the correct bindings for indistinguishable displayed labels', () => {
  const options = [scene, { ...portrait, label: scene.label }];
  const value = '@[long-portrait.png]@[scene.png]';
  const before = displayPrompt(value, resolvePromptText(value, bindings, options).mentions);
  const history = { index: 0, edits: [] };
  const afterValue = recordPromptEdit(
    before,
    promptMentionText('scene.png', scene),
    0,
    'deleteContentBackward',
    history,
  );
  assert.equal(afterValue, '@[scene.png]');
  const after = displayPrompt(
    afterValue,
    resolvePromptText(afterValue, bindings, options).mentions,
  );
  assert.equal(recordPromptEdit(after, before.text, 0, 'historyUndo', history), value);
  assert.equal(recordPromptEdit(before, after.text, 0, 'historyRedo', history), afterValue);
});
