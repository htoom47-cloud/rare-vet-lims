const crypto = require('crypto');
const { query } = require('../../config/database');
const { uuidv4 } = require('../../utils/uuid');
const { AppError } = require('../../middleware/errorHandler');
const env = require('../../config/env');
const { getEffectiveSettings } = require('./ai-settings.service');
const { assertWithinLimits, logUsage } = require('./ai-usage.service');
const { createResponse, createResponseStream } = require('./ai-engine.service');
const { ANALYSIS_SCHEMA } = require('./ai-prompts');
const { buildSampleContext } = require('./ai-sample-context.service');
const { searchKnowledge, formatSources } = require('./ai-rag.service');
const { logAiAudit } = require('./ai-audit.service');
const { tryDirectAnswer } = require('./ai-intent-router.service');
const {
  msgFor, isStaffLookup, isAccountMutation, isChoice, isOperationalRecordQuestion, extractCustomerName,
} = require('./ai-domain');

const requireProEnabled = async () => {
  if (!env.features.rarevetAiPro) {
    throw new AppError('RareVet AI Pro is disabled', 403, 'AI_PRO_DISABLED');
  }
  const settings = await getEffectiveSettings();
  if (!settings.pro_enabled) {
    throw new AppError('RareVet AI Pro is turned off in settings', 403, 'AI_PRO_DISABLED');
  }
  return settings;
};

const hashContext = (obj) => crypto
  .createHash('sha256')
  .update(JSON.stringify(obj))
  .digest('hex');

const structuredPayload = (sources, structured) => {
  const payload = {};
  if (sources?.length) payload.sources = sources;
  if (structured && typeof structured === 'object') Object.assign(payload, structured);
  return Object.keys(payload).length ? payload : null;
};

const historyForModel = (rows) => rows.map((row) => {
  const hide = row.role === 'assistant'
    ? !!(row.structured_json?.lookup || row.structured_json?.agent)
    : (
      isStaffLookup(row.content)
      || isAccountMutation(row.content)
      || isChoice(row.content)
      || isOperationalRecordQuestion(row.content)
      || !!extractCustomerName(row.content)
    );
  if (hide) return `${row.role}: [answered from the laboratory database]`;
  return `${row.role}: ${String(row.content).slice(0, 1500)}`;
}).join('\n');

const persistAssistant = async ({
  conversationId, content, promptTokens = 0, completionTokens = 0, sources = null, structured = null,
}) => {
  const msgId = uuidv4();
  const payload = structuredPayload(sources, structured);
  await query(
    `INSERT INTO ai_messages (id, conversation_id, role, content, prompt_tokens, completion_tokens, structured_json)
     VALUES ($1, $2, 'assistant', $3, $4, $5, $6)`,
    [msgId, conversationId, content, promptTokens, completionTokens, payload ? JSON.stringify(payload) : null]
  );
  await query(`UPDATE ai_conversations SET updated_at = NOW() WHERE id = $1`, [conversationId]);
  return msgId;
};

