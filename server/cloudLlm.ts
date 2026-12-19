/**
 * Cloud LLM providers for the refactoring step: OpenAI (ChatGPT) and Anthropic (Claude), via their REST APIs.
 * Keys come only from the server environment (OPENAI_API_KEY / ANTHROPIC_API_KEY) and are never logged or returned.
 * Token counts are the providers' own usage figures. An answer cut at the output limit is an error (never truncated
 * code); rate limits / 5xx / network errors are retried with backoff.
 */
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';

export type CloudProvider = 'openai' | 'anthropic';

export const CLOUD_PROVIDERS: CloudProvider[] = ['openai', 'anthropic'];

const KEY_ENV: Record<CloudProvider, string> = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY' };
const MODEL_ENV: Record<CloudProvider, string> = { openai: 'OPENAI_MODEL', anthropic: 'ANTHROPIC_MODEL' };
const LABEL: Record<CloudProvider, string> = { openai: 'OpenAI', anthropic: 'Anthropic' };

export const isCloudProvider = (p: unknown): p is CloudProvider => p === 'openai' || p === 'anthropic';
export const cloudKeyConfigured = (p: CloudProvider) => !!process.env[KEY_ENV[p]];
/** Model id from the request, else OPENAI_MODEL / ANTHROPIC_MODEL; null when neither is set. */
export const cloudModelFor = (p: CloudProvider, requested?: string) => (requested || process.env[MODEL_ENV[p]] || '').trim() || null;
export const cloudLabel = (p: CloudProvider, model: string) => `${LABEL[p]} (${model})`;
export const cloudSetupError = (p: CloudProvider, model: string | null) =>
  !cloudKeyConfigured(p) ? `${KEY_ENV[p]} is not configured in .env` : !model ? `no ${LABEL[p]} model id (request "llmModel" or ${MODEL_ENV[p]} in .env)` : null;

/** Sampling parameters a model rejected (e.g. "openai:<model>:temperature"); reported by the tooling status. */
export const droppedParams = new Set<string>();

/** The answer hit the provider's output-token limit (would be truncated code). */
export class CloudOutputLimitError extends Error {}

const TIMEOUT_MS = Number(process.env.CLOUD_LLM_TIMEOUT_MS) || 600_000;
const MAX_OUTPUT_TOKENS = Number(process.env.CLOUD_LLM_MAX_OUTPUT_TOKENS) || 16_384;
const MAX_ATTEMPTS = 5;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class HttpError extends Error {
  constructor(public status: number, message: string, public retryAfterMs: number | null) {
    super(message);
  }
}

/**
 * OPENAI_PROXY ("http://host:port", e.g. a local HTTP proxy): OpenAI requests only are tunnelled through this
 * HTTP proxy with CONNECT, so TLS stays end-to-end with api.openai.com. Anthropic and all local services stay direct.
 */
export const openAiProxy = () => process.env.OPENAI_PROXY?.trim() || null;

interface RawResponse {
  ok: boolean;
  status: number;
  statusText: string;
  header: (name: string) => string | null;
  text: string;
}

function viaProxy(url: URL, proxy: URL, init: { method: string; headers: Record<string, string>; body?: string; timeoutMs: number }): Promise<RawResponse> {
  if (proxy.protocol !== 'http:') return Promise.reject(new Error(`OPENAI_PROXY must be an http:// proxy (got ${proxy.protocol})`));
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(init.timeoutMs);
    const fail = (e: any) => reject(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? e : new Error(`proxy ${proxy.host}: ${[e?.code, e?.message || String(e)].filter(Boolean).join(' ')}`));
    const connect = http.request({ host: proxy.hostname, port: Number(proxy.port) || 80, method: 'CONNECT', path: `${url.hostname}:443`, signal });
    connect.on('error', fail);
    connect.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return fail(new Error(`CONNECT answered ${res.statusCode}`));
      }
      const headers = { ...init.headers, ...(init.body !== undefined ? { 'Content-Length': String(Buffer.byteLength(init.body)) } : {}) };
      // A one-off agent whose only connection is TLS over the CONNECT tunnel (`agent: false` would dial directly).
      const agent = new https.Agent({ keepAlive: false });
      agent.createConnection = () => tls.connect({ socket, servername: url.hostname });
      const req = https.request(
        { host: url.hostname, path: url.pathname + url.search, method: init.method, headers, signal, agent },
        (r) => {
          const chunks: Buffer[] = [];
          r.on('data', (c) => chunks.push(c));
          r.on('error', fail);
          r.on('end', () => {
            const status = r.statusCode || 0;
            resolve({
              ok: status >= 200 && status < 300,
              status,
              statusText: r.statusMessage || '',
              header: (n) => {
                const v = r.headers[n.toLowerCase()];
                return (Array.isArray(v) ? v[0] : v) ?? null;
              },
              text: Buffer.concat(chunks).toString('utf8'),
            });
          });
        }
      );
      req.on('error', fail);
      req.end(init.body);
    });
    connect.end();
  });
}

