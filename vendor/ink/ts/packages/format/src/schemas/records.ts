import { z } from 'zod';
import {
  actor,
  digest,
  gitCommit,
  manifestSubject,
  name,
  outcome,
  policyRef,
  recordHeader,
  text,
  tier,
  timestamp,
} from './common.ts';

/**
 * The record predicates of Ink v0.1, field for field as whitepaper 3 v0.2 Appendix A.3 lists them
 * (spec/ink-format.md section 5). A signature reference holds the digest of an `approval-signature` record.
 */

const version = z.union([z.number().int().min(0), name]);
/** Optional reference to the recorded agent `proposal` a human-signed record started from (Jig, reserved). */
const proposalRef = digest.optional();

const testRun = z.strictObject({
  id: name,
  author: name.optional(),
  approvedBy: digest.optional(),
  baseline: outcome.optional(),
  candidate: outcome,
  log: digest.optional(),
  seed: z.number().int().optional(),
  cases: z.number().int().min(0).optional(),
});

export const requirementVerification = z.strictObject({
  header: recordHeader,
  requirement: z.strictObject({ id: name, version, digest }),
  riskTier: tier,
  riskRecord: digest.optional(),
  tests: z.array(testRun).min(1),
  mutation: z
    .strictObject({ scope: name, score: z.number().min(0).max(1), floor: z.number().min(0).max(1) })
    .optional(),
  environment: z.strictObject({ image: digest.optional(), twins: z.record(name, name).optional() }).optional(),
  runner: z.strictObject({ id: name, version: name }),
  factoryConfig: z.strictObject({ id: name, digest }),
  /** `check-receipt` records of the runs behind the result. */
  receipts: z.array(digest).optional(),
  result: outcome,
  startedAt: timestamp,
  finishedAt: timestamp,
});

export const riskClassification = z.strictObject({
  header: recordHeader,
  item: z.strictObject({ kind: name, id: name, version, digest }),
  tier,
  method: text,
  rationale: text,
  proposedBy: actor,
  ruleApplied: name.optional(),
  decision: digest.optional(),
  proposal: proposalRef,
});

export const review = z.strictObject({
  header: recordHeader,
  reviewer: z
    .strictObject({ kind: z.enum(['person', 'agent']), id: name.optional(), config: digest.optional() })
    .refine(r => r.id !== undefined || r.config !== undefined, 'a reviewer needs an id or a config'),
  scope: z.array(digest).min(1),
  outcome: z.enum(['approved', 'approved-with-findings', 'changes-requested', 'rejected']),
  findings: z.array(
    z.strictObject({
      id: name,
      severity: z.enum(['critical', 'major', 'minor', 'info']),
      text: digest,
      disposition: z.enum(['open', 'fixed', 'accepted', 'rejected']).optional(),
      dispositionBy: digest.optional(),
    }),
  ),
  calibration: z.strictObject({ corpus: name, detectionRate: z.number().min(0).max(1) }).optional(),
  proposal: proposalRef,
});

/** The two signature modes of whitepaper 3 v0.2 section 4.7; the default is `passkey+idp`. */
export const authMode = z.enum(['passkey+idp', 'passkey']);

const webauthnEvidence = z.strictObject({
  method: z.literal('webauthn'),
  credentialId: z.string().min(1).max(1024),
  userVerified: z.literal(true),
  challenge: digest,
  assertion: digest,
});

const oidcEvidence = z.strictObject({
  method: z.literal('oidc'),
  issuer: z.string().min(1).max(1024).optional(),
  idToken: digest,
  nonce: digest,
  authTime: timestamp,
  amr: z.array(name).min(1),
});

/** The canonical signature manifest (whitepaper 3 section 4.3 and Appendix B). Its JCS digest is `manifestDigest`. */
export const signatureManifest = z.strictObject({
  authMode,
  class: name,
  meaning: name,
  policy: policyRef,
  requestId: name,
  requester: z.strictObject({ userId: name }).optional(),
  signedAt: timestamp,
  signer: z.strictObject({ name, role: name, userId: name }),
  subjects: z.array(manifestSubject).min(1),
  timeZone: name,
});

export const approvalSignature = z.strictObject({
  header: recordHeader,
  manifest: signatureManifest,
  manifestDigest: digest,
  /** One evidence per mode component: passkey assertion, and in the default mode the identity-provider token. */
  authentication: z
    .array(z.discriminatedUnion('method', [webauthnEvidence, oidcEvidence]))
    .min(1)
    .max(2),
  /** The service chain position; equal to header.trail (seq, prev). */
  chain: z.strictObject({ seq: z.number().int().min(1), prev: digest }),
  /** Optional QES/AdES bridge (section 4.8): reported as attached, never validated by the verifier. */
  qualified: z
    .strictObject({
      level: z.enum(['QES', 'AdES']),
      format: name,
      provider: name,
      covers: digest,
      signature: digest,
      validationReport: digest.optional(),
    })
    .optional(),
  comment: digest.optional(),
  proposal: proposalRef,
  /** Recorded by the service when the signer started from an agent proposal (Jig, reserved). */
  dwellMs: z.number().int().min(0).optional(),
  editedFromProposal: z.boolean().optional(),
});

