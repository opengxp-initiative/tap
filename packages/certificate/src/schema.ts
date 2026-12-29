import { z } from 'zod';
import { canonicalDigest } from '@opengxp/kit';
import { configuredItemIdOf, digest, keyId, isoDateTime, isSyntheticItem } from '@opengxp/tap-manifest';
import { inventory, label, licence, modelBom } from '../../intake/src/index.ts';
import { Refused } from '../../intake/src/signatures.ts';

export const notice =
  'This certificate states reported test values only. The regulated organisation retains responsibility for intended use, acceptance criteria, performance qualification and release.';
const text = z.string().max(4096).regex(/\S/);
const metric = z.strictObject({ name: label, value: z.number(), unit: label, sampleSize: z.int().positive() });
const source = z.strictObject({ source: text, licence: label });
const metrics = z
  .array(metric)
  .min(1)
  .refine(rows => new Set(rows.map(m => m.name)).size === rows.length);

export const certificate = z.strictObject({
  identity: z.strictObject({ model: label, version: label, inventory: modelBom }),
  origin: z.strictObject({ baseModel: label, publisher: label, licence }),
  trainingData: z.strictObject({
    sources: z.array(source).min(1),
    syntheticDataUsed: z.boolean(),
    method: text.optional(),
  }),
  intendedUse: z.strictObject({ task: text, inputSampleSpace: text, limits: text, knownWeakSubgroups: z.array(label) }),
  tests: z.strictObject({
    synthetic: z.boolean(),
    metrics,
    testDataDescription: text,
    testDataDigest: digest,
    resultsPerSubgroup: z.array(z.strictObject({ subgroup: label, metrics })).min(1),
    testedConfiguredItemId: digest,
    testHardwareAndSoftware: text,
    evidenceDigest: digest,
  }),
  threshold: z.strictObject({ recommendedConfidenceThreshold: z.number().min(0).max(1), belowThresholdBehavior: text }),
  issue: z.strictObject({
    issuer: label,
    issuerKeyId: keyId,
    issuedAt: isoDateTime,
    reviewDate: isoDateTime,
    notice: z.literal(notice),
  }),
});
export type Certificate = z.infer<typeof certificate>;

export function validateCertificate(input: unknown, issuerKey: string, now = Date.now()) {
  const parsed = certificate.safeParse(input);
  if (!parsed.success) throw new Refused('TAP_E_CERTIFICATE_SCHEMA');
  const {
    identity: { inventory: bom },
    origin,
    trainingData,
    tests,
    issue,
  } = parsed.data;
  if (
    bom.manifest.lane !== 'B' ||
    bom.configuredItemId !== configuredItemIdOf(bom.manifest) ||
    tests.testedConfiguredItemId !== bom.configuredItemId ||
    origin.publisher !== bom.publisher ||
    origin.licence !== bom.licence
  )
    throw new Refused('TAP_E_CERTIFICATE_IDENTITY');
  const paths = inventory(bom.manifest);
  if (
    bom.files.length !== paths.size ||
    bom.files.some(({ path, sha256 }) => paths.get(path) !== sha256 || !paths.delete(path)) ||
    bom.manifest.weights.some(
      w => w.format !== 'safetensors' || !bom.files.some(f => f.path === w.path && f.bytes === w.bytes),
    )
  )
    throw new Refused('TAP_E_CERTIFICATE_INVENTORY');
  if (
    trainingData.syntheticDataUsed !== !!trainingData.method ||
    new Set(tests.resultsPerSubgroup.map(r => r.subgroup)).size !== tests.resultsPerSubgroup.length ||
    (!tests.synthetic && isSyntheticItem(bom.manifest))
  )
    throw new Refused('TAP_E_CERTIFICATE_TESTS');
  if (issue.issuerKeyId !== issuerKey) throw new Refused('TAP_E_CERTIFICATE_ISSUER');
  if (!Number.isFinite(now) || Date.parse(issue.issuedAt) > now || Date.parse(issue.reviewDate) <= now)
    throw new Refused('TAP_E_CERTIFICATE_DATE');
  return parsed.data;
}

export function requireMatchingEvidence(coa: Certificate, bom: unknown, evidenceDigest: string) {
  if (canonicalDigest(coa.identity.inventory) !== canonicalDigest(bom))
    throw new Refused('TAP_E_CERTIFICATE_INVENTORY');
  if (coa.tests.evidenceDigest !== evidenceDigest) throw new Refused('TAP_E_CERTIFICATE_EVIDENCE');
}
