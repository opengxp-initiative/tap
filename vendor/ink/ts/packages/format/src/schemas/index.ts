import { z } from 'zod';
import type { PredicateName } from '../constants.ts';
import { STATEMENT_TYPE } from '../constants.ts';
import { subject } from './common.ts';
import * as records from './records.ts';
import * as structural from './structural.ts';

export * from './common.ts';
export * from './records.ts';
export * from './structural.ts';

/** Every v0.1 predicate schema by name: the source the JSON Schemas in schemas/v0.1/ are generated from. */
export const predicateSchemas = {
  'requirement-verification': records.requirementVerification,
  'risk-classification': records.riskClassification,
  review: records.review,
  'approval-signature': records.approvalSignature,
  deviation: records.deviation,
  'agent-run': records.agentRun,
  'factory-qualification': records.factoryQualification,
  'periodic-review': records.periodicReview,
  'change-record': records.changeRecord,
  'check-receipt': records.checkReceipt,
  'configuration-baseline': records.configurationBaseline,
  proposal: records.proposal,
  bundle: structural.bundle,
  policy: structural.policy,
  authorization: structural.authorization,
  'import-observation': structural.importObservation,
  'verification-report': structural.verificationReport,
} satisfies Record<PredicateName, z.ZodType>;

export type Predicate<N extends PredicateName> = z.infer<(typeof predicateSchemas)[N]>;
/** A predicate body as a producer writes it: everything except the header, which the emitter fills in. */
export type PredicateBody<N extends PredicateName> = Omit<Predicate<N>, 'header'>;

export const statement = z.strictObject({
  _type: z.literal(STATEMENT_TYPE),
  subject: z.array(subject).min(1),
  predicateType: z.string().url().max(256),
  predicate: z.record(z.string(), z.unknown()),
});

export type Subject = z.infer<typeof subject>;
export type Statement = z.infer<typeof statement>;
