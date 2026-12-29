import { canonicalDigest } from '@opengxp/kit';
import { configuredItemIdOf, configuredItemManifestSchema, isSyntheticItem } from '@opengxp/tap-manifest';
import { type Case, parseSet } from './cases.ts';
import { z } from 'zod';
export * from './cases.ts';

export function wilson(k: number, n: number) {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(k) || n <= 0 || k < 0 || k > n) throw Error('Invalid count');
  const z = 1.959963984540054,
    p = k / n,
    w = 1 + (z * z) / n;
  const center = p + (z * z) / (2 * n),
    radius = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n);
  return [k === 0 ? 0 : (center - radius) / w, k === n ? 1 : (center + radius) / w];
}
// Exact decimal arithmetic, only degrees Celsius and hours/minutes. Never normalize IDs or nulls.
function quantity(field: string, s: string) {
  const match = /^(-?\d{1,8})(?:[.,](\d{1,6}))?\s*(°C|min|h)$/.exec(s.trim());
  if (!match) return;
  const [, integer, decimal = '', unit] = match;
  if (field === 'temperature' ? unit !== '°C' : field !== 'duration' || unit === '°C' || integer.startsWith('-'))
    return;
  return BigInt(integer + decimal.padEnd(6, '0')) * (unit === 'h' ? 60n : 1n);
}
export function score(c: Case, answer: unknown) {
  const problems: string[] = [];
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return ['INVALID_RESPONSE'];
  const obj = answer as Record<string, unknown>;
  if (Object.keys(obj).some(k => !Object.hasOwn(c.expected, k))) problems.push('EXTRA_FIELD');
  for (const [key, value] of Object.entries(c.expected)) {
    const actual = obj[key];
    if (!Object.hasOwn(obj, key)) {
      problems.push('MISSING:' + key);
      continue;
    }
    if (value === actual) continue;
    if (c.scoring.mode === 'normalized-units' && typeof value === 'string' && typeof actual === 'string') {
      const q = quantity(key, value);
      if (q !== undefined && quantity(key, actual) === q) continue;
    }
    problems.push((value === null ? 'INVENTED:' : 'MISMATCH:') + key);
  }
  return problems;
}
const observation = z.strictObject({ id: z.string(), configuredItemId: z.string(), answer: z.unknown() });
export class EvaluationMismatch extends Error {}

export function assertSource(
  manifest: z.infer<typeof configuredItemManifestSchema>,
  source: 'calibration' | 'import' | 'loopback',
) {
  const reserved = manifest.runtime.name === 'scorer-calibration' || manifest.runtime.buildId === 'no-model';
  if (reserved !== (source === 'calibration'))
    throw new EvaluationMismatch('Calibration runtime does not match the evaluation source');
}

