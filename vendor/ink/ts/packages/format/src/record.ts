import { canonicalJson, digestOf, hexOf, type Digest } from '@opengxp/kit';
import { predicateType, STATEMENT_TYPE, type PredicateName } from './constants.ts';
import { envelopeBytes, signEnvelope, type Envelope } from './dsse.ts';
import type { Signer } from './keys.ts';
import {
  predicateSchemas,
  statement as statementSchema,
  type Predicate,
  type Statement,
  type Subject,
} from './schemas/index.ts';

/** One signed Ink record as it is stored in a bundle (spec/ink-format.md sections 3 and 7). */
export type InkRecord<N extends PredicateName = PredicateName> = {
  predicate: N;
  statement: Statement;
  envelope: Envelope;
  /** The stored envelope file: canonical JSON, UTF-8. */
  bytes: Uint8Array;
  /** `sha256:<hex>` of `bytes`: how other records, anchors and the bundle manifest name this record. */
  digest: Digest;
  /** Where the record lives inside a `.ink` bundle. */
  path: string;
};

export type RecordInput<N extends PredicateName> = {
  predicate: N;
  subject: Subject[];
  body: Predicate<N>;
};

/** The bundle path of a stored envelope: policies and authorizations have their own folders. */
export function entryPathOf(predicate: PredicateName, digest: Digest): string {
  const file = `sha256-${hexOf(digest)}.dsse.json`;
  if (predicate === 'bundle') return 'manifest.dsse.json';
  if (predicate === 'policy') return `policy/${file}`;
  if (predicate === 'authorization') return `trust/authorizations/${file}`;
  return `records/${file}`;
}

/**
 * Builds, validates and signs one record. The predicate must validate against its v0.1 schema (unknown members are
 * refused), its header must name the signing key, and the payload is the RFC 8785 form of the statement.
 */
export function createRecord<N extends PredicateName>(input: RecordInput<N>, signer: Signer): InkRecord<N> {
  const body = predicateSchemas[input.predicate].parse(input.body) as Predicate<N>;
  if (body.header.issuer.keyId !== signer.keyId)
    throw new TypeError(`header.issuer.keyId ${body.header.issuer.keyId} is not the signing key ${signer.keyId}`);
  const statement = statementSchema.parse({
    _type: STATEMENT_TYPE,
    subject: input.subject,
    predicateType: predicateType(input.predicate),
    predicate: input.body,
  });
  const envelope = signEnvelope(new TextEncoder().encode(canonicalJson(statement)), [signer]);
  const bytes = envelopeBytes(envelope);
  const digest = digestOf(bytes);
  return { predicate: input.predicate, statement, envelope, bytes, digest, path: entryPathOf(input.predicate, digest) };
}

/**
 * Fields whose digest must resolve to a record, policy or content file inside the same bundle (spec section 10.4,
 * check V10). A path segment `*` walks an array. Optional fields are resolved only when present. Other digests in a
 * record (an image, a Git tree, a trail checkpoint) name things outside the bundle and are not resolved.
 */
export const RESOLVED_REFERENCES: Partial<Record<PredicateName, string[]>> = {
  'requirement-verification': [
    'requirement.digest',
    'riskRecord',
    'tests.*.approvedBy',
    'tests.*.log',
    'factoryConfig.digest',
    'receipts.*',
  ],
  'risk-classification': ['item.digest', 'decision', 'proposal'],
  review: ['scope.*', 'findings.*.text', 'findings.*.dispositionBy', 'proposal'],
  'approval-signature': [
    'authentication.*.assertion',
    'authentication.*.idToken',
    'comment',
    'qualified.signature',
    'qualified.validationReport',
    'proposal',
  ],
  deviation: ['approvals.*', 'draftedBy.run', 'proposal'],
  'agent-run': ['config.digest'],
  'factory-qualification': ['checks.*.evidence.*', 'signedOff'],
  'periodic-review': ['inputs.*', 'findings.*.text', 'approvals.*'],
  'change-record': [
    'requirements.*.digest',
    'riskRecord',
    'impactAssessment.draft',
    'impactAssessment.text',
    'impactAssessment.confirmedBy',
  ],
  'check-receipt': ['outputs.stdout', 'outputs.stderr', 'outputs.artifacts.*'],
  'configuration-baseline': ['previous'],
  'import-observation': ['mapping.digest'],
};

/** Every digest a record's predicate names at the resolved-reference paths. */
export function referencesOf(predicate: PredicateName, body: unknown): string[] {
  const found: string[] = [];
  for (const path of RESOLVED_REFERENCES[predicate] ?? []) collect(body, path.split('.'), found);
  return found;
}

function collect(value: unknown, path: string[], out: string[]) {
  if (value === undefined || value === null) return;
  if (!path.length) {
    if (typeof value === 'string') out.push(value);
    return;
  }
  const [head, ...rest] = path;
  if (head === '*') {
    if (Array.isArray(value)) for (const item of value) collect(item, rest, out);
    return;
  }
  if (typeof value === 'object' && !Array.isArray(value)) collect((value as Record<string, unknown>)[head], rest, out);
}
