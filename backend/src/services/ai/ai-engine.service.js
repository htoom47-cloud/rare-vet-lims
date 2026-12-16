/**
 * RareVet AI engine — Groq Cloud free tier only.
 * Never calls OpenAI, Gemini, or Pollinations. Never bills customers.
 */
const env = require('../../config/env');
const { AppError } = require('../../middleware/errorHandler');
const { getEffectiveSettings } = require('./ai-settings.service');
const { getProviderConfig, resolveFreeModel } = require('./ai-provider');
const { assertFreeQuotaAvailable } = require('./ai-usage.service');
const { redactPayload } = require('./ai-redact');

const extractChatText = (body) => {
  if (!body || typeof body !== 'object') return '';
  const choice = body.choices?.[0]?.message?.content;
  if (typeof choice === 'string') return choice;
  if (Array.isArray(choice)) {
    return choice.map((c) => (typeof c === 'string' ? c : c?.text || '')).join('\n');
  }
  if (typeof body.output_text === 'string') return body.output_text;
  // Gemini
  const parts = body.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return parts.map((p) => p.text || '').join('\n');
  }
  return '';
};

const usageFromBody = (body) => {
  const u = body?.usage || body?.usageMetadata || {};
  return {
    prompt_tokens: Number(u.prompt_tokens || u.input_tokens || u.promptTokenCount || 0),
    completion_tokens: Number(u.completion_tokens || u.output_tokens || u.candidatesTokenCount || 0),
  };
};

const ensureJsonIfNeeded = (text, schema) => {
  if (!schema) return { text, json: null };
  const trimmed = String(text || '').trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fence ? fence[1].trim() : trimmed;
  try {
    return { text: raw, json: JSON.parse(raw) };
  } catch {
    throw new AppError('AI returned invalid structured output', 502, 'AI_BAD_OUTPUT');
  }
};

const callGroq = async ({ cfg, system, user, schema, schemaName, timeoutMs }) => {
  const userContent = schema
    ? `${user}\n\nReturn ONLY valid JSON matching schema "${schemaName}". No markdown.`
    : user;
  const body = {
    model: cfg.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: userContent },
    ],
    temperature: 0.2,
  };
  if (schema) body.response_format = { type: 'json_object' };

  const headers = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${cfg.baseUrl}${cfg.chatPath}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') throw new AppError('AI request timed out', 504, 'AI_TIMEOUT');
    throw new AppError('AI provider unreachable', 503, 'AI_PROVIDER_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
  }

  const rawText = await res.text();
  let parsed;
  try {
    parsed = rawText ? JSON.parse(rawText) : {};
  } catch {
    parsed = {};
  }
  if (!res.ok) {
    const message = parsed?.error?.message || `AI provider error (${res.status})`;
    const paidBlocked = /payment|billing|upgrade|developer plan|insufficient/i.test(message);
    const code = res.status === 429
      ? 'AI_FREE_QUOTA_EXHAUSTED'
      : (paidBlocked ? 'AI_PAID_PROVIDER_BLOCKED' : 'AI_PROVIDER_FAILED');
    throw new AppError(
      message,
      res.status >= 400 && res.status < 600 ? res.status : 503,
      code
    );
  }
  return parsed;
};

/**
 * @param {{ system: string, user: string, schema?: object, schemaName?: string, model?: string }} opts
 */
const createResponse = async ({
  system,
  user,
  schema = null,
  schemaName = 'rarevet_ai',
  model = null,
}) => {
  await assertFreeQuotaAvailable();
  const settings = await getEffectiveSettings();
  const cfg = getProviderConfig();
  if (cfg.id !== 'groq' || cfg.paid) {
    throw new AppError(
      cfg.error || 'Groq free tier is not configured',
      503,
      'AI_NOT_CONFIGURED'
    );
  }

  const useModel = resolveFreeModel(model || settings.model || cfg.model);
  const runtimeCfg = { ...cfg, model: useModel };
  const safeSystem = redactPayload(system);
  const safeUser = redactPayload(user);
  const parsed = await callGroq({
    cfg: runtimeCfg,
    system: safeSystem,
    user: safeUser,
    schema,
    schemaName,
    timeoutMs: env.rarevetAi.timeoutMs,
  });

  const text = extractChatText(parsed);
  const { text: outText, json } = ensureJsonIfNeeded(text, schema);

  return {
    model: useModel,
    provider: runtimeCfg.id,
    tier: 'free',
    text: outText,
    json,
    usage: usageFromBody(parsed),
    raw_id: parsed.id || null,
  };
};

const createResponseStream = async function* ({ system, user, model = null }) {
  // Free providers: non-stream fallback as single delta (keeps SSE clients working).
  const result = await createResponse({ system, user, model });
  yield { type: 'delta', text: result.text };
  yield {
    type: 'done',
    text: result.text,
    model: result.model,
    usage: result.usage,
    provider: result.provider,
  };
};

/** Lightweight connectivity probe — does not send lab data. */
const probeProvider = async () => {
  const cfg = getProviderConfig();
  const started = Date.now();
  if (cfg.id === 'none') {
    return {
      ok: false,
      provider: cfg.id,
      tier: 'none',
      paid: false,
      error: cfg.error || 'not configured',
      latency_ms: 0,
    };
  }
  try {
    const result = await createResponse({
      system: 'Reply with exactly OK.',
      user: 'ping',
    });
    return {
      ok: true,
      provider: result.provider || cfg.id,
      model: result.model,
      tier: 'free',
      paid: false,
      latency_ms: Date.now() - started,
      requires_openai_key: false,
    };
  } catch (err) {
    return {
      ok: false,
      provider: cfg.id,
      tier: 'free',
      paid: false,
      error: err.message,
      code: err.code,
      latency_ms: Date.now() - started,
      requires_openai_key: false,
    };
  }
};

const getProviderStatus = () => {
  const cfg = getProviderConfig();
  return {
    provider: cfg.id,
    tier: cfg.tier,
    paid: false,
    requires_key: !!cfg.requiresKey,
    key_configured: !!cfg.keyConfigured,
    model: cfg.model || null,
    openai_required: false,
    openai_used: false,
    free_daily_cap: cfg.freeDailyCap,
    fallback_from: cfg.fallbackFrom || null,
    note: cfg.reason || null,
  };
};

module.exports = {
  createResponse,
  createResponseStream,
  probeProvider,
  getProviderStatus,
  extractChatText,
};
