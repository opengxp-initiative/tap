import { randomBytes, timingSafeEqual } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { configuredItemIdOf, isSyntheticItem, verifyStartupManifest } from '@opengxp/tap-manifest';
import { accessFile, imageProfile, syntheticProfile, type Profile } from './profile.ts';
import { z } from 'zod';
import type { ConfiguredItemManifest } from '@opengxp/tap-manifest';

type Event = { code: string; configuredItemId?: string };
const log = (event: Event) => console.log(JSON.stringify(event));
const bodyLimit = 32 * 1024;
// Pin's loop provider sends a string. Its Pi provider wraps one text part in an array.
const content = z.union([
  z.string(),
  z.tuple([z.strictObject({ type: z.literal('text'), text: z.string() })]).transform(([part]) => part.text),
]);
const messagesSchema = z
  .array(z.strictObject({ role: z.enum(['system', 'user', 'assistant']), content }))
  .min(1)
  .max(64);
export type Messages = z.infer<typeof messagesSchema>;
export type Answer = {
  content: string;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
};
export type Engine = {
  ready(): Promise<void>;
  complete(messages: Messages, signal: AbortSignal): Promise<Answer>;
};
export class EngineFailure extends Error {}
export const identityPath = '/v1/tap/identity';
export const completionPath = '/v1/chat/completions';

/** No inference engine is loaded. Only an exact synthetic profile can start this fixture. */
export async function referenceServer(profile: Profile, baseDir: string, access: string, record = log) {
  const result = await verifyStartupManifest({ ...profile, baseDir });
  const id = result.configuredItemId;
  if (!result.ok || !id || id !== (await syntheticProfile()).expectedConfiguredItemId) {
    record({ code: result.findings[0]?.code ?? 'TAP_E_RUNTIME_MISMATCH' });
    throw Error('Reference startup refused');
  }
  return guardedServer(profile.manifest, access, record);
}

export function guardedServer(manifest: ConfiguredItemManifest, access: string, record = log, engine?: Engine) {
  const id = configuredItemIdOf(manifest);
  const synthetic = !engine || isSyntheticItem(manifest);
  if (!access) throw Error('Missing access key');
  const bearer = Buffer.from('Bearer ' + access);
  const server = createServer(
    { headersTimeout: 5000, requestTimeout: 10000, maxHeaderSize: 8192 },
    async (req, res) => {
      res.setHeader('X-Tap-Configured-Item-Id', id);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Type', 'application/json');
      const refuse = (status: number, code: string) => {
        record({ code, configuredItemId: id });
        res.writeHead(status, { connection: 'close' });
        res.end(JSON.stringify({ error: { code } }));
      };
      if (req.method === 'GET' && req.url === identityPath) {
        try {
          await engine?.ready();
        } catch {
          return refuse(503, 'ENGINE_UNAVAILABLE');
        }
        return res.end(JSON.stringify({ configuredItemId: id, synthetic, modelLoaded: !synthetic }));
      }
      if (req.method !== 'POST' || req.url !== completionPath) return refuse(404, 'UNKNOWN_ROUTE');
      const supplied = Buffer.from(req.headers.authorization ?? '');
      if (supplied.length !== bearer.length || !timingSafeEqual(supplied, bearer)) return refuse(401, 'ACCESS_DENIED');
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') return refuse(415, 'JSON_REQUIRED');
      try {
        const request = await readRequest(req);
        if (request === undefined) return refuse(413, 'REQUEST_LIMIT');
        if (request?.model !== id) return refuse(409, 'ITEM_MISMATCH');
        const { maxTokens, contextWindowTokens } = manifest.decoding;
        if (
          typeof request.stream !== 'boolean' ||
          Object.keys(request).some(
            k => !['messages', 'model', 'stream', 'max_tokens', 'stream_options'].includes(k),
          ) ||
          ('max_tokens' in request && request.max_tokens !== maxTokens) ||
          ('stream_options' in request &&
            (!request.stream ||
              request.stream_options?.include_usage !== true ||
              Object.keys(request.stream_options).length !== 1))
        )
          return refuse(400, 'UNSUPPORTED_OPTIONS');
        const parsed = messagesSchema.safeParse(request.messages);
        if (!parsed.success || parsed.data.at(-1)?.role !== 'user') return refuse(400, 'INVALID_MESSAGE');
        const messages = parsed.data;
        // A conservative byte ceiling cannot replace a no-truncation limit in the engine itself.
        const promptBytes = messages.reduce((n, m) => n + Buffer.byteLength(m.content), 0);
        if (promptBytes + (engine ? maxTokens : 0) > contextWindowTokens) return refuse(413, 'CONTEXT_LIMIT');
        const abort = new AbortController();
        res.on('close', () => abort.abort());
        const answer: Answer = engine
          ? await engine.complete(messages, abort.signal)
          : { content: '{"synthetic":true}' };
        const message = { role: 'assistant', content: answer.content };
        if (request.stream) {
          const outputBytes = Buffer.byteLength(answer.content);
          const usage = answer.usage ?? {
            prompt_tokens: promptBytes,
            completion_tokens: outputBytes,
            total_tokens: promptBytes + outputBytes,
          };
          const chunk = { model: id, object: 'chat.completion.chunk' };
          const delta = { ...chunk, choices: [{ index: 0, finish_reason: 'stop', delta: message }] };
          const totals = request.stream_options
            ? 'data: ' + JSON.stringify({ ...chunk, choices: [], usage }) + '\n\n'
            : '';
          res.setHeader('content-type', 'text/event-stream');
          return res.end('data: ' + JSON.stringify(delta) + '\n\n' + totals + 'data: [DONE]\n\n');
        }
        res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message }], usage: answer.usage }));
      } catch (error) {
        if (!res.destroyed) {
          if (error instanceof EngineFailure) return refuse(502, 'ENGINE_FAILURE');
          refuse(400, 'INVALID_REQUEST');
        }
      }
    },
  );
  server.maxConnections = 32;
  server.on('listening', () => record({ code: 'READY', configuredItemId: id }));
  return server;
}

async function readRequest(req: IncomingMessage) {
  const parts: Buffer[] = [];
  let bytes = 0;
  for await (const part of req.iterator({ destroyOnReturn: false })) {
    bytes += part.length;
    if (bytes > bodyLimit) return;
    parts.push(part);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)));
}

if (import.meta.main) {
  try {
    const access = randomBytes(32).toString('hex');
    const server = await referenceServer(imageProfile(), '/store', access);
    writeFileSync(accessFile, access, { flag: 'wx', mode: 0o600 });
    server.on('error', () => {
      log({ code: 'LISTEN_FAILED' });
      process.exitCode = 1;
    });
    server.listen(8080, '127.0.0.1');
    process.once('SIGTERM', () => server.close());
  } catch {
    log({ code: 'STARTUP_REFUSED' });
    process.exitCode = 1;
  }
}
