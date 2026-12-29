/** Online producer adapter only. The Rust verifier never calls this module or uses the network. */
import { execFile } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { sha256Hex, digestOf } from '@opengxp/kit';
import { trustedRoot, type TimestampAuthority } from './anchor.ts';

export type TimestampSettings = {
  endpoint: string;
  rootPem: string;
  expectedRoot: string;
};

const limit = 1024 * 1024;
const runCommand = promisify(execFile);

export class TimestampError extends Error {}

export function rfc3161(settings: TimestampSettings, send: typeof fetch = fetch) {
  const url = new URL(settings.endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw Error('A fixed HTTPS timestamp endpoint is required');
  const root = new X509Certificate(settings.rootPem);
  if (!root.ca || digestOf(root.raw) !== settings.expectedRoot || !root.verify(root.publicKey))
    throw Error('Expected the pinned, self-signed timestamp CA');
  // Re-encode just the pinned certificate. Ignore other material in a supplied PEM file.
  const pem = root.toString();
  const stamp: TimestampAuthority = async signature => {
    try {
      return await requestTimestamp(signature, pem, url, send);
    } catch {
      throw new TimestampError('Timestamp request or verification failed');
    }
  };
  return {
    stamp,
    trustedRoot: trustedRoot([
      { name: 'Operator TSA', chain: [root.raw], validFrom: new Date(root.validFrom).toISOString() },
    ]),
  };
}

async function requestTimestamp(signature: Uint8Array, pem: string, url: URL, send: typeof fetch) {
  const dir = await mkdtemp(join(tmpdir(), 'ink-rfc3161-'));
  const run = (...args: string[]) =>
    runCommand('openssl', ['ts', ...args], { cwd: dir, timeout: 10000, maxBuffer: limit, encoding: 'buffer' });
  try {
    await writeFile(join(dir, 'ca.pem'), pem, { mode: 0o600 });
    await run('-query', '-digest', sha256Hex(signature), '-sha256', '-cert', '-out', 'request.tsq');
    const reply = await send(url, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/timestamp-query', accept: 'application/timestamp-reply' },
      body: Buffer.from(await readFile(join(dir, 'request.tsq'))),
    });
    await writeFile(join(dir, 'response.tsr'), await readReply(reply), { mode: 0o600 });
    // Checking the query file binds the signed reply to the request nonce and imprint.
    await run('-verify', '-queryfile', 'request.tsq', '-in', 'response.tsr', '-CAfile', 'ca.pem');
    return (await run('-reply', '-in', 'response.tsr', '-token_out')).stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function readReply(response: Response) {
  if (
    response.status !== 200 ||
    response.redirected ||
    !response.body ||
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/timestamp-reply'
  )
    throw Error('Invalid timestamp response');
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const part of response.body) {
    length += part.byteLength;
    if (length > limit) throw Error('Oversized timestamp response');
    parts.push(part);
  }
  return Buffer.concat(parts);
}
