/**
 * Cheap DB answers for simple intents — no OpenAI call.
 */
const { query } = require('../../config/database');
const { notDeleted } = require('../../utils/soft-delete-sql');
const { classifyIntent, sampleCodeFromText, msgFor, extractCustomerName, normalizeArabic } = require('./ai-domain');
const toolsPro = require('./ai-tools-pro');
const toolsClient = require('./ai-tools-client');

const formatPrices = (rows, language = 'ar') => {
  const ar = String(language).startsWith('ar');
  if (!rows.length) return msgFor('insufficient', language);
  const lines = rows.slice(0, 40).map((r) => {
    const name = ar ? (r.name_ar || r.name) : (r.name || r.name_ar);
    return `- ${r.code}: ${name} — ${Number(r.price || 0).toFixed(2)}`;
  });
  return (ar ? 'أسعار الفحوصات (من كتالوج المختبر):\n' : 'Test prices (from lab catalog):\n') + lines.join('\n');
};

const answerPrice = async ({ channel, language }) => {
  const rows = channel === 'client'
    ? await toolsClient.listPublicPrices()
    : await toolsPro.getCatalogPrices({ limit: 80 });
  return {
    handled: true,
    via: 'db',
    content: formatPrices(rows, language),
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
    const ans = await answerPrice({ channel, language });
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
