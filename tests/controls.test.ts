import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { signerFromSeed } from '@opengxp/ink-format';
import { digestOf } from '@opengxp/kit';
import { configuredItemIdOf } from '@opengxp/tap-manifest';
import { evaluate, parseSet } from '@opengxp/tap-eval';
import { syntheticProfile } from '../apps/node-proxy/profile.ts';
import { referenceServer } from '../apps/node-proxy/server.ts';
import { signTransfer, checkTransfer } from '../packages/intake/src/index.ts';
import { readApproval, signApproval } from '../packages/intake/src/signatures.ts';
import { Gateway, operational } from '../packages/qualify/src/gateway.ts';
import { installation } from '../packages/qualify/src/installation.ts';
import { regress } from '../packages/qualify/src/regression.ts';
const store = 'fixtures/synthetic-node';
const party = () => signerFromSeed(randomBytes(32));
const source = { publisher: 'Fixture publisher', licence: 'MIT', dir: store };

// @req TAP-FR-09 TAP-INV-08 TAP-INV-02
test('quarantine binds the publisher, licence, inventory, file layout and exact bytes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-intake-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(store, dir, { recursive: true });
  const options = { ...source, dir };
  const { manifest } = await syntheticProfile();
  const publisher = party();
  const transfer = await signTransfer(options, manifest, publisher);
  const check = () => checkTransfer(options, transfer, publisher.publicKey);
  const approved = await check();
  assert.equal(approved.files.length, 4);
  assert.equal(approved.configuredItemId, configuredItemIdOf(manifest));
  await assert.rejects(checkTransfer(options, approved, publisher.publicKey), /SIGNATURE/);
  await assert.rejects(checkTransfer(options, transfer, party().publicKey), /SIGNATURE/);
  await assert.rejects(
    checkTransfer({ ...options, publisher: 'Someone else' }, transfer, publisher.publicKey),
    /PUBLISHER/,
  );
  await assert.rejects(checkTransfer({ ...options, licence: 'Apache-2.0' }, transfer, publisher.publicKey), /LICENCE/);
  await assert.rejects(signTransfer({ ...options, licence: 'AGPL-3.0' }, manifest, publisher), /LICENCE/);
  for (const [name, code] of [
    ['model.PT', /FORBIDDEN/],
    ['payload.zip', /ARCHIVE/],
    ['loader.py', /FORBIDDEN/],
    ['extra.json', /UNLISTED/],
  ] as const) {
    const path = join(dir, name);
    await writeFile(path, 'x');
    await assert.rejects(check(), code);
    await rm(path);
  }
  await symlink('../outside', join(dir, 'link'));
  await assert.rejects(check(), /PATH_ESCAPE/);
  await rm(join(dir, 'link'));
  const item = manifest.tokenizer[0];
  const original = await readFile(join(dir, item.path));
  for (const bad of [Buffer.from('renamed payload'), Buffer.from('[]'), Buffer.from([255, 0, 254])]) {
    await writeFile(join(dir, item.path), bad);
    item.sha256 = digestOf(bad);
    await assert.rejects(signTransfer(options, manifest, publisher), /SIDECAR/);
  }
  await writeFile(join(dir, item.path), original);
  item.sha256 = digestOf(original);
  const weight = manifest.weights[0],
    path = join(dir, weight.path);
  const bytes = await readFile(path);
  bytes[bytes.length - 1] ^= 1;
  await writeFile(path, bytes);
  await assert.rejects(check(), /DIGEST_MISMATCH/);
  const duplicate = Buffer.from('{"x":{"dtype":"U16","dtype":"U8","shape":[1],"data_offsets":[0,1]}}');
  const prefix = Buffer.alloc(8);
  prefix.writeBigUInt64LE(BigInt(duplicate.length));
  for (const fake of [
    Buffer.from('renamed pickle'),
    Buffer.concat([bytes, Buffer.from('smuggled')]),
    Buffer.concat([prefix, duplicate, Buffer.from([7])]),
  ]) {
    await writeFile(path, fake);
    weight.bytes = fake.length;
    weight.sha256 = digestOf(fake);
    await assert.rejects(signTransfer(options, manifest, publisher), /TENSOR_LAYOUT/);
  }
  weight.path = '../escape.safetensors';
  await assert.rejects(signTransfer(options, manifest, publisher), /PATH_ESCAPE/);
});

