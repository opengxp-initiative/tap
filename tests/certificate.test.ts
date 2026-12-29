import assert from 'node:assert/strict';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { digestOf } from '@opengxp/kit';
import { configuredItemIdOf } from '@opengxp/tap-manifest';
import { publicKeyPem, signerFromPrivateKey, signerFromSeed, zipEntries } from '@opengxp/ink-format';
import { syntheticCertificate } from '../apps/cli/synthetic-certificate.ts';
import { validateCertificate, requireMatchingEvidence } from '../packages/certificate/src/schema.ts';
import { verifyCertificate } from '../packages/certificate/src/verify.ts';
import { sealEvidence } from '../packages/qualify/src/evidence.ts';
import { localTsa } from './local-tsa.ts';

async function fixture() {
  const issuerKey = generateKeyPairSync('ed25519').privateKey;
  const issuer = signerFromPrivateKey(issuerKey);
  const publisher = signerFromSeed(randomBytes(32));
  return { ...(await syntheticCertificate(issuer, publisher)), issuer, issuerKey, publisher };
}

// @req TAP-FR-12 TAP-INV-09 TAP-FR-16
test('certificate refuses missing sections, unsupported claims, wrong evidence and substituted identities', async () => {
  const { input, issuer } = await fixture();
  const validate = (doc: unknown) => validateCertificate(doc, issuer.keyId);
  assert.deepEqual(validate(input), input);
  for (const key of Object.keys(input)) assert.throws(() => validate({ ...input, [key]: undefined }), /SCHEMA/);
  assert.throws(() => validate({ ...input, issue: { ...input.issue, notice: 'Approved for release' } }), /SCHEMA/);
  assert.throws(() => validate({ ...input, issue: { ...input.issue, reviewDate: input.issue.issuedAt } }), /DATE/);
  assert.throws(() => validate({ ...input, tests: { ...input.tests, synthetic: false } }), /TESTS/);
  const relabeled = structuredClone(input);
  const inventory = relabeled.identity.inventory;
  inventory.manifest.runtime.name = 'different';
  inventory.manifest.runtime.buildId = 'new';
  inventory.manifest.quantization.scheme = 'int8';
  inventory.configuredItemId = configuredItemIdOf(inventory.manifest);
  relabeled.tests.testedConfiguredItemId = inventory.configuredItemId;
  relabeled.tests.synthetic = false;
  assert.throws(() => validate(relabeled), /TESTS/);
  assert.throws(
    () => validate({ ...input, tests: { ...input.tests, testedConfiguredItemId: digestOf('other') } }),
    /IDENTITY/,
  );
  assert.throws(() => validate({ ...input, trainingData: { ...input.trainingData, method: undefined } }), /TESTS/);
  const coa = validate(input);
  assert.throws(
    () => requireMatchingEvidence(coa, { ...coa.identity.inventory, publisher: 'Changed' }, coa.tests.evidenceDigest),
    /INVENTORY/,
  );
  assert.throws(() => requireMatchingEvidence(coa, coa.identity.inventory, digestOf('changed')), /EVIDENCE/);
  input.identity.inventory.manifest.lane = 'A';
  assert.throws(() => validate(input), /IDENTITY/);
});

