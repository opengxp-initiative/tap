import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { evaluate, parseSet } from '@opengxp/tap-eval';
import { syntheticItem } from '../packages/eval-runner/src/adapter.ts';
import { prepareReport } from '../apps/cli/reports.ts';
import { digestOf } from '@opengxp/kit';

function run(...args: string[]) {
  const result = spawnSync(process.execPath, ['--import', 'tsx', 'apps/cli/main.ts', 'eval', ...args], {
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  return result;
}

// @req TAP-FR-15 TAP-FR-06
test('JSON evaluation summary keeps the negative control and independent replay machine-readable', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-summary-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'negative.json');
  const check = JSON.parse(run('check', '--json').stdout);
  const demo = run('demo', '--trap', '--json', '--out', file);
  assert.equal(demo.status, 1, demo.stderr);
  const result = JSON.parse(demo.stdout);
  assert.equal(result.n, 96);
  assert.equal(result.passed, 95);
  assert.equal(result.setDigest, check.setDigest);
  assert.equal(result.source, 'calibration');
  assert.doesNotMatch(demo.stdout, /ext-en-0042|answer/);
  const replay = run('verify', '--json', '--report', file, '--expect-report', result.reportDigest);
  assert.equal(replay.status, 1, replay.stderr);
  assert.deepEqual(JSON.parse(replay.stdout), result);
});

// @req TAP-FR-14 TAP-INV-02 TAP-INV-09
test('signed rehearsal reports fixture-only passes, preserves all gaps, and exports no private keys', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-rehearsal-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, 'example');
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, ['apps/cli/gxp-tap.mjs', ...args], { encoding: 'utf8' });
  const result = cli('rehearse', '--out', out);
  assert.equal(result.status, 3, result.stderr);
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.synthetic, true);
  assert.equal(summary.modelLoaded, false);
  assert.equal(summary.timestamped, false);
  assert.equal(summary.passed.length, 11);
  assert.deepEqual(summary.failed, []);
  assert.deepEqual(summary.gaps, ['OQ-10', 'OQ-11', 'OQ-12', 'OQ-14', 'OQ-15']);
  assert.deepEqual(
    summary.records.map((r: { kind: string }) => r.kind),
    ['iq', 'oq', 'regress', 'certificate'],
  );
  for (const row of summary.records) assert.equal(digestOf(await readFile(join(out, row.kind + '.ink'))), row.digest);
  for (const path of await readdir(out)) {
    assert.doesNotMatch(await readFile(join(out, path), 'utf8'), /PRIVATE KEY/);
    if (process.platform !== 'win32') assert.equal((await stat(join(out, path))).mode & 0o077, 0);
  }
  const checked = cli(
    'intake',
    'check',
    '--dir',
    'fixtures/synthetic-node',
    '--publisher',
    'Synthetic publisher',
    '--licence',
    'MIT',
    '--transfer',
    join(out, 'transfer.json'),
    '--publisher-root',
    join(out, 'publisher.pem'),
    '--out',
    join(dir, 'rechecked.json'),
  );
  assert.equal(checked.status, 0, checked.stderr);
  assert.deepEqual(await readFile(join(out, 'bom.json')), await readFile(join(dir, 'rechecked.json')));
  assert.equal(cli('rehearse', '--out', out).status, 2);
  if (process.env.GXP_INK_BIN) {
    const verify = cli(
      'cert',
      'verify',
      join(out, 'certificate.ink'),
      '--trust-root',
      join(out, 'issuer.pem'),
      '--expect-item',
      summary.records[3].configuredItemId,
      '--dir',
      'fixtures/synthetic-node',
      '--publisher',
      'Synthetic publisher',
      '--licence',
      'MIT',
      '--transfer',
      join(out, 'task-transfer.json'),
      '--publisher-root',
      join(out, 'publisher.pem'),
      '--evidence',
      join(out, 'measurements.txt'),
    );
    assert.equal(verify.status, 3, verify.stderr);
    assert.equal(JSON.parse(verify.stdout).receiverComparison, 'matched');
    assert.equal(JSON.parse(verify.stdout).certificate.tests.synthetic, true);
  }
});

