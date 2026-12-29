import { z } from 'zod';
import { RECORD_PREDICATES } from '../constants.ts';
import { keyId, name, outcome, tier } from './common.ts';

const kind = z.enum(RECORD_PREDICATES);
const field = z
  .string()
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*){0,7}$/);
const bound = z.number().int().min(1).max(20000);
const rule = <R extends string, P extends z.ZodRawShape>(tag: R, shape: P) =>
  z.strictObject({ id: name, rule: z.literal(tag), params: z.strictObject(shape) });

export const policyRule = z.discriminatedUnion('rule', [
  rule('require', { kind, result: outcome.optional(), tier: tier.optional() }),
  rule('count', { kind, min: bound, max: bound.optional() }),
  rule('for-each', { kind, field, equals: name }),
  rule('link', { kind, field, to: kind }),
  rule('distinct', { kind, field }),
  rule('max-age', { kind, field, days: z.number().int().min(1).max(36500) }),
  rule('issuer-in', { kind, keys: z.array(keyId).min(1).max(128) }),
  rule('meaning-in', { class: name, meanings: z.array(name).min(1).max(128) }),
]);