// @req TAP-FR-10 TAP-FR-11 TAP-INV-06 TAP-INV-02 TAP-INV-07
test('installation checks reviewed use and runtime, operational checks keep gaps visible', async t => {
  const profile = await syntheticProfile();
  const token = randomBytes(32).toString('hex');
  const server = await referenceServer(profile, store, token, () => {});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const gateway = () => new Gateway('http://127.0.0.1:' + address.port, profile.manifest);
  const publisher = party(),
    qa = party();
  profile.approvedList.approvedByKeyId = qa.keyId;
  const options = {
    ...source,
    transfer: await signTransfer(source, profile.manifest, publisher),
    publisherRoot: publisher.publicKey,
    approved: signApproval(profile.approvedList, qa),
    qaRoot: qa.publicKey,
    purpose: 'synthetic-only',
    runtime: process.execPath,
  };
  const iq = await installation(gateway(), options);
  assert.equal(iq.checks.length, 5);
  assert.equal(iq.synthetic, true);
  await assert.rejects(installation(gateway(), { ...options, purpose: 'outside-scope' }), /PURPOSE/);
  await assert.rejects(installation(gateway(), { ...options, runtime: 'package.json' }), /RUNTIME_MISMATCH/);
  await assert.rejects(installation(gateway(), { ...options, qaRoot: publisher.publicKey }), /SEPARATE_QA/);
  await assert.rejects(installation(gateway(), { ...options, qaRoot: party().publicKey }), /SIGNATURE/);
  assert.throws(() => signApproval(profile.approvedList, publisher), /QA_KEY/);
  assert.throws(() => readApproval(options.transfer, publisher.publicKey), /SIGNATURE/);
  const expired = structuredClone(profile.approvedList);
  expired.items[0].reviewDueAt = '2020-01-02T00:00:00Z';
  await assert.rejects(
    installation(gateway(), { ...options, approved: signApproval(expired, qa) }),
    /APPROVAL_EXPIRED/,
  );
  const previous = process.env.TAP_ADMISSION;
  t.after(() => {
    if (previous === undefined) delete process.env.TAP_ADMISSION;
    else process.env.TAP_ADMISSION = previous;
  });
  process.env.TAP_ADMISSION = token;
  await assert.rejects(operational(gateway(), ['synthetic marker'], 61));
  const report = await operational(gateway(), ['synthetic marker'], 1);
  assert.equal(report.checks.length, 16);
  assert.deepEqual(
    report.checks.filter(row => row.result === 'pass').map(row => row.id),
    ['OQ-3', 'OQ-4', 'OQ-5', 'OQ-6', 'OQ-7', 'OQ-8', 'OQ-9', 'OQ-13'],
  );
  assert.equal(report.checks[9].result, 'unavailable');
  assert.doesNotMatch(JSON.stringify(report), /synthetic marker/);
  process.env.TAP_ADMISSION = 'wrong';
  const failed = await operational(gateway(), ['synthetic marker']);
  assert.equal(failed.checks[3].result, 'fail');
  assert.equal(failed.checks[4].result, 'not-run');
  assert.equal(failed.checks[6].result, 'fail');
  assert.equal(failed.checks[12].result, 'fail');
  profile.manifest.runtime.version = 'different';
  const mismatch = await operational(gateway(), ['synthetic marker']);
  assert.equal(mismatch.checks[2].result, 'fail');
  assert.equal(mismatch.checks[7].result, 'fail');
  assert.throws(() => new Gateway('https://outside.invalid', profile.manifest), /loopback/);
});

// @req TAP-FR-11 TAP-FR-16 TAP-INV-10
test('regression classifies all parts and escalates changed or missing answers regardless of aggregate score', async () => {
  const { manifest: prev } = await syntheticProfile();
  prev.runtime.name = 'fixture';
  prev.runtime.buildId = 'mock-runtime';
  const next = structuredClone(prev);
  assert.throws(() => regress(prev, next), /NO_CHANGE/);
  assert.deepEqual(regress(prev, next, 'gateway').operationalTests, [12, 13]);
  assert.equal(regress(prev, next, 'gateway').synthetic, true);
  for (const [field, level] of Object.entries({
    weights: 'R3',
    quantization: 'R3',
    tokenizer: 'R3',
    chatTemplate: 'R3',
    decoding: 'R3',
    runtime: 'R2',
    driver: 'R2',
    hardware: 'R2',
  })) {
    const after = structuredClone(prev);
    switch (field) {
      case 'weights':
        after.weights[0].bytes++;
        break;
      case 'quantization':
        after.quantization.scheme = 'int8';
        break;
      case 'tokenizer':
        after.tokenizer[0].sha256 = digestOf('new');
        break;
      case 'chatTemplate':
        after.chatTemplate!.sha256 = digestOf('new');
        break;
      case 'decoding':
        after.decoding.temperature++;
        break;
      case 'runtime':
        after.runtime.version = 'next';
        break;
      case 'driver':
        after.driver.version = 'next';
        break;
      case 'hardware':
        after.hardware.firmwareVersion = 'next';
        break;
    }
    assert.equal(regress(prev, after, 'patch').level, level);
  }
  next.hardware.cpuModel = 'different CPU';
  assert.equal(regress(prev, next).level, 'R3');
  next.hardware.cpuModel = prev.hardware.cpuModel;
  next.runtime.version = 'next';
  const set = parseSet(JSON.parse(await readFile('evals/v0.1/cases.json', 'utf8')));
  const measured = (manifest: typeof prev, answer: unknown) =>
    evaluate(
      set,
      manifest,
      set.cases.map(c => ({ id: c.id, answer, configuredItemId: configuredItemIdOf(manifest) })),
      'import',
    );
  const base = measured(prev, { x: 1 });
  assert.equal(regress(prev, next, undefined, [base, measured(next, { x: 1 })]).level, 'R2');
  const diff = regress(prev, next, undefined, [base, measured(next, { x: 2 })]);
  assert.equal(diff.level, 'R3');
  assert.equal(diff.differences.length, set.cases.length);
  assert.equal(regress(prev, next, undefined, [base, measured(next, null)]).level, 'R3');
  assert.throws(() => regress(prev, next, undefined, [base, base]), /IDENTITY/);
});
