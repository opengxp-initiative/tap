import { policyRule } from './rules.ts';
import { z } from 'zod';
import {
  actor,
  authorizationHeader,
  digest,
  keyId,
  name,
  policyRef,
  recordHeader,
  structuralHeader,
  text,
  timestamp,
} from './common.ts';
import { ANCHOR_STATEMENT, RECORD_PREDICATES, STRUCTURAL_PREDICATES } from '../constants.ts';

/** The structural predicates of Ink v0.1 and the anchor statement (spec/ink-format.md sections 6 to 8). */

const envelopePath = (prefix: string) => z.string().regex(new RegExp(`^${prefix}sha256-[0-9a-f]{64}\\.dsse\\.json$`));
const contentPath = z.string().regex(/^content\/sha256-[0-9a-f]{64}$/);

export const bundle = z.strictObject({
  header: structuralHeader,
  system: name,
  release: z.strictObject({ id: name, version: name }).optional(),
  /** The completeness policy the bundle is assembled under (Appendix A.4). */
  policy: policyRef.optional(),
  records: z.array(
    z.strictObject({ path: envelopePath('records/'), digest, predicateType: z.string().url().max(256) }),
  ),
  policies: z.array(z.strictObject({ path: envelopePath('policy/'), digest })),
  contents: z.array(z.strictObject({ path: contentPath, digest, mediaType: z.string().max(128).optional() })),
  anchors: z.array(z.strictObject({ path: z.string().regex(/^anchors\/[0-9]{4}\.sigstore\.json$/), digest })),
  trust: z.array(
    z.strictObject({
      path: z.union([envelopePath('trust/authorizations/'), z.enum(['trust/root.pem', 'trust/trusted_root.json'])]),
      digest,
    }),
  ),
  bindingClasses: z.array(name),
  producer: z.strictObject({ name, version: name }),
});

const signatureClass = z
  .strictObject({
    class: name,
    meanings: z.array(name).min(1),
    roles: z.array(name).min(1),
    distinctSigners: z.number().int().min(1),
    requesterMaySign: z.boolean(),
    /** Allowed modes; `passkey` (passkey only) needs a documented rationale (whitepaper 3 v0.2 section 4.7). */
    authModes: z.array(z.enum(['passkey+idp', 'passkey'])).min(1),
    passkeyOnlyRationale: digest.optional(),
  })
  .refine(c => !c.authModes.includes('passkey') || c.passkeyOnlyRationale !== undefined, {
    message: 'a class open to passkey-only signatures needs passkeyOnlyRationale',
  });

/** v0.1 carries signature classes and rule declarations; the rule vocabulary is evaluated by the offline verifier. */
export const policy = z.strictObject({
  header: structuralHeader,
  id: name,
  version: name,
  meanings: z.array(name).min(1),
  signatureClasses: z.array(signatureClass),
  rules: z.array(policyRule).min(1).max(128),
  /** Record kinds whose anchors must be witnessed (TM-WITNESS). */
  witness: z.strictObject({ required: z.array(z.enum(RECORD_PREDICATES)) }).optional(),
  freshness: z.strictObject({ periodicReviewDays: z.number().int().min(1).max(36500).optional() }).optional(),
});

/** What an authorization may grant: a predicate, the right to sign anchors, or `authorization` (delegation). */
const grantable = z.enum([...RECORD_PREDICATES, ...STRUCTURAL_PREDICATES, ANCHOR_STATEMENT, 'witness']);

const publicKey = z
  .string()
  .regex(/^[A-Za-z0-9+/]+={0,2}$/)
  .meta({ description: 'Base64 of the DER SPKI' });

export const authorization = z.strictObject({
  header: authorizationHeader,
  subject: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('key'), keyId, algorithm: z.literal('ed25519'), publicKey }),
    /** Cross-authorization: another organization's root, limited to the grants below (whitepaper 3 v0.2 section 5.1). */
    z.strictObject({ kind: z.literal('root'), organization: name, keyId, algorithm: z.literal('ed25519'), publicKey }),
    z.strictObject({ kind: z.literal('trusted-root'), digest }),
    z.strictObject({ kind: z.literal('person'), userId: name, printedName: name, roles: z.array(name).min(1) }),
    z.strictObject({
      kind: z.literal('credential'),
      userId: name,
      credentialId: name,
      algorithm: z.literal('EdDSA'),
      publicKey,
      rpId: name,
      origin: name,
    }),
    z.strictObject({
      kind: z.literal('idp'),
      issuer: name,
      audience: name,
      kid: name,
      algorithm: z.literal('EdDSA'),
      publicKey,
    }),
  ]),
  holder: actor.or(z.strictObject({ kind: z.literal('organization'), id: name })),
  grants: z.strictObject({ predicates: z.array(grantable), system: name.optional() }),
  validFrom: timestamp,
  validUntil: timestamp.optional(),
  proofing: digest.optional(),
});

export const importObservation = z.strictObject({
  header: recordHeader,
  source: z.strictObject({ system: name, vendor: name, version: name }),
  exportDigest: digest,
  recordRef: name,
  observedAt: timestamp,
  mapping: z.strictObject({ id: name, digest }),
});

/** A finding with an Appendix G code (`I-DIGEST`, `S-REVISION`, …). */
export const finding = z.strictObject({
  code: z.string().regex(/^(B|T|I|TM|A|CH|S|C)-[A-Z0-9-]+$/),
  message: text,
  path: name.optional(),
});

export const verificationReport = z.strictObject({
  header: structuralHeader,
  verifier: z.strictObject({ name, version: name, build: name.optional() }),
  specVersion: name,
  trustRoots: z.array(name).min(1),
  asOf: timestamp,
  bundle: digest,
  checks: z.array(
    z.strictObject({
      id: name,
      result: z.enum(['pass', 'fail', 'indeterminate', 'not-checked']),
      findings: z.array(finding),
    }),
  ),
  result: z.enum(['PASS', 'FAIL', 'INDETERMINATE']),
  limits: z.array(text),
});

/** Anchor statement: an issuer key fixes the head of one trail; an RFC 3161 token over its signature fixes the time. */
export const anchorStatement = z.strictObject({
  trail: z.strictObject({ name, seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), head: digest }),
  anchoredAt: timestamp,
  keyId,
});
