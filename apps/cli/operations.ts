import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { canonicalJson, digestOf } from '@opengxp/kit';
import { keyIdOf, signerFromPem } from '@opengxp/ink-format';
import { rfc3161 } from '@opengxp/ink-format/rfc3161';
import {
  buildConfiguredItemManifest,
  configuredItemManifestSchema,
  manifestInputSchema,
  sha256File,
} from '@opengxp/tap-manifest';
import { parseSet, verifyReport, EvaluationMismatch } from '@opengxp/tap-eval';
import { checkTransfer, signTransfer } from '../../packages/intake/src/index.ts';
import { Refused, signApproval } from '../../packages/intake/src/signatures.ts';
import {
  validateCertificate,
  requireMatchingEvidence,
  type Certificate,
} from '../../packages/certificate/src/schema.ts';
import { verifyCertificate } from '../../packages/certificate/src/verify.ts';
import { sealEvidence, type Evidence } from '../../packages/qualify/src/evidence.ts';
import { Gateway, operational } from '../../packages/qualify/src/gateway.ts';
import { installation } from '../../packages/qualify/src/installation.ts';
import { regress } from '../../packages/qualify/src/regression.ts';
import { prepareFile } from './reports.ts';
import { serve } from '../node-proxy/engine.ts';
import { rehearseEvidence } from './rehearse.ts';

const intake = ['dir', 'publisher', 'licence'];
const transfer = [...intake, 'transfer', 'publisher-root'];
const certificateFiles = [...transfer, 'evidence'];
const compare = ['baseline', 'expect-baseline', 'candidate', 'expect-candidate'];
const signing = ['key', 'tsa'];
const actions: Record<string, { required: string[]; optional?: string[] }> = {
  rehearse: { required: ['out'] },
  'manifest build': { required: ['config', 'out'] },
  'key id': { required: ['trust-root'] },
  'intake sign': { required: [...intake, 'manifest', 'key', 'out'] },
  'intake check': { required: [...transfer, 'out'] },
  'approval sign': { required: ['input', 'key', 'out'] },
  serve: { required: [...transfer, 'manifest', 'approved', 'trust-root', 'purpose', 'runtime', 'engine', 'port'] },
  iq: {
    required: [...transfer, 'manifest', 'approved', 'trust-root', 'purpose', 'runtime', 'node', 'out'],
    optional: signing,
  },
  oq: { required: ['manifest', 'node', 'refset', 'out'], optional: ['load-seconds', ...signing] },
  regress: { required: ['prev', 'next', 'out'], optional: ['change', ...compare, 'set', ...signing] },
  'cert sign': { required: [...certificateFiles, 'input', 'key', 'out'], optional: ['tsa'] },
  'cert verify': { required: ['trust-root'], optional: ['expect-item', ...certificateFiles] },
};
export const operations = Object.entries(actions)
  .map(
    ([name, { required, optional = [] }]) =>
      'gxp-tap ' +
      name +
      (name === 'cert verify' ? ' FILE.ink' : '') +
      ' ' +
      [...required.map(k => '--' + k + ' VALUE'), ...optional.map(k => '[--' + k + ' VALUE]')].join(' '),
  )
  .join('\n');

const text = (path: string) => readFileSync(path, 'utf8');
const read = (path: string): unknown => JSON.parse(text(path));
const manifest = (path: string) => configuredItemManifestSchema.parse(read(path));
const publicKey = (path: string) => createPublicKey(text(path));
const signer = (path: string) => signerFromPem(text(path));
type Values = Record<string, string>;

function parse(args: string[]) {
  const action = args[0] in actions ? args.shift()! : args.splice(0, 2).join(' ');
  if (!Object.hasOwn(actions, action)) throw new EvaluationMismatch(operations);
  const { required, optional = [] } = actions[action];
  const options = Object.fromEntries([...required, ...optional].map(name => [name, { type: 'string' as const }]));
  const { values, positionals, tokens } = parseArgs({
    args,
    tokens: true,
    allowPositionals: true,
    options: { ...options, json: { type: 'boolean' } },
  });
  if (positionals.length !== (action === 'cert verify' ? 1 : 0)) throw new EvaluationMismatch(operations);
  const v = values as unknown as Values;
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== 'option') continue;
    if (seen.has(token.name) || !v[token.name])
      throw new EvaluationMismatch('Supply one nonempty value for --' + token.name);
    seen.add(token.name);
  }
  for (const key of required) if (!v[key]) throw new EvaluationMismatch('Missing --' + key);
  return { action, v, archive: positionals[0] };
}

function transferOptions(v: Values) {
  return {
    dir: v.dir,
    publisher: v.publisher,
    licence: v.licence,
    transfer: read(v.transfer),
    publisherRoot: publicKey(v['publisher-root']),
  };
}

async function checkCertificateFiles(certificate: Certificate, v: Values) {
  try {
    const input = transferOptions(v);
    const checked = await checkTransfer(input, input.transfer, input.publisherRoot);
    const measurement = await sha256File(v.evidence);
    if (!measurement.bytes) throw new Refused('TAP_E_CERTIFICATE_EVIDENCE');
    requireMatchingEvidence(certificate, checked, measurement.sha256);
  } catch (error) {
    if (error instanceof Refused) throw error;
    throw new EvaluationMismatch(
      'Missing or invalid certificate inputs. Check the inventory, publisher key, store and measurement file.',
    );
  }
}

