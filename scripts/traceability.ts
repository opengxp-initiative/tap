// Adapted from the Ink repository (Apache-2.0, OpenGxP Initiative): scripts/traceability.ts at commit 958f36c.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkTraceability, loadRegistry, registryPath } from './traceability/registry.ts';
import { scanTests } from './traceability/tags.ts';

/**
 * Traceability tag check and JSON report (qualification/requirements.json).
 *
 *   node --import tsx scripts/traceability.ts --check
 *   node --import tsx scripts/traceability.ts --out traceability
 */
const root = process.cwd();

async function environmentOf(base: string): Promise<Record<string, string>> {
  const lock = await readFile(join(base, 'package-lock.json')).catch(() => undefined);
  return {
    commit: git(base, ['rev-parse', 'HEAD']),
    ref: git(base, ['rev-parse', '--abbrev-ref', 'HEAD']),
    dirty: git(base, ['status', '--porcelain']) ? 'yes' : 'no',
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    lockfile_sha256: lock ? createHash('sha256').update(lock).digest('hex') : 'unavailable',
  };
}

function git(cwd: string, args: string[]) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  } catch {
    return 'unavailable';
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      check: { type: 'boolean' },
      out: { type: 'string', default: 'traceability' },
    },
  });
  const registry = await loadRegistry(root);
  const tests = await scanTests(root);
  const problems = checkTraceability(registry, tests);
  for (const problem of problems) process.stderr.write(`traceability: ${problem}\n`);
  if (!values.check) {
    const out = resolve(root, values.out!);
    await mkdir(out, { recursive: true });
    const report = {
      generatedAt: new Date().toISOString(),
      registry: registryPath,
      environment: await environmentOf(root),
      problems,
      requirements: registry.requirements.map(r => ({
        id: r.id,
        title: r.title,
        risk: r.risk,
        tests: tests.filter(t => !t.skip && t.tags.includes(r.id)).map(t => `${t.file}:${t.line}`),
      })),
    };
    await writeFile(join(out, 'traceability.json'), JSON.stringify(report, null, 2) + '\n');
    process.stdout.write(`Wrote ${out}/traceability.json\n`);
  } else if (!problems.length) {
    process.stdout.write('traceability: tags clean\n');
  }
  process.exit(problems.length ? 1 : 0);
}

if (process.argv[1]?.endsWith('traceability.ts')) await main();
