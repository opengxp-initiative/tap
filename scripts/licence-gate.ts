// Adapted from the Ink repository (Apache-2.0, OpenGxP Initiative): scripts/licence-gate.ts at commit 958f36c.
import { readFile } from 'node:fs/promises';

/**
 * npm licence gate (plan Section 1.1, requirement TAP-ING-01). Reads package-lock.json and fails closed unless every
 * installed package is under a licence on the founders' allow-list; for "A OR B" one allowed option suffices and the
 * elected option is printed.
 *
 *   node --import tsx scripts/licence-gate.ts [package-lock.json]
 */
export const ALLOWED = [
  'Apache-2.0',
  'MIT',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'Zlib',
  'Unicode-3.0',
  'Unicode-DFS-2016',
  '0BSD',
  'PostgreSQL',
  'BlueOak-1.0.0',
];

export type Verdict = { name: string; licence: string; elected?: string; ok: boolean };

/** The allowed licence an SPDX expression can be used under, or undefined. Handles OR, AND, WITH and parentheses. */
export function elect(expression: string): string | undefined {
  const tokens = expression.replace(/[()]/g, ' $& ').trim().split(/\s+/);
  let at = 0;
  let malformed = false;
  const identifier = () => {
    const id = tokens[at++] ?? '';
    if (!id || ['(', ')', 'AND', 'OR', 'WITH'].includes(id)) malformed = true;
    return id;
  };
  const atom = (): string | undefined => {
    if (tokens[at] === '(') {
      at++;
      const inner = or();
      if (tokens[at++] !== ')') malformed = true;
      return inner;
    }
    const id = identifier();
    if (tokens[at] === 'WITH') {
      at++;
      const exception = identifier();
      return id === 'Apache-2.0' && exception === 'LLVM-exception' ? `${id} WITH ${exception}` : undefined;
    }
    return ALLOWED.includes(id) ? id : undefined;
  };
  const and = () => {
    const parts = [atom()];
    while (tokens[at] === 'AND') {
      at++;
      parts.push(atom());
    }
    return parts.every(Boolean) ? parts.join(' AND ') : undefined;
  };
  const or = () => {
    let chosen = and();
    while (tokens[at] === 'OR') {
      at++;
      const next = and();
      chosen ??= next;
    }
    return chosen;
  };
  const result = or();
  return !malformed && at === tokens.length ? result : undefined;
}

export function check(lock: {
  packages: Record<string, { license?: string; link?: boolean; version?: string }>;
}): Verdict[] {
  const verdicts: Verdict[] = [];
  for (const [path, meta] of Object.entries(lock.packages)) {
    if (!path || meta.link) continue;
    const name = path.replace(/^.*node_modules\//, '');
    const licence = typeof meta.license === 'string' ? meta.license : '';
    const elected = licence ? elect(licence) : undefined;
    verdicts.push({
      name: `${name}@${meta.version ?? '?'}`,
      licence: licence || '(none)',
      elected,
      ok: Boolean(elected),
    });
  }
  return verdicts;
}

async function main() {
  const file = process.argv[2] ?? 'package-lock.json';
  const verdicts = check(JSON.parse(await readFile(file, 'utf8')));
  const refused = verdicts.filter(v => !v.ok);
  for (const v of verdicts.filter(v => v.ok && v.elected !== v.licence))
    process.stdout.write(`licence gate: ${v.name} is "${v.licence}"; elected ${v.elected}\n`);
  for (const v of refused)
    process.stderr.write(`licence gate: ${v.name} is under "${v.licence}", not on the allow-list\n`);
  process.stdout.write(`licence gate: ${verdicts.length - refused.length}/${verdicts.length} packages allowed\n`);
  process.exit(refused.length ? 1 : 0);
}

if (process.argv[1]?.endsWith('licence-gate.ts')) await main();
