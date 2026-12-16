/**
 * Read-only Kahilan tools. Each tool calls an existing LIMS service or a
 * select already used by that service. The model never supplies SQL.
 */
const { query } = require('../../config/database');
const { notDeleted } = require('../../utils/soft-delete-sql');
const { getCustomerStatement, getRevenueSummary } = require('../accounting.service');
const { countDailySamples, countReportsPendingApproval } = require('../dashboard.service');
const inventory = require('../inventory.service');
const devices = require('../devices.service');
const { getRecentQcSummary } = require('./ai-tools-pro');
const { buildStatementView, methodLabel } = require('./ai-statement-view');
const { loadStatementDocument } = require('../customer-statement-document.service');
const {
  sampleSummary,
  findCustomers,
  customerById,
  animalSummary,
  displayName,
} = require('./ai-lims-query.service');
const { normalizeArabic } = require('./ai-domain');
const { TOOL_NAMES } = require('./ai-agent-plan');

const sar = (value) => `SAR ${Number(value || 0).toFixed(2)}`;

const cache = new Map();
const remember = async (key, ttlMs, load) => {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = await load();
  cache.set(key, { until: Date.now() + ttlMs, value });
  return value;
};

const allow = (ctx, code) => ctx?.userRole === 'admin' || (ctx?.userPermissions || []).includes(code);
const allowAny = (ctx, codes) => ctx?.userRole === 'admin' || codes.some((code) => allow(ctx, code));

const moneyCards = (summary) => ([
  { label: 'المدفوعات', value: sar(summary.total_paid) },
  { label: 'المستحق', value: sar(summary.balance_due) },
  { label: 'الفواتير', value: sar(summary.total_invoiced) },
]);

const statementOf = async (customerId) => getCustomerStatement(customerId);

const countCustomerSamples = async ({ customerId, period }) => {
  const summary = await sampleSummary(customerId, { period: period || null, status: null, ar: true });
  return {
    count: summary.count,
    text: summary.text,
    table: summary.table,
    cards: [{ label: 'العينات', value: String(summary.count) }],
  };
};

const searchCustomers = async ({ name, phone }) => {
  const rows = await findCustomers({ name, phone });
  return {
    customers: rows.map((row) => ({
      id: row.id,
      name: displayName(row),
      city: row.city || '',
    })),
    text: rows.length
      ? rows.map((row, index) => `${index + 1}. ${displayName(row)}`).join('\n')
      : 'لا يوجد عميل مطابق في سجلات المختبر.',
  };
};

const getCustomerSummary = async ({ customerId }, ctx) => {
  const customer = await customerById(customerId);
  if (!customer) return { text: 'لا يوجد عميل مطابق في سجلات المختبر.' };
  const samples = await sampleSummary(customerId, { period: null, status: null, ar: true });
  const lines = [displayName(customer), `العينات: ${samples.count}`];
  const cards = [{ label: 'العينات', value: String(samples.count) }];
  if (allow(ctx, 'billing.view')) {
    const statement = await statementOf(customerId);
    lines.push(`المستحق: ${sar(statement.summary.balance_due)}`);
    cards.push({ label: 'المستحق', value: sar(statement.summary.balance_due) });
  }
  return { text: lines.join('\n'), cards, customerId };
};

const getCustomerSamples = async (args) => countCustomerSamples(args);

const getCustomerAnimals = async ({ customerId }) => {
  const block = await animalSummary(customerId, true);
  return {
    count: block.count,
    text: block.text,
    cards: [{ label: 'الحيوانات', value: String(block.count) }],
    animals: (block.rows || []).map((row) => ({
      id: row.id,
      code: row.animal_code,
      type: row.animal_type,
      name: row.name_tag,
    })),
  };
};

