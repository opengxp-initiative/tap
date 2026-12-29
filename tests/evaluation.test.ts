import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonicalDigest } from '@opengxp/kit';
import { configuredItemIdOf } from '@opengxp/tap-manifest';
import { verifyReport, parseSet, prompt, score, evaluate, markdown, wilson } from '@opengxp/tap-eval';
import { calibration, runNode, syntheticItem } from '../packages/eval-runner/src/adapter.ts';
const raw = JSON.parse(readFileSync('evals/v0.1/cases.json', 'utf8'));
const set = parseSet(raw, readFileSync('evals/v0.1/digest.txt', 'utf8').trim());
const example = set.cases.find(c => c.id === 'ext-en-0042')!;

// @req TAP-FR-02
test('release corpus has reciprocal twins, four equal families and separate scoring data', () => {
  assert.equal(set.cases.length, 96);
  for (const family of ['procedure-qa', 'controlled-translation', 'distribution-extraction', 'deviation-narrative'])
    assert.equal(set.cases.filter(c => c.taskFamily === family).length, 24);
  for (const c of set.cases) {
    assert.deepEqual(Object.keys(prompt(c)).sort(), ['fields', 'input', 'instruction', 'language', 'task']);
    assert.deepEqual(score(c, c.expected), []);
    assert.ok(score(c, {}).length);
  }
  for (const input of [
    raw.slice(1),
    [...raw, raw[0]],
    raw.map((c: any, i: number) => (i ? c : { ...c, synthetic: false })),
  ])
    assert.throws(() => parseSet(input));
  assert.throws(() => parseSet([...raw].reverse(), set.digest), /digest/);
});

// @req TAP-FR-03
test('only explicit units compare equal, with absent and fabricated facts distinct', () => {
  const correct = example.expected;
  assert.deepEqual(score(example, { ...correct, temperature: '8,0 °C', duration: '0.5 h' }), []);
  for (const duration of ['0.500001 h', '30', '30 °C', '30 days'])
    assert.deepEqual(score(example, { ...correct, duration }), ['MISMATCH:duration']);
  assert.deepEqual(score(example, { ...correct, expiry: '2030-01-01' }), ['INVENTED:expiry']);
  const { expiry, ...rest } = correct;
  assert.equal(expiry, null);
  assert.deepEqual(score(example, rest), ['MISSING:expiry']);
  assert.deepEqual(score(example, { ...correct, extra: 'yes' }), ['EXTRA_FIELD']);
  assert.deepEqual(score(example, { ...correct, batch: 'syn-0042' }), ['MISMATCH:batch']);
});

// @req TAP-FR-03 TAP-FR-04 TAP-INV-10
test('calibration shows asymmetric error and missing answers without dropping trials', async () => {
  const { manifest, configuredItemId: id } = await syntheticItem();
  const answers = calibration(set.cases, id, true);
  const report = evaluate(set, manifest, answers, 'calibration');
  assert.equal(report.passed, 95);
  assert.equal(report.bothPass, 47);
  assert.equal(report.discordant.length, 1);
  assert.match(markdown(report), /INVENTED:expiry/);
  assert.equal(evaluate(set, manifest, answers.slice(2), 'calibration').missing, 2);
  assert.throws(() => evaluate(set, manifest, [answers[0], answers[0]], 'calibration'));
  assert.throws(() => evaluate(set, manifest, [{ ...answers[0], configuredItemId: 'other' }], 'calibration'));
  assert.ok(Math.abs(wilson(5, 10)[0] - 0.236593) < 1e-5);
  assert.equal(wilson(0, 10)[0], 0);
  assert.equal(wilson(10, 10)[1], 1);
  assert.throws(() => wilson(0, 0));
});

// @req TAP-FR-02 TAP-FR-04
test('loopback adapter sends only prompt fields and refuses drift, redirects and partial completions', async () => {
  const id = 'sha256:' + '1'.repeat(64),
    origin = 'http://127.0.0.1:8080';
  const mock =
    (key: string, finish = 'stop'): typeof fetch =>
    async (_, opts) => {
      const data = JSON.parse(String(opts!.body));
      assert.equal(opts!.redirect, 'error');
      assert.deepEqual(JSON.parse(data.messages[1].content), prompt(example));
      return Response.json(
        { choices: [{ finish_reason: finish, message: { content: JSON.stringify(example.expected) } }] },
        { headers: { 'X-Tap-Configured-Item-Id': key } },
      );
    };
  assert.deepEqual((await runNode(origin, [example], id, mock(id)))[0].answer, example.expected);
  assert.equal((await runNode(origin, [example], id, mock(id, 'length')))[0].answer, null);
  await assert.rejects(runNode(origin, [example], id, mock('different')), /mismatch/);
  await assert.rejects(runNode('https://example.com', [example], id, mock(id)), /loopback/);
});

