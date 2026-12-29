import { createHash } from 'node:crypto';
import { canonicalJson } from './canonical.ts';

/** The one digest scheme of Ink v0.1: `sha256:` followed by 64 lower-case hex digits. */
export const DIGEST_PREFIX = 'sha256:';
export const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
/** Name of the scheme for independently hashed JSON objects (as Pin's `digestScheme`). */
export const JCS_SHA256 = 'jcs-sha256';

export type Digest = `sha256:${string}`;

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/** `sha256:<hex>` of exact bytes (a file, a stored DSSE envelope). Strings are hashed as UTF-8. */
export function digestOf(data: Uint8Array | string): Digest {
  return `${DIGEST_PREFIX}${sha256Hex(data)}`;
}

/** `sha256:<hex>` of the RFC 8785 canonical JSON of a value (a signature manifest, a configuration). */
export function canonicalDigest(value: unknown): Digest {
  return digestOf(canonicalJson(value));
}

export const isDigest = (value: unknown): value is Digest => typeof value === 'string' && DIGEST_PATTERN.test(value);

/** The hex part of a digest. */
export function hexOf(digest: string): string {
  if (!isDigest(digest)) throw new TypeError(`not a sha256 digest: ${digest}`);
  return digest.slice(DIGEST_PREFIX.length);
}
