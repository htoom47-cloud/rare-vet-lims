/**
 * Read-only staff answers. Money comes from accounting.getCustomerStatement.
 * Laboratory and accounting rows are only selected here.
 */
const { query } = require('../../config/database');
const { notDeleted } = require('../../utils/soft-delete-sql');
const { getCustomerStatement } = require('../accounting.service');
const { buildStatementView, methodLabel, riyadhDay } = require('./ai-statement-view');
const { loadStatementDocument } = require('../customer-statement-document.service');
const {
  extractCustomerName,
  normalizeArabic,
  customerNameTokens,
  customerSearchKey,
  msgFor,
} = require('./ai-domain');

const ASK_NAME_AR = 'اكتب اسم العميل مع السؤال. مثال: كم عدد عينات عبدالعزيز إبراهيم';
const ASK_NAME_EN = 'Include the customer name. Example: how many samples for Abdulaziz Ibrahim';
const NO_CUSTOMER_AR = 'لا يوجد عميل مطابق في سجلات المختبر.';
const NO_CUSTOMER_EN = 'No matching customer is in the lab records.';
const DENY_AR = 'ليست لديك صلاحية عرض هذا الجزء.';
const DENY_EN = 'You do not have permission to view this part.';
const FORBIDDEN_AR = 'أقدر أعرض البيانات فقط. تعديل الأرصدة والفواتير والقيود غير متاح من هنا.';
const FORBIDDEN_EN = 'I can only show data. Changing balances, invoices, or journal entries is not available here.';

const STATUS_AR = {
  pending: 'معلق',
  received: 'مستلم',
  running: 'قيد التشغيل',
  completed: 'مكتمل',
  rejected: 'مرفوض',
  archived: 'مؤرشف',
  cancelled: 'ملغى',
};

const CHOICE_INDEX = {
  '1': 0, '2': 1, '3': 2, '4': 3, '5': 4, '6': 5, '7': 6, '8': 7,
  الاول: 0, الأول: 0, الثاني: 1, الثالث: 2, الرابع: 3,
  الخامس: 4, السادس: 5, السابع: 6, الثامن: 7,
};

const sar = (value) => `SAR ${Number(value || 0).toFixed(2)}`;

const can = (userRole, userPermissions, code) => (
  userRole === 'admin' || (Array.isArray(userPermissions) && userPermissions.includes(code))
);

const canKind = (kind, userRole, userPermissions) => {
  if (userRole === 'admin') return true;
  if (kind === 'profile') return can(userRole, userPermissions, 'customers.view');
  if (kind === 'samples') {
    return can(userRole, userPermissions, 'samples.view') || can(userRole, userPermissions, 'results.view');
  }
  if (kind === 'reports') return can(userRole, userPermissions, 'reports.view');
  if (kind === 'results') return can(userRole, userPermissions, 'results.view');
  if (kind === 'animals') return can(userRole, userPermissions, 'animals.view');
  if (kind === 'balance' || kind === 'invoices' || kind === 'statement' || kind === 'payments') {
    return can(userRole, userPermissions, 'billing.view');
  }
  return false;
};

const detectKinds = (text) => {
  const kinds = [];
  const t = String(text || '');
  if (/كشف\s*حساب/.test(t)) kinds.push('statement');
  if (/رصيد|مستحق|كم\s+عليه/.test(t) && !kinds.includes('statement')) kinds.push('balance');
  if (/فواتير|فاتور|مدفوع|مسدد|اشعار|إشعار|تسوي/.test(t)) kinds.push('invoices');
  if (/تقارير/.test(t)) kinds.push('reports');
  if (/حيوان/.test(t)) kinds.push('animals');
  if (/نتائج/.test(t)) kinds.push('results');
  if (/عينات|عينه|عينة/.test(t)) kinds.push('samples');
  if (!kinds.length) kinds.push('profile');
  return kinds;
};

