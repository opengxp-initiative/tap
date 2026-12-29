import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { test, type TestContext } from 'node:test';
import { signerFromSeed } from '@opengxp/ink-format';
import { configuredItemIdOf, isSyntheticItem } from '@opengxp/tap-manifest';
import { digestOf } from '@opengxp/kit';
import { supervisedServer } from '../apps/node-proxy/engine.ts';
import { syntheticProfile } from '../apps/node-proxy/profile.ts';
import { signTransfer } from '../packages/intake/src/index.ts';
import { signApproval } from '../packages/intake/src/signatures.ts';
import { Gateway, operational } from '../packages/qualify/src/gateway.ts';
import { installation } from '../packages/qualify/src/installation.ts';

async function listen(t: TestContext, server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return 'http://127.0.0.1:' + address.port;
}

// @req TAP-FR-13 TAP-FR-16 TAP-INV-01 TAP-INV-03 TAP-INV-04 TAP-INV-05 TAP-INV-06 TAP-INV-07
test('supervisor admits a checked loopback engine, emits Pin-compatible SSE and never forwards partial or mislabeled text', async t => {
  const { manifest, approvedList } = await syntheticProfile();
  manifest.runtime.name = 'loopback-fixture';
  manifest.runtime.buildId = 'mock-engine';
  const id = configuredItemIdOf(manifest);
  const publisher = signerFromSeed(randomBytes(32)),
    qa = signerFromSeed(randomBytes(32));
  const options = { dir: 'fixtures/synthetic-node', publisher: 'Synthetic', licence: 'MIT' };
  const transfer = await signTransfer(options, manifest, publisher);
  approvedList.approvedByKeyId = qa.keyId;
  Object.assign(approvedList.items[0], { configuredItemId: id, manifestSha256: id });
  const install = {
    ...options,
    transfer,
    publisherRoot: publisher.publicKey,
    qaRoot: qa.publicKey,
    approved: signApproval(approvedList, qa),
    purpose: 'synthetic-only',
    runtime: process.execPath,
  };
  const key = randomBytes(32).toString('hex');
  let active = 'wrong';
  let behavior = 'ok';
  const received: unknown[] = [];
  const engine = await listen(
    t,
    createServer(async (req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: active }] }));
      const data = [];
      for await (const part of req) data.push(part);
      received.push({ body: JSON.parse(Buffer.concat(data).toString()), auth: req.headers.authorization });
      if (behavior === 'redirect') {
        res.writeHead(307, { location: '/v1/models' });
        return res.end();
      }
      res.end(
        JSON.stringify({
          model: active,
          choices: [
            {
              finish_reason: behavior === 'partial' ? 'length' : 'stop',
              message: { role: 'assistant', content: behavior === 'blank' ? '    ' : 'Fixture reply' },
            },
          ],
          usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: behavior === 'count' ? 99 : 5 },
        }),
      );
    }),
  );
  const supervise = () => supervisedServer(manifest, install, engine, key, 'engine-credential');
  await assert.rejects(supervisedServer(manifest, install, 'http://external.invalid', key), /loopback/);
  await assert.rejects(supervisedServer(manifest, install, engine, ''), /GATEWAY_CREDENTIAL/);
  await assert.rejects(supervisedServer(manifest, install, engine, key, key), /GATEWAY_CREDENTIAL/);
  await assert.rejects(supervise(), /ENGINE_IDENTITY/);
  active = id;
  const node = await listen(t, await supervise());
  const identity = await fetch(node + '/v1/tap/identity');
  assert.equal(identity.headers.get('x-tap-configured-item-id'), id);
  assert.deepEqual(await identity.json(), { configuredItemId: id, modelLoaded: false, synthetic: true });
  const messages = [
    { role: 'system', content: 'Synthetic test' },
    { role: 'user', content: 'private-marker' },
  ];
  async function send(overrides = {}, credential = key) {
    const response = await fetch(node + '/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + credential },
      body: JSON.stringify({
        model: id,
        messages,
        max_tokens: 256,
        stream: true,
        stream_options: { include_usage: true },
        ...overrides,
      }),
    });
    assert.equal(response.headers.get('x-tap-configured-item-id'), id);
    return response;
  }
  assert.equal((await send({}, 'wrong')).status, 401);
  assert.equal((await send({ tools: [] })).status, 400);
  assert.equal((await send({ max_tokens: 257 })).status, 400);
  assert.equal((await send({ messages: [{ role: 'user', content: 'x'.repeat(4096) }] })).status, 413);
  const typed = { type: 'text', text: 'private-marker' };
  const media = { type: 'image_url', image_url: { url: 'https://unsupported.invalid' } };
  for (const content of [
    [],
    typed,
    [media],
    [typed, media],
    [typed, typed],
    [{ ...typed, extra: true }],
    [{ type: 'text', text: 1 }],
  ]) {
    const invalid = await send({ messages: [{ role: 'user', content }] });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: { code: 'INVALID_MESSAGE' } });
  }
  const overflow = [{ type: 'text', text: 'ü'.repeat(2048) }];
  assert.equal((await send({ messages: [{ role: 'user', content: overflow }] })).status, 413);
  assert.equal(received.length, 0);
  const ok = await send();
  assert.equal(ok.headers.get('content-type'), 'text/event-stream');
  const chunks = (await ok.text())
    .trim()
    .split('\n\n')
    .map(s => s.slice(6));
  assert.equal(chunks[2], '[DONE]');
  assert.equal(JSON.parse(chunks[0]).choices[0].delta.content, 'Fixture reply');
  assert.equal(JSON.parse(chunks[1]).usage.total_tokens, 5);
  assert.deepEqual(received, [
    {
      auth: 'Bearer engine-credential',
      body: { model: id, messages, stream: false, max_tokens: 256, temperature: 0, seed: 42 },
    },
  ]);
  const pi = await send({ messages: [messages[0], { role: 'user', content: [typed] }] });
  assert.equal(pi.status, 200);
  assert.match(await pi.text(), /data: \[DONE\]/);
  assert.deepEqual(received[1], received[0]);
  for (const name of ['partial', 'redirect', 'count', 'blank', 'identity']) {
    behavior = name;
    if (name === 'identity') active = 'another';
    const failure = await send();
    assert.equal(failure.status, 502);
    assert.deepEqual(await failure.json(), { error: { code: 'ENGINE_FAILURE' } });
  }
  assert.equal((await fetch(node + '/v1/tap/identity')).status, 503);
  behavior = 'ok';
  active = id;
  const recovered = await send({ stream: false, stream_options: undefined });
  assert.equal(recovered.status, 200);
  assert.equal((await recovered.json()).choices[0].message.content, 'Fixture reply');
  const gateway = new Gateway(node, manifest, key);
  assert.equal((await installation(gateway, install)).synthetic, true);
  const report = await operational(gateway, ['Synthetic test']);
  assert.equal(report.synthetic, true);
  assert.equal(report.checks[2].result, 'pass');
});