const getCustomerBalance = async ({ customerId }) => {
  const statement = await statementOf(customerId);
  const summary = statement.summary;
  return {
    summary,
    text: `المستحق: ${sar(summary.balance_due)}\nالرصيد الدائن: ${sar(summary.store_credit_balance)}`,
    cards: [
      { label: 'المستحق', value: sar(summary.balance_due) },
      { label: 'الرصيد الدائن', value: sar(summary.store_credit_balance) },
    ],
  };
};

const getCustomerPayments = async ({ customerId, period }) => {
  const statement = await statementOf(customerId);
  const view = buildStatementView(statement, period || null);
  const lines = [`إجمالي المدفوعات: ${sar(statement.summary.total_paid)}`];
  if (view.payments_capped) lines.push('المدفوعات المعروضة هي آخر 50 دفعة كما يعيدها كشف الحساب في النظام.');
  const methods = view.methods
    .map((row) => `${methodLabel(row.method, true)} ${sar(row.amount)} (${row.count})`)
    .join('، ');
  if (methods) lines.push(`طرق الدفع: ${methods}`);
  return {
    summary: statement.summary,
    text: lines.join('\n'),
    cards: [{ label: 'المدفوعات', value: sar(statement.summary.total_paid) }],
  };
};

const getCustomerInvoices = async ({ customerId }) => {
  const statement = await statementOf(customerId);
  const view = buildStatementView(statement, null);
  return {
    summary: statement.summary,
    text: [
      `إجمالي الفواتير: ${sar(statement.summary.total_invoiced)}`,
      `فواتير مسددة: ${view.invoice_counts.settled}`,
      `فواتير غير مسددة: ${view.invoice_counts.open}`,
    ].join('\n'),
    cards: moneyCards(statement.summary),
  };
};

const getCustomerStatementTool = async ({ customerId, period }) => {
  const statement = await statementOf(customerId);
  const view = await loadStatementDocument(customerId, period || null);
  const side = view.summary.side === 'credit' ? 'له' : view.summary.side === 'due' ? 'عليه' : 'مسدد';
  return {
    summary: statement.summary,
    view,
    text: [
      `المستحق: ${sar(statement.summary.balance_due)}`,
      `إجمالي المدفوعات: ${sar(statement.summary.total_paid)}`,
      `عدد العينات: ${view.summary.samples || 0}`,
      `قيمة الفحوصات: ${sar(view.summary.charges)}`,
      `المدفوعات المستلمة: ${sar(view.summary.receipts)}`,
      `الرصيد: ${sar(Math.abs(view.summary.closing || 0))} ${side}`,
    ].join('\n'),
    cards: moneyCards(statement.summary),
  };
};

const resultRows = async (whereSql, params) => query(
  `SELECT s.id AS sample_id, s.sample_code, s.animal_id, rv.value, rv.flag,
          tp.name, tp.name_ar, tp.unit, r.created_at
   FROM result_values rv
   JOIN results r ON r.id = rv.result_id
   JOIN sample_tests st ON st.id = r.sample_test_id
   JOIN samples s ON s.id = st.sample_id
   JOIN test_parameters tp ON tp.id = rv.parameter_id
   WHERE ${whereSql} AND ${notDeleted('s')} AND r.is_validated = true
   ORDER BY r.created_at DESC
   LIMIT 40`,
  params
);

const presentResults = (rows) => {
  if (!rows.length) return { text: 'لا توجد نتائج معتمدة.', table: null, values: [] };
  const table = {
    columns: ['العينة', 'الفحص', 'النتيجة', 'الوحدة'],
    rows: rows.map((row) => [row.sample_code, row.name_ar || row.name, String(row.value ?? '—'), row.unit || '']),
  };
  const lines = rows.slice(0, 12).map((row) => {
    const name = row.name_ar || row.name;
    return `- ${row.sample_code} ${name}: ${row.value ?? '—'} ${row.unit || ''}`.trim();
  });
  return {
    text: `آخر النتائج المعتمدة:\n${lines.join('\n')}`,
    table,
    values: rows.map((row) => String(row.value ?? '')),
  };
};