// @req TAP-FR-07
test('CLI stops before evaluation when either output exists and preserves the original', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-collision-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const extension of ['md', 'json']) {
    const name = 'report.' + extension;
    const existing = join(dir, name);
    await writeFile(existing, 'earlier report');
    const result = run('demo', '--out', join(dir, 'report.json'));
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Output exists/);
    assert.doesNotMatch(result.stdout, /Scorer calibration/);
    assert.deepEqual(await readdir(dir), [name]);
    assert.equal(await readFile(existing, 'utf8'), 'earlier report');
    await rm(existing);
  }
});

// @req TAP-FR-05 TAP-FR-06 TAP-FR-07
test('CLI saves a private negative control and replays its exact digest and exit status', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-replay-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const json = join(dir, 'report.json');
  const summary = join(dir, 'report.md');
  const runTrap = run('demo', '--trap', '--out', json);
  assert.equal(runTrap.status, 1, runTrap.stderr);
  const report = JSON.parse(await readFile(json, 'utf8'));
  assert.ok(runTrap.stdout.includes(report.reportDigest));
  const text = await readFile(summary, 'utf8');
  assert.match(text, /ext-en-0042 · INVENTED:expiry/);
  assert.ok(text.includes(report.reportDigest));
  if (process.platform !== 'win32') {
    for (const file of [json, summary]) assert.equal((await stat(file)).mode & 0o077, 0);
  }
  const replay = run('verify', '--report', json, '--expect-report', report.reportDigest);
  assert.equal(replay.status, 1, replay.stderr);
  assert.match(replay.stdout, /95\/96 passed/);
  const modified = run('verify', '--report', json, '--expect-report', report.setDigest);
  assert.equal(modified.status, 2);
  assert.match(modified.stderr, /independent digest/);
  const repeated = run(
    'verify',
    '--report',
    json,
    '--expect-report',
    report.setDigest,
    '--expect-report=' + report.reportDigest,
  );
  assert.equal(repeated.status, 2);
  assert.match(repeated.stderr, /--expect-report/);
  assert.doesNotMatch(repeated.stdout, /Report reproduced/);
  const empty = run('verify', '--report', json, '--expect-report', report.reportDigest, '--node=');
  assert.equal(empty.status, 2);
  assert.match(empty.stderr, /--node/);
});

// @req TAP-FR-07
test('a late Markdown collision keeps the competing file and releases the JSON name for retry', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-late-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const json = join(dir, 'report.json');
  const summary = join(dir, 'report.md');
  const save = prepareReport(json);
  const set = parseSet(JSON.parse(await readFile('evals/v0.1/cases.json', 'utf8')));
  const report = evaluate(set, (await syntheticItem()).manifest, [], 'calibration');
  await writeFile(summary, 'competing report');
  assert.throws(() => save(report), { code: 'EEXIST' });
  assert.deepEqual(await readdir(dir), ['report.md']);
  assert.equal(await readFile(summary, 'utf8'), 'competing report');
  await rm(summary);
  save(report);
  assert.deepEqual(JSON.parse(await readFile(json, 'utf8')), report);
});

// @req TAP-FR-07
test('abrupt termination during summary generation exposes neither final report path', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-interrupt-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const json = join(dir, 'report.json');
  // Exit after JSON serialization without unwinding the writer's cleanup handlers.
  const script = `
    import { prepareReport } from './apps/cli/reports.ts';
    prepareReport(process.argv[1])({
      toJSON() { return { synthetic: true }; },
      get source() { process.exit(42); }
    });
  `;
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, json], {
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 42, result.stderr);
  for (const entry of await readdir(dir)) {
    assert.ok(entry !== 'report.json' && entry !== 'report.md');
    if (process.platform !== 'win32') assert.equal((await stat(join(dir, entry))).mode & 0o077, 0);
  }
  assert.doesNotThrow(() => prepareReport(json));
});
