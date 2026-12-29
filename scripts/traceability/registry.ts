// Adapted from the Ink repository (Apache-2.0, OpenGxP Initiative): scripts/traceability/registry.ts at commit 958f36c.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { TaggedTest } from './tags.ts';

export type Risk = 'high' | 'medium' | 'low';

export interface Requirement {
  id: string;
  group: 'invariant' | 'feature' | 'engineering' | 'integrity' | 'manifest' | 'security';
  title: string;
  statement: string;
  clauses: string[];
  risk: Risk;
  rationale: string;
  manual?: string;
  gap?: string;
}

export interface Registry {
  version: number;
  riskClasses: Record<Risk, string>;
  requirements: Requirement[];
}

export const registryPath = 'qualification/requirements.json';
const ID = /^TAP-(FR|INV|ING)-\d{2}$/;

export async function loadRegistry(root: string): Promise<Registry> {
  return JSON.parse(await readFile(join(root, registryPath), 'utf8'));
}

/**
 * Empty return array means: every test is tagged, every tag is a known requirement, and every high-risk requirement
 * has at least one automated test.
 */
export function checkTraceability(registry: Registry, tests: TaggedTest[]): string[] {
  const problems = registryProblems(registry);
  const known = new Set(registry.requirements.map(r => r.id));
  for (const t of tests) {
    const where = `${t.file}:${t.line} "${t.title}"`;
    if (!t.tags.length) problems.push(`${where} has no // @req tag`);
    for (const tag of t.tags) if (!known.has(tag)) problems.push(`${where} has unknown requirement tag ${tag}`);
  }
  const tagged = new Set(tests.filter(t => !t.skip).flatMap(t => t.tags));
  for (const r of registry.requirements)
    if (r.risk === 'high' && !tagged.has(r.id)) problems.push(`${r.id} (${r.title}) is high risk and has no test`);
  return problems;
}

function registryProblems(registry: Registry) {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const r of registry.requirements) {
    if (!ID.test(r.id)) problems.push(`Registry: malformed id ${r.id}`);
    if (seen.has(r.id)) problems.push(`Registry: duplicate id ${r.id}`);
    seen.add(r.id);
    if (!['high', 'medium', 'low'].includes(r.risk)) problems.push(`Registry: ${r.id} has risk ${r.risk}`);
    if (!r.statement || !r.clauses?.length || !r.rationale) problems.push(`Registry: ${r.id} is incomplete`);
  }
  return problems;
}
