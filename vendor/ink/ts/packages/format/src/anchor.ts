import { canonicalJson, digestOf, type Digest } from '@opengxp/kit';
import { predicateType, SIGSTORE_BUNDLE_MEDIA_TYPE, STATEMENT_TYPE, TRUSTED_ROOT_MEDIA_TYPE } from './constants.ts';
import { signEnvelope, type Envelope } from './dsse.ts';
import type { Signer } from './keys.ts';
import { anchorStatement } from './schemas/index.ts';

/**
 * Anchors (spec/ink-format.md section 8): a DSSE-signed statement over the head of one trail, packaged in the shape of
 * a Sigstore bundle v0.3 (`dsseEnvelope` plus `verificationMaterial`). An RFC 3161 token, when present, covers the
 * SHA-256 of the raw signature bytes, as Sigstore's `rfc3161Timestamps` do; that is what makes a record time
 * "established" rather than "claimed".
 */
export type Anchor = { path: string; bytes: Uint8Array; digest: Digest; envelope: Envelope };

/** Asks a timestamp authority for a token over these bytes (SHA-256 imprint). Returns the DER TimeStampToken. */
export type TimestampAuthority = (signature: Uint8Array) => Uint8Array | Promise<Uint8Array>;

export type AnchorInput = {
  trail: { name: string; seq: number; head: Digest };
  anchoredAt: string;
  signer: Signer;
  /** Position in the bundle: anchors/<index, 4 digits>.sigstore.json. */
  index: number;
  tsa?: TimestampAuthority;
  witness?: Signer;
};

export async function createAnchor(input: AnchorInput): Promise<Anchor> {
  const predicate = anchorStatement.parse({
    trail: input.trail,
    anchoredAt: input.anchoredAt,
    keyId: input.signer.keyId,
  });
  const statement = {
    _type: STATEMENT_TYPE,
    subject: [{ name: `trail:${input.trail.name}`, digest: { sha256: input.trail.head.slice('sha256:'.length) } }],
    predicateType: predicateType('anchor'),
    predicate,
  };
  const envelope = signEnvelope(new TextEncoder().encode(canonicalJson(statement)), [input.signer]);
  const signature = Buffer.from(envelope.signatures[0].sig, 'base64');
  const token = input.tsa ? await input.tsa(new Uint8Array(signature)) : undefined;
  if (input.witness?.keyId === input.signer.keyId) throw new Error('Emitter cannot witness its own anchor');
  const witness = input.witness
    ? signEnvelope(
        new TextEncoder().encode(canonicalJson(envelope)),
        [input.witness],
        'application/vnd.opengxp.ink.anchor-witness+json',
      ).signatures[0]
    : undefined;
  const bundle = {
    mediaType: SIGSTORE_BUNDLE_MEDIA_TYPE,
    verificationMaterial: {
      ...(witness ? { witness } : {}),
      publicKey: { hint: input.signer.keyId },
      timestampVerificationData: {
        rfc3161Timestamps: token ? [{ signedTimestamp: Buffer.from(token).toString('base64') }] : [],
      },
    },
    dsseEnvelope: envelope,
  };
  const bytes = new TextEncoder().encode(canonicalJson(bundle));
  const path = `anchors/${String(input.index).padStart(4, '0')}.sigstore.json`;
  return { path, bytes, digest: digestOf(bytes), envelope };
}

/**
 * `trust/trusted_root.json` in the Sigstore trusted-root shape, holding only timestamp authorities: each chain is a
 * list of DER certificates, leaf first, root last. It counts only when an `authorization` record vouches for its
 * digest (spec section 9.3).
 */
export function trustedRoot(authorities: { name: string; chain: Uint8Array[]; validFrom: string }[]): Uint8Array {
  const json = {
    mediaType: TRUSTED_ROOT_MEDIA_TYPE,
    timestampAuthorities: authorities.map(a => ({
      subject: { organization: a.name, commonName: a.name },
      certChain: { certificates: a.chain.map(c => ({ rawBytes: Buffer.from(c).toString('base64') })) },
      validFor: { start: a.validFrom },
    })),
  };
  return new TextEncoder().encode(canonicalJson(json));
}