// @req TAP-FR-16 TAP-FR-10 TAP-FR-11
test('a different build cannot erase fixture identity or promote its model-loaded claim', async t => {
  const { manifest } = await syntheticProfile();
  manifest.runtime.name = 'loopback-fixture';
  manifest.runtime.buildId = 'mock-engine';
  manifest.quantization.scheme = 'int8';
  assert.equal(isSyntheticItem(manifest), true);
  const id = configuredItemIdOf(manifest);
  const node = await listen(
    t,
    createServer((_request, response) => {
      response.setHeader('X-Tap-Configured-Item-Id', id);
      response.end(JSON.stringify({ configuredItemId: id, synthetic: false, modelLoaded: true }));
    }),
  );
  const gateway = new Gateway(node, manifest, '');
  await assert.rejects(gateway.identity(), /TAP_E_IDENTITY/);
  const report = await operational(gateway, ['Synthetic test']);
  assert.equal(report.synthetic, true);
  assert.equal(report.checks[2].result, 'fail');
  assert.equal(report.checks[3].result, 'not-run');

  manifest.weights[0].sha256 = digestOf('different test bytes');
  assert.equal(isSyntheticItem(manifest), false);
  manifest.quantization.scheme = ' Synthetic ';
  assert.equal(isSyntheticItem(manifest), true);
  assert.equal(new Gateway(node, manifest).synthetic, true);
});
