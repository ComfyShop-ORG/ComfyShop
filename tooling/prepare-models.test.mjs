import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { prepare } from '../apps/web/scripts/prepare-models.mjs';

test('模型下载只重试临时故障，离线恢复也核对内容摘要', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'comfyshop-models-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const payload = Buffer.from('verified contents');
  const sha256 = createHash('sha256').update(payload).digest('hex');
  const cache = join(root, 'cache');
  const env = { COMFYSHOP_MODEL_CACHE: cache };
  const offline = { ...env, COMFYSHOP_MODEL_OFFLINE: '1' };
  let requests = 0;
  const server = createServer((_, response) => {
    if (++requests === 1) response.writeHead(503).end();
    else response.end(payload);
  });
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => server.close());
  const spec = {
    base: pathToFileURL(root + sep),
    file: 'models/weights.bin',
    sha256,
    url: `http://127.0.0.1:${server.address().port}/weights`,
  };
  const local = new URL(spec.file, spec.base);
  await prepare(spec, env);
  assert.equal(requests, 2);
  assert.deepEqual(await readFile(local), payload);
  await writeFile(local, 'truncated');
  await prepare(spec, offline);
  assert.deepEqual(await readFile(local), payload);
  await rm(local);
  await writeFile(join(cache, sha256), 'corrupt');
  await assert.rejects(prepare(spec, offline), /离线模型/);
  assert.equal(requests, 2);
  await assert.rejects(prepare({ ...spec, sha256: '0'.repeat(64) }, env), /校验失败/);
  await assert.rejects(readFile(local), { code: 'ENOENT' });
  assert.equal(requests, 3);
});
