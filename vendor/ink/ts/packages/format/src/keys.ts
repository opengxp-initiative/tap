import { createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto';
import { sha256Hex } from '@opengxp/kit';

/**
 * Ed25519 signing keys and Ink key identifiers (spec/ink-format.md section 9). A key id is the algorithm plus the first
 * 16 hex digits of SHA-256 over the DER SubjectPublicKeyInfo, the scheme Pin uses for its anchor keys (`keyIdOf` in
 * Pin's trail-chain.ts) with the algorithm made explicit. The id names a key; it never authenticates one: the verifier
 * always checks the signature against the full public key an `authorization` record carries.
 */
export type Signer = {
  keyId: string;
  publicKey: KeyObject;
  /** Base64 of the DER SPKI, as an `authorization` record carries it. */
  publicKeySpki: string;
  sign(data: Uint8Array): Uint8Array;
};

/** RFC 8410 PKCS#8 prefix for a raw 32-byte Ed25519 seed. */
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export function keyIdOf(publicKey: KeyObject): string {
  return `ed25519:${sha256Hex(spkiDer(publicKey)).slice(0, 16)}`;
}

export function spkiDer(publicKey: KeyObject): Buffer {
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new TypeError('Ink v0.1 signs with Ed25519 only');
  return publicKey.export({ format: 'der', type: 'spki' });
}

/** SHA-256 fingerprint of a public key (`sha256:<hex>` of the DER SPKI): how an auditor names a trust root. */
export const fingerprintOf = (publicKey: KeyObject) => `sha256:${sha256Hex(spkiDer(publicKey))}`;

export function signerFromPrivateKey(privateKey: KeyObject): Signer {
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new TypeError('Ink v0.1 signs with Ed25519 only');
  const publicKey = createPublicKey(privateKey);
  return {
    keyId: keyIdOf(publicKey),
    publicKey,
    publicKeySpki: spkiDer(publicKey).toString('base64'),
    sign: data => new Uint8Array(sign(null, data, privateKey)),
  };
}

/** A signer from a PKCS#8 PEM private key (`openssl genpkey -algorithm ed25519`, Pin's anchor key format). */
export const signerFromPem = (pem: string) => signerFromPrivateKey(createPrivateKey(pem));

/** A signer from a raw 32-byte seed. Used for test vectors and the corpus, whose seeds are published on purpose. */
export function signerFromSeed(seed: Uint8Array): Signer {
  if (seed.length !== 32) throw new TypeError('an Ed25519 seed has 32 bytes');
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(seed)]);
  return signerFromPrivateKey(createPrivateKey({ key: der, format: 'der', type: 'pkcs8' }));
}

/** SPKI PEM of a public key, the form `--trust-root` reads. */
export const publicKeyPem = (publicKey: KeyObject) => publicKey.export({ format: 'pem', type: 'spki' }).toString();
