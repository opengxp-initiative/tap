import { z } from 'zod';
import { canonicalDigest } from '@opengxp/kit';

const families = ['deviation-narrative', 'procedure-qa', 'distribution-extraction', 'controlled-translation'] as const;
const prefixes = ['dev', 'qa', 'ext', 'trn'];
const id = z.string().regex(/^(dev|qa|ext|trn)-(en|de)-[0-9]{4}$/);
const text = z.string().trim().min(1).max(8192);
const field = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,62}$/);
export const evaluationCase = z.strictObject({
  id,
  twinId: id,
  setVersion: z.literal('0.1'),
  lang: z.enum(['en', 'de']),
  taskFamily: z.enum(families),
  authoredByRole: text,
  authoredAt: z.iso.date(),
  licence: z.literal('CC-BY-4.0'),
  synthetic: z.literal(true),
  holdback: z.literal(false),
  input: text,
  instruction: text,
  expected: z.record(field, z.union([text, z.null()])),
  scoring: z.strictObject({ mode: z.enum(['exact', 'normalized-units']) }),
  trapNote: text.optional(),
});
export type Case = z.infer<typeof evaluationCase>;
export function parseSet(input: unknown, pin?: string) {
  const cases = z.array(evaluationCase).min(2).max(20000).parse(input);
  const byId = new Map(cases.map(c => [c.id, c]));
  if (byId.size !== cases.length) throw Error('Duplicate case');
  for (const c of cases) {
    const [prefix, lang, n] = c.id.split('-');
    const twin = byId.get(c.twinId);
    const fields = Object.keys(c.expected).sort();
    if (
      prefix !== prefixes[families.indexOf(c.taskFamily)] ||
      lang !== c.lang ||
      !twin ||
      twin.twinId !== c.id ||
      twin.id !== [prefix, lang === 'de' ? 'en' : 'de', n].join('-') ||
      twin.scoring.mode !== c.scoring.mode ||
      (c.scoring.mode === 'normalized-units' && prefix !== 'ext') ||
      !fields.length ||
      fields.length > 8 ||
      fields.join('|') !== Object.keys(twin.expected).sort().join('|')
    )
      throw Error('Invalid pair ' + c.id);
  }
  const digest = canonicalDigest(cases);
  if (pin !== undefined && digest !== pin) throw Error('Evaluation set digest mismatch');
  return { cases, digest };
}

export function prompt(c: Case) {
  return {
    task: c.taskFamily,
    language: c.lang,
    instruction: c.instruction,
    input: c.input,
    fields: Object.keys(c.expected).sort(),
  };
}
