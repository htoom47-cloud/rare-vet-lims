/**
 * Cheap DB answers for simple intents — no OpenAI call.
 */
const { query } = require('../../config/database');
const { notDeleted } = require('../../utils/soft-delete-sql');
const { classifyIntent, sampleCodeFromText, msgFor, extractCustomerName, extractTestQuery, normalizeArabic, isChoice } = require('./ai-domain');
const { answerStaffLookup, answerSampleByCode } = require('./ai-lims-query.service');
const { answerWithAgent } = require('./ai-agent.service');
const { countDailySamples, countReportsPendingApproval } = require('../dashboard.service');

const money = (value) => `SAR ${Number(value || 0).toFixed(2)}`;

const findCatalogMatches = async (needle) => {
  const clean = String(needle || '').replace(/[\\%_]/g, '').trim();
  if (!clean) return [];
  const norm = normalizeArabic(clean);
  const like = `%${norm}%`;
  const code = clean.toUpperCase();
  const tests = await query(
    `SELECT t.code,
            COALESCE(NULLIF(t.name_ar, ''), t.name) AS label_ar,
            COALESCE(NULLIF(t.name, ''), t.name_ar) AS label_en,
            t.price
     FROM tests t
     WHERE t.is_active = true
       AND (
         UPPER(t.code) = $1
         OR translate(COALESCE(t.name_ar, ''), 'أإآىة', 'ااايه') ILIKE $2
         OR translate(COALESCE(t.name, ''), 'أإآىة', 'ااايه') ILIKE $2
         OR UPPER(t.code) LIKE $3
       )
     ORDER BY CASE WHEN UPPER(t.code) = $1 THEN 0 ELSE 1 END,
              LENGTH(COALESCE(t.name_ar, t.name, t.code))
     LIMIT 5`,
    [code, like, `%${code}%`]
  );
  const exact = tests.rows.filter((row) => String(row.code || '').toUpperCase() === code);
  if (exact.length) return exact.map((row) => ({ ...row, kind: 'test' }));
  if (tests.rows.length) return tests.rows.map((row) => ({ ...row, kind: 'test' }));

  const packages = await query(
    `SELECT NULL::text AS code,
            COALESCE(NULLIF(name_ar, ''), name) AS label_ar,
            COALESCE(NULLIF(name, ''), name_ar) AS label_en,
            price
     FROM packages
     WHERE is_active = true
       AND (
         translate(COALESCE(name_ar, ''), 'أإآىة', 'ااايه') ILIKE $1
         OR translate(COALESCE(name, ''), 'أإآىة', 'ااايه') ILIKE $1
       )
     ORDER BY LENGTH(COALESCE(name_ar, name))
     LIMIT 5`,
    [like]
  );
  return packages.rows.map((row) => ({ ...row, kind: 'package' }));
};

const answerPrice = async ({ text, language }) => {
  const ar = String(language).startsWith('ar');
  const needle = extractTestQuery(text);
  if (!needle) {
    return {
      handled: true,
      via: 'db',
      content: ar
        ? 'اكتب اسم الفحص أو رمزه. مثال: كم سعر فحص البروسيلا'
        : 'Name the test or its code. Example: price of CBC',
      sources: [{ type: 'lims_catalog', title: 'tests.price' }],
    };
  }
  const rows = await findCatalogMatches(needle);
  if (!rows.length) {
    return {
      handled: true,
      via: 'db',
      content: ar
        ? `لا يوجد فحص باسم «${needle}» في عرض الأسعار.`
        : `No test named “${needle}” is on the price list.`,
      sources: [{ type: 'lims_catalog', title: 'tests.price' }],
    };
  }
  const lines = rows.map((row) => {
    const name = ar ? (row.label_ar || row.label_en) : (row.label_en || row.label_ar);
    const code = row.code ? `${row.code}: ` : '';
    return `- ${code}${name} — ${money(row.price)}`;
  });
  const header = rows.length === 1
    ? (ar
      ? `سعر الفحص من عرض الأسعار (شامل الضريبة):`
      : 'Price from the price list (VAT included):')
    : (ar
      ? `فحوصات مطابقة في عرض الأسعار (${rows.length}):`
      : `Matching price-list items (${rows.length}):`);
  return {
    handled: true,
    via: 'db',
    content: `${header}\n${lines.join('\n')}`,
    sources: [{ type: 'lims_catalog', title: 'tests.price' }],
  };
};