const analyzeSample = async (sampleId, userId, { language = 'ar', force = false } = {}, req = null) => {
  const settings = await requireProEnabled();
  await assertWithinLimits({ channel: 'pro', userId });

  const context = await buildSampleContext(sampleId);
  const contextHash = hashContext(context);
  if (!force) {
    const cached = await query(
      `SELECT id, sample_id, language, model, clinical_summary, abnormal_findings,
              laboratory_interpretation, differential_diagnosis, recommended_additional_tests,
              previous_results_comparison, limitations, scientific_references,
              suggested_report_comment, sources_json, created_at
       FROM ai_analysis_reports
       WHERE sample_id = $1 AND context_hash = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [sampleId, contextHash]
    );
    if (cached.rows[0]) {
      await logUsage({
        channel: 'pro', userId, action: 'sample_analysis_cache_hit', model: cached.rows[0].model || 'cache',
        promptTokens: 0, completionTokens: 0,
      });
      return {
        ...cached.rows[0],
        cached: true,
        sources: cached.rows[0].sources_json || [],
      };
    }
  }

  const knowledge = await searchKnowledge(
    context.panels.map((p) => p.test_code).filter(Boolean).join(' '),
    { limit: 5, channelScope: 'pro' }
  );
  if (!context.panels?.length) {
    return {
      id: null,
      sample_id: sampleId,
      cached: false,
      clinical_summary: msgFor('insufficient', language),
      abnormal_findings: '',
      laboratory_interpretation: '',
      differential_diagnosis: '',
      recommended_additional_tests: '',
      previous_results_comparison: '',
      limitations: msgFor('insufficient', language),
      scientific_references: '',
      suggested_report_comment: '',
      sources: [],
    };
  }

  const sources = formatSources(knowledge);
  const userPayload = JSON.stringify({
    language,
    instruction: 'Produce structured veterinary laboratory analysis for staff review only. Domain-restricted.',
    lims_facts: context,
    knowledge_snippets: knowledge.map((k) => ({
      title: k.title,
      content: String(k.content || '').slice(0, 1200),
    })),
  });

  let result;
  try {
    result = await createResponse({
      system: settings.analysis_system_prompt,
      user: userPayload,
      schema: ANALYSIS_SCHEMA,
      schemaName: 'sample_analysis',
      model: settings.model,
    });
  } catch (err) {
    await logUsage({
      channel: 'pro', userId, action: 'sample_analysis',
      model: settings.model, success: false, errorCode: err.code || 'AI_ERROR',
    });
    throw err;
  }

  const j = result.json || {};
  const id = uuidv4();
  await query(
    `INSERT INTO ai_analysis_reports (
       id, sample_id, created_by, language, model,
       clinical_summary, abnormal_findings, laboratory_interpretation,
       differential_diagnosis, recommended_additional_tests, previous_results_comparison,
       limitations, scientific_references, suggested_report_comment, raw_json,
       context_hash, sources_json
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
    [
      id, sampleId, userId, language, result.model,
      j.clinical_summary || '', j.abnormal_findings || '', j.laboratory_interpretation || '',
      j.differential_diagnosis || '', j.recommended_additional_tests || '', j.previous_results_comparison || '',
      j.limitations || '', j.scientific_references || '', j.suggested_report_comment || '',
      JSON.stringify(j), contextHash, JSON.stringify(sources),
    ]
  );

  await logUsage({
    channel: 'pro', userId, action: 'sample_analysis', model: result.model,
    promptTokens: result.usage.prompt_tokens, completionTokens: result.usage.completion_tokens,
  });
  await logAiAudit({
    channel: 'pro', actorUserId: userId, action: 'sample_analysis',
    entityType: 'sample', entityId: sampleId, meta: { analysis_id: id, cached: false }, req,
  });

  return {
    id,
    sample_id: sampleId,
    model: result.model,
    cached: false,
    sources,
    ...j,
  };
};

const getSampleContext = async (sampleId) => {
  await requireProEnabled();
  return buildSampleContext(sampleId);
};

const listAnalysesForSample = async (sampleId) => {
  const result = await query(
    `SELECT id, sample_id, language, model, clinical_summary, abnormal_findings,
            laboratory_interpretation, differential_diagnosis, recommended_additional_tests,
            previous_results_comparison, limitations, scientific_references,
            suggested_report_comment, sources_json, context_hash, created_at, created_by
     FROM ai_analysis_reports
     WHERE sample_id = $1
     ORDER BY created_at DESC
     LIMIT 20`,
    [sampleId]
  );
  return result.rows;
};

const createConversation = async ({ userId, sampleId = null, title = null, language = 'ar' }) => {
  await requireProEnabled();
  const id = uuidv4();
  await query(
    `INSERT INTO ai_conversations (id, channel, user_id, sample_id, title, language)
     VALUES ($1, 'pro', $2, $3, $4, $5)`,
    [id, userId, sampleId, title || 'RareVet AI Pro', language]
  );
  return { id, channel: 'pro', user_id: userId, sample_id: sampleId, title, language };
};

const updateConversation = async (id, userId, { title, sampleId } = {}) => {
  const sets = [];
  const params = [];
  if (title !== undefined) {
    const next = String(title || '').trim().slice(0, 160);
    if (!next) throw new AppError('Title required', 400, 'VALIDATION_ERROR');
    params.push(next);
    sets.push(`title = $${params.length}`);
  }
  if (sampleId !== undefined) {
    params.push(sampleId || null);
    sets.push(`sample_id = $${params.length}`);
  }
  if (!sets.length) throw new AppError('Nothing to update', 400, 'VALIDATION_ERROR');
  params.push(id, userId);
  const result = await query(
    `UPDATE ai_conversations
     SET ${sets.join(', ')}, updated_at = NOW()
     WHERE id = $${params.length - 1} AND channel = 'pro' AND user_id = $${params.length}
     RETURNING id, title, sample_id, language, created_at, updated_at`,
    params
  );
  if (!result.rows[0]) throw new AppError('Conversation not found', 404, 'NOT_FOUND');
  return result.rows[0];
};

const deleteConversation = async (id, userId) => {
  const result = await query(
    `DELETE FROM ai_conversations
     WHERE id = $1 AND channel = 'pro' AND user_id = $2
     RETURNING id`,
    [id, userId]
  );
  if (!result.rows[0]) throw new AppError('Conversation not found', 404, 'NOT_FOUND');
  return { id: result.rows[0].id };
};

const listConversations = async (userId) => {
  const result = await query(
    `SELECT id, title, sample_id, language, created_at, updated_at
     FROM ai_conversations
     WHERE channel = 'pro' AND user_id = $1
     ORDER BY updated_at DESC
     LIMIT 50`,
    [userId]
  );
  return result.rows;
};

const getMessages = async (conversationId, userId) => {
  const conv = await query(
    `SELECT * FROM ai_conversations WHERE id = $1 AND channel = 'pro' AND user_id = $2`,
    [conversationId, userId]
  );
  if (!conv.rows[0]) throw new AppError('Conversation not found', 404, 'NOT_FOUND');
  const msgs = await query(
    `SELECT id, role, content, structured_json, created_at
     FROM ai_messages WHERE conversation_id = $1 ORDER BY created_at ASC`,
    [conversationId]
  );
  return { conversation: conv.rows[0], messages: msgs.rows };
};

const chat = async (conversationId, userId, message, { language = 'ar', userPermissions = [], userRole = null } = {}, req = null) => {
  const settings = await requireProEnabled();

  const conv = await query(
    `SELECT * FROM ai_conversations WHERE id = $1 AND channel = 'pro' AND user_id = $2`,
    [conversationId, userId]
  );
  if (!conv.rows[0]) throw new AppError('Conversation not found', 404, 'NOT_FOUND');

  const text = String(message || '').trim().slice(0, 4000);
  if (!text) throw new AppError('Message required', 400, 'VALIDATION_ERROR');

  await query(
    `INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'user', $2)`,
    [conversationId, text]
  );

  const direct = await tryDirectAnswer({
    text,
    channel: 'pro',
    language,
    userPermissions,
    userRole,
    conversationId,
    userId,
  });
  if (direct?.handled) {
    const msgId = await persistAssistant({
      conversationId,
      content: direct.content,
      sources: direct.sources || [],
      structured: direct.structured || null,
    });
    await logUsage({
      channel: 'pro', userId, conversationId,
      action: `chat_direct_${direct.via || 'db'}`,
      model: 'none', promptTokens: 0, completionTokens: 0,
    });
    await logAiAudit({
      channel: 'pro', actorUserId: userId, action: 'chat_direct',
      entityType: 'ai_conversation', entityId: conversationId,
      meta: { intent: direct.intent, via: direct.via }, req,
    });
    return {
      id: msgId,
      role: 'assistant',
      content: direct.content,
      model: null,
      via: direct.via,
      sources: direct.sources || [],
      structured_json: structuredPayload(direct.sources, direct.structured),
    };
  }

  await assertWithinLimits({ channel: 'pro', userId });

  let contextBlock = '';
  let sources = [];
  if (conv.rows[0].sample_id) {
    try {
      const ctx = await buildSampleContext(conv.rows[0].sample_id);
      contextBlock = `\n\nAttached LIMS sample facts (JSON):\n${JSON.stringify(ctx).slice(0, 8000)}`;
    } catch {
      /* sample may be deleted */
    }
  }
  const knowledge = await searchKnowledge(text, { limit: 4, channelScope: 'pro' });
  sources = formatSources(knowledge);
  if (knowledge.length) {
    contextBlock += `\n\nApproved knowledge snippets:\n${knowledge.map((k) => `- [${k.title}]: ${String(k.content).slice(0, 600)}`).join('\n')}`;
  }

  const history = await query(
    `SELECT role, content, structured_json FROM ai_messages
     WHERE conversation_id = $1 AND role IN ('user', 'assistant')
     ORDER BY created_at DESC LIMIT 8`,
    [conversationId]
  );
  const historyText = historyForModel(history.rows.reverse());

  let result;
  try {
    result = await createResponse({
      system: settings.pro_system_prompt,
      user: `Language: ${language}\nDomain-restricted lab assistant.\n\nConversation:\n${historyText}${contextBlock}`,
      model: settings.model,
    });
  } catch (err) {
    await logUsage({
      channel: 'pro', userId, conversationId, action: 'chat',
      model: settings.model, success: false, errorCode: err.code || 'AI_ERROR',
    });
    throw err;
  }

  let answer = result.text || msgFor('insufficient', language);
  if (sources.length) {
    const cite = sources.map((s) => s.title).filter(Boolean).join('؛ ');
    if (cite && !answer.includes(cite)) {
      answer += `\n\nالمصادر / Sources: ${cite}`;
    }
  }

  const msgId = await persistAssistant({
    conversationId,
    content: answer,
    promptTokens: result.usage.prompt_tokens,
    completionTokens: result.usage.completion_tokens,
    sources,
  });

  await logUsage({
    channel: 'pro', userId, conversationId, action: 'chat', model: result.model,
    promptTokens: result.usage.prompt_tokens, completionTokens: result.usage.completion_tokens,
  });
  await logAiAudit({
    channel: 'pro', actorUserId: userId, action: 'chat',
    entityType: 'ai_conversation', entityId: conversationId, req,
  });

  return {
    id: msgId,
    role: 'assistant',
    content: answer,
    model: result.model,
    via: 'ai',
    sources,
  };
};

const chatStream = async function* (conversationId, userId, message, { language = 'ar', userPermissions = [], userRole = null } = {}, req = null) {
  await requireProEnabled();
  const owned = await query(
    `SELECT id FROM ai_conversations WHERE id = $1 AND channel = 'pro' AND user_id = $2`,
    [conversationId, userId]
  );
  if (!owned.rows[0]) throw new AppError('Conversation not found', 404, 'NOT_FOUND');
  const direct = await tryDirectAnswer({
    text: message,
    channel: 'pro',
    language,
    userPermissions,
    userRole,
    conversationId,
    userId,
  });
  if (direct?.handled) {
    const text = String(message || '').trim().slice(0, 4000);
    await query(`INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'user', $2)`, [conversationId, text]);
    const msgId = await persistAssistant({
      conversationId,
      content: direct.content,
      sources: direct.sources || [],
      structured: direct.structured || null,
    });
    await logUsage({
      channel: 'pro', userId, conversationId,
      action: `chat_direct_${direct.via || 'db'}`,
      model: 'none', promptTokens: 0, completionTokens: 0,
    });
    await logAiAudit({
      channel: 'pro', actorUserId: userId, action: 'chat_direct',
      entityType: 'ai_conversation', entityId: conversationId,
      meta: { intent: direct.intent, via: direct.via }, req,
    });
    yield { type: 'delta', text: direct.content };
    yield {
      type: 'done',
      id: msgId,
      text: direct.content,
      model: null,
      via: direct.via,
      structured_json: structuredPayload(direct.sources, direct.structured),
    };
    return;
  }

  const settings = await requireProEnabled();
  await assertWithinLimits({ channel: 'pro', userId });
  const conv = await query(
    `SELECT * FROM ai_conversations WHERE id = $1 AND channel = 'pro' AND user_id = $2`,
    [conversationId, userId]
  );
  if (!conv.rows[0]) throw new AppError('Conversation not found', 404, 'NOT_FOUND');
  const text = String(message || '').trim().slice(0, 4000);
  if (!text) throw new AppError('Message required', 400, 'VALIDATION_ERROR');

  await query(
    `INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'user', $2)`,
    [conversationId, text]
  );

  let full = '';
  let model = settings.model;
  for await (const chunk of createResponseStream({
    system: settings.pro_system_prompt,
    user: `Language: ${language}\nUser: ${text}`,
    model: settings.model,
  })) {
    if (chunk.type === 'delta') {
      full += chunk.text;
      yield chunk;
    }
    if (chunk.type === 'done') {
      full = chunk.text || full;
      model = chunk.model || model;
    }
  }

  const msgId = await persistAssistant({ conversationId, content: full });
  await logUsage({
    channel: 'pro', userId, conversationId, action: 'chat_stream', model, success: true,
  });
  await logAiAudit({
    channel: 'pro', actorUserId: userId, action: 'chat_stream',
    entityType: 'ai_conversation', entityId: conversationId, req,
  });
  yield { type: 'done', id: msgId, text: full, model };
};

module.exports = {
  requireProEnabled,
  analyzeSample,
  getSampleContext,
  listAnalysesForSample,
  createConversation,
  updateConversation,
  deleteConversation,
  listConversations,
  getMessages,
  chat,
  chatStream,
};
