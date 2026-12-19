/**
 * Ollama model discovery and per-model token budgeting.
 * Every number comes from the model itself (`/api/show`, `/api/tags`) or from Ollama's token counts of earlier calls.
 */
import os from 'os';

export interface OllamaModelProfile {
  name: string;
  digest: string;
  sizeBytes: number;
  family: string | null;
  parameterSize: string | null;
  quantization: string | null;
  capabilities: string[];
  /** Context length the model was trained with (`<arch>.context_length`). */
  trainedContext: number | null;
  /** f16 KV-cache bytes per token of context (2 × layers × kv-heads × head-dim × 2 B); null if the metadata is incomplete. */
  kvBytesPerToken: number | null;
  /** Largest num_ctx this server will request: min(trained context, OLLAMA_NUM_CTX cap, what fits the memory budget). */
  maxUsableContext: number;
  fitsInMemory: boolean;
  memoryNote: string;
  /** Earlier tag with the same digest (same weights), e.g. llama3:8b = llama3:latest. */
  duplicateOf: string | null;
}

const GB = 1024 ** 3;
/** Hard cap on num_ctx (OLLAMA_NUM_CTX); larger windows cost RAM and CPU time without helping method-sized prompts. */
const CTX_CAP = Number(process.env.OLLAMA_NUM_CTX) || 32768;
const MIN_CTX = 2048;
/** RAM Ollama may use for weights + KV cache; default 60 % of physical memory (Docker, SonarQube, browser need the rest). */
export const memoryBudgetBytes = () => (Number(process.env.OLLAMA_MEMORY_BUDGET_GB) || (os.totalmem() / GB) * 0.6) * GB;

const cache = new Map<string, OllamaModelProfile>();
const cleanUrl = (u?: string) => (u || 'http://localhost:11434').replace(/\/$/, '');

function kvBytes(mi: Record<string, any>): number | null {
  const a = mi['general.architecture'];
  const get = (k: string) => mi[`${a}.${k}`];
  const layers = Number(get('block_count'));
  const heads = Number(get('attention.head_count'));
  const kvRaw = get('attention.head_count_kv');
  const kvHeads = Array.isArray(kvRaw) ? Math.max(...kvRaw.map(Number)) : Number(kvRaw ?? heads);
  const headDim = Number(get('attention.key_length')) || Number(get('embedding_length')) / heads;
  const v = 2 * layers * kvHeads * headDim * 2;
  return Number.isFinite(v) && v > 0 ? v : null;
}

async function show(baseUrl: string, model: string) {
  const r = await fetch(`${baseUrl}/api/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`Ollama /api/show ${model}: HTTP ${r.status}`);
  return r.json();
}

function profileOf(tag: any, s: any, duplicateOf: string | null): OllamaModelProfile {
  const mi = s.model_info || {};
  const ctxKey = Object.keys(mi).find((k) => k.endsWith('.context_length'));
  const trained = ctxKey ? Number(mi[ctxKey]) : null;
  const kv = kvBytes(mi);
  const size = Number(tag.size) || 0;
  const budget = memoryBudgetBytes();
  const room = budget - size * 1.1;
  const memCtx = kv ? Math.floor(room / kv / 1024) * 1024 : CTX_CAP;
  const fits = room > (kv ?? 0) * MIN_CTX;
  const maxUsable = fits ? Math.max(MIN_CTX, Math.min(trained ?? MIN_CTX, CTX_CAP, memCtx)) : 0;
  return {
    name: tag.name || tag.model,
    digest: tag.digest || '',
    sizeBytes: size,
    family: s.details?.family ?? null,
    parameterSize: s.details?.parameter_size ?? null,
    quantization: s.details?.quantization_level ?? null,
    capabilities: s.capabilities || [],
    trainedContext: trained,
    kvBytesPerToken: kv,
    maxUsableContext: maxUsable,
    fitsInMemory: fits,
    memoryNote: fits
      ? `${(size / GB).toFixed(1)} GB weights + up to ${maxUsable} tokens context${kv ? ` (${((kv * maxUsable) / GB).toFixed(1)} GB KV cache)` : ''} within the ${(budget / GB).toFixed(1)} GB budget`
      : `${(size / GB).toFixed(1)} GB weights do not fit the ${(budget / GB).toFixed(1)} GB memory budget (OLLAMA_MEMORY_BUDGET_GB; ${(os.totalmem() / GB).toFixed(1)} GB RAM)`,
    duplicateOf,
  };
}

/** All installed models with their measured limits (duplicates by digest are flagged, not hidden). */
export async function listOllamaModels(baseUrl?: string) {
  const url = cleanUrl(baseUrl);
  const tags = await (await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(5000) })).json();
  const seen = new Map<string, string>();
  const models: OllamaModelProfile[] = [];
  for (const t of tags.models || []) {
    const name = t.name || t.model;
    const dup = t.digest && seen.has(t.digest) ? seen.get(t.digest)! : null;
    if (t.digest && !dup) seen.set(t.digest, name);
    const p = profileOf(t, await show(url, name), dup);
    cache.set(`${url}|${name}`, p);
    models.push(p);
  }
  return {
    connected: true,
    url,
    models,
    memory: { totalGB: os.totalmem() / GB, freeGB: os.freemem() / GB, budgetGB: memoryBudgetBytes() / GB, ctxCap: CTX_CAP },
  };
}

export async function modelProfile(baseUrl: string | undefined, model: string): Promise<OllamaModelProfile> {
  const url = cleanUrl(baseUrl);
  const hit = cache.get(`${url}|${model}`);
  if (hit) return hit;
  const tags = await (await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(5000) })).json();
  const tag = (tags.models || []).find((t: any) => (t.name || t.model) === model);
  if (!tag) throw new Error(`model "${model}" is not installed in Ollama (ollama pull ${model})`);
  const p = profileOf(tag, await show(url, model), null);
  cache.set(`${url}|${model}`, p);
  return p;
}

/**
 * Tokens per character of prompt text. Starts conservative (2.5 chars/token, below what code tokenizers produce)
 * and is replaced by the largest ratio Ollama actually reported for this model (prompt_eval_count / chars).
 */
const tokensPerChar = new Map<string, number>();
const ratio = (model: string) => tokensPerChar.get(model) ?? 0.4;
export const estimateTokens = (model: string, text: string) => Math.ceil(text.length * ratio(model));
/**
 * Keeps the largest measured ratio (+10 % margin) so later estimates never undercount this model's tokenizer.
 * Prompt-prefix cache hits make Ollama report fewer evaluated tokens; the maximum and a 4 chars/token floor ignore them.
 */
export function recordTokenCount(model: string, chars: number, promptTokens: number | undefined) {
  if (!promptTokens || chars < 200) return;
  tokensPerChar.set(model, Math.max((promptTokens / chars) * 1.1, tokensPerChar.get(model) ?? 0, 0.25));
}

/**
 * Measures the model's tokenizer once (1-token generation on real code; Ollama reports prompt_eval_count), so budgets
 * use this model's actual tokens per character from its first request instead of the conservative default.
 */
export async function calibrateTokenizer(baseUrl: string | undefined, profile: OllamaModelProfile, sample: string) {
  if (tokensPerChar.has(profile.name) || sample.length < 200) return;
  // ≥ 1 char per token, so this always fits the context; ≤ 6000 chars keeps the probe short on CPU
  const text = sample.slice(0, Math.min(profile.maxUsableContext, 6000));
  const r = await fetch(`${cleanUrl(baseUrl)}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: profile.name, prompt: text, stream: false, options: { num_ctx: profile.maxUsableContext, num_predict: 1, temperature: 0 } }),
    signal: AbortSignal.timeout(300_000),
  });
  if (!r.ok) return;
  const d = await r.json();
  recordTokenCount(profile.name, text.length, d.prompt_eval_count);
  recordSpeed(profile.name, { prompt_eval_count: d.prompt_eval_count, prompt_eval_duration: d.prompt_eval_duration });
}