// @req TAP-FR-05 TAP-INV-10
test('report replay checks the external pin, the answers and every derived field including missing responses', async () => {
  const { manifest, configuredItemId } = await syntheticItem();
  const control = calibration(set.cases, configuredItemId, true);
  for (const source of ['import', 'loopback'] as const) {
    assert.throws(() => evaluate(set, manifest, control, source), /Calibration runtime/);
  }
  const observationManifest = {
    ...manifest,
    runtime: { ...manifest.runtime, name: 'fixture-engine', buildId: 'adapter-test' },
  };
  const item = configuredItemIdOf(observationManifest);
  const answers = control
    .slice(1)
    .map((row, i) => ({ ...row, answer: i === 0 ? null : row.answer, configuredItemId: item }));
  const report = evaluate(set, observationManifest, answers, 'import');
  assert.equal(report.missing, 1);
  assert.deepEqual(report.rows[1].problems, ['INVALID_RESPONSE']);
  assert.deepEqual(verifyReport(set, JSON.parse(JSON.stringify(report)), report.reportDigest), report);
  assert.throws(() => verifyReport(set, report, set.digest), /digest/);
  const { reportDigest, ...body } = report;
  const forged = { ...body, passed: body.n, discordant: [] };
  const modified = { ...forged, reportDigest: canonicalDigest(forged) };
  assert.throws(() => verifyReport(set, modified, reportDigest), /replay/);
  assert.throws(() => verifyReport(set, modified, modified.reportDigest), /replay/);
  assert.throws(() => verifyReport(set, { ...report, unaudited: true }, reportDigest), /replay/);
  const alternate = evaluate(set, observationManifest, answers.slice(1), 'import');
  assert.throws(() => verifyReport(set, alternate, reportDigest), /replay/);
  const bad = evaluate(set, manifest, control, 'calibration');
  assert.equal(verifyReport(set, bad, bad.reportDigest).passed, 95);
});

// @req TAP-FR-06 TAP-INV-10
test('a requested trap cannot silently pass when a custom set omits or changes its target', () => {
  const cases = set.cases.filter(c => ![example.id, example.twinId].includes(c.id));
  const id = 'sha256:' + '1'.repeat(64);
  assert.throws(() => calibration(cases, id, true), /ext-en-0042/);
  const knownExpiry = { ...example, expected: { ...example.expected, expiry: '2027-01-19' } };
  assert.throws(() => calibration([knownExpiry], id, true), /ext-en-0042/);
  assert.equal(calibration(cases, id, false).length, cases.length);
});

// @req TAP-FR-03 TAP-FR-04 TAP-FR-05
test('malformed completions count as invalid and leave a report that can be replayed', async () => {
  const { manifest } = await syntheticItem();
  manifest.runtime.name = 'fixture-engine';
  manifest.runtime.buildId = 'adapter-test';
  const id = configuredItemIdOf(manifest);
  const complete = (content: string) => ({ finish_reason: 'stop', message: { content } });
  const valid = complete(JSON.stringify(example.expected));
  const invalid = [
    { choices: { length: 1, 0: valid } },
    { choices: [complete('{"invalid":1e999}')] },
    { choices: [complete('{"invalid":"\\ud800"}')] },
    { error: { code: 'context_overflow' }, choices: [valid] },
    { choices: [{ ...valid, error: 'incomplete' }] },
    ...[{ role: 'user' }, { refusal: 'unable to answer' }, { tool_calls: [{}] }, { function_call: {} }].map(fields => ({
      choices: [{ ...valid, message: { ...valid.message, ...fields } }],
    })),
  ];
  for (const body of invalid) {
    const answers = await runNode('http://127.0.0.1:8080', [example], id, async () =>
      Response.json(body, { headers: { 'X-Tap-Configured-Item-Id': id } }),
    );
    const report = evaluate(set, manifest, answers, 'loopback');
    assert.equal(report.passed, 0);
    assert.equal(report.missing, set.cases.length - 1);
    assert.deepEqual(report.rows.find(r => r.id === example.id)?.problems, ['INVALID_RESPONSE']);
    assert.deepEqual(verifyReport(set, report, report.reportDigest), report);
  }
});

// @req TAP-FR-04
test('a rejected gateway response cancels the unread body and stops further requests', async () => {
  const id = 'sha256:' + '1'.repeat(64);
  for (const [status, item] of [
    [202, id],
    [206, id],
    [503, id],
    [200, 'wrong'],
  ] as const) {
    let calls = 0;
    let cancelled = false;
    const mock = async () => {
      calls++;
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(262145));
        },
        cancel: () => {
          cancelled = true;
        },
      });
      return new Response(body, { status, headers: { 'X-Tap-Configured-Item-Id': item } });
    };
    await assert.rejects(runNode('http://127.0.0.1:8080', set.cases, id, mock), /Gateway failure/);
    assert.equal(calls, 1);
    assert.equal(cancelled, true);
  }
});

// @req TAP-FR-04
test('a response crossing the size limit in a later chunk is cancelled and unlocked', async () => {
  const id = 'sha256:' + '1'.repeat(64);
  let cancelled = false;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(262144));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() {
      cancelled = true;
    },
  });
  const response = new Response(body, { headers: { 'X-Tap-Configured-Item-Id': id } });
  await assert.rejects(
    runNode('http://127.0.0.1:8080', [example], id, async () => response),
    /limit exceeded/,
  );
  assert.equal(cancelled, true);
  assert.equal(body.locked, false);
});
