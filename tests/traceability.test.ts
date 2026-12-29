import { test } from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkTraceability, loadRegistry, type Registry } from '../scripts/traceability/registry.ts';
import { scanSource, scanTests } from '../scripts/traceability/tags.ts';

// @req TAP-ING-03
test('the tag gate reports untagged tests, unknown tags, malformed ids and untested high-risk requirements', async () => {
  const registry: Registry = {
    version: 1,
    riskClasses: { high: 'h', medium: 'm', low: 'l' },
    requirements: [
      { id: 'TAP-FR-01', group: 'feature', title: 'A', statement: 's', clauses: ['c'], risk: 'high', rationale: 'r' },
      { id: 'TAP-FR-02', group: 'feature', title: 'B', statement: 's', clauses: ['c'], risk: 'high', rationale: 'r' },
      { id: 'FR-03', group: 'feature', title: 'C', statement: 's', clauses: ['c'], risk: 'low', rationale: 'r' },
    ],
  };
  const ts = scanSource(
    't.test.ts',
    "// @req TAP-FR-01\ntest('tagged', () => {});\ntest('untagged', () => {});\n// @req TAP-FR-99\ntest('unknown', () => {});\n",
  );
  const problems = checkTraceability(registry, ts);
  assert.ok(
    problems.some(p => p.includes('"untagged" has no // @req tag')),
    problems.join('\n'),
  );
  assert.ok(problems.some(p => p.includes('unknown requirement tag TAP-FR-99')));
  assert.ok(problems.some(p => p.includes('malformed id FR-03')));
  assert.ok(problems.some(p => p.includes('TAP-FR-02 (B) is high risk and has no test')));
  const real = await loadRegistry(process.cwd());
  assert.ok(real.requirements.length >= 3);
});

// @req TAP-ING-02
test('root and workspace manifests use exact dependency versions', () => {
  const root = JSON.parse(readFileSync('package.json', 'utf8'));
  const patterns = root.workspaces.map((dir: string) => dir + '/package.json');
  const files = ['package.json', ...globSync(patterns)];
  assert.ok(files.includes(join('packages', 'manifest', 'package.json')));
  for (const file of files) {
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies]) {
      for (const [name, version] of Object.entries<string>(deps ?? {}))
        assert.match(version, /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/, file + ' must pin ' + name);
    }
  }
});

// @req TAP-ING-03
test('a skipped or pending test does not cover a high-risk requirement', async () => {
  const registry = await loadRegistry(process.cwd());
  const id = 'TAP-INV-02';
  const issue = (source: string) => {
    const tests = scanSource('fixture.test.ts', '// @req ' + id + '\n' + source);
    return checkTraceability(registry, tests).some(p => p.startsWith(id + ' '));
  };
  assert.equal(issue("test.skip('disabled', () => {});"), true);
  assert.equal(issue("test.todo('pending');"), true);
  assert.equal(issue("test('disabled', { skip: true }, () => {});"), true);
  assert.equal(issue('test({ skip: true }, () => {});'), true);
  assert.equal(issue("test('pending', { todo: 'blocked' }, () => {});"), true);
  assert.equal(issue("test('ordinary', { skip: false }, () => {});"), false);
  assert.equal(issue("test('ordinary', () => {});"), false);
  assert.equal(issue("/* test('commented out', () => {}); */"), true);
});

// @req TAP-ING-03
test('traceability discovers every package test directory covered by npm test', async t => {
  const root = await mkdtemp(join(tmpdir(), 'tap-tags-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['tests', 'packages/manifest/test', 'packages/eval-runner/test']) {
    await mkdir(join(root, dir), { recursive: true });
    await writeFile(join(root, dir, 'case.test.ts'), "test('untagged', () => {});");
    await writeFile(join(root, dir, 'helper.ts'), "test('helper', () => {});");
  }
  const tests = await scanTests(root);
  assert.deepEqual(tests.map(t => t.file).sort(), [
    'packages/eval-runner/test/case.test.ts',
    'packages/manifest/test/case.test.ts',
    'tests/case.test.ts',
  ]);
});
