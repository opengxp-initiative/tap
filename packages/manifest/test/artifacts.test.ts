import assert from 'node:assert/strict';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { digestOf, sha256File } from '../src/index.ts';
import { ArtifactHashes } from '../src/artifacts.ts';

// @req TAP-INV-02 TAP-INV-07
test('streamed file digests and sizes match the original bytes across partial and full reads', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-hash-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'artifact');
  await assert.rejects(sha256File(dir), /not a regular file/);
  await assert.rejects(sha256File(path), { code: 'ENOENT' });
  for (const bytes of [0, 1, 2 * 1024 * 1024, 4 * 1024 * 1024 + 17]) {
    const data = Buffer.alloc(bytes, 'synthetic artifact');
    await writeFile(path, data);
    assert.deepEqual(await sha256File(path), { sha256: digestOf(data), bytes });
  }
});

// @req TAP-INV-02
test('a scan detects same-length in-place changes and removals before accepting cached digests', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-in-place-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'artifact');
  await writeFile(path, 'old');
  await utimes(path, 1, 1);
  const first = new ArtifactHashes();
  await first.read(path);
  assert.equal(first.changedPath(), undefined);
  await writeFile(path, 'new');
  assert.equal(first.changedPath(), path);

  const next = new ArtifactHashes();
  assert.deepEqual(await next.read(path), { sha256: digestOf(Buffer.from('new')), bytes: 3 });
  await rm(path);
  assert.equal(next.changedPath(), path);
});
