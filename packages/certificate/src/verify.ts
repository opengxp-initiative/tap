import { spawnSync } from 'node:child_process';
import { createPublicKey } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalDigest, canonicalJson, digestOf, hexOf } from '@opengxp/kit';
import { keyIdOf, payloadOf, predicateType, predicateSchemas, readBundle } from '@opengxp/ink-format';
import { Refused } from '../../intake/src/signatures.ts';
import { validateCertificate } from './schema.ts';

// Give both readers the same private snapshot. Only open a ZIP in JS after Ink has checked its layout and limits.
export function verifyCertificate(bytes: Uint8Array, rootPem: string, expectedItem?: string) {
  const report = offlineCheck(bytes, rootPem);
  const issuerKey = keyIdOf(createPublicKey(rootPem));
  const entries = readBundle(bytes);
  function entry(path: string, digest: string) {
    const value = entries.get(path);
    if (!value || digestOf(value) !== digest) throw new Refused('TAP_E_INK_DIGEST');
    return value;
  }
  const decode = (value: Uint8Array) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(value));
  const statement = (path: string, digest: string) => decode(payloadOf(decode(entry(path, digest))));
  const root = statement('manifest.dsse.json', report.bundle);
  const bundle = predicateSchemas.bundle.parse(root.predicate);
  if (
    bundle.system !== 'opengxp-tap' ||
    bundle.records.length !== 1 ||
    bundle.contents.length !== 1 ||
    bundle.policy?.id !== 'tap-certificate' ||
    bundle.header.issuer.keyId !== issuerKey
  )
    throw new Refused('TAP_E_CERTIFICATE_PROFILE');
  const [{ path, digest }] = bundle.records;
  const record = statement(path, digest);
  const [content] = bundle.contents;
  const raw = entry(content.path, content.digest);
  const coa = validateCertificate(decode(raw), issuerKey);
  const id = coa.tests.testedConfiguredItemId;
  const subject = [{ name: 'tap-configured-item', digest: { sha256: hexOf(id) } }];
  const baseline = predicateSchemas['configuration-baseline'].parse(record.predicate);
  if (
    record.predicateType !== predicateType('configuration-baseline') ||
    baseline.header.issuer.keyId !== issuerKey ||
    baseline.adapter.id !== 'tap-certificate' ||
    baseline.adapter.version !== '1' ||
    canonicalDigest(baseline.items) !== canonicalDigest([{ kind: 'certificate', name: id, digest: content.digest }]) ||
    canonicalDigest(root.subject) !== canonicalDigest(subject) ||
    canonicalDigest(record.subject) !== canonicalDigest(subject) ||
    !Buffer.from(canonicalJson(coa)).equals(raw) ||
    content.mediaType !== 'application/vnd.opengxp.tap.certificate.v1+json' ||
    (expectedItem !== undefined && id !== expectedItem)
  )
    throw new Refused('TAP_E_CERTIFICATE_BINDING');
  return { certificate: coa, ink: report };
}

function offlineCheck(bytes: Uint8Array, rootPem: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tap-ink-'));
  try {
    const archive = join(dir, 'record.ink'),
      root = join(dir, 'root.pem');
    writeFileSync(archive, bytes, { mode: 0o600 });
    writeFileSync(root, rootPem, { mode: 0o600 });
    const result = spawnSync(
      process.env.GXP_INK_BIN || 'gxp-ink',
      ['verify', archive, '--trust-root', root, '--json'],
      { timeout: 30000, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 },
    );
    if (result.error || result.status === null || result.status === 2) throw new Error('Offline verifier unavailable');
    const report = JSON.parse(result.stdout);
    if ((result.status === 0 && report.result === 'PASS') || (result.status === 3 && report.result === 'INDETERMINATE'))
      return report;
    throw new Refused('TAP_E_INK_REJECTED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
