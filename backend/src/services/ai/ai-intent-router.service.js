/**
 * Cheap database answers for the portal client.
 * The staff assistant no longer has a path here.
 */
const { query } = require('../../config/database');
const { notDeleted } = require('../../utils/soft-delete-sql');
const {
  classifyIntent, sampleCodeFromText, msgFor, extractTestQuery, normalizeArabic,
} = require('./ai-domain');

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
      ? 'سعر الفحص من عرض الأسعار (شامل الضريبة):'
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

const answerClientSampleStatus = async ({ text, language, customerIds }) => {
  const code = sampleCodeFromText(text);
  if (!code || !customerIds?.length) {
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
};

/**
 * Try to answer without calling the model.
 * @returns {null|{handled,via,content,sources,intent}}
 */
const tryDirectAnswer = async ({
  text,
  channel = 'client',
  language = 'ar',
  customerIds = null,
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
    const ans = await answerPrice({ text, language });
    return { ...ans, intent };
  }
  if (intent === 'sample_status' && channel === 'client') {
    const ans = await answerClientSampleStatus({ text, language, customerIds });
    return { ...ans, intent };
  }
  return null;
};

module.exports = { tryDirectAnswer };
