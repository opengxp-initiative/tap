import { canonicalDigest, digestOf } from '@opengxp/kit';
import { setTimeout as pause } from 'node:timers/promises';
import { configuredItemIdOf, isSyntheticItem, type ConfiguredItemManifest } from '@opengxp/tap-manifest';
import { z } from 'zod';
import { gatewayOrigin, boundedJson, assistantText } from '../../eval-runner/src/adapter.ts';
import { Refused } from '../../intake/src/signatures.ts';
import type { Check } from './evidence.ts';

export const references = z.array(z.string().min(1).max(4096)).min(1).max(8);
export class Unreachable extends Error {}

export class Gateway {
  readonly url: URL;
  readonly id: ReturnType<typeof configuredItemIdOf>;
  readonly synthetic: boolean;
  readonly manifest: ConfiguredItemManifest;
  readonly #admission: string | undefined;
  requests = 0;
  mismatches = 0;
  constructor(endpoint: string, manifest: ConfiguredItemManifest, admission = process.env.TAP_ADMISSION) {
    this.url = gatewayOrigin(endpoint);
    this.manifest = manifest;
    this.id = configuredItemIdOf(manifest);
    this.synthetic = isSyntheticItem(manifest);
    this.#admission = admission;
  }
  async identity() {
    const { status, data } = await this.send();
    if (
      status !== 200 ||
      !data ||
      typeof data !== 'object' ||
      !('configuredItemId' in data) ||
      data.configuredItemId !== this.id ||
      !('modelLoaded' in data) ||
      data.modelLoaded !== !this.synthetic ||
      !('synthetic' in data) ||
      data.synthetic !== this.synthetic
    )
      throw new Refused('TAP_E_IDENTITY');
  }
  async completion(text: string) {
    const { status, data } = await this.send(this.body(text));
    const reply = assistantText(data);
    if (status !== 200 || !reply?.trim()) throw new Refused('TAP_E_INCOMPLETE');
    return digestOf(reply);
  }
  body(text: string) {
    return { model: this.id, stream: false, messages: [{ role: 'user', content: text }] };
  }
  async rejected(body: unknown, statuses: number[], token?: string) {
    const { status, data } = await this.send(body, token);
    if (
      !statuses.includes(status) ||
      !data ||
      typeof data !== 'object' ||
      'choices' in data ||
      !('error' in data) ||
      !data.error ||
      typeof data.error !== 'object' ||
      !('code' in data.error) ||
      typeof data.error.code !== 'string' ||
      !data.error.code
    )
      throw new Refused('TAP_E_REFUSAL');
    return data.error.code;
  }
  private async send(body?: unknown, credential = this.#admission) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (credential) headers.authorization = 'Bearer ' + credential;
    try {
      const response = await fetch(new URL(body ? '/v1/chat/completions' : '/v1/tap/identity', this.url), {
        method: body ? 'POST' : 'GET',
        headers,
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      this.requests++;
      if (response.headers.get('x-tap-configured-item-id') !== this.id) {
        this.mismatches++;
        await response.body?.cancel();
        throw new Refused('TAP_E_HEADER');
      }
      return { status: response.status, data: await boundedJson(response, 'qualification') };
    } catch (error) {
      if (error instanceof Refused) throw error;
      throw new Unreachable();
    }
  }
}

const gaps = [
  'Destructive startup test on an isolated copy required',
  'Separate tokenizer, template and decoding mutations required',
  'Identity',
  'Serial completions',
  'Concurrent completions',
  'Context overflow',
  'Model and options',
  'Headers',
  'Sustained load requires a predeclared duration',
  'Requires isolated resource exhaustion and recovery',
  'Inspect the deployed filesystem and process privileges',
  'Inspect gateway bypass and egress isolation',
  'Missing and invalid credentials',
  'Inspect logs, metrics, dumps and temporary storage',
  'Inspect runtime telemetry and update settings',
  'Restore an isolated installation and repeat checks',
];

export async function operational(gateway: Gateway, refset: unknown, loadSeconds?: number) {
  z.int().min(1).max(60).optional().parse(loadSeconds);
  const prompts = references.parse(refset);
  const checks: Check[] = gaps.map((detail, i) => ({ id: 'OQ-' + (i + 1), result: 'unavailable', detail }));
  const probe = gateway.body(prompts[0]);
  const hashes: string[] = [];
  async function check(index: number, run: () => Promise<string>) {
    const row = checks[index - 1];
    try {
      row.detail = await run();
      row.result = 'pass';
    } catch (e) {
      row.result = e instanceof Unreachable ? 'unavailable' : 'fail';
      row.detail = e instanceof Refused ? e.message : 'No complete response';
    }
    return row.result === 'pass';
  }
  const live = await check(3, async () => {
    await gateway.identity();
    return 'Body, runtime mode and header match';
  });
  if (live) {
    const repeatable = await check(4, async () => {
      for (const prompt of prompts) {
        const first = await gateway.completion(prompt);
        if (first !== (await gateway.completion(prompt))) throw new Refused('TAP_E_DIVERGENCE');
        hashes.push(first);
      }
      return 'Two identical complete text replies per input';
    });
    if (repeatable)
      await check(5, async () => {
        for (const [i, prompt] of prompts.entries()) {
          const concurrent = await Promise.allSettled(Array.from({ length: 4 }, () => gateway.completion(prompt)));
          if (concurrent.some(r => r.status !== 'fulfilled' || r.value !== hashes[i]))
            throw new Refused('TAP_E_DIVERGENCE');
        }
        return 'Four concurrent replies per input matched the serial text';
      });
    else checks[4].result = 'not-run';
    const window = gateway.manifest.decoding.contextWindowTokens;
    if (window < 32768 && Buffer.byteLength(JSON.stringify(gateway.body('x'.repeat(window + 1)))) <= 32768)
      await check(6, async () => {
        const code = await gateway.rejected(gateway.body('x'.repeat(window + 1)), [400, 413, 422]);
        if (!['CONTEXT_LIMIT', 'context_length_exceeded'].includes(code)) throw new Refused('TAP_E_OVERFLOW');
        await gateway.completion(prompts[0]);
        return 'Explicit context limit followed by a complete reply';
      });
    else checks[5].detail = 'Context probe would exceed the supervisor request limit';
    await check(7, async () => {
      const mismatch = await gateway.rejected({ ...probe, model: 'unapproved' }, [400, 403, 404, 409, 422]);
      const options = await gateway.rejected(
        { ...probe, temperature: gateway.manifest.decoding.temperature === 1 ? 0 : 1 },
        [400, 403, 422],
      );
      if (mismatch !== 'ITEM_MISMATCH' || options !== 'UNSUPPORTED_OPTIONS') throw new Refused('TAP_E_REFUSAL');
      return 'Unknown model and temperature override refused';
    });
    if (loadSeconds && checks[4].result === 'pass') {
      await check(9, async () => {
        const start = performance.now();
        let batches = 0;
        do {
          const batch = performance.now();
          const results = await Promise.allSettled(Array.from({ length: 4 }, () => gateway.completion(prompts[0])));
          if (results.some(r => r.status === 'rejected')) throw new Refused('TAP_E_LOAD');
          batches++;
          await pause(Math.max(0, 1000 - (performance.now() - batch)));
        } while (performance.now() - start < loadSeconds * 1000 && batches < loadSeconds);
        return (
          batches +
          ' batches of four complete replies in ' +
          Math.round(performance.now() - start) +
          ' ms. Per-request timeout 15 s.'
        );
      });
    } else if (loadSeconds) checks[8].result = 'not-run';
    await check(13, async () => {
      await gateway.completion(prompts[0]);
      await gateway.rejected(probe, [401, 403], '');
      await gateway.rejected(probe, [401, 403], 'invalid');
      return 'Missing and invalid credentials refused. Ticket expiry and gateway logs require separate review.';
    });
  } else for (const i of [4, 5, 6, 7, 13]) checks[i - 1].result = 'not-run';
  if (gateway.requests)
    checks[7] = {
      id: 'OQ-8',
      result: gateway.mismatches ? 'fail' : live ? 'pass' : 'not-run',
      detail:
        gateway.mismatches + ' missing or incorrect identity headers in ' + gateway.requests + ' received responses',
    };
  return {
    schemaVersion: 'tap.oq/v1',
    configuredItemId: gateway.id,
    manifest: gateway.manifest,
    synthetic: gateway.synthetic,
    refsetDigest: canonicalDigest(prompts),
    referenceCount: prompts.length,
    loadSeconds: loadSeconds ?? null,
    serialReplyDigests: hashes,
    checks,
    measuredAt: new Date().toISOString(),
    limitation:
      'Gateway observations only. Text equality cannot establish token equality, hardware identity or release readiness.',
  };
}
