import { type Case, prompt, EvaluationMismatch } from './index.ts';
import { buildConfiguredItemManifest, sha256File } from '@opengxp/tap-manifest';
import { canonicalJson } from '@opengxp/kit';
import { cpus } from 'node:os';

export async function syntheticItem() {
  return buildConfiguredItemManifest({
    baseDir: 'fixtures/synthetic-node',
    lane: 'A',
    weightFiles: [{ path: 'weights/dummy.safetensors', format: 'safetensors' }],
    tokenizerFiles: ['tokenizer/tokenizer.json'],
    chatTemplatePath: 'templates/chat.jinja',
    quantization: { scheme: 'synthetic' },
    decoding: { temperature: 0, seed: 42, maxTokens: 256, contextWindowTokens: 4096, configPath: 'decoding.json' },
    runtime: {
      name: 'scorer-calibration',
      version: process.version,
      buildId: 'no-model',
      imageOrBinarySha256: (await sha256File(process.execPath)).sha256,
    },
    driver: { name: 'none', version: 'none', libraries: [] },
    hardware: {
      acceleratorModel: 'none',
      acceleratorCount: 0,
      firmwareVersion: 'unknown',
      cpuModel: cpus()[0]?.model || process.arch,
    },
  });
}

// A positive control and an explicit error injection. Never treat this as model inference.
export function calibration(cases: Case[], configuredItemId: string, trap: boolean) {
  const target = 'ext-en-0042';
  if (trap && cases.find(c => c.id === target)?.expected.expiry !== null)
    throw new EvaluationMismatch('The expiry trap requires ext-en-0042 with a null expected expiry.');
  return cases.map(c => ({
    id: c.id,
    configuredItemId,
    answer: trap && c.id === target ? { ...c.expected, expiry: '2027-01-19' } : c.expected,
  }));
}
export function gatewayOrigin(endpoint: string) {
  const url = new URL(endpoint);
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw Error('Use a loopback gateway origin');
  return url;
}
export async function runNode(
  endpoint: string,
  cases: Case[],
  configuredItemId: string,
  request: typeof fetch = fetch,
) {
  const url = gatewayOrigin(endpoint);
  const observations = [];
  for (const c of cases) {
    const response = await request(new URL('/v1/chat/completions', url), {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
      headers: {
        'content-type': 'application/json',
        ...(process.env.TAP_ADMISSION ? { authorization: 'Bearer ' + process.env.TAP_ADMISSION } : {}),
      },
      body: JSON.stringify({
        model: configuredItemId,
        stream: false,
        messages: [
          {
            role: 'system',
            content:
              'Return only one JSON object with the requested fields. Use JSON strings for values and null for missing information. Include °C for temperatures and min for durations.',
          },
          { role: 'user', content: JSON.stringify(prompt(c)) },
        ],
      }),
    });
    if (response.status !== 200 || response.headers.get('X-Tap-Configured-Item-Id') !== configuredItemId) {
      await response.body?.cancel();
      throw Error('Gateway failure or configured item mismatch for ' + c.id);
    }
    const answer = await readCompletion(response, c.id);
    observations.push({ id: c.id, configuredItemId, answer });
  }
  return observations;
}

export async function boundedJson(response: Response, caseId: string): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw Error('No response body for ' + caseId);
  let size = 0;
  const parts = [];
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.length;
      if (size > 262144) {
        await reader.cancel();
        throw Error('Response limit exceeded for ' + caseId);
      }
      parts.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
    return JSON.parse(body);
  } catch {
    return null;
  }
}

export function assistantText(body: unknown) {
  if (!body || typeof body !== 'object' || !('choices' in body)) return null;
  const { choices } = body;
  const error = 'error' in body ? body.error : undefined;
  if (error != null || !Array.isArray(choices) || choices.length !== 1) return null;
  const [choice] = choices;
  if (choice?.finish_reason !== 'stop' || choice.error != null) return null;
  const message = choice.message;
  if (
    typeof message?.content !== 'string' ||
    (message.role !== undefined && message.role !== 'assistant') ||
    message.refusal != null ||
    message.function_call != null ||
    (message.tool_calls != null && (!Array.isArray(message.tool_calls) || message.tool_calls.length !== 0))
  )
    return null;
  return message.content as string;
}
async function readCompletion(response: Response, caseId: string): Promise<unknown> {
  const text = assistantText(await boundedJson(response, caseId));
  if (text === null) return null;
  try {
    const answer = JSON.parse(text);
    // Keep an invalid answer in the denominator even if it cannot be encoded in the canonical report.
    canonicalJson(answer);
    return answer;
  } catch {
    return null;
  }
}
