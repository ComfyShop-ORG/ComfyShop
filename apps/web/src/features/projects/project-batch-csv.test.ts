import assert from 'node:assert/strict';
import { test } from 'node:test';
import { batchCsvTemplate, readBatchCsv } from './project-batch-csv.ts';

void test('CSV 保留带引号的换行、逗号和转义引号', () => {
  assert.deepEqual(
    readBatchCsv('\uFEFF#row,prompt,image\r\n图一,"第一行, ""风景""\r\n第二行",图.png\r\n'),
    [
      ['#row', 'prompt', 'image'],
      ['图一', '第一行, "风景"\r\n第二行', '图.png'],
    ],
  );
  assert.deepEqual(readBatchCsv('名称,值\n无参数,'), [
    ['名称', '值'],
    ['无参数', ''],
  ]);
});

void test('CSV 拒绝不完整的引号，模板可用同一规则读取', () => {
  assert.equal(readBatchCsv('prompt\n"未结束'), null);
  assert.equal(readBatchCsv('prompt\n"内容"其他'), null);
  assert.deepEqual(readBatchCsv(batchCsvTemplate(['3:text', 'node"id'])), [
    ['#row', '3:text', 'node"id'],
  ]);
});

void test('CSV 略过空行，并在读取到行数上限时停止', () => {
  assert.deepEqual(readBatchCsv('参数\n\n ,\n1\n2\n3\n"未结束', 3), [['参数'], ['1'], ['2']]);
});
