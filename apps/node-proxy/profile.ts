import {
  configuredItemIdOf,
  sha256File,
  syntheticWeightDigest,
  type ConfiguredItemManifest,
} from '@opengxp/tap-manifest';
import { readFileSync } from 'node:fs';

// These hashes come from the reviewed fixture. Never derive them from the store being checked.
export async function syntheticProfile() {
  const manifest: ConfiguredItemManifest = {
    schemaVersion: 'tap.configured-item/v1',
    lane: 'A',
    weights: [
      {
        path: 'weights/dummy.safetensors',
        format: 'safetensors',
        bytes: 70,
        sha256: syntheticWeightDigest,
      },
    ],
    quantization: { scheme: 'synthetic' },
    tokenizer: [
      {
        path: 'tokenizer/tokenizer.json',
        sha256: 'sha256:bcf5e26f61ec95f91fdde5711d048149550edf114db2e8e123d35e491fb2a861',
      },
    ],
    chatTemplate: {
      path: 'templates/chat.jinja',
      sha256: 'sha256:5e2bcebc51aed5ea73aaaf90915f89387c1b8b718a1bb0cf2a909b8d161e0306',
    },
    decoding: {
      temperature: 0,
      seed: 42,
      maxTokens: 256,
      contextWindowTokens: 4096,
      configPath: 'decoding.json',
      configSha256: 'sha256:56d75d02534d6ec328899a1c484092961a5dd6bd6a86e35346bb371265e8d993',
    },
    runtime: {
      name: 'tap-synthetic-reference',
      version: process.version,
      buildId: 'no-model',
      imageOrBinarySha256: (await sha256File(process.execPath)).sha256,
    },
    driver: { name: 'none', version: 'none', libraries: [] },
    hardware: {
      acceleratorModel: 'none',
      acceleratorCount: 0,
      firmwareVersion: 'unknown',
      cpuModel: 'synthetic-' + process.arch,
    },
  };
  const configuredItemId = configuredItemIdOf(manifest);
  const approvedList = {
    schemaVersion: 'tap.approved-models/v1' as const,
    approvedByKeyId: 'ed25519:0000000000000000',
    issuedAt: '2020-01-01T00:00:00Z',
    items: [
      {
        configuredItemId,
        manifestSha256: configuredItemId,
        approvedBy: 'unsigned-fixture',
        approvedAt: '2020-01-01T00:00:00Z',
        reviewDueAt: '2100-01-01T00:00:00Z',
        useCases: ['synthetic-only'],
      },
    ],
  };
  return { manifest, approvedList, expectedConfiguredItemId: configuredItemId };
}

export type Profile = Awaited<ReturnType<typeof syntheticProfile>>;
export const imageProfile = (): Profile => JSON.parse(readFileSync('fixture.json', 'utf8'));
export const accessFile = '/run/tap/access';

// Capture the image's Node binary at build time, before mounting the store.
if (import.meta.main) process.stdout.write(JSON.stringify(await syntheticProfile()));