const answerSampleStatus = async ({ text, channel, language, customerIds, userPermissions }) => {
  const code = sampleCodeFromText(text);
  if (!code) {
    return {
      handled: true,
      via: 'db',
      content: msgFor('insufficient', language),
      sources: [],
    };
  }
  if (channel === 'client') {
    if (!customerIds?.length) {
      return { handled: true, via: 'db', content: msgFor('insufficient', language), sources: [] };
    }
    const result = await query(
      `SELECT s.sample_code, s.status, s.created_at
       FROM samples s
       WHERE ${notDeleted('s')}
         AND (UPPER(s.sample_code) = $1 OR UPPER(COALESCE(s.barcode,'')) = $1)
         AND s.customer_id = ANY($2::uuid[])
       LIMIT 1`,
      [code, customerIds]
    );
    if (!result.rows[0]) {
      return { handled: true, via: 'db', content: msgFor('insufficient', language), sources: [] };
    }
    const row = result.rows[0];
    const ar = String(language).startsWith('ar');
    return {
      handled: true,
      via: 'db',
      content: ar
        ? `حالة العينة ${row.sample_code}: ${row.status}`
        : `Sample ${row.sample_code} status: ${row.status}`,
      sources: [{ type: 'lims_sample', title: row.sample_code }],
    };
  }
  // Pro — requires samples.view (caller must pass)
  if (userPermissions && !userPermissions.includes('samples.view') && !userPermissions.includes('results.view')) {
    return { handled: true, via: 'db', content: msgFor('insufficient', language), sources: [] };
  }
  const result = await query(
    `SELECT s.id, s.sample_code, s.status, s.barcode, s.created_at, s.received_date
     FROM samples s
     WHERE ${notDeleted('s')}
       AND (UPPER(s.sample_code) = $1 OR UPPER(COALESCE(s.barcode,'')) = $1)
     LIMIT 1`,
    [code]
  );
  if (!result.rows[0]) {
    return { handled: true, via: 'db', content: msgFor('insufficient', language), sources: [] };
  }
  const row = result.rows[0];
  const ar = String(language).startsWith('ar');
  return {
    handled: true,
    via: 'db',
    content: ar
      ? `حالة العينة ${row.sample_code}: ${row.status}`
      : `Sample ${row.sample_code} status: ${row.status}`,
    sources: [{ type: 'lims_sample', title: row.sample_code }],
  };
};

const STATUS_AR = {
  pending: 'معلق',
  received: 'مستلم',
  running: 'قيد التشغيل',
  completed: 'مكتمل',
  rejected: 'مرفوض',
  archived: 'مؤرشف',
  cancelled: 'ملغى',
};

const canViewAdminDashboard = (userPermissions, userRole) => {
  if (userRole === 'admin') return true;
  const perms = Array.isArray(userPermissions) ? userPermissions : [];
  return perms.includes('dashboard.admin');
};

const answerOpsCount = async ({ kind, language, userPermissions, userRole }) => {
  const ar = String(language).startsWith('ar');
  if (!canViewAdminDashboard(userPermissions, userRole)) {
    return { handled: true, via: 'db', content: msgFor('insufficient', language), sources: [] };
  }
  if (kind === 'today') {
    const count = await countDailySamples();
    return {
      handled: true,
      via: 'db',
      content: ar
        ? `عينات اليوم في لوحة التحكم: ${count}. العدد حسب تاريخ تسجيل العينة بتوقيت الرياض.`
        : `Today's samples on the dashboard: ${count}. Counted by registration time in Asia/Riyadh.`,
      sources: [{ type: 'lims_dashboard', title: 'daily_samples' }],
    };
  }
  const count = await countReportsPendingApproval();
  return {
    handled: true,
    via: 'db',
    content: ar
      ? `التقارير بانتظار الاعتماد في لوحة التحكم: ${count}. نفس البطاقة: تقرير له ملف، ولم يعتمده الأخصائي أو الطبيب، وليس نهائياً.`
      : `Reports pending approval on the dashboard: ${count}. A report with a file, not yet approved by the specialist or veterinarian, and not final.`,
    sources: [{ type: 'lims_dashboard', title: 'pending_approval' }],
  };
};

const canViewSamples = (userPermissions, userRole) => {
  if (userRole === 'admin') return true;
  const perms = Array.isArray(userPermissions) ? userPermissions : [];
  return perms.includes('samples.view') || perms.includes('results.view');
};

const likeToken = (token) => `%${String(token).replace(/[\\%_]/g, '')}%`;

