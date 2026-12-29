import { createPublicKey, verify, type KeyObject } from 'node:crypto';
import { canonicalJson } from '@opengxp/kit';
import { PAYLOAD_TYPE } from './constants.ts';
import type { Signer } from './keys.ts';

/**
 * DSSE envelopes (spec/ink-format.md section 7): signatures over the pre-authentication encoding (PAE) of payload
 * type and payload bytes. An Ink envelope is stored as RFC 8785 canonical JSON, so one envelope has one byte form and
 * one digest. Producers only sign and self-check here; judging records is the Rust verifier's job (plan Section 4.1).
 */
export type Envelope = {
  payload: string;
  payloadType: string;
  signatures: { keyid: string; sig: string }[];
};

const encoder = new TextEncoder();

/** PAE(type, body) = "DSSEv1" SP LEN(type) SP type SP LEN(body) SP body, lengths as ASCII decimal byte counts. */
export function pae(payloadType: string, payload: Uint8Array): Uint8Array {
  const type = encoder.encode(payloadType);
  const head = encoder.encode(`DSSEv1 ${type.length} ${payloadType} ${payload.length} `);
  const out = new Uint8Array(head.length + payload.length);
  out.set(head);
  out.set(payload, head.length);
  return out;
}

export function signEnvelope(payload: Uint8Array, signers: Signer[], payloadType = PAYLOAD_TYPE): Envelope {
  if (!signers.length) throw new TypeError('an envelope needs at least one signature');
  const message = pae(payloadType, payload);
  return {
    payload: Buffer.from(payload).toString('base64'),
    payloadType,
    signatures: signers.map(s => ({ keyid: s.keyId, sig: Buffer.from(s.sign(message)).toString('base64') })),
  };
}

/** The stored bytes of an envelope: its RFC 8785 canonical JSON in UTF-8. */
export const envelopeBytes = (envelope: Envelope) => encoder.encode(canonicalJson(envelope));

export const payloadOf = (envelope: Envelope) => new Uint8Array(Buffer.from(envelope.payload, 'base64'));

/** Self-check after signing: every signature verifies with the key its keyid names in `keys`. */
export function verifyEnvelope(envelope: Envelope, keys: Map<string, KeyObject>): boolean {
  const message = pae(envelope.payloadType, payloadOf(envelope));
  return (
    envelope.signatures.length > 0 &&
    envelope.signatures.every(s => {
      const key = keys.get(s.keyid);
      return key !== undefined && verify(null, message, key, Buffer.from(s.sig, 'base64'));
    })
  );
}

/** A public key from the base64 DER SPKI an `authorization` record carries. */
export const publicKeyFromSpki = (spki: string) =>
  createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' });