async function request(url: string, init: { method: string; headers: Record<string, string>; body?: string; timeoutMs: number }): Promise<RawResponse> {
  const proxy = url.startsWith('https://api.openai.com/') ? openAiProxy() : null;
  if (proxy) return viaProxy(new URL(url), new URL(proxy), init);
  const res = await fetch(url, { method: init.method, headers: init.headers, body: init.body, signal: AbortSignal.timeout(init.timeoutMs) });
  return { ok: res.ok, status: res.status, statusText: res.statusText, header: (n) => res.headers.get(n), text: await res.text() };
}

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<any> {
  const res = await request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), timeoutMs: TIMEOUT_MS });
  const text = res.text;
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    // non-JSON error page
  }
  if (!res.ok) {
    const retryAfter = Number(res.header('retry-after'));
    const msg = data?.error?.message || data?.error?.type || text.slice(0, 300) || res.statusText;
    throw new HttpError(res.status, `HTTP ${res.status}: ${msg}`, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : null);
  }
  return data;
}

/** 429 can also mean "no credits / quota exhausted", which waiting does not fix. */
const quotaExhausted = (e: any) => e instanceof HttpError && /credit|quota|billing|insufficient/i.test(e.message);
const retryable = (e: any) => (e instanceof HttpError ? (e.status === 429 && !quotaExhausted(e)) || e.status === 408 || e.status === 409 || e.status >= 500 : e?.name === 'TimeoutError' || /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket|^proxy /i.test(String(e?.message)));

/** Retries rate limits, overloads, 5xx and network errors with exponential backoff (honours Retry-After). */
async function withRetry<T>(fn: () => Promise<T>): Promise<{ value: T; retries: number }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return { value: await fn(), retries: attempt - 1 };
    } catch (e: any) {
      if (attempt >= MAX_ATTEMPTS || !retryable(e)) throw e;
      await sleep(e?.retryAfterMs ?? Math.min(60_000, 2000 * 2 ** (attempt - 1)));
    }
  }
}

export interface CloudCallResult {
  text: string;
  promptTokens: number | null;
  outputTokens: number | null;
  /** Model id the provider reports having used (may be a dated snapshot of the requested alias). */
  modelReported: string | null;
  retries: number;
}

