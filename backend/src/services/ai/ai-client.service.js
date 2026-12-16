const { query } = require('../../config/database');
const { uuidv4 } = require('../../utils/uuid');
const { AppError } = require('../../middleware/errorHandler');
const env = require('../../config/env');
const { getEffectiveSettings } = require('./ai-settings.service');
const { assertWithinLimits, logUsage } = require('./ai-usage.service');
const { createResponse } = require('./ai-engine.service');
const { logAiAudit } = require('./ai-audit.service');
const { notDeleted } = require('../../utils/soft-delete-sql');
const { tryDirectAnswer } = require('./ai-intent-router.service');
const { msgFor } = require('./ai-domain');

const requireClientEnabled = async () => {
  if (!env.features.rarevetAiClient) {
    throw new AppError('RareVet AI Client is disabled', 403, 'AI_CLIENT_DISABLED');
  }
  const settings = await getEffectiveSettings();
  if (!settings.client_enabled) {
    throw new AppError('RareVet AI Client is turned off in settings', 403, 'AI_CLIENT_DISABLED');
  }
  return settings;
};

const assertReportOwned = async (reportId, customerIds) => {
  if (!customerIds?.length) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const owned = await query(
    `SELECT r.id, r.report_number, r.sample_id, r.language, r.is_final,
            s.sample_code, a.animal_code, a.animal_type, a.gender, a.age,
            r.lab_specialist_approved_by, r.vet_approved_by, r.pdf_url
     FROM reports r
     JOIN samples s ON s.id = r.sample_id
     JOIN animals a ON a.id = s.animal_id
     WHERE r.id = $1 AND ${notDeleted('r')} AND ${notDeleted('s')}
       AND s.customer_id = ANY($2::uuid[])
       AND r.pdf_url IS NOT NULL
       AND (
         r.vet_approved_by IS NOT NULL
         OR r.lab_specialist_approved_by IS NOT NULL
         OR r.is_final = true
       )`,
    [reportId, customerIds]
  );
  if (!owned.rows[0]) throw new AppError('Report not found', 404, 'NOT_FOUND');
  return owned.rows[0];
};

const buildApprovedReportFacts = async (reportId, customerIds) => {
  const meta = await assertReportOwned(reportId, customerIds);
  const resultsService = require('../results.service');
  const tests = await query(
    `SELECT st.id AS sample_test_id, t.code, t.name, t.name_ar
     FROM sample_tests st
     JOIN tests t ON t.id = st.test_id
     WHERE st.sample_id = $1 AND st.status IS DISTINCT FROM 'cancelled'`,
    [meta.sample_id]
  );
  const panels = [];
  for (const st of tests.rows) {
    const r = await resultsService.getBySampleTest(st.sample_test_id);
    if (!r?.is_validated && !meta.is_final) continue;
    panels.push({
      test_code: st.code,
      test_name: st.name,
      test_name_ar: st.name_ar,
      values: (r?.values || []).map((v) => ({
        code: v.parameter_code,
        name: v.parameter_name,
        name_ar: v.parameter_name_ar,
        value: v.value,
        unit: v.unit,
        flag: v.flag,
        reference: v.reference
          ? { min: v.reference.min_value ?? v.reference.min, max: v.reference.max_value ?? v.reference.max, text: v.reference.text_reference }
          : null,
      })),
    });
  }
  return {
    report_number: meta.report_number,
    sample_code: meta.sample_code,
    animal: {
      animal_code: meta.animal_code,
      animal_type: meta.animal_type,
      gender: meta.gender,
      age: meta.age,
    },
    panels,
  };
};

const listPublicPrices = async () => {
  const result = await query(
    `SELECT t.code, t.name, t.name_ar, t.price, tc.name AS category, tc.name_ar AS category_ar
     FROM tests t
     LEFT JOIN test_categories tc ON tc.id = t.category_id
     WHERE t.is_active = true
     ORDER BY tc.sort_order NULLS LAST, t.name
     LIMIT 300`
  );
  return result.rows.map((r) => ({
    code: r.code,
    name: r.name,
    name_ar: r.name_ar,
    price: parseFloat(r.price || 0),
    category: r.category,
    category_ar: r.category_ar,
  }));
};

const explainReport = async (reportId, customerIds, { language = 'ar' } = {}, req = null) => {
  const settings = await requireClientEnabled();
  const customerId = customerIds[0] || null;
  await assertWithinLimits({ channel: 'client', customerId });

  const facts = await buildApprovedReportFacts(reportId, customerIds);
  const prices = await listPublicPrices();

  let result;
  try {
    result = await createResponse({
      system: settings.client_system_prompt,
      user: JSON.stringify({
        language,
        task: 'Explain approved lab results simply for the animal owner. No drug doses. Suggest seeing a veterinarian for abnormal findings.',
        approved_report_facts: facts,
        available_tests_sample: prices.slice(0, 80),
      }),
      model: settings.model,
    });
  } catch (err) {
    await logUsage({
      channel: 'client', customerId, action: 'explain_report',
      model: settings.model, success: false, errorCode: err.code || 'AI_ERROR',
    });
    throw err;
  }

  await logUsage({
    channel: 'client',
    customerId,
    action: 'explain_report',
    model: result.model,
    promptTokens: result.usage.prompt_tokens,
    completionTokens: result.usage.completion_tokens,
  });
  await logAiAudit({
    channel: 'client',
    actorCustomerId: customerId,
    action: 'explain_report',
    entityType: 'report',
    entityId: reportId,
    req,
  });

  return { content: result.text, model: result.model, report_number: facts.report_number };
};

