import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configuredItemIdOf } from '@opengxp/tap-manifest';
import { assertSource } from '@opengxp/tap-eval';
import { syntheticProfile } from '../apps/node-proxy/profile.ts';
import { rehearse } from '../apps/node-proxy/qualify.ts';
import { completionPath, referenceServer } from '../apps/node-proxy/server.ts';

const fixtures = 'fixtures/synthetic-node';

// @req TAP-FR-08 TAP-INV-02 TAP-INV-03 TAP-INV-07
test('one changed fixture byte prevents a listener and emits a content-free refusal', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-node-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(fixtures, dir, { recursive: true });
  const profile = await syntheticProfile();
  for (const relative of [
    'weights/dummy.safetensors',
    'tokenizer/tokenizer.json',
    'templates/chat.jinja',
    'decoding.json',
  ]) {
    const path = join(dir, relative);
    const bytes = await readFile(path);
    bytes[0] ^= 1;
    await writeFile(path, bytes);
    const logs: unknown[] = [];
    await assert.rejects(
      referenceServer(profile, dir, 'test', event => logs.push(event)),
      /startup refused/,
    );
    assert.deepEqual(logs, [{ code: 'TAP_E_DIGEST_MISMATCH' }]);
    bytes[0] ^= 1;
    await writeFile(path, bytes);
  }
});

// @req TAP-FR-08 TAP-INV-07 TAP-INV-10
test('even a matching synthetic approval cannot authorize a different runtime', async () => {
  const profile = await syntheticProfile();
  assert.throws(() => assertSource(profile.manifest, 'loopback'), /Calibration runtime/);
  profile.manifest.runtime.imageOrBinarySha256 = 'sha256:' + '0'.repeat(64);
  const id = configuredItemIdOf(profile.manifest);
  profile.expectedConfiguredItemId = id;
  Object.assign(profile.approvedList.items[0], { configuredItemId: id, manifestSha256: id });
  const logs: unknown[] = [];
  await assert.rejects(
    referenceServer(profile, fixtures, 'test', event => logs.push(event)),
    /startup refused/,
  );
  assert.deepEqual(logs, [{ code: 'TAP_E_RUNTIME_MISMATCH' }]);
});

// @req TAP-FR-08 TAP-INV-03 TAP-INV-07
test('synthetic HTTP rehearsal rejects overrides and overflow, recovers and keeps canaries out of diagnostics', async t => {
  const profile = await syntheticProfile();
  const key = 'synthetic-access-marker';
  const logs: unknown[] = [];
  const server = await referenceServer(profile, fixtures, key, event => logs.push(event));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  const id = profile.expectedConfiguredItemId;
  const rehearsal = await rehearse(origin, profile, fixtures, key);
  assert.equal(rehearsal.configuredItemId, id);
  assert.equal(rehearsal.modelLoaded, false);
  const rejected = await fetch(origin + completionPath, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({ model: id, stream: false, messages: [{ role: 'system', content: 'private-marker' }] }),
  });
  assert.equal(rejected.status, 400);
  assert.equal(rejected.headers.get('X-Tap-Configured-Item-Id'), id);
  assert.deepEqual(await rejected.json(), { error: { code: 'INVALID_MESSAGE' } });
  assert.deepEqual(
    logs,
    [
      'READY',
      'ACCESS_DENIED',
      'ACCESS_DENIED',
      'INVALID_REQUEST',
      'ITEM_MISMATCH',
      'UNSUPPORTED_OPTIONS',
      'CONTEXT_LIMIT',
      'REQUEST_LIMIT',
      'INVALID_MESSAGE',
    ].map(code => ({ code, configuredItemId: id })),
  );
});
