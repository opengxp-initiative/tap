import { unzipSync, zipSync, type Zippable } from 'fflate';
import { canonicalJson, digestOf, hexOf, type Digest } from '@opengxp/kit';
import { predicateName } from './constants.ts';
import type { Anchor } from './anchor.ts';
import type { Signer } from './keys.ts';
import { createRecord, referencesOf, type InkRecord } from './record.ts';
import type { Predicate, Subject } from './schemas/index.ts';

/**
 * The `.ink` evidence bundle (spec/ink-format.md section 6): a ZIP container whose `manifest.dsse.json` is a signed
 * `bundle` record listing every other entry with its digest. Entries are sorted by name, written with fixed
 * timestamps and attributes, so the same inputs always give the same bytes; digests are over uncompressed bytes.
 */
export type Content = { bytes: Uint8Array; mediaType?: string };

export type BundleInput = {
  system: string;
  release?: { id: string; version: string };
  /** The completeness policy the bundle is assembled under. */
  policy?: { id: string; version: string; digest: Digest };
  /** What the bundle is about, typically the released commit: the subjects release signatures must bind. */
  subject: Subject[];
  records: InkRecord[];
  policies: InkRecord<'policy'>[];
  authorizations: InkRecord<'authorization'>[];
  contents: Content[];
  anchors: Anchor[];
  /** SPKI PEM of the trust root, for auditors who hold only its fingerprint. Never trusted on its own. */
  rootPublicKeyPem?: string;
  trustedRoot?: Uint8Array;
  /** Signature classes whose `approval-signature` records must bind every bundle subject. */
  bindingClasses?: string[];
  producer: { name: string; version: string };
  header: {
    recordId: string;
    issuedAt: string;
    issuer: { kind: Predicate<'bundle'>['header']['issuer']['kind']; id: string };
  };
  signer: Signer;
};

export type SealedBundle = { bytes: Uint8Array; manifest: InkRecord<'bundle'>; entries: Map<string, Uint8Array> };

const encoder = new TextEncoder();
const contentPath = (digest: Digest) => `content/sha256-${hexOf(digest)}`;

/** Builds the entries and the signed manifest; refuses a bundle whose records name content or records it lacks. */
export function bundleEntries(input: BundleInput): { entries: Map<string, Uint8Array>; manifest: InkRecord<'bundle'> } {
  const entries = new Map<string, Uint8Array>();
  const add = (path: string, bytes: Uint8Array) => {
    if (entries.has(path) && !sameBytes(entries.get(path)!, bytes))
      throw new TypeError(`two different entries at ${path}`);
    entries.set(path, bytes);
  };
  const contents = input.contents.map(c => ({ ...c, digest: digestOf(c.bytes) }));
  for (const c of contents) add(contentPath(c.digest), c.bytes);
  for (const r of [...input.records, ...input.policies, ...input.authorizations]) add(r.path, r.bytes);
  for (const a of input.anchors) add(a.path, a.bytes);
  const trustFiles: [string, Uint8Array][] = [];
  if (input.rootPublicKeyPem) trustFiles.push(['trust/root.pem', encoder.encode(input.rootPublicKeyPem)]);
  if (input.trustedRoot) trustFiles.push(['trust/trusted_root.json', input.trustedRoot]);
  for (const [path, bytes] of trustFiles) add(path, bytes);
  checkReferences(
    input,
    new Set([...contents.map(c => c.digest), ...[...input.records, ...input.policies].map(r => r.digest)]),
  );

  const body: Predicate<'bundle'> = {
    header: { ...input.header, system: input.system, issuer: { ...input.header.issuer, keyId: input.signer.keyId } },
    system: input.system,
    ...(input.release ? { release: input.release } : {}),
    ...(input.policy ? { policy: input.policy } : {}),
    records: manifestEntries(
      input.records.map(r => ({ path: r.path, digest: r.digest, predicateType: r.statement.predicateType })),
    ),
    policies: manifestEntries(input.policies.map(r => ({ path: r.path, digest: r.digest }))),
    contents: manifestEntries(
      contents.map(c => ({
        path: contentPath(c.digest),
        digest: c.digest,
        ...(c.mediaType ? { mediaType: c.mediaType } : {}),
      })),
    ),
    anchors: manifestEntries(input.anchors.map(a => ({ path: a.path, digest: a.digest }))),
    trust: manifestEntries([
      ...input.authorizations.map(r => ({ path: r.path, digest: r.digest })),
      ...trustFiles.map(([path, bytes]) => ({ path, digest: digestOf(bytes) })),
    ]) as Predicate<'bundle'>['trust'],
    bindingClasses: input.bindingClasses ?? ['release-approval'],
    producer: input.producer,
  };
  const manifest = createRecord({ predicate: 'bundle', subject: input.subject, body }, input.signer);
  entries.set(manifest.path, manifest.bytes);
  return { entries, manifest };
}

/** The producer entry point (plan Section 11.1): entries, signed manifest and the deterministic ZIP. */
export function sealBundle(input: BundleInput): SealedBundle {
  const { entries, manifest } = bundleEntries(input);
  return { bytes: zipEntries(entries), manifest, entries };
}

/** DOS time 1980-01-01 00:00 in local components, which is how fflate encodes `mtime`: the same on every machine. */
const FIXED_MTIME = new Date(1980, 0, 1, 0, 0, 0);

/** Deterministic ZIP: entries sorted by name (UTF-16 code units), deflated, fixed time, no extra fields or comments. */
export function zipEntries(entries: Map<string, Uint8Array>): Uint8Array {
  const files: Zippable = {};
  for (const path of [...entries.keys()].sort()) files[path] = [entries.get(path)!, { level: 6, mtime: FIXED_MTIME }];
  return zipSync(files, { level: 6, mtime: FIXED_MTIME });
}

/** All entries of a bundle by path. A self-check for producers and tests; the Rust verifier has its own reader. */
export function readBundle(bytes: Uint8Array): Map<string, Uint8Array> {
  return new Map(Object.entries(unzipSync(bytes)));
}

function checkReferences(input: BundleInput, present: Set<string>) {
  for (const record of input.records) {
    const name = predicateName(record.statement.predicateType);
    if (!name) continue;
    const predicate = record.statement.predicate as { header?: { policy?: { digest?: string } } };
    const wanted = [...referencesOf(name, predicate), predicate.header?.policy?.digest].filter(Boolean) as string[];
    for (const digest of wanted)
      if (!present.has(digest)) throw new TypeError(`${record.path} names ${digest}, which is not in the bundle`);
  }
}

/** Many records may refer to the same file. Its single ZIP entry needs exactly one signed description. */
function manifestEntries<T extends { path: string }>(items: T[]): T[] {
  const unique = new Map<string, T>();
  for (const item of items) {
    const previous = unique.get(item.path);
    if (previous && canonicalJson(previous) !== canonicalJson(item))
      throw new TypeError(`conflicting metadata at ${item.path}`);
    unique.set(item.path, item);
  }
  return [...unique.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
