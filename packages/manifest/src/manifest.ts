import { lstatSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { ArtifactHashes } from './artifacts.ts';
import { canonicalDigest, type Digest } from './canonical.ts';
import { configuredItemManifestSchema, FORBIDDEN_WEIGHT_EXTENSIONS, type ConfiguredItemManifest } from './schemas.ts';

export type WeightFormat = 'safetensors' | 'gguf' | 'onnx';

// Keep the reviewed weight pin independent of both a declared runtime and the mounted store.
export const syntheticWeightDigest = 'sha256:1f16fa373547d0c313065a638fc7d672cd1f1ed9744adff0efda901ccb221806';

export function isSyntheticItem(manifest: ConfiguredItemManifest) {
  const runtime = manifest.runtime.name.trim().toLowerCase();
  return (
    runtime === 'scorer-calibration' ||
    runtime === 'tap-synthetic-reference' ||
    manifest.runtime.buildId.trim().toLowerCase() === 'no-model' ||
    manifest.quantization.scheme.trim().toLowerCase() === 'synthetic' ||
    manifest.weights.some(weight => weight.sha256 === syntheticWeightDigest)
  );
}

export interface BuildManifestInput {
  baseDir: string;
  lane: 'A' | 'B';
  weightFiles: Array<{ path: string; format: WeightFormat }>;
  quantization: ConfiguredItemManifest['quantization'];
  tokenizerFiles: string[];
  chatTemplatePath: string | null;
  decoding: Omit<ConfiguredItemManifest['decoding'], 'configSha256'> & { configPath: string };
  runtime: ConfiguredItemManifest['runtime'];
  driver: ConfiguredItemManifest['driver'];
  hardware: ConfiguredItemManifest['hardware'];
}

/** Resolves a store-relative path and rejects path traversal outside `baseDir`. */
export function resolveStorePath(baseDir: string, relPath: string): string {
  if (relPath.startsWith('/') || relPath.includes('\\') || relPath.split('/').includes('..')) {
    throw new Error(`TAP_E_PATH_ESCAPE: unsafe store path "${relPath}"`);
  }
  const root = resolve(baseDir);
  const full = resolve(root, relPath);
  if (full !== root && !full.startsWith(root + sep)) {
    throw new Error(`TAP_E_PATH_ESCAPE: "${relPath}" escapes model store root`);
  }
  // Inspect each existing component under the trusted, read-only store root.
  let current = root;
  for (const part of relPath.split('/')) {
    current = resolve(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error('TAP_E_PATH_ESCAPE: symlink in artifact path');
  }
  return full;
}

/** Enforces TAP-INV-08: refuses pickle and arbitrary-code model extensions. */
export function assertTensorOnlyExtension(relPath: string, declaredFormat: WeightFormat): void {
  const ext = extname(relPath).toLowerCase();
  if ((FORBIDDEN_WEIGHT_EXTENSIONS as readonly string[]).includes(ext)) {
    throw new Error(`TAP_E_FORBIDDEN_FORMAT: "${relPath}" uses forbidden extension "${ext}"`);
  }
  if (ext !== `.${declaredFormat}`) {
    throw new Error(
      `TAP_E_FORBIDDEN_FORMAT: "${relPath}" extension "${ext}" does not match format "${declaredFormat}"`,
    );
  }
}

/**
 * Computes the canonical SHA-256 configured-item identifier over all 8 parts (TAP-INV-07).
 * Changing any single field in any part changes the identifier.
 */
export function configuredItemIdOf(manifest: ConfiguredItemManifest): Digest {
  const parsed = configuredItemManifestSchema.parse(manifest);
  return canonicalDigest(parsed);
}

/**
 * Builds an 8-part Configured-Item Manifest from files in `baseDir`, hashing every artifact on disk and sorting file
 * lists deterministically. Refuses pickle formats and path escapes.
 */
export async function buildConfiguredItemManifest(input: BuildManifestInput): Promise<{
  manifest: ConfiguredItemManifest;
  configuredItemId: Digest;
}> {
  // Hash one file at a time so the number of shards cannot exhaust file descriptors or buffers.
  const hashes = new ArtifactHashes();
  const read = (path: string) => hashes.read(resolveStorePath(input.baseDir, path));
  const weights = [];
  const shards = [...input.weightFiles].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const { path, format } of shards) {
    assertTensorOnlyExtension(path, format);
    weights.push({ path, format, ...(await read(path)) });
  }

  const tokenizer = [];
  for (const path of [...input.tokenizerFiles].sort()) tokenizer.push({ path, sha256: (await read(path)).sha256 });

  const chatTemplate =
    input.chatTemplatePath === null
      ? null
      : { path: input.chatTemplatePath, sha256: (await read(input.chatTemplatePath)).sha256 };

  const decodingConfig = await read(input.decoding.configPath);
  if (hashes.changedPath()) throw Error('Artifact changed during manifest creation');

  const manifest: ConfiguredItemManifest = configuredItemManifestSchema.parse({
    schemaVersion: 'tap.configured-item/v1',
    lane: input.lane,
    weights,
    quantization: input.quantization,
    tokenizer,
    chatTemplate,
    decoding: {
      ...input.decoding,
      configSha256: decodingConfig.sha256,
    },
    runtime: input.runtime,
    driver: input.driver,
    hardware: input.hardware,
  });

  return { manifest, configuredItemId: configuredItemIdOf(manifest) };
}