const getSampleResults = async ({ sampleCode, customerId }) => {
  if (sampleCode) {
    const rows = await resultRows(
      '(UPPER(s.sample_code) = $1 OR UPPER(COALESCE(s.barcode, \'\')) = $1)',
      [String(sampleCode).toUpperCase()]
    );
    return presentResults(rows.rows);
  }
  if (!customerId) return { text: 'اكتب رقم العينة أو اسم العميل.' };
  const rows = await resultRows('s.customer_id = $1', [customerId]);
  return presentResults(rows.rows);
};

const compareAnimalResults = async ({ customerId, text = '' }) => {
  if (!customerId) return { text: 'اكتب اسم العميل قبل مقارنة نتائج الحيوان.' };
  const animals = await query(
    `SELECT a.id, a.animal_code, a.animal_type, a.name_tag
     FROM animals a
     WHERE a.owner_id = $1 AND ${notDeleted('a')}
     ORDER BY a.created_at DESC
     LIMIT 20`,
    [customerId]
  );
  if (!animals.rows.length) return { text: 'لا يوجد حيوان مسجل لهذا العميل.', animals: [] };
  const mentioned = animals.rows.filter((row) => {
    const code = String(row.animal_code || '');
    const tag = String(row.name_tag || '');
    return (code && text.includes(code)) || (tag && text.includes(tag));
  });
  const chosen = mentioned.length === 1 ? mentioned : (animals.rows.length === 1 ? animals.rows : []);
  if (!chosen.length) {
    const lines = animals.rows.map((row) => `- ${row.animal_code || '—'} ${row.animal_type || ''} ${row.name_tag || ''}`.trim());
    return {
      ambiguous: true,
      text: `يوجد أكثر من حيوان. اكتب رقم الحيوان مع السؤال.\n${lines.join('\n')}`,
      animals: animals.rows.map((row) => ({ id: row.id, code: row.animal_code })),
    };
  }
  const animal = chosen[0];
  const rows = await resultRows('s.animal_id = $1', [animal.id]);
  const grouped = new Map();
  for (const row of rows.rows) {
    const key = row.name_ar || row.name || '';
    const list = grouped.get(key) || [];
    if (list.length < 2) list.push(row);
    grouped.set(key, list);
  }
  const tableRows = [];
  for (const [name, list] of grouped) {
    if (list.length < 2) continue;
    tableRows.push([
      name,
      `${list[0].value ?? '—'} ${list[0].unit || ''}`.trim(),
      list[0].sample_code,
      `${list[1].value ?? '—'} ${list[1].unit || ''}`.trim(),
      list[1].sample_code,
    ]);
  }
  if (!tableRows.length) {
    return {
      text: `لا توجد نتيجتان معتمدتان للمقارنة للحيوان ${animal.animal_code || ''}.`.trim(),
      animalId: animal.id,
    };
  }
  return {
    animalId: animal.id,
    text: `مقارنة نتائج ${animal.animal_code || animal.name_tag || 'الحيوان'} من القيم المعتمدة.`,
    table: {
      columns: ['الفحص', 'الأحدث', 'عينتها', 'السابق', 'عينتها'],
      rows: tableRows,
    },
    values: rows.rows.map((row) => String(row.value ?? '')),
  };
};

const getDashboardStatistics = async () => remember('dashboard', 30000, async () => {
  const [daily, pending, statuses] = await Promise.all([
    countDailySamples(),
    countReportsPendingApproval(),
    query(
      `SELECT status, COUNT(*)::int AS n
       FROM samples s
       WHERE ${notDeleted('s')}
       GROUP BY status
       ORDER BY status`
    ),
  ]);
  const statusAr = {
    pending: 'معلق', received: 'مستلم', running: 'قيد التشغيل', completed: 'مكتمل',
    rejected: 'مرفوض', archived: 'مؤرشف', cancelled: 'ملغى',
  };
  const points = statuses.rows.map((row) => ({
    label: statusAr[row.status] || row.status,
    value: row.n,
  }));
  return {
    daily,
    pending,
    text: `عينات اليوم: ${daily}\nالتقارير بانتظار الاعتماد: ${pending}`,
    cards: [
      { label: 'عينات اليوم', value: String(daily) },
      { label: 'بانتظار الاعتماد', value: String(pending) },
    ],
    chart: { title: 'حالات العينات', points },
  };
});