// @req TAP-FR-12 TAP-INV-09
test(
  'a fresh test TSA yields independently verified Ink records, detects tampering and compares receiver files',
  { skip: !process.env.GXP_INK_BIN },
  async t => {
    const dir = mkdtempSync(join(tmpdir(), 'tap-tsa-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const clock = localTsa(dir);
    const { input, issuer, publisher, transfer, options, evidence } = await fixture();
    const root = publicKeyPem(issuer.publicKey);
    const configuredItemId = input.tests.testedConfiguredItemId;
    const sealed = await sealEvidence({ kind: 'certificate', configuredItemId, document: input }, issuer, clock);
    const verified = verifyCertificate(sealed.bytes, root, configuredItemId);
    assert.deepEqual(verified.certificate, input);
    assert.equal(verified.ink.result, 'PASS');
    assert.throws(() => verifyCertificate(sealed.bytes, publicKeyPem(publisher.publicKey)), /REJECTED/);
    assert.throws(() => verifyCertificate(sealed.bytes, root, digestOf('other')), /BINDING/);
    writeFileSync(join(dir, 'issuer.pem'), root);
    writeFileSync(join(dir, 'task.ink'), sealed.bytes);
    const measurements = join(dir, 'measurements.txt');
    const receive = () =>
      spawnSync(
        process.execPath,
        [
          'apps/cli/gxp-tap.mjs',
          'cert',
          'verify',
          join(dir, 'task.ink'),
          '--trust-root',
          join(dir, 'issuer.pem'),
          '--expect-item',
          configuredItemId,
          '--dir',
          options.dir,
          '--publisher',
          options.publisher,
          '--licence',
          options.licence,
          '--transfer',
          join(dir, 'transfer.json'),
          '--publisher-root',
          join(dir, 'publisher.pem'),
          '--evidence',
          measurements,
        ],
        { encoding: 'utf8' },
      );
    writeFileSync(join(dir, 'publisher.pem'), publicKeyPem(publisher.publicKey));
    writeFileSync(join(dir, 'transfer.json'), JSON.stringify(transfer));
    const missing = receive();
    assert.equal(missing.status, 2);
    assert.match(missing.stderr, /measurement file/);
    assert.equal(missing.stdout, '');
    writeFileSync(measurements, evidence);
    const matched = receive();
    assert.equal(matched.status, 0, matched.stderr);
    assert.equal(JSON.parse(matched.stdout).receiverComparison, 'matched');
    writeFileSync(measurements, evidence + '\n');
    const changedEvidence = receive();
    assert.equal(changedEvidence.status, 1);
    assert.match(changedEvidence.stderr, /TAP_E_CERTIFICATE_EVIDENCE/);
    assert.equal(changedEvidence.stdout, '');
    writeFileSync(measurements, evidence);
    const other = await fixture();
    // Same configured item, but a different, independently valid publisher signature and inventory.
    assert.equal(other.input.tests.testedConfiguredItemId, configuredItemId);
    writeFileSync(join(dir, 'publisher.pem'), publicKeyPem(other.publisher.publicKey));
    writeFileSync(join(dir, 'transfer.json'), JSON.stringify(other.transfer));
    const changedInventory = receive();
    assert.equal(changedInventory.status, 1);
    assert.match(changedInventory.stderr, /TAP_E_CERTIFICATE_INVENTORY/);
    assert.equal(changedInventory.stdout, '');
    for (const kind of ['iq', 'oq', 'regress'] as const) {
      const checks =
        kind === 'regress' ? undefined : [{ id: 'one', result: 'unavailable' as const, detail: 'Not observed' }];
      const record = await sealEvidence(
        { kind, configuredItemId, document: { synthetic: true }, checks },
        issuer,
        clock,
      );
      writeFileSync(join(dir, 'record.ink'), record.bytes);
      const result = spawnSync(
        process.env.GXP_INK_BIN!,
        ['verify', join(dir, 'record.ink'), '--trust-root', join(dir, 'issuer.pem')],
        { encoding: 'utf8' },
      );
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.throws(() => verifyCertificate(record.bytes, root), /PROFILE/);
    }
    const [path] = [...sealed.entries.keys()].filter(k => k.startsWith('content/'));
    sealed.entries.get(path)![5] ^= 1;
    const changed = zipEntries(sealed.entries);
    assert.throws(() => verifyCertificate(changed, root), /REJECTED/);
    writeFileSync(join(dir, 'record.ink'), changed);
    const refusal = spawnSync(
      process.env.GXP_INK_BIN!,
      ['verify', join(dir, 'record.ink'), '--trust-root', join(dir, 'issuer.pem')],
      { encoding: 'utf8' },
    );
    assert.equal(refusal.status, 1);
    assert.match(refusal.stdout, /I-DIGEST/);
  },
);

// @req TAP-FR-12 TAP-INV-09 TAP-FR-05
test('certificate CLI signs a checked transfer, refuses replacement and preserves indeterminate time', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tap-cert-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { input, issuer, issuerKey, publisher, transfer, options, evidence } = await fixture();
  const save = (name: string, data: string) => {
    const path = join(dir, name);
    writeFileSync(path, data, { mode: 0o600 });
    return path;
  };
  const path = join(dir, 'fixture.ink');
  const args = [
    'cert',
    'sign',
    '--dir',
    options.dir,
    '--publisher',
    options.publisher,
    '--licence',
    options.licence,
    '--transfer',
    save('transfer.json', JSON.stringify(transfer)),
    '--publisher-root',
    save('publisher.pem', publicKeyPem(publisher.publicKey)),
    '--input',
    save('input.json', JSON.stringify(input)),
    '--evidence',
    save('evidence.txt', evidence),
    '--key',
    save('test.key', issuerKey.export({ format: 'pem', type: 'pkcs8' }).toString()),
    '--out',
    path,
  ];
  const run = (argv: string[]) => spawnSync(process.execPath, ['apps/cli/gxp-tap.mjs', ...argv], { encoding: 'utf8' });
  assert.equal(run([...args, '--out', join(dir, 'override.ink')]).status, 2);
  const signed = run(args);
  assert.equal(signed.status, 0, signed.stderr);
  assert.equal(JSON.parse(signed.stdout).timestamped, false);
  assert.equal(run(args).status, 2);
  const verification = ['cert', 'verify', path, '--trust-root', save('root.pem', publicKeyPem(issuer.publicKey))];
  for (const partial of [
    ['--evidence', join(dir, 'evidence.txt')],
    ['--dir', options.dir],
  ]) {
    const incomplete = run([...verification, ...partial]);
    assert.equal(incomplete.status, 2);
    assert.match(incomplete.stderr, /Receiver comparison requires/);
    assert.equal(incomplete.stdout, '');
  }
  if (process.env.GXP_INK_BIN) {
    const verify = run(verification);
    assert.equal(verify.status, 3, verify.stderr);
    assert.match(verify.stdout, /TM-CLAIMED/);
    assert.equal(JSON.parse(verify.stdout).receiverComparison, 'not-run');
  }
});
