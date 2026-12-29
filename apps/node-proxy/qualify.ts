import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { verifyStartupManifest } from '@opengxp/tap-manifest';
import { accessFile, imageProfile, syntheticProfile, type Profile } from './profile.ts';
import { completionPath, identityPath, referenceServer } from './server.ts';

async function request(origin: string, id: string, status: number, body?: string, key?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (key) headers.authorization = 'Bearer ' + key;
  const response = await fetch(origin + (body === undefined ? identityPath : completionPath), {
    method: body === undefined ? 'GET' : 'POST',
    headers,
    body,
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  });
  assert.equal(response.status, status);
  assert.equal(response.headers.get('X-Tap-Configured-Item-Id'), id);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

export async function rehearse(origin: string, profile: Profile, store: string, key: string) {
  const id = profile.expectedConfiguredItemId;
  const identity = await request(origin, id, 200);
  assert.deepEqual(identity, { configuredItemId: id, synthetic: true, modelLoaded: false });
  const startup = { ...profile, baseDir: store };
  assert.ok((await verifyStartupManifest(startup)).ok);
  const modified = structuredClone(startup);
  modified.manifest.weights[0].sha256 = 'sha256:' + '0'.repeat(64);
  const result = await verifyStartupManifest(modified);
  assert.ok(!result.ok && result.findings.some(f => f.code === 'TAP_E_DIGEST_MISMATCH'));
  const body = { model: id, stream: false, messages: [{ role: 'user', content: 'Synthetic probe' }] };
  const probe = JSON.stringify(body);
  const reject = async (data: string, status: number, code: string, credential = key) => {
    assert.deepEqual(await request(origin, id, status, data, credential), { error: { code } });
  };
  await reject(probe, 401, 'ACCESS_DENIED', '');
  await reject(probe, 401, 'ACCESS_DENIED', 'invalid');
  await reject('{', 400, 'INVALID_REQUEST');
  await reject(JSON.stringify({ ...body, model: 'unknown' }), 409, 'ITEM_MISMATCH');
  await reject(JSON.stringify({ ...body, temperature: 1 }), 400, 'UNSUPPORTED_OPTIONS');
  await reject(
    JSON.stringify({ ...body, messages: [{ role: 'user', content: 'x'.repeat(4097) }] }),
    413,
    'CONTEXT_LIMIT',
  );
  await reject('x'.repeat(33000), 413, 'REQUEST_LIMIT');
  const check = async () => {
    const reply = await request(origin, id, 200, probe, key);
    assert.deepEqual(reply, {
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '{"synthetic":true}' } }],
    });
  };
  await check();
  await check();
  await Promise.all(Array.from({ length: 4 }, check));
  const streamed = await fetch(origin + completionPath, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify({
      ...body,
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Synthetische Prüfung' }] }],
      stream: true,
      max_tokens: profile.manifest.decoding.maxTokens,
      stream_options: { include_usage: true },
    }),
  });
  assert.equal(streamed.status, 200);
  assert.equal(streamed.headers.get('x-tap-configured-item-id'), id);
  assert.equal(streamed.headers.get('content-type'), 'text/event-stream');
  const [delta, totals, end] = (await streamed.text()).trim().split('\n\n');
  assert.equal(JSON.parse(delta.slice(6)).choices[0].delta.content, '{"synthetic":true}');
  assert.equal(JSON.parse(totals.slice(6)).usage.prompt_tokens, Buffer.byteLength('Synthetische Prüfung'));
  assert.equal(JSON.parse(totals.slice(6)).usage.completion_tokens, Buffer.byteLength('{"synthetic":true}'));
  assert.equal(end, 'data: [DONE]');
  return {
    configuredItemId: id,
    synthetic: true,
    modelLoaded: false,
    checks: [
      'startup',
      'digest-mismatch',
      'identity',
      'access',
      'malformed',
      'model',
      'overrides',
      'limits',
      'recovery',
      'repeatability',
      'stream',
    ],
    serial: 2,
    concurrent: 4,
  };
}

async function local() {
  const profile = await syntheticProfile();
  const store = 'fixtures/synthetic-node';
  const key = randomBytes(32).toString('hex');
  const server = await referenceServer(profile, store, key, () => {});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    return await rehearse('http://127.0.0.1:' + address.port, profile, store, key);
  } finally {
    server.close();
  }
}

function inspectContainer() {
  const mounts = readFileSync('/proc/self/mountinfo', 'utf8')
    .split('\n')
    .map(line => line.split(' '));
  for (const path of ['/', '/store'])
    assert.ok(
      mounts
        .find(m => m[4] === path)?.[5]
        .split(',')
        .includes('ro'),
    );
  const status = readFileSync('/proc/self/status', 'utf8');
  assert.match(status, /^NoNewPrivs:\s+1$/m);
  assert.match(status, /^CapEff:\s+0+$/m);
  assert.equal(process.getuid?.(), 1000);
  assert.ok(
    Object.values(networkInterfaces())
      .flat()
      .every(address => address?.internal),
  );
  return ['read-only-root', 'read-only-store', 'no-new-privileges', 'no-capabilities', 'unprivileged', 'loopback-only'];
}

if (import.meta.main) {
  try {
    const mode = process.argv[2];
    const origin = 'http://127.0.0.1:8080';
    if (mode === '--health') {
      const id = imageProfile().expectedConfiguredItemId;
      assert.deepEqual(await request(origin, id, 200), { configuredItemId: id, synthetic: true, modelLoaded: false });
    } else if (mode === '--local') {
      console.log(JSON.stringify({ ...(await local()), containerChecks: 'not-run' }));
    } else {
      assert.equal(mode, undefined);
      const containerChecks = inspectContainer();
      const result = await rehearse(origin, imageProfile(), '/store', readFileSync(accessFile, 'utf8'));
      console.log(JSON.stringify({ ...result, containerChecks }));
    }
  } catch {
    console.error('Synthetic reference check failed');
    process.exitCode = 1;
  }
}
