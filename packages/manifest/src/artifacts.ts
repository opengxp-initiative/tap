import { createHash } from 'node:crypto';
import { constants, lstatSync, type BigIntStats } from 'node:fs';
import { open } from 'node:fs/promises';
import type { Digest } from '@opengxp/kit';

type FileDigest = { sha256: Digest; bytes: number };

export class ArtifactChanged extends Error {}

/** Each build or startup check has its own view of the immutable store. */
export class ArtifactHashes {
  private readonly files = new Map<string, { digest: FileDigest; info: BigIntStats }>();

  async read(path: string) {
    const cached = this.files.get(path);
    if (cached) return cached.digest;
    const result = await hashFile(path, constants.O_NOFOLLOW);
    this.files.set(path, result);
    return result.digest;
  }

  // An early shard can be replaced while later ones are still being read.
  changedPath() {
    for (const [path, { info }] of this.files) {
      try {
        if (!sameFile(info, lstatSync(path, { bigint: true }))) return path;
      } catch {
        return path;
      }
    }
  }
}

/** Streaming SHA-256 + byte size of a file on disk (safe for multi-gigabyte model weights). */
export async function sha256File(filePath: string): Promise<FileDigest> {
  return (await hashFile(filePath)).digest;
}

async function hashFile(path: string, flags = 0) {
  // Open before inspecting the file so the size and bytes belong to the same descriptor.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | flags);
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile()) throw new Error(`not a regular file: ${path}`);
    const size = Number(info.size);
    if (!Number.isSafeInteger(size)) throw new Error('Artifact exceeds the supported size');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(size || 1, 2 * 1024 * 1024));
    let bytes = 0;
    while (bytes <= size) {
      const { bytesRead } = await file.read(buffer);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
      bytes += bytesRead;
    }
    if (bytes !== size || !sameFile(info, await file.stat({ bigint: true })))
      throw new ArtifactChanged('File changed while hashing');
    const digest: FileDigest = { sha256: `sha256:${hash.digest('hex')}`, bytes };
    return { digest, info };
  } finally {
    await file.close();
  }
}

function sameFile(a: BigIntStats, b: BigIntStats) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