const getPendingReports = async () => {
  const count = await countReportsPendingApproval();
  return {
    count,
    text: `التقارير بانتظار الاعتماد: ${count}`,
    cards: [{ label: 'بانتظار الاعتماد', value: String(count) }],
  };
};

const getTestPrice = async ({ testQuery }) => {
  const needle = String(testQuery || '').trim();
  if (!needle) return { text: 'اكتب اسم الفحص أو رمزه.' };
  const key = `price:${normalizeArabic(needle).toLowerCase()}`;
  return remember(key, 300000, async () => {
    const like = `%${normalizeArabic(needle)}%`;
    const code = needle.toUpperCase();
    const tests = await query(
      `SELECT t.code,
              COALESCE(NULLIF(t.name_ar, ''), t.name) AS label_ar,
              t.price
       FROM tests t
       WHERE t.is_active = true
         AND (
           UPPER(t.code) = $1
           OR translate(COALESCE(t.name_ar, ''), 'أإآىة', 'ااايه') ILIKE $2
           OR translate(COALESCE(t.name, ''), 'أإآىة', 'ااايه') ILIKE $2
         )
       ORDER BY CASE WHEN UPPER(t.code) = $1 THEN 0 ELSE 1 END
       LIMIT 5`,
      [code, like]
    );
    if (!tests.rows.length) return { text: `لا يوجد فحص باسم «${needle}» في عرض الأسعار.`, rows: [] };
    const lines = tests.rows.map((row) => `- ${row.code}: ${row.label_ar} — ${sar(row.price)}`);
    return {
      rows: tests.rows.map((row) => ({ code: row.code, price: Number(row.price || 0) })),
      text: `سعر الفحص من عرض الأسعار (شامل الضريبة):\n${lines.join('\n')}`,
      cards: tests.rows.slice(0, 1).map((row) => ({ label: row.code, value: sar(row.price) })),
    };
  });
};

const getInventorySummary = async () => remember('inventory', 60000, async () => {
  const alerts = await inventory.getAlerts();
  const low = alerts.low_stock || [];
  const names = low.slice(0, 8).map((item) => item.name_ar || item.name).filter(Boolean);
  return {
    low: low.length,
    expiring: Number(alerts.expiring_total || 0),
    text: [
      `نواقص المخزون: ${low.length}`,
      `قريب الانتهاء: ${Number(alerts.expiring_total || 0)}`,
      names.length ? names.map((name) => `- ${name}`).join('\n') : '',
    ].filter(Boolean).join('\n'),
    cards: [
      { label: 'نواقص المخزون', value: String(low.length) },
      { label: 'قريب الانتهاء', value: String(Number(alerts.expiring_total || 0)) },
    ],
  };
});

const getDeviceStatus = async () => remember('devices', 60000, async () => {
  const listed = await devices.list();
  const rows = (listed.configured || []).map((device) => ({
    name: device.name,
    model: device.model,
    protocol: device.protocol,
    is_active: !!device.is_active,
    last_connected: device.last_connected || null,
  }));
  const active = rows.filter((row) => row.is_active).length;
  return {
    total: rows.length,
    active,
    text: `الأجهزة المسجلة: ${rows.length}\nالأجهزة المفعلة: ${active}`,
    cards: [
      { label: 'الأجهزة', value: String(rows.length) },
      { label: 'المفعلة', value: String(active) },
    ],
    table: {
      columns: ['الجهاز', 'البروتوكول', 'الحالة'],
      rows: rows.slice(0, 8).map((row) => [row.name, row.protocol || '', row.is_active ? 'مفعل' : 'متوقف']),
    },
  };
});

