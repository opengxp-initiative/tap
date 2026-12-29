import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { check, elect } from '../scripts/licence-gate.ts';

// @req TAP-ING-01
test('licence gate: permissive licences pass, copyleft and source-available licences fail closed', () => {
  for (const ok of [
    'MIT',
    'Apache-2.0',
    'BSD-3-Clause',
    'ISC',
    '0BSD',
    'BlueOak-1.0.0',
    'Apache-2.0 WITH LLVM-exception',
  ])
    assert.ok(elect(ok), ok);
  for (const banned of [
    'GPL-3.0-only',
    'LGPL-2.1-or-later',
    'AGPL-3.0-only',
    'MPL-2.0',
    'SSPL-1.0',
    'BUSL-1.1',
    'RPL-1.5',
    'CDLA-Sharing-1.0',
    'UNLICENSED',
    '',
  ])
    assert.equal(elect(banned), undefined, banned);
  assert.equal(elect('(MIT OR GPL-3.0-only)'), 'MIT');
  assert.equal(elect('GPL-3.0-only OR Apache-2.0'), 'Apache-2.0');
  assert.equal(elect('MIT AND GPL-2.0-only'), undefined);
  assert.equal(elect('MIT AND (Zlib OR GPL-2.0-only)'), 'MIT AND Zlib');
});

// @req TAP-ING-01
test('licence gate canary: an injected GPL package fails the lockfile; the real lockfile passes', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  assert.ok(
    check(lock).every(v => v.ok),
    check(lock)
      .filter(v => !v.ok)
      .map(v => v.name)
      .join(', '),
  );
  lock.packages['node_modules/gpl-canary'] = { version: '1.0.0', license: 'GPL-3.0-or-later' };
  lock.packages['node_modules/no-licence-canary'] = { version: '1.0.0' };
  const refused = check(lock)
    .filter(v => !v.ok)
    .map(v => v.name);
  assert.deepEqual(refused.sort(), ['gpl-canary@1.0.0', 'no-licence-canary@1.0.0']);
});

// @req TAP-ING-01
test('a permissive branch does not rescue malformed licence syntax', () => {
  for (const expression of [
    '(MIT NO_LICENSE',
    'MIT OR )',
    'MIT OR (Apache-2.0',
    '(MIT OR ISC))',
    'MIT OR ()',
    'MIT OR OR',
    'MIT OR WITH',
    'MIT OR Apache-2.0 WITH )',
    'MIT OR GPL-3.0-only AND',
  ])
    assert.equal(elect(expression), undefined, expression);
  assert.equal(elect('((MIT OR ISC) AND (Apache-2.0 WITH LLVM-exception))'), 'MIT AND Apache-2.0 WITH LLVM-exception');
});
