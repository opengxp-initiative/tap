import { createHash } from 'node:crypto';
export { canonicalDigest, canonicalJson, digestOf, type Digest } from '@opengxp/kit';
export { sha256File } from './artifacts.ts';

/** Ink spec §9.1 key ID: `ed25519:<first 16 hex chars of SHA-256(SPKI DER bytes)>`. */
export function keyIdOf(spkiDer: Uint8Array): `ed25519:${string}` {
  const hex = createHash('sha256').update(spkiDer).digest('hex').slice(0, 16);
  return `ed25519:${hex}`;
}