/**
 * Measured generation speed per model (tokens/s from Ollama's eval_duration / prompt_eval_duration). Until a model has
 * answered once, conservative CPU rates are assumed (15 prompt tokens/s, 2 answer tokens/s).
 */
const speed = new Map<string, { prompt: number; answer: number }>();
export function recordSpeed(model: string, d: { prompt_eval_count?: number; prompt_eval_duration?: number; eval_count?: number; eval_duration?: number }) {
  const rate = (n?: number, ns?: number) => (n && ns ? n / (ns / 1e9) : null);
  const p = rate(d.prompt_eval_count, d.prompt_eval_duration);
  const a = rate(d.eval_count, d.eval_duration);
  const prev = speed.get(model);
  // Keep the slowest rate seen so a later, larger request is never given less time than the machine needs.
  speed.set(model, { prompt: Math.min(p ?? Infinity, prev?.prompt ?? Infinity), answer: Math.min(a ?? Infinity, prev?.answer ?? Infinity) });
}
/** Time limit for one call: 2 × the expected time at the slowest measured speed + 2 min model load; never below `minMs`. */
export function timeoutFor(model: string, promptTokens: number, outputTokens: number, minMs: number) {
  const s = speed.get(model);
  const promptRate = s && Number.isFinite(s.prompt) ? s.prompt : 15;
  const answerRate = s && Number.isFinite(s.answer) ? s.answer : 2;
  return Math.max(minMs, Math.ceil((2 * (promptTokens / promptRate + outputTokens / answerRate) + 120) * 1000));
}

/** Output budget for re-emitting `codeChars` of code as JSON (code + summary + highlights). */
export const outputTokensFor = (model: string, codeChars: number) => Math.ceil(codeChars * ratio(model) * 1.4) + 600;

/** num_ctx for one request, rounded up to a power-of-two bucket (fewer model reloads); null if it cannot fit. */
export function contextFor(profile: OllamaModelProfile, promptTokens: number, outputTokens: number): number | null {
  const need = promptTokens + outputTokens;
  if (need > profile.maxUsableContext) return null;
  let ctx = MIN_CTX;
  while (ctx < need) ctx *= 2;
  return Math.min(ctx, profile.maxUsableContext);
}

/** Frees the model's RAM (used between models when several are compared). */
export async function unloadOllamaModel(baseUrl: string | undefined, model: string) {
  const r = await fetch(`${cleanUrl(baseUrl)}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, keep_alive: 0 }),
    signal: AbortSignal.timeout(30000),
  });
  return { model, unloaded: r.ok };
}