const getQualityControlStatus = async () => remember('qc', 60000, async () => {
  const qc = await getRecentQcSummary({ limit: 20 });
  const summary = qc.summary || {};
  return {
    summary,
    text: `سجلات الجودة: ${summary.total || 0}\nالناجح: ${summary.pass || 0}\nغير الناجح: ${summary.fail || 0}`,
    cards: [
      { label: 'ناجح', value: String(summary.pass || 0) },
      { label: 'غير ناجح', value: String(summary.fail || 0) },
    ],
  };
});

const getRevenueSummaryTool = async ({ period }) => {
  const key = `revenue:${period?.from || ''}:${period?.to || ''}`;
  return remember(key, 60000, async () => {
    const summary = period?.from
      ? await getRevenueSummary(period.from, period.to)
      : await getRevenueSummary();
    return {
      summary,
      text: [
        `من ${summary.from} إلى ${summary.to}`,
        `التحصيل: ${sar(summary.collections_total)}`,
        `الفواتير بعد الإشعارات: ${sar(summary.invoiced_total)}`,
      ].join('\n'),
      cards: [
        { label: 'التحصيل', value: sar(summary.collections_total) },
        { label: 'الفواتير', value: sar(summary.invoiced_total) },
      ],
    };
  });
};

const IMPLEMENTATIONS = {
  searchCustomers,
  getCustomerSummary,
  getCustomerSamples,
  countCustomerSamples,
  getCustomerAnimals,
  getCustomerBalance,
  getCustomerStatement: getCustomerStatementTool,
  getCustomerInvoices,
  getCustomerPayments,
  getSampleResults,
  compareAnimalResults,
  getDashboardStatistics,
  getPendingReports,
  getTestPrice,
  getInventorySummary,
  getDeviceStatus,
  getQualityControlStatus,
  getRevenueSummary: getRevenueSummaryTool,
};

const PERMISSION = {
  searchCustomers: (ctx) => allow(ctx, 'customers.view'),
  getCustomerSummary: (ctx) => allow(ctx, 'customers.view'),
  getCustomerSamples: (ctx) => allowAny(ctx, ['samples.view', 'results.view']),
  countCustomerSamples: (ctx) => allowAny(ctx, ['samples.view', 'results.view']),
  getCustomerAnimals: (ctx) => allow(ctx, 'animals.view'),
  getCustomerBalance: (ctx) => allow(ctx, 'billing.view'),
  getCustomerStatement: (ctx) => allow(ctx, 'billing.view'),
  getCustomerInvoices: (ctx) => allow(ctx, 'billing.view'),
  getCustomerPayments: (ctx) => allow(ctx, 'billing.view'),
  getSampleResults: (ctx) => allow(ctx, 'results.view'),
  compareAnimalResults: (ctx) => allow(ctx, 'animals.view') && allow(ctx, 'results.view'),
  getDashboardStatistics: (ctx) => allow(ctx, 'dashboard.admin'),
  getPendingReports: (ctx) => allow(ctx, 'dashboard.admin'),
  getTestPrice: () => true,
  getInventorySummary: (ctx) => allow(ctx, 'inventory.view'),
  getDeviceStatus: (ctx) => allow(ctx, 'devices.view'),
  getQualityControlStatus: (ctx) => allow(ctx, 'quality.view'),
  getRevenueSummary: (ctx) => allowAny(ctx, ['billing.view', 'dashboard.admin']),
};

const runTool = async (name, args = {}, ctx = {}) => {
  if (!Object.prototype.hasOwnProperty.call(IMPLEMENTATIONS, name)) {
    return { denied: true, unknown: true };
  }
  if (!PERMISSION[name](ctx)) return { denied: true };
  try {
    const result = await IMPLEMENTATIONS[name](args, ctx);
    return { denied: false, ...result };
  } catch {
    return { denied: false, failed: true, text: 'تعذر قراءة هذا الجزء من النظام.' };
  }
};

module.exports = {
  TOOL_NAMES,
  runTool,
};