/** One chat completion asking for a single JSON object. */
export async function callCloudLlm(opts: {
  provider: CloudProvider;
  model: string;
  system: string;
  prompt: string;
  temperature: number;
  seed?: number;
}): Promise<CloudCallResult> {
  const key = process.env[KEY_ENV[opts.provider]];
  if (!key) throw new Error(`${KEY_ENV[opts.provider]} is not configured in .env`);
  if (opts.provider === 'openai') {
    // Remembered per model, so a rejected parameter costs one failed request per server start, not one per call.
    let useTemperature = !droppedParams.has(`openai:${opts.model}:temperature`);
    let useSeed = Number.isInteger(opts.seed) && !droppedParams.has(`openai:${opts.model}:seed`);
    const body = () => ({
      model: opts.model,
      messages: [
        { role: 'system', content: opts.system },
        { role: 'user', content: opts.prompt },
      ],
      response_format: { type: 'json_object' },
      max_completion_tokens: MAX_OUTPUT_TOKENS,
      ...(useTemperature ? { temperature: opts.temperature } : {}),
      ...(useSeed ? { seed: opts.seed } : {}),
    });
    const call = () => postJson('https://api.openai.com/v1/chat/completions', { Authorization: `Bearer ${key}` }, body());
    let r: { value: any; retries: number } | null = null;
    // Some models (reasoning / GPT-5 family) accept only their default temperature or no seed: drop exactly the
    // parameter the API rejects and record it (unsupportedParams), so the thesis can report the sampling actually used.
    for (let attempt = 0; !r; attempt++) {
      try {
        r = await withRetry(call);
      } catch (e: any) {
        const rejected = e instanceof HttpError && e.status === 400 ? (/temperature/i.test(e.message) && useTemperature ? 'temperature' : /seed/i.test(e.message) && useSeed ? 'seed' : null) : null;
        if (!rejected || attempt >= 2) throw e;
        if (rejected === 'temperature') useTemperature = false;
        else useSeed = false;
        droppedParams.add(`openai:${opts.model}:${rejected}`);
      }
    }
    const choice = r.value?.choices?.[0];
    if (choice?.finish_reason === 'length') throw new CloudOutputLimitError(`answer cut at the output limit (${MAX_OUTPUT_TOKENS} tokens)`);
    return {
      text: choice?.message?.content ?? '',
      promptTokens: r.value?.usage?.prompt_tokens ?? null,
      outputTokens: r.value?.usage?.completion_tokens ?? null,
      modelReported: r.value?.model ?? null,
      retries: r.retries,
    };
  }
  // Anthropic: no JSON mode (and newer models reject an assistant prefill); the system prompt demands one JSON object
  // and parseJson extracts it, as for Ollama. Newer models also reject `temperature`: dropped and recorded, like OpenAI.
  let useTemperature = !droppedParams.has(`anthropic:${opts.model}:temperature`);
  const call = () =>
    postJson(
      'https://api.anthropic.com/v1/messages',
      { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      {
        model: opts.model,
        max_tokens: MAX_OUTPUT_TOKENS,
        ...(useTemperature ? { temperature: opts.temperature } : {}),
        system: opts.system,
        messages: [{ role: 'user', content: opts.prompt }],
      }
    );
  let r: { value: any; retries: number };
  try {
    r = await withRetry(call);
  } catch (e: any) {
    if (!(e instanceof HttpError && e.status === 400 && /temperature/i.test(e.message) && useTemperature)) throw e;
    useTemperature = false;
    droppedParams.add(`anthropic:${opts.model}:temperature`);
    r = await withRetry(call);
  }
  if (r.value?.stop_reason === 'max_tokens') throw new CloudOutputLimitError(`answer cut at the output limit (${MAX_OUTPUT_TOKENS} tokens)`);
  const text = (r.value?.content || []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('');
  return {
    text,
    promptTokens: r.value?.usage?.input_tokens ?? null,
    outputTokens: r.value?.usage?.output_tokens ?? null,
    modelReported: r.value?.model ?? null,
    retries: r.retries,
  };
}

/** Model ids the configured keys can use (for choosing OPENAI_MODEL / ANTHROPIC_MODEL); never returns keys. */
export async function listCloudModels(): Promise<Record<CloudProvider, { configured: boolean; models?: string[]; error?: string }>> {
  const out = {} as Record<CloudProvider, { configured: boolean; models?: string[]; error?: string }>;
  for (const p of CLOUD_PROVIDERS) {
    const key = process.env[KEY_ENV[p]];
    if (!key) {
      out[p] = { configured: false };
      continue;
    }
    try {
      const res = await request(p === 'openai' ? 'https://api.openai.com/v1/models' : 'https://api.anthropic.com/v1/models?limit=100', {
        method: 'GET',
        headers: p === 'openai' ? { Authorization: `Bearer ${key}` } : { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        timeoutMs: 20_000,
      });
      let data: any = null;
      try {
        data = JSON.parse(res.text);
      } catch {
        // non-JSON error page
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${data?.error?.message || res.statusText}`);
      out[p] = { configured: true, models: (data?.data || []).map((m: any) => m.id).sort() };
    } catch (e: any) {
      out[p] = { configured: true, error: e.message };
    }
  }
  return out;
}