export const deviation = z.strictObject({
  header: recordHeader,
  deviationId: name,
  detectedAt: timestamp,
  description: text,
  classification: z.enum(['minor', 'major', 'critical']),
  affects: z.array(manifestSubject).min(1),
  impactAssessment: text,
  rootCause: text.optional(),
  capa: name.optional(),
  draftedBy: z.strictObject({
    kind: z.enum(['person', 'agent', 'controller']),
    id: name.optional(),
    run: digest.optional(),
  }),
  disposition: z.enum(['open', 'closed-accepted', 'closed-corrected', 'closed-rejected']),
  approvals: z.array(digest),
  proposal: proposalRef,
});

export const agentRun = z.strictObject({
  header: recordHeader,
  runtime: z.strictObject({ name, version: name }),
  config: z.strictObject({ id: name, digest }),
  model: z.strictObject({ route: name, id: name, provenanceKind: name }),
  inputs: z.array(digest),
  outputs: z.array(digest),
  attribution: z.array(z.strictObject({ target: name, lines: name.optional(), digest: digest.optional() })),
  requestedBy: actor,
  trailRef: name.optional(),
});

export const factoryQualification = z.strictObject({
  header: recordHeader,
  target: z.strictObject({
    kind: z.enum(['software-factory', 'ai-harness', 'tool']),
    id: name,
    version: name,
    digest: digest.optional(),
  }),
  checks: z
    .array(z.strictObject({ id: name, requirementIds: z.array(name), result: outcome, evidence: z.array(digest) }))
    .min(1),
  verdict: z.enum(['pass', 'fail']),
  runner: z.strictObject({ version: name }),
  signedOff: digest.optional(),
});

export const periodicReview = z.strictObject({
  header: recordHeader,
  system: name,
  period: z.strictObject({ from: timestamp, to: timestamp }),
  inputs: z.array(digest),
  findings: z.array(
    z.strictObject({ id: name, severity: z.enum(['critical', 'major', 'minor', 'info']), text: digest }),
  ),
  conclusion: z.enum(['remains-qualified', 'action-required', 'not-qualified']),
  nextDue: timestamp,
  approvals: z.array(digest),
});

/** One controlled change and the requirement versions it touches. Subject: the base commit. */
export const changeRecord = z.strictObject({
  header: recordHeader,
  changeId: name,
  base: z.strictObject({ gitCommit }),
  requirements: z.array(z.strictObject({ id: name, version, digest })),
  tier,
  riskRecord: digest.optional(),
  mode: z.enum(['exploratory', 'controlled']),
  impactAssessment: z.strictObject({ draft: digest.optional(), text: digest, confirmedBy: digest.optional() }),
  /** Informational references such as a ticket key; never resolved. */
  references: z.array(name).optional(),
});

/** One check the controller ran itself, with its exact inputs and outputs. Subject: commit and tree. */
export const checkReceipt = z.strictObject({
  header: recordHeader,
  check: z.strictObject({ id: name, kind: name }),
  command: z.strictObject({ argv: z.array(z.string().max(4096)).min(1), cwdTree: gitCommit }),
  environment: z.strictObject({ image: digest, tools: z.record(name, name) }),
  exitCode: z.number().int(),
  result: outcome,
  startedAt: timestamp,
  finishedAt: timestamp,
  outputs: z.strictObject({ stdout: digest.optional(), stderr: digest.optional(), artifacts: z.array(digest) }),
});

/** The normalized configuration of a platform at a release. Subject: the release commit. */
export const configurationBaseline = z.strictObject({
  header: recordHeader,
  platform: z.strictObject({ name, version: name }),
  adapter: z.strictObject({ id: name, version: name }),
  items: z.array(z.strictObject({ kind: name, name, digest })).min(1),
  previous: digest.optional(),
  diff: z.strictObject({ added: z.array(name), removed: z.array(name), changed: z.array(name) }).optional(),
});

/**
 * RESERVED, Jig-driven: a recorded agent proposal for a human-authored step (requirement or acceptance-criteria draft,
 * tier proposal, review or deviation draft). Fields follow the coordinator's note of 10 November 2026 and will be
 * fixed by the Jig addendum; until then producers should not rely on them.
 */
export const proposal = z.strictObject({
  header: recordHeader,
  step: name,
  proposer: z.strictObject({ model: name, promptVersion: name }),
  inputs: z.array(digest),
  output: digest,
  targetRecordType: name,
});
