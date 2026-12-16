/**
 * RareVet AI uses Groq Cloud free tier only.
 * Pollinations, Gemini, and OpenAI paid are disabled — no automatic fallback.
 *
 * Default model: openai/gpt-oss-120b
 * Largest production chat model on the Groq Free Plan (Dec 2026), multilingual
 * including Arabic. Llama 3.x is Enterprise-only. Qwen 3.8 is preview-only.
 */
const env = require('../../config/env');

const GROQ_FREE_MODEL = 'openai/gpt-oss-120b';

/** Chat models that stay on the free plan. Enterprise / preview ids are rejected. */
const GROQ_FREE_CHAT_MODELS = new Set([
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
]);

const resolveFreeModel = (requested) => {
  const raw = String(requested || '').trim();
  if (GROQ_FREE_CHAT_MODELS.has(raw)) return raw;
  return GROQ_FREE_MODEL;
};

const resolveProvider = () => {
  const requested = String(env.rarevetAi.provider || 'groq').toLowerCase().trim();
  if (requested !== 'groq') {
    return {
      id: 'none',
      error: `Provider "${requested}" is disabled. RareVet AI uses Groq free tier only.`,
    };
  }
  if (!env.rarevetAi.groqApiKey) {
    return {
      id: 'none',
      error: 'GROQ_API_KEY is required. Paid providers and Pollinations are disabled.',
    };
  }
  return { id: 'groq' };
};

const getProviderConfig = () => {
  const resolved = resolveProvider();
  if (resolved.id !== 'groq') {
    return {
      id: 'none',
      tier: 'none',
      paid: false,
      requiresKey: true,
      keyConfigured: false,
      error: resolved.error || 'Groq free tier is not configured',
      model: GROQ_FREE_MODEL,
      freeDailyCap: env.rarevetAi.freeDailyCap,
    };
  }
  return {
    id: 'groq',
    tier: 'free',
    paid: false,
    requiresKey: true,
    keyConfigured: true,
    apiKey: env.rarevetAi.groqApiKey,
    baseUrl: 'https://api.groq.com/openai/v1',
    model: resolveFreeModel(env.rarevetAi.model),
    chatPath: '/chat/completions',
    freeDailyCap: env.rarevetAi.freeDailyCap,
  };
};

module.exports = {
  GROQ_FREE_MODEL,
  GROQ_FREE_CHAT_MODELS,
  resolveFreeModel,
  resolveProvider,
  getProviderConfig,
};
