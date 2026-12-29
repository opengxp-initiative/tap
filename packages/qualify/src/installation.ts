import type { KeyObject } from 'node:crypto';
import { arch, platform, release } from 'node:os';
import { canonicalDigest } from '@opengxp/kit';
import {
  configuredItemIdOf,
  sha256File,
  verifyStartupManifest,
  type ConfiguredItemManifest,
} from '@opengxp/tap-manifest';
import { checkTransfer } from '../../intake/src/index.ts';
import { readApproval, Refused } from '../../intake/src/signatures.ts';
import type { Check } from './evidence.ts';
import type { Gateway } from './gateway.ts';

export type Installation = {
  dir: string;
  publisher: string;
  licence: string;
  transfer: unknown;
  publisherRoot: KeyObject;
  approved: unknown;
  qaRoot: KeyObject;
  purpose: string;
  runtime: string;
};
export async function inspectInstallation(manifest: ConfiguredItemManifest, options: Installation) {
  const id = configuredItemIdOf(manifest);
  if (options.publisherRoot.equals(options.qaRoot)) throw new Refused('TAP_E_SEPARATE_QA_KEY_REQUIRED');
  const approvedList = readApproval(options.approved, options.qaRoot);
  const entry = approvedList.items.find(item => item.configuredItemId === id);
  if (!entry?.useCases.includes(options.purpose)) throw new Refused('TAP_E_PURPOSE');
  const bom = await checkTransfer(options, options.transfer, options.publisherRoot);
  if (bom.configuredItemId !== id) throw new Refused('TAP_E_ITEM_MISMATCH');
  const runtime = await sha256File(options.runtime);
  if (runtime.sha256 !== manifest.runtime.imageOrBinarySha256) throw new Refused('TAP_E_RUNTIME_MISMATCH');
  const scan = await verifyStartupManifest({
    baseDir: options.dir,
    manifest,
    approvedList,
    expectedConfiguredItemId: id,
  });
  if (!scan.ok) throw new Refused(scan.findings[0].code);
  return { id, bom, runtime, approvedList, entry };
}

export async function installation(gateway: Gateway, options: Installation) {
  const { bom, runtime, approvedList, entry } = await inspectInstallation(gateway.manifest, options);
  await gateway.identity();
  const checks: Check[] = [
    'Signed publisher inventory',
    'QA approval and purpose',
    'Installed artifact digests',
    'Local runtime binary',
    'Gateway identity',
  ].map((detail, i) => ({ id: 'IQ-' + (i + 1), result: 'pass', detail }));
  return {
    schemaVersion: 'tap.iq/v1',
    configuredItemId: gateway.id,
    synthetic: gateway.synthetic,
    bom,
    runtime,
    approval: {
      keyId: approvedList.approvedByKeyId,
      purpose: options.purpose,
      entry,
      documentDigest: canonicalDigest(options.approved),
    },
    transferDigest: canonicalDigest(options.transfer),
    observer: { platform: platform(), release: release(), arch: arch(), node: process.version },
    checks,
    measuredAt: new Date().toISOString(),
    limitation:
      'Local files and a gateway claim. Hardware, drivers, actual process image, storage controls and network isolation require independent inspection.',
  };
}
