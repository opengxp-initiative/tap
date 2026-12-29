import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { parseSet, prompt, verifyReport, type Case } from '@opengxp/tap-eval';
import { configuredItemIdOf } from '@opengxp/tap-manifest';
import { syntheticItem } from '../packages/eval-runner/src/adapter.ts';

// @req TAP-FR-02 TAP-FR-04 TAP-FR-05 TAP-FR-16
test('real loopback HTTP carries only the prompts and returns a replayable bilingual report', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-loopback-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const raw: Case[] = JSON.parse(await readFile('evals/v0.1/cases.json', 'utf8'));
  const set = parseSet(raw.filter(c => c.id === 'ext-en-0042' || c.id === 'ext-de-0042'));
  const { manifest } = await syntheticItem();
  manifest.runtime.name = 'synthetic-http-fixture';
  manifest.runtime.buildId = 'gateway-test';
  const id = configuredItemIdOf(manifest);
  const config = join(dir, 'manifest.json');
  const out = join(dir, 'results.json');
  await writeFile(config, JSON.stringify(manifest));
  await writeFile(join(dir, 'cases.json'), JSON.stringify(set.cases));
  await writeFile(join(dir, 'digest.txt'), set.digest);

  const requests: unknown[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) body += chunk;
    const example = set.cases[requests.length];
    const { model, stream, messages } = JSON.parse(body);
    requests.push({
      method: req.method,
      path: req.url,
      admission: req.headers.authorization,
      model,
      stream,
      roles: messages.map((m: { role: string }) => m.role),
      input: JSON.parse(messages[1].content),
    });
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Tap-Configured-Item-Id': id });
    const message = { role: 'assistant', content: JSON.stringify(example.expected), refusal: null, tool_calls: [] };
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = 'http://127.0.0.1:' + address.port;
  const args = ['eval', 'run', '--set', dir, '--manifest', config, '--node', endpoint, '--out', out];
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'apps/cli/main.ts', ...args], {
    env: { TAP_ADMISSION: 'fixture' },
    timeout: 20000,
  });
  assert.deepEqual(
    requests,
    set.cases.map(c => ({
      method: 'POST',
      path: '/v1/chat/completions',
      admission: 'Bearer fixture',
      model: id,
      stream: false,
      roles: ['system', 'user'],
      input: prompt(c),
    })),
  );
  const digest = stdout.match(/Report\s+(sha256:[a-f0-9]{64})/)?.[1];
  assert.ok(digest);
  const replay = verifyReport(set, JSON.parse(await readFile(out, 'utf8')), digest);
  assert.equal(replay.source, 'loopback');
  assert.equal(replay.synthetic, true);
  const { synthetic: _removed, ...unlabeled } = replay;
  assert.throws(() => verifyReport(set, unlabeled, digest), /replay/);
  assert.match(stdout, /Synthetic configuration/);
  assert.match(await readFile(join(dir, 'results.md'), 'utf8'), /Synthetic configuration/);
  assert.equal(replay.bothPass, 1);
  assert.doesNotMatch(JSON.stringify(replay), /Bearer fixture/);
});
