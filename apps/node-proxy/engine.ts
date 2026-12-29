import { once } from 'node:events';
import { z } from 'zod';
import type { ConfiguredItemManifest } from '@opengxp/tap-manifest';
import { assistantText, boundedJson, gatewayOrigin } from '../../packages/eval-runner/src/adapter.ts';
import { inspectInstallation, type Installation } from '../../packages/qualify/src/installation.ts';
import { Refused } from '../../packages/intake/src/signatures.ts';
import { completionPath, EngineFailure, guardedServer, type Engine } from './server.ts';

const models = z.object({ data: z.tuple([z.object({ id: z.string() })]) });
const reply = z.object({
  model: z.string(),
  usage: z.object({
    prompt_tokens: z.int().positive(),
    completion_tokens: z.int().positive(),
    total_tokens: z.int().positive(),
  }),
});

export async function serve(
  manifest: ConfiguredItemManifest,
  installation: Installation,
  engine: string,
  port: number,
) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || Number(new URL(engine).port) === port)
    throw Error('Use distinct unprivileged ports');
  const server = await supervisedServer(
    manifest,
    installation,
    engine,
    process.env.TAP_ADMISSION ?? '',
    process.env.TAP_ENGINE_KEY,
  );
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  const close = () => server.close();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  await once(server, 'close');
}

export async function supervisedServer(
  manifest: ConfiguredItemManifest,
  installation: Installation,
  engine: string,
  access: string,
  engineKey?: string,
) {
  const origin = gatewayOrigin(engine);
  if (!/^\S{32,256}$/.test(access) || engineKey === access) throw new Refused('TAP_E_GATEWAY_CREDENTIAL');
  if (
    manifest.lane !== 'A' ||
    manifest.runtime.buildId === 'no-model' ||
    manifest.runtime.name === 'scorer-calibration'
  )
    throw new Refused('TAP_E_RUNTIME_MISMATCH');
  const { id, entry } = await inspectInstallation(manifest, installation);
  const backend = loopbackEngine(origin, manifest, id, Date.parse(entry.reviewDueAt), engineKey);
  try {
    await backend.ready();
  } catch {
    throw new Refused('TAP_E_ENGINE_IDENTITY');
  }
  return guardedServer(manifest, access, undefined, backend);
}

// Always receive one complete result first. No upstream headers, errors, prompts or raw logs leave the adapter.
function loopbackEngine(
  origin: URL,
  manifest: ConfiguredItemManifest,
  id: string,
  reviewDue: number,
  key?: string,
): Engine {
  const { maxTokens, topP, topK, seed, temperature, stop, contextWindowTokens } = manifest.decoding;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (key) headers.authorization = 'Bearer ' + key;
  async function send(path: string, body?: unknown, signal?: AbortSignal) {
    if (Date.now() >= reviewDue) throw new EngineFailure();
    const timeout = AbortSignal.timeout(body ? 40000 : 5000);
    const response = await fetch(new URL(path, origin), {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new EngineFailure();
    }
    return boundedJson(response, 'engine');
  }
  return {
    async ready() {
      const { data } = models.parse(await send('/v1/models'));
      if (data[0].id !== id) throw new EngineFailure();
    },
    async complete(messages, signal) {
      try {
        const data = await send(
          completionPath,
          {
            model: id,
            messages,
            stream: false,
            max_tokens: maxTokens,
            top_p: topP,
            top_k: topK,
            seed,
            temperature,
            stop,
          },
          signal,
        );
        const { model, usage } = reply.parse(data);
        const content = assistantText(data);
        if (
          !content?.trim() ||
          model !== id ||
          usage.completion_tokens > maxTokens ||
          usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens ||
          usage.total_tokens > contextWindowTokens ||
          Date.now() >= reviewDue
        )
          throw new EngineFailure();
        return { content, usage };
      } catch {
        throw new EngineFailure();
      }
    },
  };
}