const parsePeriod = (text) => {
  const t = String(text || '');
  const today = riyadhDay(new Date());
  const shift = (iso, days) => {
    const date = new Date(`${iso}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  };
  const explicit = t.match(/(\d{4}-\d{2}-\d{2})\D{0,12}(\d{4}-\d{2}-\d{2})/);
  if (explicit) return { from: explicit[1], to: explicit[2], label: `${explicit[1]} → ${explicit[2]}` };
  if (/اليوم/.test(t) && !/عينات\s+اليوم/.test(t)) return { from: today, to: today, label: 'اليوم' };
  if (/هذا\s*الشهر|الشهر الحالي|هالشهر|الشهر\s*ذا|الشهر\s*هذا/.test(t)) {
    return { from: `${today.slice(0, 8)}01`, to: today, label: 'هذا الشهر' };
  }
  if (/هالاسبوع|هذا\s*الاسبوع|آخر\s*أسبوع|اخر\s*اسبوع|الأسبوع|الاسبوع/.test(t)) {
    return { from: shift(today, -6), to: today, label: 'آخر 7 أيام' };
  }
  if (/آخر\s*شهر|اخر\s*شهر|30\s*يوم/.test(t)) {
    return { from: shift(today, -29), to: today, label: 'آخر 30 يوماً' };
  }
  return null;
};

const parseStatus = (text) => {
  const pairs = [
    [/معلق|معلقة|pending/i, 'pending'],
    [/مستلم|مستلمة|received/i, 'received'],
    [/قيد التشغيل|running/i, 'running'],
    [/مكتمل|مكتملة|completed/i, 'completed'],
    [/مرفوض|مرفوضة|rejected/i, 'rejected'],
    [/ملغ|cancelled/i, 'cancelled'],
  ];
  const found = pairs.find(([pattern]) => pattern.test(text));
  return found ? found[1] : null;
};

const reportFilter = (text) => {
  if (/غير\s*معتمد|لم\s*يُ?عتمد|بانتظار/.test(text)) return 'open';
  if (/معتمد/.test(text)) return 'approved';
  return null;
};

const phoneDigits = (text) => {
  const western = String(text || '').replace(/[٠-٩]/g, (digit) => '٠١٢٣٤٥٦٧٨٩'.indexOf(digit));
  const match = western.match(/\d{4,}/);
  return match ? match[0] : '';
};

const cleanedName = (text) => extractCustomerName(text)
  .split(' ')
  .filter((word) => word && !/^\d+$/.test(word))
  .join(' ');

const likeToken = (token) => `%${String(token).replace(/[\\%_]/g, '')}%`;

const compact = (column) => `replace(replace(translate(COALESCE(${column}, ''), 'أإآٱىةؤئ', 'اااايهوي'), ' ', ''), 'ـ', '')`;

const findCustomers = async ({ name, phone }) => {
  const params = [];
  const clauses = [];
  const tokens = customerNameTokens(name);
  if (tokens.length) {
    const tokenSql = tokens.map((token) => {
      params.push(likeToken(token));
      return `(${compact('c.full_name')} ILIKE $${params.length} OR ${compact('c.full_name_ar')} ILIKE $${params.length})`;
    }).join(' AND ');
    clauses.push(`(${tokenSql})`);
  }
  if (phone && phone.length >= 4) {
    params.push(`%${phone}%`);
    clauses.push(`regexp_replace(COALESCE(c.mobile, ''), '\\D', '', 'g') LIKE $${params.length}`);
  }
  if (!clauses.length) return [];
  const found = await query(
    `SELECT c.id, c.full_name, c.full_name_ar, c.city, c.farm_company, c.mobile
     FROM customers c
     WHERE c.is_active = true AND c.deleted_at IS NULL
       AND (${clauses.join(' AND ')})
     ORDER BY COALESCE(NULLIF(c.full_name_ar, ''), c.full_name)
     LIMIT 25`,
    params
  );
  const needle = customerSearchKey(name);
  if (needle) {
    const exact = found.rows.filter((row) => (
      customerSearchKey(row.full_name_ar) === needle || customerSearchKey(row.full_name) === needle
    ));
    if (exact.length) return exact.slice(0, 8);
  }
  return found.rows.slice(0, 8);
};

const displayName = (row) => row.full_name_ar || row.full_name || '';

const choiceHint = (row) => {
  const place = [row.city, row.farm_company].filter(Boolean).join(' — ');
  if (place) return place;
  const digits = String(row.mobile || '').replace(/\D/g, '');
  return digits.length >= 4 ? `…${digits.slice(-4)}` : '';
};

const loadMemory = async (conversationId) => {
  if (!conversationId) return { customerId: null, choices: null };
  const conv = await query(
    `SELECT customer_id FROM ai_conversations WHERE id = $1 AND channel = 'pro'`,
    [conversationId]
  );
  const last = await query(
    `SELECT structured_json FROM ai_messages
     WHERE conversation_id = $1 AND role = 'assistant'
     ORDER BY created_at DESC LIMIT 1`,
    [conversationId]
  );
  const json = last.rows[0]?.structured_json;
  const choices = json?.choices?.items?.length ? json.choices : null;
  const kinds = Array.isArray(json?.kinds) && json.kinds.length
    ? json.kinds
    : (Array.isArray(json?.choices?.kinds) ? json.choices.kinds : null);
  const context = json?.context && typeof json.context === 'object' ? json.context : null;
  return { customerId: conv.rows[0]?.customer_id || null, choices, kinds, context };
};

const resolveChoice = (text, choices) => {
  if (!choices?.items?.length) return null;
  const key = String(text || '').trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(CHOICE_INDEX, key)) {
    return choices.items[CHOICE_INDEX[key]] || null;
  }
  const norm = normalizeArabic(text);
  const matches = choices.items.filter((item) => normalizeArabic(item.name) === norm);
  return matches.length === 1 ? matches[0] : null;
};

const customerById = async (id) => {
  const result = await query(
    `SELECT id, full_name, full_name_ar, mobile, city, farm_company, credit_limit
     FROM customers
     WHERE id = $1 AND is_active = true AND deleted_at IS NULL`,
    [id]
  );
  return result.rows[0] || null;
};

const sampleSummary = async (customerId, { period, status, ar }) => {
  const params = [customerId, period?.from || null, period?.to || null, status];
  const totals = await query(
    `SELECT status, COUNT(*)::int AS n
     FROM samples s
     WHERE s.customer_id = $1 AND ${notDeleted('s')}
       AND ($2::date IS NULL OR (s.created_at AT TIME ZONE 'Asia/Riyadh')::date >= $2::date)
       AND ($3::date IS NULL OR (s.created_at AT TIME ZONE 'Asia/Riyadh')::date <= $3::date)
       AND ($4::text IS NULL OR s.status::text = $4)
     GROUP BY status
     ORDER BY status`,
    params
  );
  const recent = await query(
    `SELECT s.id, s.sample_code, s.status, s.created_at
     FROM samples s
     WHERE s.customer_id = $1 AND ${notDeleted('s')}
       AND ($2::date IS NULL OR (s.created_at AT TIME ZONE 'Asia/Riyadh')::date >= $2::date)
       AND ($3::date IS NULL OR (s.created_at AT TIME ZONE 'Asia/Riyadh')::date <= $3::date)
       AND ($4::text IS NULL OR s.status::text = $4)
     ORDER BY s.created_at DESC
     LIMIT 8`,
    params
  );
  const count = totals.rows.reduce((sum, row) => sum + row.n, 0);
  const breakdown = totals.rows.map((row) => `${ar ? (STATUS_AR[row.status] || row.status) : row.status} ${row.n}`).join(ar ? '، ' : ', ');
  const lines = recent.rows.map((row) => {
    const label = ar ? (STATUS_AR[row.status] || row.status) : row.status;
    return `- ${row.sample_code} ${riyadhDay(row.created_at)} ${label}`;
  });
  const table = {
    columns: ar ? ['العينة', 'التاريخ', 'الحالة'] : ['Sample', 'Date', 'Status'],
    rows: recent.rows.map((row) => [
      row.sample_code,
      riyadhDay(row.created_at),
      ar ? (STATUS_AR[row.status] || row.status) : row.status,
    ]),
  };
  return {
    count,
    table,
    text: [
      `${ar ? 'إجمالي العينات' : 'Samples'}: ${count} ${ar ? 'عينة' : 'samples'}`,
      breakdown ? `${ar ? 'حسب الحالة' : 'By status'}: ${breakdown}` : '',
      lines.length ? `${ar ? 'آخر العينات' : 'Latest samples'}:\n${lines.join('\n')}` : '',
    ].filter(Boolean).join('\n'),
    links: recent.rows.map((row) => ({
      type: 'sample',
      label: row.sample_code,
      href: `/samples?id=${row.id}`,
    })),
  };
};

const reportSummary = async (customerId, { period, approval, ar }) => {
  const rows = await query(
    `SELECT r.id, r.report_number, r.created_at, r.is_final,
            r.lab_specialist_approved_by, r.vet_approved_by, s.sample_code
     FROM reports r
     JOIN samples s ON s.id = r.sample_id
     WHERE s.customer_id = $1 AND ${notDeleted('r')} AND ${notDeleted('s')}
       AND ($2::date IS NULL OR (r.created_at AT TIME ZONE 'Asia/Riyadh')::date >= $2::date)
       AND ($3::date IS NULL OR (r.created_at AT TIME ZONE 'Asia/Riyadh')::date <= $3::date)
     ORDER BY r.created_at DESC`,
    [customerId, period?.from || null, period?.to || null]
  );
  const approved = (row) => !!(row.lab_specialist_approved_by || row.vet_approved_by || row.is_final);
  const filtered = rows.rows.filter((row) => {
    if (approval === 'approved') return approved(row);
    if (approval === 'open') return !approved(row);
    return true;
  });
  const approvedCount = rows.rows.filter(approved).length;
  const lines = filtered.slice(0, 8).map((row) => {
    const mark = approved(row) ? (ar ? 'معتمد' : 'approved') : (ar ? 'غير معتمد' : 'not approved');
    return `- ${row.report_number || row.sample_code} ${riyadhDay(row.created_at)} ${mark}`;
  });
  return {
    text: [
      `${ar ? 'التقارير المعتمدة' : 'Approved reports'}: ${approvedCount}`,
      `${ar ? 'التقارير غير المعتمدة' : 'Reports not approved'}: ${rows.rows.length - approvedCount}`,
      lines.length ? lines.join('\n') : '',
    ].filter(Boolean).join('\n'),
    links: filtered.slice(0, 8).map((row) => ({
      type: 'report',
      label: row.report_number || row.sample_code,
      href: `/reports/${row.id}/view`,
    })),
  };
};

const animalSummary = async (customerId, ar) => {
  const [count, rows] = await Promise.all([
    query(
      `SELECT COUNT(*)::int AS n FROM animals a WHERE a.owner_id = $1 AND ${notDeleted('a')}`,
      [customerId]
    ),
    query(
      `SELECT a.id, a.animal_code, a.animal_type, a.name_tag
       FROM animals a
       WHERE a.owner_id = $1 AND ${notDeleted('a')}
       ORDER BY a.created_at DESC
       LIMIT 12`,
      [customerId]
    ),
  ]);
  const lines = rows.rows.map((row) => `- ${row.animal_code || '—'} ${row.animal_type || ''} ${row.name_tag || ''}`.trim());
  const total = count.rows[0]?.n || 0;
  return {
    count: total,
    rows: rows.rows,
    text: [
      `${ar ? 'سجل الحيوانات' : 'Animals'}: ${total}`,
      lines.join('\n'),
    ].filter(Boolean).join('\n'),
  };
};

const resultSummary = async (customerId, ar) => {
  const rows = await query(
    `SELECT s.id AS sample_id, s.sample_code, rv.value, rv.flag, tp.name, tp.name_ar, tp.unit, r.created_at
     FROM result_values rv
     JOIN results r ON r.id = rv.result_id
     JOIN sample_tests st ON st.id = r.sample_test_id
     JOIN samples s ON s.id = st.sample_id
     JOIN test_parameters tp ON tp.id = rv.parameter_id
     WHERE s.customer_id = $1 AND ${notDeleted('s')} AND r.is_validated = true
     ORDER BY r.created_at DESC
     LIMIT 12`,
    [customerId]
  );
  if (!rows.rows.length) return { text: ar ? 'لا توجد نتائج معتمدة لهذا العميل.' : 'No validated results for this customer.', links: [] };
  const lines = rows.rows.map((row) => {
    const name = ar ? (row.name_ar || row.name) : row.name;
    return `- ${row.sample_code} ${name}: ${row.value ?? '—'} ${row.unit || ''} ${row.flag || ''}`.trim();
  });
  const links = [];
  const seen = new Set();
  for (const row of rows.rows) {
    if (seen.has(row.sample_id)) continue;
    seen.add(row.sample_id);
    links.push({ type: 'sample', label: row.sample_code, href: `/samples?id=${row.sample_id}` });
  }
  return {
    text: `${ar ? 'آخر النتائج المعتمدة' : 'Latest validated results'}:\n${lines.join('\n')}`,
    links,
  };
};

const sideWord = (side, ar) => {
  if (side === 'credit') return ar ? 'له' : 'in credit';
  if (side === 'due') return ar ? 'عليه' : 'due';
  return ar ? 'مسدد' : 'settled';
};

const moneySections = async (customer, kinds, { period, ar }) => {
  const statement = await getCustomerStatement(customer.id);
  let view = buildStatementView(statement, period);
  if (kinds.includes('statement')) {
    const document = await loadStatementDocument(customer.id, period);
    view = {
      ...document,
      invoice_counts: view.invoice_counts,
      credit_note_count: view.credit_note_count,
      methods: view.methods,
      summary: {
        ...document.summary,
        total_invoiced: statement.summary.total_invoiced,
        total_paid: statement.summary.total_paid,
        total_credited: statement.summary.total_credited,
        balance_due: statement.summary.balance_due,
        credit_limit: statement.summary.credit_limit,
        store_credit_balance: statement.summary.store_credit_balance,
      },
    };
  }
  const summary = view.summary;
  const blocks = [];
  const methods = (view.methods || [])
    .map((row) => `${methodLabel(row.method, ar)} ${sar(row.amount)} (${row.count})`)
    .join(ar ? '، ' : ', ');
  if (kinds.includes('balance') || kinds.includes('statement') || kinds.includes('invoices') || kinds.includes('payments') || kinds.includes('profile')) {
    blocks.push([
      `${ar ? 'الرصيد الدائن' : 'Store credit'}: ${sar(summary.store_credit_balance)}`,
      `${ar ? 'المستحق' : 'Balance due'}: ${sar(summary.balance_due)}`,
      `${ar ? 'إجمالي الفواتير' : 'Invoiced'}: ${sar(summary.total_invoiced)}`,
      `${ar ? 'إجمالي المدفوعات' : 'Payments'}: ${sar(summary.total_paid)}`,
      `${ar ? 'الإشعارات الدائنة' : 'Credit notes'}: ${sar(summary.total_credited)} (${view.credit_note_count || 0})`,
      `${ar ? 'فواتير مسددة' : 'Settled invoices'}: ${view.invoice_counts?.settled || 0}`,
      `${ar ? 'فواتير غير مسددة' : 'Open invoices'}: ${view.invoice_counts?.open || 0}`,
      methods ? `${ar ? 'طرق الدفع' : 'Payment methods'}: ${methods}` : '',
    ].filter(Boolean).join('\n'));
  }
  if (kinds.includes('statement')) {
    blocks.push([
      `${ar ? 'عدد العينات' : 'Samples'}: ${summary.samples || 0}`,
      `${ar ? 'قيمة الفحوصات' : 'Charges'}: ${sar(summary.charges)}`,
      `${ar ? 'المدفوعات المستلمة' : 'Receipts'}: ${sar(summary.receipts)}`,
      `${ar ? 'الرصيد' : 'Balance'}: ${sar(Math.abs(summary.closing || 0))} ${sideWord(summary.side, ar)}`,
    ].join('\n'));
  }
  return { statement, view, text: blocks.join('\n') };
};

const buildAnswer = async (customer, kinds, text, options = {}) => {
  const { language, userRole, userPermissions } = options;
  const ar = String(language).startsWith('ar');
  const period = Object.prototype.hasOwnProperty.call(options, 'period') ? options.period : parsePeriod(text);
  const asked = [...kinds];
  if (asked.includes('profile')) {
    for (const extra of ['samples', 'reports', 'animals', 'balance']) {
      if (!asked.includes(extra) && canKind(extra, userRole, userPermissions)) asked.push(extra);
    }
  }
  const allowed = asked.filter((kind) => canKind(kind, userRole, userPermissions));
  const denied = kinds.filter((kind) => !allowed.includes(kind));
  if (!allowed.length) {
    return {
      handled: true,
      via: 'db',
      content: msgFor('insufficient', language),
      sources: [],
      structured: { lookup: true },
    };
  }
  const lines = [displayName(customer)];
  if (allowed.includes('profile') && canKind('profile', userRole, userPermissions)) {
    const bits = [customer.city, customer.farm_company].filter(Boolean).join(' — ');
    if (bits) lines.push(bits);
    if (customer.mobile) lines.push(customer.mobile);
  }
  const links = [];
  if (can(userRole, userPermissions, 'customers.view')) {
    links.push({ type: 'customer', label: ar ? 'حساب العميل' : 'Customer account', href: `/customers?id=${customer.id}` });
  }
  let statementView = null;

  const wantsMoney = allowed.some((kind) => ['balance', 'invoices', 'statement', 'payments', 'profile'].includes(kind));
  if (wantsMoney && canKind('balance', userRole, userPermissions)) {
    const money = await moneySections(customer, allowed, { period, ar });
    statementView = money.view;
    lines.push(money.text);
  }
  let sampleBlock = null;
  if (allowed.includes('samples')) {
    sampleBlock = await sampleSummary(customer.id, { period, status: parseStatus(text), ar });
    lines.push(sampleBlock.text);
    links.push(...sampleBlock.links);
  }
  if (allowed.includes('reports')) {
    const reports = await reportSummary(customer.id, { period, approval: reportFilter(text), ar });
    lines.push(reports.text);
    links.push(...reports.links);
  }
  let animalBlock = null;
  if (allowed.includes('animals')) {
    animalBlock = await animalSummary(customer.id, ar);
    lines.push(animalBlock.text);
  }
  if (allowed.includes('results')) {
    const results = await resultSummary(customer.id, ar);
    lines.push(results.text);
    links.push(...results.links);
  }
  if (denied.length) lines.push(ar ? DENY_AR : DENY_EN);
  if (period?.label && allowed.includes('statement')) {
    lines.push(ar
      ? `حركة الفترة: ${period.label}. ملخص المبالغ أعلاه لكامل الحساب كما تعيده خدمة المحاسبة.`
      : `Period movement: ${period.label}. The totals above are the full account from the accounting service.`);
  } else if (period?.label) lines.push(period.label);

  const cards = [];
  if (sampleBlock) cards.push({ label: ar ? 'العينات' : 'Samples', value: String(sampleBlock.count) });
  if (animalBlock) cards.push({ label: ar ? 'الحيوانات' : 'Animals', value: String(animalBlock.count) });
  if (statementView && allowed.some((kind) => ['balance', 'payments', 'invoices', 'statement'].includes(kind))) {
    cards.push({ label: ar ? 'المدفوعات' : 'Payments', value: sar(statementView.summary.total_paid) });
    cards.push({ label: ar ? 'المستحق' : 'Due', value: sar(statementView.summary.balance_due) });
  }
  if (statementView && allowed.includes('statement')) {
    cards.push({ label: ar ? 'العينات' : 'Samples', value: String(statementView.summary.samples || 0) });
    cards.push({ label: ar ? 'قيمة الفحوصات' : 'Charges', value: sar(statementView.summary.charges) });
    cards.push({
      label: ar ? 'الرصيد' : 'Balance',
      value: `${sar(Math.abs(statementView.summary.closing || 0))} ${statementView.summary.side === 'credit' ? (ar ? 'له' : 'credit') : statementView.summary.side === 'due' ? (ar ? 'عليه' : 'due') : (ar ? 'مسدد' : 'settled')}`,
    });
  }
  const keptPeriod = period || options.memoryPeriod || null;
  const structured = {
    lookup: true,
    kinds,
    customer: { id: customer.id, name: displayName(customer) },
    links,
    context: {
      customerId: customer.id,
      period: keptPeriod,
      kinds,
      animalId: animalBlock?.rows?.length === 1 ? animalBlock.rows[0].id : (options.memoryAnimalId || null),
      sampleId: options.memorySampleId || null,
    },
  };
  if (cards.length) structured.cards = cards;
  if (sampleBlock?.table && !allowed.includes('statement')) structured.table = sampleBlock.table;
  if (allowed.includes('statement') && statementView) {
    structured.statement = {
      ...statementView,
      customerId: customer.id,
      customerName: displayName(customer),
    };
  }

  return {
    handled: true,
    via: 'db',
    content: lines.filter(Boolean).join('\n'),
    sources: [{ type: 'lims_customers', title: 'customers' }],
    structured,
    rememberCustomerId: customer.id,
  };
};

const choiceList = (rows, kinds, ar) => {
  const items = rows.map((row) => ({
    id: row.id,
    name: displayName(row),
    hint: choiceHint(row),
  }));
  const lines = items.map((item, index) => `${index + 1}. ${item.name}${item.hint ? ` — ${item.hint}` : ''}`);
  return {
    handled: true,
    via: 'db',
    content: [
      ar
        ? `يوجد أكثر من عميل. اختر الرقم لعرض عينة العميل الصحيح.`
        : 'More than one customer matches. Choose the number of the right customer.',
      ...lines,
    ].join('\n'),
    sources: [{ type: 'lims_customers', title: 'customers' }],
    structured: {
      lookup: true,
      choices: { kinds, items },
    },
  };
};

const samePeriodRequested = (text) => /نفس\s*(?:الفتره|الفترة|الشهر)/.test(normalizeArabic(text));

const answerOptions = (memory, period, language, userRole, userPermissions) => ({
  language,
  userRole,
  userPermissions,
  period,
  memoryPeriod: memory.context?.period || null,
  memoryAnimalId: memory.context?.animalId || null,
  memorySampleId: memory.context?.sampleId || null,
});

const answerStaffLookup = async ({
  text,
  intent = '',
  language = 'ar',
  userPermissions = [],
  userRole = null,
  conversationId = null,
  kinds: kindsOverride = null,
  period: periodOverride,
}) => {
  const ar = String(language).startsWith('ar');
  if (intent === 'staff_forbidden') {
    return {
      handled: true,
      via: 'policy',
      intent: 'staff_forbidden',
      content: ar ? FORBIDDEN_AR : FORBIDDEN_EN,
      sources: [],
      structured: { lookup: true },
    };
  }

  const memory = await loadMemory(conversationId);
  let period = periodOverride;
  if (periodOverride === undefined) {
    period = parsePeriod(text);
    if (!period && samePeriodRequested(text)) period = memory.context?.period || null;
  }
  const answerOpts = () => answerOptions(memory, period, language, userRole, userPermissions);
  const picked = resolveChoice(text, memory.choices);
  if (picked) {
    const customer = await customerById(picked.id);
    if (!customer) {
      return {
        handled: true,
        via: 'db',
        content: ar ? NO_CUSTOMER_AR : NO_CUSTOMER_EN,
        sources: [],
        structured: { lookup: true },
      };
    }
    const kinds = memory.choices.kinds?.length ? memory.choices.kinds : ['profile'];
    return buildAnswer(customer, kinds, text, answerOpts());
  }
  if (/^(?:[1-8]|الاول|الأول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن)$/i.test(String(text || '').trim()) && !memory.choices) {
    return null;
  }

  const name = cleanedName(text);
  const phone = phoneDigits(text);
  const pronoun = /(?:^|\s)(?:منها|منهم|منهن)(?:\s|$)/.test(String(text || ''));
  let kinds = Array.isArray(kindsOverride) && kindsOverride.length ? [...kindsOverride] : detectKinds(text);
  const explicit = kinds.filter((kind) => kind !== 'profile');
  if (!kindsOverride && !name && !phone && memory.customerId && pronoun && !explicit.length && memory.kinds?.length) {
    kinds = memory.kinds;
  }
  if (!name && !phone && memory.customerId) {
    const customer = await customerById(memory.customerId);
    if (customer) return buildAnswer(customer, kinds, text, answerOpts());
  }
  if (!name && !phone) {
    const allowed = kinds.filter((kind) => canKind(kind, userRole, userPermissions));
    if (!allowed.length) {
      return {
        handled: true,
        via: 'db',
        content: msgFor('insufficient', language),
        sources: [],
        structured: { lookup: true },
      };
    }
    return {
      handled: true,
      via: 'db',
      content: ar ? ASK_NAME_AR : ASK_NAME_EN,
      sources: [],
      structured: { lookup: true },
    };
  }

  const allowed = kinds.filter((kind) => canKind(kind, userRole, userPermissions));
  if (!allowed.length) {
    return {
      handled: true,
      via: 'db',
      content: msgFor('insufficient', language),
      sources: [],
      structured: { lookup: true },
    };
  }
  const rows = await findCustomers({ name, phone });
  if (!rows.length) {
    return {
      handled: true,
      via: 'db',
      content: ar ? NO_CUSTOMER_AR : NO_CUSTOMER_EN,
      sources: [{ type: 'lims_customers', title: 'customers' }],
      structured: { lookup: true },
    };
  }
  if (rows.length > 1) return choiceList(rows, kinds, ar);
  return buildAnswer(rows[0], kinds, text, answerOpts());
};

module.exports = {
  answerStaffLookup,
  buildStatementView,
  parsePeriod,
  loadMemory,
  sampleSummary,
  findCustomers,
  customerById,
  animalSummary,
  reportSummary,
  resultSummary,
  displayName,
};
