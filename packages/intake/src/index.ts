import { constants, lstatSync, readdirSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import type { KeyObject } from 'node:crypto';
import { z } from 'zod';
import { canonicalDigest } from '@opengxp/kit';
import { keyIdOf, type Signer } from '@opengxp/ink-format';
import {
  assertTensorOnlyExtension,
  configuredItemIdOf,
  configuredItemManifestSchema,
  digest,
  keyId,
  resolveStorePath,
  storeRelPath,
  type ConfiguredItemManifest,
} from '@opengxp/tap-manifest';
import { ArtifactHashes } from '../../manifest/src/artifacts.ts';
import { authenticate, Refused, signDocument, transferType } from './signatures.ts';
import { inspectTensors } from './tensors.ts';

export const licence = z.enum(['Apache-2.0', 'MIT', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD']);
export const label = z
  .string()
  .min(1)
  .max(256)
  .regex(/^\S(?:.*\S)?$/u);
export const modelBom = z.strictObject({
  schemaVersion: z.literal('tap.model-bom/v1'),
  publisher: label,
  publisherKeyId: keyId,
  licence,
  configuredItemId: digest,
  manifest: configuredItemManifestSchema,
  files: z.array(z.strictObject({ path: storeRelPath, sha256: digest, bytes: z.int().nonnegative() })).min(1),
});
export type ModelBom = z.infer<typeof modelBom>;
type Intake = { dir: string; publisher: string; licence: string };

export async function signTransfer(input: Intake, manifest: ConfiguredItemManifest, signer: Signer) {
  return signDocument(await inspect(input, manifest, signer.keyId), transferType, signer);
}

export async function checkTransfer(input: Intake, transfer: unknown, trusted: KeyObject) {
  const signed = modelBom.parse(authenticate(transfer, transferType, trusted));
  if (signed.publisherKeyId !== keyIdOf(trusted) || signed.publisher !== input.publisher)
    throw new Refused('TAP_E_PUBLISHER');
  if (signed.licence !== input.licence) throw new Refused('TAP_E_LICENCE');
  const checked = await inspect(input, signed.manifest, signed.publisherKeyId);
  if (canonicalDigest(checked) !== canonicalDigest(signed)) throw new Refused('TAP_E_DIGEST_MISMATCH');
  return checked;
}

// Every transferred file must have exactly one purpose, with no executable sidecars.
export function inventory(manifest: ConfiguredItemManifest) {
  const paths = new Map<string, string>();
  function add(path: string, hash: string) {
    if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(path) || path.split('/').some(s => s === '.' || s === '..'))
      throw new Refused('TAP_E_PATH_ESCAPE');
    if (paths.has(path)) throw new Refused('TAP_E_DUPLICATE');
    paths.set(path, hash);
  }
  for (const weight of manifest.weights) {
    try {
      assertTensorOnlyExtension(weight.path, weight.format);
    } catch {
      throw new Refused('TAP_E_FORBIDDEN_FORMAT');
    }
    add(weight.path, weight.sha256);
  }
  for (const item of manifest.tokenizer) {
    if (!item.path.endsWith('.json')) throw new Refused('TAP_E_FORBIDDEN_FORMAT');
    add(item.path, item.sha256);
  }
  const template = manifest.chatTemplate;
  if (template?.path) {
    if (!/\.(?:jinja|txt)$/.test(template.path)) throw new Refused('TAP_E_FORBIDDEN_FORMAT');
    add(template.path, template.sha256);
  }
  if (manifest.decoding.configPath) {
    if (!manifest.decoding.configPath.endsWith('.json')) throw new Refused('TAP_E_FORBIDDEN_FORMAT');
    add(manifest.decoding.configPath, manifest.decoding.configSha256);
  }
  for (const hash of [template?.sha256, manifest.decoding.configSha256]) {
    if (hash && ![...paths.values()].includes(hash)) throw new Refused('TAP_E_DIGEST_MISMATCH');
  }
  return paths;
}

function checkDirectory(dir: string, paths: Map<string, string>, prefix = '') {
  if (!lstatSync(dir).isDirectory()) throw new Refused('TAP_E_PATH_ESCAPE');
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = prefix + item.name;
    if (item.isSymbolicLink()) throw new Refused('TAP_E_PATH_ESCAPE');
    if (item.isDirectory()) {
      if (![...paths.keys()].some(p => p.startsWith(path + '/'))) throw new Refused('TAP_E_UNLISTED');
      checkDirectory(join(dir, item.name), paths, path + '/');
      continue;
    }
    if (!item.isFile() || lstatSync(join(dir, item.name)).nlink !== 1) throw new Refused('TAP_E_FILE_TYPE');
    if (/\.(?:zip|tar|gz|7z)$/i.test(path)) throw new Refused('TAP_E_ARCHIVE');
    if (/\.(?:py|pt|pth|pkl|pickle|bin|ckpt|joblib)$/i.test(path)) throw new Refused('TAP_E_FORBIDDEN_FORMAT');
    if (!paths.has(path)) throw new Refused('TAP_E_UNLISTED');
  }
}

async function inspectSidecar(path: string, bytes: number) {
  if (!bytes || bytes > 32 * 1024 * 1024) throw new Refused('TAP_E_SIDECAR_SIZE');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw Error();
    const data = Buffer.alloc(bytes);
    let offset = 0;
    while (offset < bytes) {
      const { bytesRead } = await file.read(data, offset, bytes - offset);
      if (!bytesRead) throw Error();
      offset += bytesRead;
    }
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(data);
    if (raw.includes('\0') || !raw.trim()) throw Error();
    if (path.endsWith('.json')) {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error();
    }
  } catch {
    throw new Refused('TAP_E_SIDECAR_FORMAT');
  } finally {
    await file.close();
  }
}

async function inspect(input: Intake, manifest: ConfiguredItemManifest, publisherKeyId: string) {
  if (!licence.safeParse(input.licence).success) throw new Refused('TAP_E_LICENCE');
  const paths = inventory(manifest);
  checkDirectory(input.dir, paths);
  const hashes = new ArtifactHashes();
  const files = [];
  const weights = new Map(manifest.weights.map(w => [w.path, w]));
  for (const path of [...paths.keys()].sort()) {
    const full = resolveStorePath(input.dir, path);
    if (!lstatSync(full, { throwIfNoEntry: false })?.isFile()) throw new Refused('TAP_E_FILE_MISSING');
    const detail = await hashes.read(full);
    const weight = weights.get(path);
    if (detail.sha256 !== paths.get(path) || (weight && detail.bytes !== weight.bytes))
      throw new Refused('TAP_E_DIGEST_MISMATCH');
    if (weight) await inspectTensors(full, weight.format, detail.bytes);
    else await inspectSidecar(full, detail.bytes);
    files.push({ path, ...detail });
  }
  checkDirectory(input.dir, paths);
  if (hashes.changedPath()) throw new Refused('TAP_E_DIGEST_MISMATCH');
  return modelBom.parse({
    schemaVersion: 'tap.model-bom/v1',
    publisher: input.publisher,
    publisherKeyId,
    licence: input.licence,
    configuredItemId: configuredItemIdOf(manifest),
    manifest,
    files,
  });
}