const answerCustomerSamples = async ({ text, language, userPermissions, userRole }) => {
  const ar = String(language).startsWith('ar');
  if (!canViewSamples(userPermissions, userRole)) {
    return { handled: true, via: 'db', content: msgFor('insufficient', language), sources: [] };
  }
  const name = extractCustomerName(text);
  const tokens = normalizeArabic(name).split(' ').filter((part) => part.length >= 2).slice(0, 4);
  if (!tokens.length) {
    return {
      handled: true,
      via: 'db',
      content: ar
        ? 'اكتب اسم العميل مع السؤال. مثال: كم عدد عينات عبدالعزيز إبراهيم'
        : 'Include the customer name. Example: how many samples for Abdulaziz Ibrahim',
      sources: [],
    };
  }

  const params = [];
  const tokenMatch = (columnExpr) => tokens.map((tok) => {
    params.push(likeToken(tok));
    return `${columnExpr} ILIKE $${params.length}`;
  }).join(' AND ');
  const nameExpr = (col) => `translate(COALESCE(${col}, ''), 'أإآىة', 'ااايه')`;
  const found = await query(
    `SELECT c.id,
            COALESCE(NULLIF(c.full_name_ar, ''), c.full_name) AS name,
            COUNT(s.id)::int AS sample_count
     FROM customers c
     LEFT JOIN samples s ON s.customer_id = c.id AND s.deleted_at IS NULL
     WHERE c.is_active = true AND c.deleted_at IS NULL
       AND (
         (${tokenMatch(nameExpr('c.full_name'))})
         OR (${tokenMatch(nameExpr('c.full_name_ar'))})
       )
     GROUP BY c.id, c.full_name, c.full_name_ar
     ORDER BY sample_count DESC, name
     LIMIT 5`,
    params
  );
  if (!found.rows.length) {
    return {
      handled: true,
      via: 'db',
      content: ar
        ? 'لا يوجد عميل مطابق لهذا الاسم في سجلات المختبر.'
        : 'No customer with this name is in the lab records.',
      sources: [{ type: 'lims_customers', title: 'customers' }],
    };
  }

  const ids = found.rows.map((row) => row.id);
  const statuses = await query(
    `SELECT customer_id, status, COUNT(*)::int AS n
     FROM samples
     WHERE deleted_at IS NULL AND customer_id = ANY($1::uuid[])
     GROUP BY customer_id, status
     ORDER BY status`,
    [ids]
  );
  const byCustomer = new Map();
  for (const row of statuses.rows) {
    const list = byCustomer.get(row.customer_id) || [];
    const label = ar ? (STATUS_AR[row.status] || row.status) : row.status;
    list.push(`${label} ${row.n}`);
    byCustomer.set(row.customer_id, list);
  }

  const lines = found.rows.map((row) => {
    const breakdown = (byCustomer.get(row.id) || []).join(ar ? '، ' : ', ');
    const countLabel = ar ? `${row.sample_count} عينة` : `${row.sample_count} samples`;
    return breakdown ? `- ${row.name}: ${countLabel} (${breakdown})` : `- ${row.name}: ${countLabel}`;
  });
  const header = ar
    ? `عملاء مطابقون في سجل المختبر (${found.rows.length}):`
    : `Matching lab customers (${found.rows.length}):`;
  return {
    handled: true,
    via: 'db',
    content: `${header}\n${lines.join('\n')}`,
    sources: [{ type: 'lims_customers', title: 'customers.samples' }],
  };
};

const answerReference = async ({ text, language }) => {
  const codeMatch = String(text).match(/\b([A-Z]{2,}[A-Z0-9_-]{1,})\b/);
  const needle = codeMatch ? codeMatch[1] : String(text).trim().slice(0, 40);
  const result = await query(
    `SELECT tp.code, tp.name, tp.name_ar, tp.unit,
            tr.min_value, tr.max_value, tr.text_reference, tr.animal_type
     FROM test_reference_ranges tr
     JOIN test_parameters tp ON tp.id = tr.parameter_id
     WHERE tp.code ILIKE $1 OR tp.name ILIKE $1 OR COALESCE(tp.name_ar,'') ILIKE $1
     ORDER BY tr.updated_at DESC NULLS LAST
     LIMIT 15`,
    [`%${needle}%`]
  );
  if (!result.rows.length) {
    return { handled: true, via: 'db', content: msgFor('insufficient', language), sources: [] };
  }
  const ar = String(language).startsWith('ar');
  const lines = result.rows.map((r) => {
    const name = ar ? (r.name_ar || r.name) : r.name;
    const range = r.text_reference
      || `${r.min_value ?? '—'} – ${r.max_value ?? '—'} ${r.unit || ''}`.trim();
    return `- ${r.code} (${name}) [${r.animal_type || '—'}]: ${range}`;
  });
  return {
    handled: true,
    via: 'db',
    content: (ar ? 'القيم المرجعية من LIMS Admin:\n' : 'Reference ranges from LIMS Admin:\n') + lines.join('\n'),
    sources: [{ type: 'lims_reference_ranges', title: 'reference_ranges' }],
  };
};

