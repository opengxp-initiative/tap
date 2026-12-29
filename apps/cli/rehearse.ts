import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { canonicalJson, digestOf } from '@opengxp/kit';
import { signerFromSeed, publicKeyPem } from '@opengxp/ink-format';
import { signTransfer, type ModelBom } from '../../packages/intake/src/index.ts';
import { Refused, signApproval } from '../../packages/intake/src/signatures.ts';
import { validateCertificate, requireMatchingEvidence } from '../../packages/certificate/src/schema.ts';
import { Gateway, operational } from '../../packages/qualify/src/gateway.ts';
import { installation } from '../../packages/qualify/src/installation.ts';
import { regress } from '../../packages/qualify/src/regression.ts';
import { sealEvidence, type Evidence } from '../../packages/qualify/src/evidence.ts';
import { syntheticProfile, type Profile } from '../node-proxy/profile.ts';
import { referenceServer } from '../node-proxy/server.ts';
import { syntheticCertificate } from './synthetic-certificate.ts';
import { prepareFile } from './reports.ts';

const dir = 'fixtures/synthetic-node';
const reference = 'Synthetic example only';
const signer = () => signerFromSeed(randomBytes(32));

async function withFixture<T>(profile: Profile, store: string, run: (gateway: Gateway) => Promise<T>) {
  const credential = randomBytes(32).toString('hex');
  const server = await referenceServer(profile, store, credential, () => {});
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    return await run(new Gateway('http://127.0.0.1:' + address.port, profile.manifest, credential));
  } finally {
    server.close();
  }
}

// Only ever mutate a private copy of the exact four files in the checked fixture.
async function exerciseCopy(profile: Profile, bom: ModelBom, oq: Awaited<ReturnType<typeof operational>>) {
  const copy = mkdtempSync(join(tmpdir(), 'tap-restore-'));
  try {
    for (const { path } of bom.files) {
      const file = join(copy, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, readFileSync(join(dir, path)), { flag: 'wx' });
    }
    for (const { path } of bom.files) {
      const file = join(copy, path);
      const original = readFileSync(file);
      const changed = Buffer.from(original);
      changed[changed.length - 1] ^= 1;
      writeFileSync(file, changed);
      const codes: string[] = [];
      const refused = await referenceServer(profile, copy, 'unused', event => codes.push(event.code)).then(
        () => false,
        () => true,
      );
      if (!refused || !codes.includes('TAP_E_DIGEST_MISMATCH')) throw new Refused('TAP_E_MUTATION_ACCEPTED');
      writeFileSync(file, original);
    }
    oq.checks[0] = {
      id: 'OQ-1',
      result: 'pass',
      detail: 'Changed fixture weight refused at startup and mismatch logged',
    };
    oq.checks[1] = {
      id: 'OQ-2',
      result: 'pass',
      detail: 'Changed fixture tokenizer, template and decoding file each refused separately',
    };
    if (oq.checks[3].result === 'pass') {
      await withFixture(profile, copy, async gateway => {
        await gateway.identity();
        for (let i = 0; i < 2; i++) {
          if ((await gateway.completion(reference)) !== oq.serialReplyDigests[0]) throw new Refused('TAP_E_RESTORE');
        }
      });
      oq.checks[15] = {
        id: 'OQ-16',
        result: 'pass',
        detail: 'Restored synthetic files and restarted the fixture. Identity and two text replies matched.',
      };
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

export async function rehearseEvidence(out: string) {
  mkdirSync(out, { mode: 0o700 });
  const save = (name: string, bytes: string | Uint8Array) => prepareFile(join(out, name))(bytes);
  const publisher = signer(),
    qa = signer(),
    issuer = signer();
  const profile = await syntheticProfile();
  const { manifest, approvedList, expectedConfiguredItemId: id } = profile;
  const task = await syntheticCertificate(issuer, publisher);
  approvedList.approvedByKeyId = qa.keyId;
  approvedList.items[0].approvedBy = 'Synthetic QA';
  const options = {
    ...task.options,
    transfer: await signTransfer(task.options, manifest, publisher),
    publisherRoot: publisher.publicKey,
    approved: signApproval(approvedList, qa),
    qaRoot: qa.publicKey,
    purpose: 'synthetic-only',
    runtime: process.execPath,
  };
  const { iq, oq } = await withFixture(profile, dir, async gateway => ({
    iq: await installation(gateway, options),
    oq: await operational(gateway, [reference], 1),
  }));
  await exerciseCopy(profile, iq.bom, oq);
  const certificate = validateCertificate(task.input, issuer.keyId);
  requireMatchingEvidence(certificate, task.input.identity.inventory, digestOf(task.evidence));
  const evidence: Evidence[] = [
    { kind: 'iq', configuredItemId: id, document: iq, checks: iq.checks },
    { kind: 'oq', configuredItemId: id, document: oq, checks: oq.checks },
    { kind: 'regress', configuredItemId: id, document: regress(manifest, manifest, 'gateway') },
    { kind: 'certificate', configuredItemId: certificate.tests.testedConfiguredItemId, document: certificate },
  ];
  save('publisher.pem', publicKeyPem(publisher.publicKey));
  save('qa.pem', publicKeyPem(qa.publicKey));
  save('issuer.pem', publicKeyPem(issuer.publicKey));
  save('manifest.json', canonicalJson(manifest));
  save('transfer.json', canonicalJson(options.transfer));
  save('approved.json', canonicalJson(options.approved));
  save('reviewed.json', canonicalJson(approvedList));
  save('bom.json', canonicalJson(iq.bom));
  save('task-transfer.json', canonicalJson(task.transfer));
  save('measurements.txt', task.evidence);
  const records = [];
  for (const entry of evidence) {
    const sealed = await sealEvidence(entry, issuer);
    save(entry.kind + '.json', canonicalJson(entry.document));
    save(entry.kind + '.ink', sealed.bytes);
    records.push({ kind: entry.kind, configuredItemId: entry.configuredItemId, digest: digestOf(sealed.bytes) });
  }
  return {
    synthetic: true,
    modelLoaded: false,
    timestamped: false,
    issuerKeyId: issuer.keyId,
    records,
    passed: oq.checks.filter(row => row.result === 'pass').map(row => row.id),
    failed: oq.checks.filter(row => row.result === 'fail').map(row => row.id),
    gaps: oq.checks.filter(row => row.result === 'unavailable' || row.result === 'not-run').map(row => row.id),
    limitation: 'Generated test keys and fixture observations only. No independent trust or release decision.',
  };
}
