import { relative, sep } from 'node:path';
import { ArtifactChanged, ArtifactHashes } from './artifacts.ts';
import type { Digest } from './canonical.ts';
import { assertTensorOnlyExtension, configuredItemIdOf, resolveStorePath } from './manifest.ts';
import {
  approvedModelsSchema,
  configuredItemManifestSchema,
  type ApprovedModelsList,
  type ConfiguredItemManifest,
} from './schemas.ts';

export type StartupErrorCode =
  | 'TAP_E_SCHEMA_INVALID'
  | 'TAP_E_PATH_ESCAPE'
  | 'TAP_E_FORBIDDEN_FORMAT'
  | 'TAP_E_FILE_MISSING'
  | 'TAP_E_DIGEST_MISMATCH'
  | 'TAP_E_UNAPPROVED_ITEM'
  | 'TAP_E_APPROVAL_EXPIRED'
  | 'TAP_E_MANIFEST_ID_MISMATCH';

export interface StartupFinding {
  code: StartupErrorCode;
  path?: string;
  detail: string;
}

export interface StartupVerificationResult {
  ok: boolean;
  configuredItemId?: Digest;
  findings: StartupFinding[];
}

/**
 * Node pre-start verifier (TAP-INV-02, TAP-INV-07, TAP-INV-08; OQ Tests 1, 2, 3).
 * Recomputes SHA-256 of every weight, tokenizer, chat template, and decoding config file on disk, verifies tensor-only
 * formats, computes the canonical configured-item ID, and requires an unexpired QA approval entry. Fails closed on any
 * single-byte mismatch.
 */
export async function verifyStartupManifest(options: {
  manifest: ConfiguredItemManifest;
  baseDir: string;
  approvedList: ApprovedModelsList;
  expectedConfiguredItemId?: Digest;
  now?: Date;
}): Promise<StartupVerificationResult> {
  const findings: StartupFinding[] = [];
  const parsedManifest = configuredItemManifestSchema.safeParse(options.manifest);
  if (!parsedManifest.success) {
    findings.push({ code: 'TAP_E_SCHEMA_INVALID', detail: parsedManifest.error.message });
    return { ok: false, findings };
  }
  const parsedApproved = approvedModelsSchema.safeParse(options.approvedList);
  if (!parsedApproved.success) {
    findings.push({ code: 'TAP_E_SCHEMA_INVALID', detail: parsedApproved.error.message });
    return { ok: false, findings };
  }

  const m = parsedManifest.data;
  let computedId: Digest;
  try {
    computedId = configuredItemIdOf(m);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return { ok: false, findings: [{ code: 'TAP_E_SCHEMA_INVALID', detail: error.message }] };
  }

  if (options.expectedConfiguredItemId !== undefined && options.expectedConfiguredItemId !== computedId) {
    findings.push({
      code: 'TAP_E_MANIFEST_ID_MISMATCH',
      detail: `expected ${options.expectedConfiguredItemId}, computed ${computedId}`,
    });
  }

  await verifyArtifacts(m, options.baseDir, findings);

  const matches = parsedApproved.data.items.filter(item => item.configuredItemId === computedId);
  if (matches.length > 1) findings.push({ code: 'TAP_E_UNAPPROVED_ITEM', detail: 'Ambiguous duplicate approvals' });
  const entry = matches[0];
  if (!entry) {
    findings.push({
      code: 'TAP_E_UNAPPROVED_ITEM',
      detail: `configured item ${computedId} is not in the QA-approved list`,
    });
  } else {
    if (entry.manifestSha256 !== computedId) {
      findings.push({
        code: 'TAP_E_MANIFEST_ID_MISMATCH',
        detail: `approved list manifestSha256 ${entry.manifestSha256} does not match ${computedId}`,
      });
    }
    const now = options.now ?? new Date();
    if (
      !Number.isFinite(now.getTime()) ||
      Date.parse(entry.approvedAt) > now.getTime() ||
      Date.parse(parsedApproved.data.issuedAt) > now.getTime()
    ) {
      findings.push({ code: 'TAP_E_UNAPPROVED_ITEM', detail: 'Approval or list is not yet effective' });
    }
    if (now.getTime() >= new Date(entry.reviewDueAt).getTime()) {
      findings.push({
        code: 'TAP_E_APPROVAL_EXPIRED',
        detail: `approval review due date ${entry.reviewDueAt} has passed`,
      });
    }
  }

  return { ok: findings.length === 0, configuredItemId: computedId, findings };
}

async function verifyArtifacts(m: ConfiguredItemManifest, baseDir: string, findings: StartupFinding[]) {
  // A read-only store may keep several parts in one file. Check every claim but read its bytes only once.
  const fileHashes = new ArtifactHashes();
  const verified = new Set<string>();
  const checkFile = async (relPath: string, expectedSha: string, expectedBytes?: number) => {
    let full: string;
    try {
      full = resolveStorePath(baseDir, relPath);
    } catch (err) {
      findings.push({ code: 'TAP_E_PATH_ESCAPE', path: relPath, detail: String(err) });
      return;
    }
    try {
      const actual = await fileHashes.read(full);
      if (actual.sha256 !== expectedSha || (expectedBytes !== undefined && actual.bytes !== expectedBytes)) {
        findings.push({
          code: 'TAP_E_DIGEST_MISMATCH',
          path: relPath,
          detail: `expected ${expectedSha}${expectedBytes !== undefined ? ` (${expectedBytes} B)` : ''}, got ${actual.sha256} (${actual.bytes} B)`,
        });
      } else verified.add(actual.sha256);
    } catch (error) {
      if (error instanceof ArtifactChanged)
        findings.push({ code: 'TAP_E_DIGEST_MISMATCH', path: relPath, detail: error.message });
      else
        findings.push({ code: 'TAP_E_FILE_MISSING', path: relPath, detail: `file missing or unreadable: ${relPath}` });
    }
  };

  for (const w of m.weights) {
    try {
      assertTensorOnlyExtension(w.path, w.format);
    } catch (err) {
      findings.push({ code: 'TAP_E_FORBIDDEN_FORMAT', path: w.path, detail: String(err) });
      continue;
    }
    await checkFile(w.path, w.sha256, w.bytes);
  }
  for (const t of m.tokenizer) await checkFile(t.path, t.sha256);
  if (m.chatTemplate?.path) await checkFile(m.chatTemplate.path, m.chatTemplate.sha256);
  if (m.decoding.configPath) await checkFile(m.decoding.configPath, m.decoding.configSha256);

  const changed = fileHashes.changedPath();
  if (changed) {
    findings.push({
      code: 'TAP_E_DIGEST_MISMATCH',
      path: relative(baseDir, changed).split(sep).join('/'),
      detail: 'Artifact changed during startup verification',
    });
  }

  if (m.chatTemplate && !m.chatTemplate.path && !verified.has(m.chatTemplate.sha256))
    findings.push({ code: 'TAP_E_FILE_MISSING', detail: 'No verified file covers the chat template digest' });
  if (!m.decoding.configPath && !verified.has(m.decoding.configSha256))
    findings.push({ code: 'TAP_E_FILE_MISSING', detail: 'No verified file covers the decoding config digest' });
}
