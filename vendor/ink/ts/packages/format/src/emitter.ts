import type { Digest } from '@opengxp/kit';
import { GENESIS, type PredicateName } from './constants.ts';
import type { Signer } from './keys.ts';
import { createRecord, type InkRecord } from './record.ts';
import type { Predicate, PredicateBody, Subject } from './schemas/index.ts';

type IssuerKind = Predicate<'review'>['header']['issuer']['kind'];
type PolicyRef = Predicate<'review'>['header']['policy'];

export type EmitterOptions = {
  system: string;
  issuer: { kind: IssuerKind; id: string };
  signer: Signer;
  /** The issuer's trail: one hash chain per issuer (spec section 10.3). Resume with `seq` and `prev` of the last record. */
  trail: { name: string; seq?: number; prev?: Digest };
  policy: PolicyRef;
};

export type EmitOptions = {
  subject: Subject[];
  /** Defaults to the current time; pass it explicitly for reproducible output. */
  issuedAt?: string;
  recordId?: string;
  /** Head hash of the emitting system's internal trail (Pin, Jig) at emission, for cross-checking. */
  checkpoint?: Digest;
};

/**
 * The producer API Pin and Jig call (plan Section 11.1): one emitter per issuer key and trail. Each `emit` fills the
 * common header, links the record to the previous one (`trail.prev` = digest of the previous stored envelope) and signs
 * it. The emitter keeps the chain in memory; a caller that restarts passes the last `seq` and digest back in.
 */
export class Emitter {
  private seq: number;
  private prev: Digest;

  constructor(private readonly options: EmitterOptions) {
    this.seq = options.trail.seq ?? 0;
    this.prev = options.trail.prev ?? GENESIS;
  }

  get head() {
    return { name: this.options.trail.name, seq: this.seq, digest: this.prev };
  }

  emit<N extends Exclude<PredicateName, 'bundle' | 'authorization' | 'policy' | 'verification-report'>>(
    predicate: N,
    body: PredicateBody<N>,
    options: EmitOptions,
  ): InkRecord<N> {
    const seq = this.seq + 1;
    const header = {
      recordId: options.recordId ?? `ink:${this.options.system}/${this.options.trail.name}/${seq}`,
      system: this.options.system,
      issuedAt: options.issuedAt ?? new Date().toISOString(),
      issuer: { ...this.options.issuer, keyId: this.options.signer.keyId },
      trail: { name: this.options.trail.name, seq, prev: this.prev, checkpoint: options.checkpoint },
      policy: this.options.policy,
    };
    const record = createRecord(
      { predicate, subject: options.subject, body: { header, ...body } as unknown as Predicate<N> },
      this.options.signer,
    );
    this.seq = seq;
    this.prev = record.digest;
    return record;
  }
}
