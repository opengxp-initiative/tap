import { canonicalJson, digestOf, hexOf, sha256Hex } from '@opengxp/kit';
import {
  createAnchor,
  createRecord,
  Emitter,
  publicKeyPem,
  sealBundle,
  type InkRecord,
  type Predicate,
  type Signer,
  type TimestampAuthority,
} from '@opengxp/ink-format';

export type Check = { id: string; result: 'pass' | 'fail' | 'unavailable' | 'not-run'; detail: string };
export type Evidence = {
  kind: 'iq' | 'oq' | 'regress' | 'certificate';
  configuredItemId: string;
  document: unknown;
  checks?: Check[];
};
export type Clock = { stamp: TimestampAuthority; trustedRoot: Uint8Array };
const system = 'opengxp-tap';
const producer = { name: 'gxp-tap', version: '0.1.0' };

// One explicitly trusted evidence issuer. This profile confers no independent approval or release authority.
export async function sealEvidence(evidence: Evidence, signer: Signer, clock?: Clock) {
  const { kind, configuredItemId, document, checks } = evidence;
  const bytes = Buffer.from(canonicalJson(document));
  const digest = digestOf(bytes);
  const subject = [{ name: 'tap-configured-item', digest: { sha256: hexOf(configuredItemId) } }];
  const issuedAt = new Date().toISOString();
  const issuer = { id: signer.keyId, kind: 'controller' as const, keyId: signer.keyId };
  const header = (name: string) => ({ system, recordId: 'ink:tap/' + name + '/' + hexOf(digest), issuedAt, issuer });
  const predicate = checks ? 'factory-qualification' : 'configuration-baseline';
  const policy = createRecord(
    {
      predicate: 'policy',
      subject,
      body: {
        header: header('policy'),
        id: 'tap-' + kind,
        version: '1',
        meanings: ['recorded evidence'],
        signatureClasses: [],
        rules: [{ id: 'one-record', rule: 'count', params: { kind: predicate, min: 1, max: 1 } }],
      },
    },
    signer,
  );
  const policyRef = { id: 'tap-' + kind, version: '1', digest: policy.digest };
  const emitter = new Emitter({
    system,
    issuer,
    trail: { name: 'tap-' + kind + '-' + hexOf(digest) },
    policy: policyRef,
    signer,
  });
  const record = checks
    ? emitter.emit(
        'factory-qualification',
        {
          target: { kind: 'tool', id: configuredItemId, version: producer.version, digest: configuredItemId },
          checks: checks.map(({ id, result }) => ({
            id,
            result,
            requirementIds: [kind === 'iq' ? 'TAP-FR-10' : 'TAP-FR-11'],
            evidence: [digest],
          })),
          verdict: checks.every(c => c.result === 'pass') ? 'pass' : 'fail',
          runner: { version: producer.version },
        },
        { subject, issuedAt },
      )
    : emitter.emit(
        'configuration-baseline',
        {
          platform: producer,
          adapter: { id: 'tap-' + kind, version: '1' },
          items: [{ kind, name: configuredItemId, digest }],
        },
        { subject, issuedAt },
      );
  const anchor = await createAnchor({
    trail: { name: emitter.head.name, seq: emitter.head.seq, head: emitter.head.digest },
    signer,
    anchoredAt: issuedAt,
    index: 1,
    tsa: clock?.stamp,
  });

  function authorize(
    name: string,
    target: Predicate<'authorization'>['subject'],
    sha256: string,
    grants: Predicate<'authorization'>['grants']['predicates'],
  ): InkRecord<'authorization'> {
    return createRecord(
      {
        predicate: 'authorization',
        subject: [{ name, digest: { sha256 } }],
        body: {
          header: header(name),
          subject: target,
          holder: { id: signer.keyId, kind: 'controller' },
          grants: { system, predicates: grants },
          // RFC 3161 authorities report time to the second.
          validFrom: issuedAt.slice(0, 19) + 'Z',
        },
      },
      signer,
    );
  }
  const authorizations = [
    authorize(
      'issuer',
      { kind: 'key', keyId: signer.keyId, algorithm: 'ed25519', publicKey: signer.publicKeySpki },
      sha256Hex(Buffer.from(signer.publicKeySpki, 'base64')),
      ['bundle', 'policy', 'anchor', predicate],
    ),
  ];
  if (clock)
    authorizations.push(
      authorize('tsa', { kind: 'trusted-root', digest: digestOf(clock.trustedRoot) }, sha256Hex(clock.trustedRoot), []),
    );
  return sealBundle({
    system,
    subject,
    producer,
    header: header('bundle'),
    signer,
    records: [record],
    policies: [policy],
    policy: policyRef,
    bindingClasses: [],
    authorizations,
    anchors: [anchor],
    rootPublicKeyPem: publicKeyPem(signer.publicKey),
    trustedRoot: clock?.trustedRoot,
    contents: [{ bytes, mediaType: 'application/vnd.opengxp.tap.' + kind + '.v1+json' }],
  });
}
