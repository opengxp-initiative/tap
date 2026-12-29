// Adapted from the Ink repository (Apache-2.0, OpenGxP Initiative): scripts/schemas.ts at commit 958f36c.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { evaluationCase } from '../packages/eval-runner/src/cases.ts';
import { z } from 'zod';
import { manifestInputSchema, schemaId, SPEC_VERSION, tapManifestSchemas } from '@opengxp/tap-manifest';
import { modelBom } from '../packages/intake/src/index.ts';
import { certificate } from '../packages/certificate/src/schema.ts';

/**
 * Generates schemas/v0.1/*.json (JSON Schema 2020-12) from the zod schemas in @opengxp/tap-manifest.
 * `--check` fails when a committed schema differs from a fresh build or a stale file exists.
 *
 *   node --import tsx scripts/schemas.ts [--check]
 */
const dir = 'schemas/v0.1';

function render(name: string, schema: z.ZodType): string {
  const generated = z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'input' }) as Record<string, unknown>;
  delete generated.$schema;
  const document = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: schemaId(name),
    title: `Tap ${name} schema (${SPEC_VERSION})`,
    $comment: `Generated from the zod schema in packages by scripts/schemas.ts (${SPEC_VERSION}). Do not edit.`,
    ...generated,
  };
  return JSON.stringify(document, null, 2) + '\n';
}

function build(): Map<string, string> {
  const files = new Map<string, string>();
  for (const [name, schema] of Object.entries(tapManifestSchemas)) files.set(`${name}.json`, render(name, schema));
  files.set('eval-case.v1.json', render('eval-case.v1', evaluationCase));
  files.set('manifest-input.v1.json', render('manifest-input.v1', manifestInputSchema));
  files.set('model-bom.v1.json', render('model-bom.v1', modelBom));
  files.set('certificate-of-analysis.v1.json', render('certificate-of-analysis.v1', certificate));
  return files;
}

const files = build();
if (process.argv.includes('--check')) {
  const problems: string[] = [];
  const present = (await readdir(dir).catch(() => [] as string[])).filter(f => f.endsWith('.json'));
  for (const [file, text] of files)
    if ((await readFile(join(dir, file), 'utf8').catch(() => '')) !== text)
      problems.push(`${dir}/${file} is out of date`);
  for (const file of present) if (!files.has(file)) problems.push(`${dir}/${file} has no zod source`);
  for (const p of problems) process.stderr.write(`schemas: ${p}\n`);
  if (problems.length) process.exit(1);
  process.stdout.write(`schemas: ${files.size} files up to date\n`);
} else {
  await mkdir(dir, { recursive: true });
  for (const [file, text] of files) await writeFile(join(dir, file), text);
  process.stdout.write(`schemas: wrote ${files.size} files to ${dir}\n`);
}
