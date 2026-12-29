/**
 * Names and URIs of the Ink format, version v0.1 (spec/ink-format.md section 2).
 *
 * `opengxp.example` is a placeholder until the project domain is registered (plan Q2, decision D10). Every URI below is
 * derived from NAMESPACE, so the move to the real domain is a change of this one constant (and its Rust twin,
 * `ink_verify::format::NAMESPACE`), followed by regenerating schemas, vectors and corpus.
 */
export const NAMESPACE = 'https://opengxp.example/ink';
export const FORMAT_VERSION = 'v0.1';
export const SPEC_VERSION = 'ink/v0.1';

export const STATEMENT_TYPE = 'https://in-toto.io/Statement/v1';
export const PAYLOAD_TYPE = 'application/vnd.in-toto+json';
export const SIGSTORE_BUNDLE_MEDIA_TYPE = 'application/vnd.dev.sigstore.bundle.v0.3+json';
export const TRUSTED_ROOT_MEDIA_TYPE = 'application/vnd.dev.sigstore.trustedroot+json;version=0.1';

/** The `prev` of the first record (seq 1) of a trail. */
export const GENESIS = `sha256:${'0'.repeat(64)}` as const;

/**
 * Record predicates (whitepaper 3 v0.2 section 3.2): the eight of the shared contract, Jig's three (part of v0.1) and
 * `proposal`, reserved for Jig's recorded agent proposals (its fields will be fixed by the Jig addendum). The list is
 * append-only: a new predicate is added at the end and never renames or reorders an existing one.
 */
export const RECORD_PREDICATES = [
  'requirement-verification',
  'risk-classification',
  'review',
  'approval-signature',
  'deviation',
  'agent-run',
  'factory-qualification',
  'periodic-review',
  'change-record',
  'check-receipt',
  'configuration-baseline',
  'proposal',
] as const;

/** Structural predicates: they make a bundle self-describing. */
export const STRUCTURAL_PREDICATES = [
  'bundle',
  'policy',
  'authorization',
  'import-observation',
  'verification-report',
] as const;

/** The anchor statement is signed like a record but stored as an anchor, never as a record (spec section 8). */
export const ANCHOR_STATEMENT = 'anchor';

export type RecordPredicate = (typeof RECORD_PREDICATES)[number];
export type StructuralPredicate = (typeof STRUCTURAL_PREDICATES)[number];
export type PredicateName = RecordPredicate | StructuralPredicate;
/** What an `authorization` may grant: any predicate, or the right to sign anchors. */
export type Grantable = PredicateName | typeof ANCHOR_STATEMENT | 'witness';

export const predicateType = (name: PredicateName | typeof ANCHOR_STATEMENT) =>
  `${NAMESPACE}/${name}/${FORMAT_VERSION}`;
export const schemaId = (name: string) => `${NAMESPACE}/schemas/${FORMAT_VERSION}/${name}.json`;

/** The predicate name of a v0.1 predicate type URI, or undefined for anything else (other versions included). */
export function predicateName(type: string): PredicateName | undefined {
  const all: readonly string[] = [...RECORD_PREDICATES, ...STRUCTURAL_PREDICATES];
  const prefix = `${NAMESPACE}/`;
  const suffix = `/${FORMAT_VERSION}`;
  if (!type.startsWith(prefix) || !type.endsWith(suffix)) return undefined;
  const name = type.slice(prefix.length, -suffix.length);
  return all.includes(name) ? (name as PredicateName) : undefined;
}