const createConversation = async ({ customerId, reportId = null, language = 'ar' }) => {
  await requireClientEnabled();
  const id = uuidv4();
  await query(
    `INSERT INTO ai_conversations (id, channel, customer_id, report_id, title, language)
     VALUES ($1, 'client', $2, $3, $4, $5)`,
    [id, customerId, reportId, 'RareVet AI Client', language]
  );
  return { id, channel: 'client', customer_id: customerId, report_id: reportId, language };
};

const chat = async (conversationId, customerIds, message, { language = 'ar' } = {}, req = null) => {
  const settings = await requireClientEnabled();
  const customerId = customerIds[0];

  const conv = await query(
    `SELECT * FROM ai_conversations
     WHERE id = $1 AND channel = 'client' AND customer_id = ANY($2::uuid[])`,
    [conversationId, customerIds]
  );
  if (!conv.rows[0]) throw new AppError('Conversation not found', 404, 'NOT_FOUND');

  const text = String(message || '').trim().slice(0, 2000);
  if (!text) throw new AppError('Message required', 400, 'VALIDATION_ERROR');

  await query(
    `INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'user', $2)`,
    [conversationId, text]
  );

  const direct = await tryDirectAnswer({
    text,
    channel: 'client',
    language,
    customerIds,
  });
  if (direct?.handled) {
    const msgId = uuidv4();
    await query(
      `INSERT INTO ai_messages (id, conversation_id, role, content, structured_json)
       VALUES ($1,$2,'assistant',$3,$4)`,
      [msgId, conversationId, direct.content, JSON.stringify({ sources: direct.sources || [], via: direct.via })]
    );
    await query(`UPDATE ai_conversations SET updated_at = NOW() WHERE id = $1`, [conversationId]);
    await logUsage({
      channel: 'client', customerId, conversationId,
      action: `chat_direct_${direct.via || 'policy'}`, model: 'none',
    });
    return {
      id: msgId, role: 'assistant', content: direct.content,
      model: null, via: direct.via, sources: direct.sources || [],
    };
  }

  await assertWithinLimits({ channel: 'client', customerId });

  let facts = null;
  if (conv.rows[0].report_id) {
    try {
      facts = await buildApprovedReportFacts(conv.rows[0].report_id, customerIds);
    } catch {
      facts = null;
    }
  }
  if (!facts) {
    const msgId = uuidv4();
    const content = msgFor('insufficient', language);
    await query(
      `INSERT INTO ai_messages (id, conversation_id, role, content) VALUES ($1,$2,'assistant',$3)`,
      [msgId, conversationId, content]
    );
    await query(`UPDATE ai_conversations SET updated_at = NOW() WHERE id = $1`, [conversationId]);
    return { id: msgId, role: 'assistant', content, model: null, via: 'policy', sources: [] };
  }

  const prices = await listPublicPrices();

  let result;
  try {
    result = await createResponse({
      system: settings.client_system_prompt,
      user: JSON.stringify({
        language,
        user_message: text,
        approved_report_facts: facts,
        available_tests_sample: prices.slice(0, 40),
        rules: [
          'Domain-restricted veterinary lab only',
          'No access to other customers',
          'No unapproved results',
          'No internal finances or SOPs',
          'No drug prescriptions or doses',
          'No internet',
        ],
      }),
      model: settings.model,
    });
  } catch (err) {
    await logUsage({
      channel: 'client', customerId, conversationId, action: 'chat',
      model: settings.model, success: false, errorCode: err.code || 'AI_ERROR',
    });
    throw err;
  }

  const msgId = uuidv4();
  await query(
    `INSERT INTO ai_messages (id, conversation_id, role, content, prompt_tokens, completion_tokens)
     VALUES ($1,$2,'assistant',$3,$4,$5)`,
    [msgId, conversationId, result.text, result.usage.prompt_tokens, result.usage.completion_tokens]
  );
  await query(`UPDATE ai_conversations SET updated_at = NOW() WHERE id = $1`, [conversationId]);
  await logUsage({
    channel: 'client', customerId, conversationId, action: 'chat',
    model: result.model,
    promptTokens: result.usage.prompt_tokens,
    completionTokens: result.usage.completion_tokens,
  });
  await logAiAudit({
    channel: 'client', actorCustomerId: customerId, action: 'chat',
    entityType: 'ai_conversation', entityId: conversationId, req,
  });

  return { id: msgId, role: 'assistant', content: result.text, model: result.model, via: 'ai' };
};

const listConversations = async (customerIds) => {
  const result = await query(
    `SELECT id, title, report_id, language, created_at, updated_at
     FROM ai_conversations
     WHERE channel = 'client' AND customer_id = ANY($1::uuid[])
     ORDER BY updated_at DESC
     LIMIT 30`,
    [customerIds]
  );
  return result.rows;
};

const getMessages = async (conversationId, customerIds) => {
  const conv = await query(
    `SELECT * FROM ai_conversations
     WHERE id = $1 AND channel = 'client' AND customer_id = ANY($2::uuid[])`,
    [conversationId, customerIds]
  );
  if (!conv.rows[0]) throw new AppError('Conversation not found', 404, 'NOT_FOUND');
  const msgs = await query(
    `SELECT id, role, content, created_at FROM ai_messages
     WHERE conversation_id = $1 ORDER BY created_at ASC`,
    [conversationId]
  );
  return { conversation: conv.rows[0], messages: msgs.rows };
};

module.exports = {
  requireClientEnabled,
  explainReport,
  createConversation,
  chat,
  listConversations,
  getMessages,
  listPublicPrices,
};
