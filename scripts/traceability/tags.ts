// Adapted from the Ink repository (Apache-2.0, OpenGxP Initiative): scripts/traceability/tags.ts at commit 958f36c.
import { glob, readFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import ts from 'typescript';

/**
 * Requirement tags on tests. Convention: a `// @req ID [ID ...]` comment in the comment block directly above each
 * `test(` call. Several `@req` lines in one block add up.
 */
export type TaggedTest = { file: string; line: number; title: string; tags: string[]; skip: boolean };

/** The suites CI runs (package.json `test`): every file here must tag every test. */
const testPatterns = ['tests/*.test.ts', 'packages/*/test/*.test.ts'];

const TAG_LINE = /^\s*\/\/\s*@req\s+(.+)$/;

export async function testFiles(root: string) {
  const files: string[] = [];
  for await (const name of glob(testPatterns, { cwd: root })) files.push(name.split(sep).join('/'));
  return files.sort();
}

export async function scanTests(root: string): Promise<TaggedTest[]> {
  const tests: TaggedTest[] = [];
  for (const file of await testFiles(root)) tests.push(...scanSource(file, await readFile(join(root, file), 'utf8')));
  return tests;
}

/** Every top-level or looped `test(` call with its title and the tags in the comment block above it. */
export function scanSource(file: string, source: string): TaggedTest[] {
  const lines = source.split('\n');
  const found: TaggedTest[] = [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText(tree);
      if (['test', 'test.skip', 'test.todo', 'test.only'].includes(call)) {
        const index = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line;
        const [name, options] = node.arguments;
        const title = name && ts.isStringLiteralLike(name) ? name.text : (name?.getText(tree) ?? '');
        const skip = call === 'test.skip' || call === 'test.todo' || disabled(name) || disabled(options);
        found.push({ file, line: index + 1, title, tags: tagsAbove(lines, index), skip });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found;
}

function disabled(options?: ts.Expression) {
  if (!options || !ts.isObjectLiteralExpression(options)) return false;
  return options.properties.some(property => {
    if (!ts.isPropertyAssignment(property)) return false;
    const { name, initializer } = property;
    if (!ts.isIdentifier(name) && !ts.isStringLiteral(name)) return false;
    return (
      (name.text === 'skip' || name.text === 'todo') &&
      (initializer.kind === ts.SyntaxKind.TrueKeyword || ts.isStringLiteralLike(initializer))
    );
  });
}

function tagsAbove(lines: string[], index: number) {
  const tags: string[] = [];
  for (let i = index - 1; i >= 0 && /^\s*\/\//.test(lines[i]); i--) {
    const match = TAG_LINE.exec(lines[i]);
    if (match) tags.unshift(...match[1].trim().split(/[\s,]+/));
  }
  return tags;
}