/**
 * Try to answer without calling the model.
 * @returns {null|{handled,via,content,sources,intent}}
 */
const tryDirectAnswer = async ({
  text,
  channel = 'pro',
  language = 'ar',
  customerIds = null,
  userPermissions = null,
  userRole = null,
  conversationId = null,
  userId = null,
  allowModel,
}) => {
  const intent = classifyIntent(text, { channel });
  if (intent === 'out_of_scope' || intent === 'jailbreak' || intent === 'drug_blocked') {
    return {
      handled: true,
      via: 'policy',
      intent,
      content: msgFor('out_of_scope', language),
      sources: [],
    };
  }
  if (intent === 'price') {
    const ans = await answerPrice({ text, channel, language });
    return { ...ans, intent };
  }
  if (intent === 'ops_today_samples' && channel === 'pro') {
    const ans = await answerOpsCount({ kind: 'today', language, userPermissions, userRole });
    return { ...ans, intent };
  }
  if (intent === 'ops_pending_reports' && channel === 'pro') {
    const ans = await answerOpsCount({ kind: 'pending', language, userPermissions, userRole });
    return { ...ans, intent };
  }
  if (intent === 'sample_status') {
    const ans = await answerSampleStatus({ text, channel, language, customerIds, userPermissions });
    return { ...ans, intent };
  }
  if (intent === 'reference' && channel === 'pro') {
    const ans = await answerReference({ text, language });
    return { ...ans, intent };
  }
  if (channel === 'pro' && (intent === 'staff_lookup' || intent === 'staff_forbidden' || intent === 'customer_samples' || isChoice(text))) {
    let ans = await answerWithAgent({
      text,
      intent,
      channel,
      language,
      userPermissions,
      userRole,
      conversationId,
      allowModel,
    });
    if (!ans) {
      ans = await answerStaffLookup({
        text,
        intent,
        language,
        userPermissions,
        userRole,
        conversationId,
      });
    }
    if (ans?.rememberCustomerId && conversationId) {
      const params = [conversationId, ans.rememberCustomerId];
      let owner = '';
      if (userId) {
        params.push(userId);
        owner = ` AND user_id = $${params.length}`;
      }
      await query(
        `UPDATE ai_conversations SET customer_id = $2, updated_at = NOW()
         WHERE id = $1 AND channel = 'pro'${owner}`,
        params
      );
    }
    if (ans) return { ...ans, intent: ans.intent || intent };
  }
  if (intent === 'sample_status' && channel === 'pro') {
    const ans = await answerSampleByCode({ text, language, userPermissions, userRole });
    if (ans?.rememberCustomerId && conversationId) {
      const params = [conversationId, ans.rememberCustomerId];
      let owner = '';
      if (userId) {
        params.push(userId);
        owner = ` AND user_id = $${params.length}`;
      }
      await query(
        `UPDATE ai_conversations SET customer_id = $2, updated_at = NOW()
         WHERE id = $1 AND channel = 'pro'${owner}`,
        params
      );
    }
    if (ans) return { ...ans, intent };
  }
  if (intent === 'interpret' && channel === 'pro') {
    const ans = await answerWithAgent({
      text,
      intent,
      channel,
      language,
      userPermissions,
      userRole,
      conversationId,
      allowModel,
    });
    if (ans?.handled) {
      if (ans.rememberCustomerId && conversationId) {
        const params = [conversationId, ans.rememberCustomerId];
        let owner = '';
        if (userId) {
          params.push(userId);
          owner = ` AND user_id = $${params.length}`;
        }
        await query(
          `UPDATE ai_conversations SET customer_id = $2, updated_at = NOW()
           WHERE id = $1 AND channel = 'pro'${owner}`,
          params
        );
      }
      return { ...ans, intent: ans.intent || intent };
    }
  }
  if (intent === 'customer_samples' && channel === 'pro') {
    const ans = await answerCustomerSamples({ text, language, userPermissions, userRole });
    return { ...ans, intent };
  }
  return null;
};

module.exports = {
  tryDirectAnswer,
  classifyIntent,
};
