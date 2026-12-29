import assert from 'node:assert/strict';
import { symlink, cp, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import fc from 'fast-check';
import { ArtifactHashes } from '../src/artifacts.ts';
import {
  approvedModelsSchema,
  assertTensorOnlyExtension,
  buildConfiguredItemManifest,
  configuredItemIdOf,
  configuredItemManifestSchema,
  resolveStorePath,
  verifyStartupManifest,
  type ApprovedModelsList,
  type BuildManifestInput,
  type ConfiguredItemManifest,
} from '../src/index.ts';

const FIXTURE_DIR = resolve(import.meta.dirname, '../../../fixtures/synthetic-node');

function baseBuildInput(baseDir = FIXTURE_DIR): BuildManifestInput {
  return {
    baseDir,
    lane: 'A',
    weightFiles: [{ path: 'weights/dummy.safetensors', format: 'safetensors' }],
    quantization: { scheme: 'fp16' },
    tokenizerFiles: ['tokenizer/tokenizer.json'],
    chatTemplatePath: 'templates/chat.jinja',
    decoding: {
      temperature: 0,
      seed: 42,
      maxTokens: 256,
      contextWindowTokens: 4096,
      configPath: 'decoding.json',
    },
    runtime: {
      name: 'vllm',
      version: '0.8.5',
      buildId: 'vllm-0.8.5-cu124',
      imageOrBinarySha256: `sha256:${'1'.repeat(64)}`,
    },
    driver: {
      name: 'nvidia',
      version: '550.144.03',
      libraries: [{ name: 'cuda', version: '12.4.1' }],
    },
    hardware: {
      acceleratorModel: 'NVIDIA L40S',
      acceleratorCount: 1,
      firmwareVersion: '95.02.3c.00.01',
      cpuModel: 'AMD EPYC 9354',
    },
  };
}

function makeApprovedList(
  configuredItemId: `sha256:${string}`,
  reviewDueAt = '2027-01-01T00:00:00Z',
): ApprovedModelsList {
  return approvedModelsSchema.parse({
    schemaVersion: 'tap.approved-models/v1',
    approvedByKeyId: 'ed25519:0123456789abcdef',
    issuedAt: '2026-01-01T00:00:00Z',
    items: [
      {
        configuredItemId,
        approvedAt: '2026-01-01T00:00:00Z',
        approvedBy: 'qa-lead@example.org',
        reviewDueAt,
        useCases: ['deviation-drafting'],
        manifestSha256: configuredItemId,
      },
    ],
  });
}

// @req TAP-FR-01
test('schema rejects unknown keys and requires chatTemplate in Lane A', async () => {
  const { manifest } = await buildConfiguredItemManifest(baseBuildInput());
  assert.equal(configuredItemManifestSchema.safeParse({ ...manifest, unexpected: true }).success, false);
  assert.equal(configuredItemManifestSchema.safeParse({ ...manifest, lane: 'A', chatTemplate: null }).success, false);
  assert.equal(configuredItemManifestSchema.safeParse({ ...manifest, lane: 'B', chatTemplate: null }).success, true);
});

// @req TAP-INV-02 TAP-INV-07
test('buildConfiguredItemManifest and verifyStartupManifest succeed on intact synthetic node', async () => {
  const { manifest, configuredItemId } = await buildConfiguredItemManifest(baseBuildInput());
  const approvedList = makeApprovedList(configuredItemId);

  const result = await verifyStartupManifest({
    manifest,
    baseDir: FIXTURE_DIR,
    approvedList,
    expectedConfiguredItemId: configuredItemId,
    now: new Date('2026-06-01T00:00:00Z'),
  });

  assert.equal(result.ok, true);
  assert.equal(result.configuredItemId, configuredItemId);
  assert.deepEqual(result.findings, []);
});

// @req TAP-INV-02
test('1-byte flip in any tracked artifact fails startup verification with TAP_E_DIGEST_MISMATCH', async () => {
  const targets = ['weights/dummy.safetensors', 'tokenizer/tokenizer.json', 'templates/chat.jinja', 'decoding.json'];

  for (const rel of targets) {
    const dir = await mkdtemp(join(tmpdir(), 'tap-flip-'));
    try {
      await cp(FIXTURE_DIR, dir, { recursive: true });
      const { manifest, configuredItemId } = await buildConfiguredItemManifest(baseBuildInput(dir));
      const approvedList = makeApprovedList(configuredItemId);

      const full = join(dir, rel);
      const bytes = Buffer.from(await readFile(full));
      bytes[bytes.length - 1] = bytes[bytes.length - 1] ^ 0x01;
      await writeFile(full, bytes);

      const result = await verifyStartupManifest({
        manifest,
        baseDir: dir,
        approvedList,
        now: new Date('2026-06-01T00:00:00Z'),
      });

      assert.equal(result.ok, false, `expected failure after flipping ${rel}`);
      assert.ok(
        result.findings.some(f => f.code === 'TAP_E_DIGEST_MISMATCH' && f.path === rel),
        `expected TAP_E_DIGEST_MISMATCH for ${rel}, got ${JSON.stringify(result.findings)}`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

// @req TAP-INV-02
test('startup verification rejects missing files, unapproved items, expired approvals, and path escapes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-neg-'));
  try {
    await cp(FIXTURE_DIR, dir, { recursive: true });
    const { manifest, configuredItemId } = await buildConfiguredItemManifest(baseBuildInput(dir));

    // Unapproved item
    const unapproved = await verifyStartupManifest({
      manifest,
      baseDir: dir,
      approvedList: { ...makeApprovedList(configuredItemId), items: [] },
      now: new Date('2026-06-01T00:00:00Z'),
    });
    assert.equal(unapproved.ok, false);
    assert.ok(unapproved.findings.some(f => f.code === 'TAP_E_UNAPPROVED_ITEM'));

    // Expired review due date
    const expired = await verifyStartupManifest({
      manifest,
      baseDir: dir,
      approvedList: makeApprovedList(configuredItemId, '2026-05-01T00:00:00Z'),
      now: new Date('2026-06-01T00:00:00Z'),
    });
    assert.equal(expired.ok, false);
    assert.ok(expired.findings.some(f => f.code === 'TAP_E_APPROVAL_EXPIRED'));

    // Missing file
    await rm(join(dir, 'tokenizer/tokenizer.json'));
    const missing = await verifyStartupManifest({
      manifest,
      baseDir: dir,
      approvedList: makeApprovedList(configuredItemId),
      now: new Date('2026-06-01T00:00:00Z'),
    });
    assert.equal(missing.ok, false);
    assert.ok(missing.findings.some(f => f.code === 'TAP_E_FILE_MISSING'));

    // Path traversal guard
    assert.throws(() => resolveStorePath(dir, '../etc/passwd'), /TAP_E_PATH_ESCAPE/);
    assert.throws(() => resolveStorePath(dir, '/etc/passwd'), /TAP_E_PATH_ESCAPE/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// @req TAP-INV-08
test('pickle and mismatched model extensions are refused', async () => {
  for (const ext of ['.pkl', '.pickle', '.pt', '.pth', '.ckpt', '.joblib', '.bin']) {
    assert.throws(
      () => assertTensorOnlyExtension(`weights/model${ext}`, 'safetensors'),
      /TAP_E_FORBIDDEN_FORMAT/,
      `expected forbidden extension ${ext} to throw`,
    );
  }
  assert.throws(() => assertTensorOnlyExtension('weights/model.gguf', 'safetensors'), /TAP_E_FORBIDDEN_FORMAT/);
  assert.doesNotThrow(() => assertTensorOnlyExtension('weights/model.safetensors', 'safetensors'));
  assert.doesNotThrow(() => assertTensorOnlyExtension('weights/model.gguf', 'gguf'));
  assert.doesNotThrow(() => assertTensorOnlyExtension('weights/model.onnx', 'onnx'));
});

// @req TAP-INV-07
test('property: mutating any of the 8 manifest parts changes configuredItemId', async () => {
  const { manifest: base, configuredItemId: baseId } = await buildConfiguredItemManifest(baseBuildInput());

  const hex64 = fc.stringMatching(/^[0-9a-f]{64}$/);
  const nonEmptyToken = fc.stringMatching(/^[a-zA-Z0-9._-]{1,24}$/);

  const mutators: Array<(m: ConfiguredItemManifest, v: string, h: string) => ConfiguredItemManifest> = [
    // Part 1: weights
    (m, _v, h) => ({ ...m, weights: [{ ...m.weights[0], sha256: `sha256:${h}` }] }),
    // Part 2: quantization
    (m, v) => ({ ...m, quantization: { ...m.quantization, scheme: `${m.quantization.scheme}-${v}` } }),
    // Part 3: tokenizer
    (m, _v, h) => ({ ...m, tokenizer: [{ ...m.tokenizer[0], sha256: `sha256:${h}` }] }),
    // Part 4: chatTemplate
    (m, _v, h) => ({
      ...m,
      chatTemplate: m.chatTemplate ? { ...m.chatTemplate, sha256: `sha256:${h}` } : null,
    }),
    // Part 5: decoding
    (m, _v, h) => ({ ...m, decoding: { ...m.decoding, configSha256: `sha256:${h}` } }),
    // Part 6: runtime
    (m, v) => ({ ...m, runtime: { ...m.runtime, version: `${m.runtime.version}-${v}` } }),
    // Part 7: driver
    (m, v) => ({ ...m, driver: { ...m.driver, version: `${m.driver.version}-${v}` } }),
    // Part 8: hardware
    (m, v) => ({ ...m, hardware: { ...m.hardware, firmwareVersion: `${m.hardware.firmwareVersion}-${v}` } }),
  ];

  fc.assert(
    fc.property(fc.integer({ min: 0, max: mutators.length - 1 }), nonEmptyToken, hex64, (idx, token, hex) => {
      const mutated = mutators[idx](base, token, hex);
      const digest = `sha256:${hex}`;
      // Skip the vanishingly unlikely case where random hex equals an existing digest
      if (
        digest === base.weights[0].sha256 ||
        digest === base.tokenizer[0].sha256 ||
        digest === base.chatTemplate?.sha256 ||
        digest === base.decoding.configSha256
      ) {
        return true;
      }
      return configuredItemIdOf(mutated) !== baseId;
    }),
    { numRuns: 100 },
  );
});

// @req TAP-INV-02 TAP-INV-07
test('startup refuses future and duplicate approvals and symlinked artifacts', async t => {
  const baseDir = await mkdtemp(join(tmpdir(), 'tap-approval-'));
  t.after(() => rm(baseDir, { force: true, recursive: true }));
  await cp(FIXTURE_DIR, baseDir, { recursive: true });
  const { manifest, configuredItemId } = await buildConfiguredItemManifest(baseBuildInput(baseDir));
  const approvedList = makeApprovedList(configuredItemId);
  const check = (now = '2026-03-01T00:00:00Z') =>
    verifyStartupManifest({ baseDir, manifest, approvedList, now: new Date(now) });
  assert.equal((await check()).ok, true);
  assert.equal((await check('2025-01-01T00:00:00Z')).ok, false);
  assert.equal((await check('2027-01-01T00:00:00Z')).ok, false);
  approvedList.items.push(approvedList.items[0]);
  assert.equal((await check()).ok, false);
  approvedList.items.pop();
  const path = 'tokenizer/tokenizer.json';
  await rm(join(baseDir, path));
  await symlink(join(FIXTURE_DIR, path), join(baseDir, path));
  assert.ok((await check()).findings.some(f => f.code === 'TAP_E_PATH_ESCAPE'));
});

// @req TAP-INV-02 TAP-INV-07
test('startup requires stored bytes for each template and decoding digest, including shared files', async () => {
  const { manifest } = await buildConfiguredItemManifest(baseBuildInput());
  const check = () =>
    verifyStartupManifest({
      baseDir: FIXTURE_DIR,
      manifest,
      approvedList: makeApprovedList(configuredItemIdOf(manifest)),
      now: new Date('2026-06-01T00:00:00Z'),
    });

  manifest.chatTemplate!.path = manifest.tokenizer[0].path;
  const wrongDigest = await check();
  assert.equal(wrongDigest.ok, false);
  assert.ok(
    wrongDigest.findings.some(f => f.code === 'TAP_E_DIGEST_MISMATCH' && f.path === manifest.tokenizer[0].path),
  );

  delete manifest.chatTemplate!.path;
  const noTemplate = await check();
  assert.equal(noTemplate.ok, false);
  assert.ok(noTemplate.findings.some(f => f.code === 'TAP_E_FILE_MISSING' && /template/i.test(f.detail)));

  // An embedded template can share its artifact digest with a tokenizer.
  manifest.chatTemplate!.sha256 = manifest.tokenizer[0].sha256;
  assert.equal((await check()).ok, true);
  delete manifest.decoding.configPath;
  const noConfig = await check();
  assert.equal(noConfig.ok, false);
  assert.ok(noConfig.findings.some(f => f.code === 'TAP_E_FILE_MISSING' && /decoding/i.test(f.detail)));

  manifest.decoding.configSha256 = manifest.weights[0].sha256;
  assert.equal((await check()).ok, true);
  manifest.weights[0].bytes++;
  const wrongSize = await check();
  assert.equal(wrongSize.ok, false);
  assert.ok(wrongSize.findings.some(f => f.code === 'TAP_E_DIGEST_MISMATCH'));
});

// @req TAP-FR-01 TAP-INV-07
test('startup reports a malformed canonical manifest as a schema finding', async () => {
  const { manifest, configuredItemId } = await buildConfiguredItemManifest(baseBuildInput());
  manifest.runtime.name = 'broken-\ud800';
  const result = await verifyStartupManifest({
    manifest,
    baseDir: FIXTURE_DIR,
    approvedList: makeApprovedList(configuredItemId),
    now: new Date('2026-06-01T00:00:00Z'),
  });
  assert.equal(result.ok, false);
  assert.equal(result.findings[0].code, 'TAP_E_SCHEMA_INVALID');
});

// @req TAP-INV-02 TAP-INV-07
test('shared artifacts are sorted consistently and a later build rehashes them', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tap-shards-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const files = ['part2.gguf', 'part1.gguf'];
  for (const path of files) await writeFile(join(dir, path), 'synthetic ' + path);
  const input = baseBuildInput(dir);
  input.weightFiles = files.map(path => ({ path, format: 'gguf' }));
  input.tokenizerFiles = files;
  input.chatTemplatePath = files[0];
  input.decoding.configPath = files[1];

  const first = await buildConfiguredItemManifest(input);
  assert.deepEqual(
    first.manifest.weights.map(w => w.path),
    ['part1.gguf', 'part2.gguf'],
  );
  assert.deepEqual(
    first.manifest.tokenizer.map(t => t.path),
    ['part1.gguf', 'part2.gguf'],
  );
  assert.equal(first.manifest.chatTemplate?.sha256, first.manifest.weights[1].sha256);
  assert.equal(first.manifest.decoding.configSha256, first.manifest.weights[0].sha256);

  input.weightFiles.reverse();
  input.tokenizerFiles.reverse();
  assert.deepEqual(await buildConfiguredItemManifest(input), first);
  await writeFile(join(dir, 'part1.gguf'), 'synthetic replacement');
  const next = await buildConfiguredItemManifest(input);
  assert.notEqual(next.configuredItemId, first.configuredItemId);
  assert.notEqual(next.manifest.decoding.configSha256, first.manifest.decoding.configSha256);
});

// @req TAP-INV-02 TAP-INV-07
test('a same-size shard replacement after hashing blocks startup and manifest creation', async t => {
  const baseDir = await mkdtemp(join(tmpdir(), 'tap-replace-'));
  t.after(() => rm(baseDir, { recursive: true, force: true }));
  await cp(FIXTURE_DIR, baseDir, { recursive: true });
  const input = baseBuildInput(baseDir);
  const { manifest, configuredItemId } = await buildConfiguredItemManifest(input);
  const shard = manifest.weights[0].path;
  const file = join(baseDir, shard);
  const read = ArtifactHashes.prototype.read;
  // Change an earlier file at a deterministic point in the real multi-file scan.
  t.mock.method(ArtifactHashes.prototype, 'read', async function (this: ArtifactHashes, path: string) {
    if (path === join(baseDir, manifest.tokenizer[0].path)) {
      const bytes = await readFile(file);
      bytes[0] ^= 1;
      await writeFile(file + '.new', bytes);
      await rename(file + '.new', file);
    }
    return read.call(this, path);
  });
  const result = await verifyStartupManifest({
    baseDir,
    manifest,
    approvedList: makeApprovedList(configuredItemId),
    now: new Date('2026-06-01T00:00:00Z'),
  });
  assert.equal(result.ok, false);
  assert.ok(result.findings.some(f => f.path === shard && f.code === 'TAP_E_DIGEST_MISMATCH'));
  await assert.rejects(buildConfiguredItemManifest(input), /changed/i);
});
