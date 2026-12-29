// Copied from the Pin repository (Apache-2.0, OpenGxP Initiative): packages/core/src/canonical.ts at commit 5929cf3
// (branch fix/ci-integration, 9 November 2026), the RFC 8785 implementation behind Pin's fix/evidence-canonical-json.
// Same behaviour; Pin's `adminBodyDigest` helper is left out. The shared vectors in testdata/jcs/ pin the behaviour
// for this copy, Pin's copy and the Rust verifier (ink-verify `jcs`). Change it only together with all three.
/**
 * RFC 8785 (JSON Canonicalization Scheme) text of a value: object members sorted by the UTF-16 code units of their
 * names, no whitespace, ECMAScript number and string serialisation. Digests are taken over this text because jsonb,
 * clients and JSON.stringify do not keep key order. Members that JSON.stringify drops (undefined, functions,
 * symbols) are dropped here too and `toJSON` (Date) is honoured, so the text describes the JSON that travels.
 * Values with no JSON form (NaN, Infinity, BigInt, lone surrogates) are refused rather than coerced.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'string') return canonicalString(value);
  if (typeof value === 'number') return canonicalNumber(value);
  if (typeof value === 'bigint') throw new TypeError('BigInt is not a JSON value');
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(isMember(item) ? item : null)).join(',')}]`;
  if (typeof value === 'object') return hasToJson(value) ? canonicalJson(value.toJSON()) : canonicalObject(value);
  return 'null';
}

function canonicalObject(value: object) {
  const record = value as Record<string, unknown>;
  const members = Object.keys(record)
    .filter(key => isMember(record[key]))
    .sort(byCodeUnits)
    .map(key => `${canonicalString(key)}:${canonicalJson(record[key])}`);
  return `{${members.join(',')}}`;
}

/** JSON.stringify escapes exactly as RFC 8785 section 3.2.2.2 lists; a lone surrogate has no UTF-8 form and is refused. */
function canonicalString(value: string) {
  if (LONE_SURROGATE.test(value)) throw new TypeError('Lone surrogate in a string is not well-formed Unicode');
  return JSON.stringify(value);
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** JSON.stringify follows ES Number::toString, which RFC 8785 section 3.2.2.3 adopts; NaN and Infinity have no JSON form. */
function canonicalNumber(value: number) {
  if (!Number.isFinite(value)) throw new TypeError('NaN and Infinity are not JSON values');
  return JSON.stringify(value);
}

/** `<` on strings compares UTF-16 code units, the order RFC 8785 section 3.2.3 requires. */
const byCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const isMember = (value: unknown) => value !== undefined && typeof value !== 'function' && typeof value !== 'symbol';

const hasToJson = (value: object): value is { toJSON(): unknown } =>
  typeof (value as { toJSON?: unknown }).toJSON === 'function';
