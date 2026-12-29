import { z } from 'zod';

/** Field types shared by every predicate (spec/ink-format.md section 3). */

export const digest = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/)
  .meta({ description: 'sha256: followed by 64 lower-case hex digits' });

/** RFC 3339 instant in UTC with a `Z` suffix; fractional seconds optional (up to 9 digits). */
export const timestamp = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?Z$/)
  .refine(value => {
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value.slice(0, 10);
  }, 'no such calendar day')
  .meta({ description: 'RFC 3339 UTC instant, for example 2026-11-03T14:22:07Z' });

export const keyId = z
  .string()
  .regex(/^ed25519:[0-9a-f]{16}$/)
  .meta({ description: 'Algorithm and the first 16 hex digits of SHA-256 over the DER SubjectPublicKeyInfo' });

export const recordId = z
  .string()
  .regex(/^ink:[A-Za-z0-9._:/@-]{1,200}$/)
  .meta({ description: 'Record identifier, unique per issuer: ink:<id>' });

export const text = z.string().min(1).max(4096);
export const name = z.string().min(1).max(256);
export const gitCommit = z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);
export const tier = z.number().int().min(0).max(3);
export const outcome = z.enum(['pass', 'fail', 'not-run', 'error', 'unavailable']);

/** The five issuer kinds of whitepaper 3 Appendix A.2. */
export const issuerKind = z.enum(['controller', 'agent', 'person', 'importer', 'service']);
export const actor = z.strictObject({ kind: issuerKind, id: name });

export const issuer = z.strictObject({ kind: issuerKind, id: name, keyId });
/** Root and delegated administration keys sign `authorization` records as `authority` (proposed addition). */
export const authorityIssuer = z.strictObject({ kind: z.enum(['authority']), id: name, keyId });

export const trail = z.strictObject({
  name,
  seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  prev: digest,
  checkpoint: digest.optional(),
});

export const policyRef = z.strictObject({ id: name, version: name, digest });

const headerBase = { recordId, system: name, issuedAt: timestamp, issuer };

/** Header of a record predicate: trail and policy are required. */
export const recordHeader = z.strictObject({ ...headerBase, trail, policy: policyRef });

/** Header of a structural predicate: a bundle, authorization or policy need not sit in a trail or name a policy. */
export const structuralHeader = z.strictObject({
  ...headerBase,
  trail: trail.optional(),
  policy: policyRef.optional(),
});

/** Header of an `authorization`: issued by a root or a delegated administration key. */
export const authorizationHeader = structuralHeader.extend({ issuer: z.union([issuer, authorityIssuer]) });

/** in-toto ResourceDescriptor subset: a name and an algorithm-tagged digest map (hex values). */
export const subject = z.strictObject({
  name: z.string().min(1).max(1024),
  digest: z
    .record(z.string().regex(/^[A-Za-z0-9-]{1,32}$/), z.string().regex(/^[0-9a-f]{8,128}$/))
    .refine(map => Object.keys(map).length > 0, 'digest map is empty'),
});

/** A subject as a signature manifest names it: algorithm-tagged values plus optional labels (whitepaper App. B). */
export const manifestSubject = z
  .record(z.string().min(1).max(64), z.string().min(1).max(1024))
  .refine(map => Object.keys(map).length > 0, 'subject is empty');