export function evaluate(
  set: ReturnType<typeof parseSet>,
  manifest: unknown,
  observations: unknown,
  source: 'calibration' | 'import' | 'loopback',
) {
  const config = configuredItemManifestSchema.parse(manifest);
  assertSource(config, source);
  const configuredItemId = configuredItemIdOf(config);
  const answers = new Map<string, unknown>();
  const ids = new Set(set.cases.map(c => c.id));
  for (const row of z.array(observation).max(set.cases.length).parse(observations)) {
    if (row.configuredItemId !== configuredItemId) throw Error('Configured item changed');
    if (!ids.has(row.id) || answers.has(row.id)) throw Error('Unknown or duplicate observation');
    answers.set(row.id, row.answer);
  }
  const rows = set.cases.map(c => {
    const answer = answers.get(c.id);
    const problems = answers.has(c.id) ? score(c, answer) : ['NO_RESPONSE'];
    return {
      id: c.id,
      twinId: c.twinId,
      language: c.lang,
      family: c.taskFamily,
      answer: answer ?? null,
      problems,
      passed: !problems.length,
    };
  });
  const byId = new Map(rows.map(r => [r.id, r]));
  const pairs = rows
    .filter(r => r.language === 'en')
    .map(r => ({ en: r.id, de: r.twinId, enPass: r.passed, dePass: byId.get(r.twinId)!.passed, family: r.family }));
  const groups = [...new Set(rows.map(r => r.family))].flatMap(family =>
    ['en', 'de'].map(language => {
      const slice = rows.filter(r => r.family === family && r.language === language);
      const n = slice.length,
        passed = slice.filter(r => r.passed).length;
      return { family, language, n, passed, interval95: wilson(passed, n) };
    }),
  );
  const report = {
    schema: 'tap.evaluation/v1',
    source,
    // Keep existing calibration and ordinary observation digests. Explicitly mark mock observations.
    ...(source !== 'calibration' && isSyntheticItem(config) ? { synthetic: true } : {}),
    scorer: 'structured-v1',
    setDigest: set.digest,
    configuredItemId,
    hardware: config.hardware,
    manifest: config,
    n: rows.length,
    missing: rows.length - answers.size,
    passed: rows.filter(r => r.passed).length,
    bothPass: pairs.filter(p => p.enPass && p.dePass).length,
    discordant: pairs.filter(p => p.enPass !== p.dePass),
    groups,
    rows,
    limit:
      'Synthetic cases. No qualification, release or PQ decision. Intervals describe binomial sampling uncertainty only.',
  };
  return { ...report, reportDigest: canonicalDigest(report) };
}
export type Report = ReturnType<typeof evaluate>;
// Read only the observations needed for replay. Compare every supplied field with the reconstruction.
export function verifyReport(set: ReturnType<typeof parseSet>, input: unknown, expected: string) {
  const candidate = z
    .looseObject({
      source: z.enum(['calibration', 'import', 'loopback']),
      configuredItemId: z.string(),
      rows: z
        .array(z.looseObject({ id: z.string(), answer: z.unknown(), problems: z.array(z.string()) }))
        .length(set.cases.length),
    })
    .parse(input);
  const responses = candidate.rows
    .filter(row => !(row.problems.length === 1 && row.problems[0] === 'NO_RESPONSE'))
    .map(row => ({ id: row.id, configuredItemId: candidate.configuredItemId, answer: row.answer }));
  const replay = evaluate(set, candidate.manifest, responses, candidate.source);
  if (replay.reportDigest !== expected || canonicalDigest(replay) !== canonicalDigest(input))
    throw new EvaluationMismatch('Report does not match the replay or independent digest');
  return replay;
}

export function markdown(r: Report) {
  const pct = (x: number) => (x * 100).toFixed(1) + '%';
  return [
    '# Tap evaluation',
    r.source === 'calibration'
      ? '**Scorer calibration only. No model was run.**'
      : r.synthetic
        ? '**Synthetic configuration · ' + r.source + ' · No model performance established.**'
        : '**Synthetic evaluation · ' + r.source + '**',
    r.limit,
    'Configured item `' + r.configuredItemId + '`',
    'Set `' + r.setDigest + '`',
    'Report `' + r.reportDigest + '`',
    'Hardware\n\n    ' + JSON.stringify(r.hardware),
    r.passed +
      ' of ' +
      r.n +
      ' cases passed. ' +
      r.missing +
      ' missing responses. ' +
      r.bothPass +
      ' of ' +
      r.n / 2 +
      ' pairs passed in both languages.',
    [
      '| Family | Language | Passed | Wilson 95% |',
      '|---|---|---|---|',
      ...r.groups.map(
        g =>
          '| ' +
          g.family +
          ' | ' +
          g.language +
          ' | ' +
          g.passed +
          '/' +
          g.n +
          ' | ' +
          g.interval95.map(pct).join(' – ') +
          ' |',
      ),
    ].join('\n'),
    '## Disagreements',
    r.discordant
      .map(d => '- ' + d.en + ' / ' + d.de + ' · ' + (d.enPass ? 'German' : 'English') + ' failed')
      .join('\n') || 'None',
    '## Failed checks',
    r.rows
      .filter(row => !row.passed)
      .map(row => '- ' + row.id + ' · ' + row.problems.join(', '))
      .join('\n') || 'None',
    '',
  ].join('\n\n');
}
