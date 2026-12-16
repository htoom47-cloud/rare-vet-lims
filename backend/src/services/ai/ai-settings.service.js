const { query } = require('../../config/database');
const env = require('../../config/env');
const { AppError } = require('../../middleware/errorHandler');
const { PRO_DEFAULT, CLIENT_DEFAULT, ANALYSIS_DEFAULT } = require('./ai-prompts');
const { getProviderConfig, resolveFreeModel, GROQ_FREE_MODEL } = require('./ai-provider');

const getSettingsRow = async () => {
  const result = await query(
    `SELECT * FROM ai_settings ORDER BY created_at ASC LIMIT 1`
  );
  if (result.rows[0]) return result.rows[0];
  const inserted = await query(
    `INSERT INTO ai_settings DEFAULT VALUES RETURNING *`
  );
  return inserted.rows[0];
};

const getEffectiveSettings = async () => {
  const row = await getSettingsRow();
  return {
    ...row,
    // Env flags are the hard kill-switch; DB toggles refine when env allows.
    db_pro_enabled: !!row.pro_enabled,
    db_client_enabled: !!row.client_enabled,
    pro_enabled: !!env.features.rarevetAiPro && !!row.pro_enabled,
    client_enabled: !!env.features.rarevetAiClient && !!row.client_enabled,
    env_pro_flag: !!env.features.rarevetAiPro,
    env_client_flag: !!env.features.rarevetAiClient,
    model: resolveFreeModel(getProviderConfig().model || row.model || GROQ_FREE_MODEL),
    api_key_configured: false,
    openai_required: false,
    openai_used: false,
    provider: (() => {
      const p = getProviderConfig();
      return {
        provider: p.id,
        tier: p.tier,
        paid: false,
        requires_key: !!p.requiresKey,
        key_configured: !!p.keyConfigured,
        model: p.model || null,
        openai_required: false,
        openai_used: false,
        free_daily_cap: p.freeDailyCap,
      };
    })(),
    pro_system_prompt: row.pro_system_prompt || PRO_DEFAULT,
    client_system_prompt: row.client_system_prompt || CLIENT_DEFAULT,
    analysis_system_prompt: row.analysis_system_prompt || ANALYSIS_DEFAULT,
    daily_limit_per_user: row.daily_limit_per_user || env.rarevetAi.defaultDailyLimit,
    monthly_budget_usd: 0,
    free_daily_cap: env.rarevetAi.freeDailyCap,
  };
};

const updateSettings = async (patch, userId) => {
  if (patch?.pro_enabled === true && !env.features.rarevetAiPro) {
    throw new AppError('RareVet AI Pro is disabled', 403, 'AI_PRO_DISABLED');
  }
  if (patch?.client_enabled === true && !env.features.rarevetAiClient) {
    throw new AppError('RareVet AI Client is disabled', 403, 'AI_CLIENT_DISABLED');
  }
  const current = await getSettingsRow();
  const fields = [];
  const params = [];
  const allow = [
    'pro_enabled', 'client_enabled', 'model', 'daily_limit_per_user', 'monthly_budget_usd',
    'pro_system_prompt', 'client_system_prompt', 'analysis_system_prompt',
  ];
  for (const key of allow) {
    if (patch[key] === undefined) continue;
    params.push(patch[key]);
    fields.push(`${key} = $${params.length}`);
  }
  if (!fields.length) return getEffectiveSettings();
  params.push(userId || null);
  fields.push(`updated_by = $${params.length}`);
  fields.push('updated_at = NOW()');
  params.push(current.id);
  await query(
    `UPDATE ai_settings SET ${fields.join(', ')} WHERE id = $${params.length}`,
    params
  );
  return getEffectiveSettings();
};

module.exports = { getSettingsRow, getEffectiveSettings, updateSettings };