function installOptions(v: Values) {
  return {
    ...transferOptions(v),
    approved: read(v.approved),
    qaRoot: publicKey(v['trust-root']),
    purpose: v.purpose,
    runtime: v.runtime,
  };
}

function regression(v: Values) {
  const prev = manifest(v.prev),
    next = manifest(v.next);
  if (!compare.some(k => v[k]) && !v.set) return regress(prev, next, v.change);
  if (!compare.every(k => v[k])) throw new EvaluationMismatch('Supply both reports and their independent digests.');
  const folder = v.set ?? 'evals/v0.1';
  const set = parseSet(read(join(folder, 'cases.json')), text(join(folder, 'digest.txt')).trim());
  return regress(prev, next, v.change, [
    verifyReport(set, read(v.baseline), v['expect-baseline']),
    verifyReport(set, read(v.candidate), v['expect-candidate']),
  ]);
}

export async function runOperation(args: string[]) {
  const { action, v, archive } = parse(args);
  if (action === 'rehearse') {
    const result = await rehearseEvidence(v.out);
    console.log(JSON.stringify(result));
    if (result.failed.length) process.exitCode = 1;
    else if (result.gaps.length) process.exitCode = 3;
    return;
  }
  if (action === 'serve') return serve(manifest(v.manifest), installOptions(v), v.engine, Number(v.port));
  if (action === 'key id') return console.log(JSON.stringify({ keyId: keyIdOf(publicKey(v['trust-root'])) }));
  if (action === 'cert verify') {
    const compareFiles = certificateFiles.some(key => v[key]);
    if (compareFiles) {
      const missing = certificateFiles.filter(key => !v[key]);
      if (missing.length) throw new EvaluationMismatch('Receiver comparison requires --' + missing.join(', --'));
    }
    const result = verifyCertificate(readFileSync(archive), text(v['trust-root']), v['expect-item']);
    if (compareFiles) await checkCertificateFiles(result.certificate, v);
    console.log(JSON.stringify({ ...result, receiverComparison: compareFiles ? 'matched' : 'not-run' }));
    if (result.ink.result === 'INDETERMINATE') process.exitCode = 3;
    return;
  }
  const signed = v.out.endsWith('.ink');
  const protocol = ['iq', 'oq', 'regress'].includes(action);
  if (
    (protocol && (signed !== !!v.key || (!signed && (!v.out.endsWith('.json') || v.tsa)))) ||
    (action === 'cert sign' && !signed) ||
    (!protocol && action !== 'cert sign' && signed)
  )
    throw new EvaluationMismatch('Use .ink with --key for signed records or .json without a key for protocols.');
  const save = prepareFile(v.out);
  const output = (document: unknown) => {
    const bytes = canonicalJson(document);
    save(bytes);
    console.log(JSON.stringify({ digest: digestOf(bytes), document }));
  };
  if (action === 'manifest build') {
    const built = await buildConfiguredItemManifest(manifestInputSchema.parse(read(v.config)));
    return output(built.manifest);
  }
  if (action === 'intake sign')
    return output(
      await signTransfer(
        { dir: v.dir, publisher: v.publisher, licence: v.licence },
        manifest(v.manifest),
        signer(v.key),
      ),
    );
  if (action === 'approval sign') return output(signApproval(read(v.input), signer(v.key)));
  if (action === 'intake check') {
    const input = transferOptions(v);
    return output(await checkTransfer(input, input.transfer, input.publisherRoot));
  }

  const issuer = signed ? signer(v.key) : undefined;
  const clock = v.tsa
    ? rfc3161(
        z.strictObject({ endpoint: z.string(), rootPem: z.string(), expectedRoot: z.string() }).parse(read(v.tsa)),
      )
    : undefined;
  async function record(evidence: Evidence) {
    if (!issuer) return output(evidence.document);
    const sealed = await sealEvidence(evidence, issuer, clock);
    save(sealed.bytes);
    console.log(
      JSON.stringify({
        kind: evidence.kind,
        configuredItemId: evidence.configuredItemId,
        digest: digestOf(sealed.bytes),
        timestamped: !!clock,
        issuerKeyId: issuer.keyId,
        document: evidence.document,
      }),
    );
  }
  if (action === 'cert sign') {
    const coa = validateCertificate(read(v.input), issuer!.keyId);
    await checkCertificateFiles(coa, v);
    return record({ kind: 'certificate', configuredItemId: coa.tests.testedConfiguredItemId, document: coa });
  }
  if (action === 'regress') {
    const result = regression(v);
    if (result.comparison === 'diverged') process.exitCode = 1;
    return record({ kind: 'regress', configuredItemId: result.configuredItemId, document: result });
  }
  const gateway = new Gateway(v.node, manifest(v.manifest));
  if (action === 'iq') {
    const result = await installation(gateway, installOptions(v));
    return record({ kind: 'iq', configuredItemId: gateway.id, document: result, checks: result.checks });
  }
  const result = await operational(gateway, read(v.refset), v['load-seconds'] ? Number(v['load-seconds']) : undefined);
  if (result.checks.some(c => c.result === 'fail')) process.exitCode = 1;
  else if (result.checks.some(c => c.result !== 'pass')) process.exitCode = 3;
  return record({ kind: 'oq', configuredItemId: gateway.id, document: result, checks: result.checks });
}
