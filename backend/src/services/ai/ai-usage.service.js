const { query } = require('../../config/database');
const { AppError } = require('../../middleware/errorHandler');
const { getEffectiveSettings } = require('./ai-settings.service');
const env = require('../../config/env');

/** Free providers: estimated cost always 0 (no auto billing). */
const estimateCostUsd = () => 0;

const logUsage = async ({
  channel,
  userId = null,
  customerId = null,
  conversationId = null,
  action,
  model,
  promptTokens = 0,
  completionTokens = 0,
  success = true,
  errorCode = null,
}) => {
  const cost = 0;
  await query(
    `INSERT INTO ai_usage_logs
       (channel, user_id, customer_id, conversation_id, action, model,
        prompt_tokens, completion_tokens, estimated_cost_usd, success, error_code)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      channel, userId, customerId, conversationId, action, model || null,
      promptTokens, completionTokens, cost, success, errorCode,
    ]
  );
  return { estimated_cost_usd: cost };
};

/** Global free-tier daily cap (all AI model calls). DB-direct answers do not count. */
const assertFreeQuotaAvailable = async () => {
  const cap = env.rarevetAi.freeDailyCap;
  const dayCount = await query(
    `SELECT COUNT(*)::int AS c FROM ai_usage_logs
     WHERE success = true
       AND action NOT LIKE 'chat_direct_%'
       AND action <> 'sample_analysis_cache_hit'
       AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Riyadh')
           AT TIME ZONE 'Asia/Riyadh'`
  );
  const used = dayCount.rows[0]?.c || 0;
  if (used >= cap) {
    throw new AppError(
      'Free AI daily quota exhausted. Direct LIMS lookups still work.',
      429,
      'AI_FREE_QUOTA_EXHAUSTED'
    );
  }
  return { used, cap, remaining: Math.max(0, cap - used) };
};

const assertWithinLimits = async ({ channel, userId, customerId }) => {
  const settings = await getEffectiveSettings();
  await assertFreeQuotaAvailable();
  const daily = settings.daily_limit_per_user;
  if (userId) {
    const dayCount = await query(
      `SELECT COUNT(*)::int AS c FROM ai_usage_logs
       WHERE user_id = $1 AND success = true
         AND action NOT LIKE 'chat_direct_%'
         AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Riyadh')
             AT TIME ZONE 'Asia/Riyadh'`,
      [userId]
    );
    if ((dayCount.rows[0]?.c || 0) >= daily) {
      throw new AppError('Daily AI usage limit reached', 429, 'AI_DAILY_LIMIT');
    }
  }
  if (customerId) {
    const dayCount = await query(
      `SELECT COUNT(*)::int AS c FROM ai_usage_logs
       WHERE customer_id = $1 AND success = true
         AND action NOT LIKE 'chat_direct_%'
         AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Riyadh')
             AT TIME ZONE 'Asia/Riyadh'`,
      [customerId]
    );
    if ((dayCount.rows[0]?.c || 0) >= daily) {
      throw new AppError('Daily AI usage limit reached', 429, 'AI_DAILY_LIMIT');
    }
  }
  return settings;
};

const getUsageStats = async () => {
  const [today, month, totals, byAction, errors, freeQuota] = await Promise.all([
    query(
      `SELECT COUNT(*)::int AS calls,
              COALESCE(SUM(prompt_tokens + completion_tokens), 0)::int AS tokens,
              COALESCE(SUM(estimated_cost_usd), 0) AS cost
       FROM ai_usage_logs
       WHERE created_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Riyadh')
           AT TIME ZONE 'Asia/Riyadh'`
    ),
    query(
      `SELECT COUNT(*)::int AS calls,
              COALESCE(SUM(prompt_tokens + completion_tokens), 0)::int AS tokens,
              COALESCE(SUM(estimated_cost_usd), 0) AS cost
       FROM ai_usage_logs
       WHERE created_at >= date_trunc('month', NOW() AT TIME ZONE 'Asia/Riyadh')
           AT TIME ZONE 'Asia/Riyadh'`
    ),
    query(`SELECT COUNT(*)::int AS analyses FROM ai_analysis_reports`),
    query(
      `SELECT action, channel, COUNT(*)::int AS c
       FROM ai_usage_logs
       WHERE created_at >= NOW() - INTERVAL '30 days'
       GROUP BY action, channel
       ORDER BY c DESC
       LIMIT 30`
    ),
    query(
      `SELECT error_code, COUNT(*)::int AS c
       FROM ai_usage_logs
       WHERE success = false AND created_at >= NOW() - INTERVAL '30 days'
       GROUP BY error_code
       ORDER BY c DESC
       LIMIT 20`
    ),
    query(
      `SELECT COUNT(*)::int AS c FROM ai_usage_logs
       WHERE success = true
         AND action NOT LIKE 'chat_direct_%'
         AND action <> 'sample_analysis_cache_hit'
         AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Riyadh')
             AT TIME ZONE 'Asia/Riyadh'`
    ),
  ]);
  const freeUsed = freeQuota.rows[0].c;
  const freeCap = env.rarevetAi.freeDailyCap;
  return {
    today: {
      calls: today.rows[0].calls,
      tokens: parseInt(today.rows[0].tokens, 10),
      cost: 0,
    },
    month: {
      calls: month.rows[0].calls,
      tokens: parseInt(month.rows[0].tokens, 10),
      cost: 0,
    },
    analyses_total: totals.rows[0].analyses,
    by_action: byAction.rows,
    errors: errors.rows,
    free_quota: {
      used: freeUsed,
      cap: freeCap,
      remaining: Math.max(0, freeCap - freeUsed),
      exhausted: freeUsed >= freeCap,
      billing: 'none',
      note: 'Groq free tier only — no automatic paid API charges',
    },
  };
};

module.exports = {
  estimateCostUsd,
  logUsage,
  assertWithinLimits,
  assertFreeQuotaAvailable,
  getUsageStats,
};
