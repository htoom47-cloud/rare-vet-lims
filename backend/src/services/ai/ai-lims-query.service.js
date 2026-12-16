/**
 * Read-only staff answers. Money comes from accounting.getCustomerStatement.
 * Laboratory and accounting rows are only selected here.
 */
const { query } = require('../../config/database');
const { notDeleted } = require('../../utils/soft-delete-sql');
const {
  getCustomerStatement,
  getUnpaidInvoicesReport,
  getCustomerBalances,
} = require('../accounting.service');
const { buildStatementView, methodLabel, riyadhDay } = require('./ai-statement-view');
const { loadStatementDocument } = require('../customer-statement-document.service');
const {
  extractCustomerName,
  normalizeArabic,
  customerNameTokens,
  customerSearchKey,
  msgFor,
  lookupCodeFromText,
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
  if (kind === 'balance' || kind === 'invoices' || kind === 'statement' || kind === 'credit' || kind === 'payments') {
    return can(userRole, userPermissions, 'billing.view');
  }
  return false;
};

const detectKinds = (text) => {
  const kinds = [];
  const t = String(text || '');
  if (/كشف\s*حساب|\bstatements?\b/i.test(t)) kinds.push('statement');
  if (/ائتمان|credit\s*limit|credit\s*notes?|store\s*credit|رصيد\s*دائن|محفظة/i.test(t)) kinds.push('credit');
  if (/رصيد|مستحق|كم\s+عليه|balance\s*due/i.test(t) && !kinds.includes('statement')) kinds.push('balance');
  if (/فواتير|فاتور|مدفوع|مسدد|اشعار|إشعار|تسوي|\binvoices?\b|\bunpaid\b/i.test(t)) kinds.push('invoices');
  if (/تقارير|تقرير|\breports?\b/i.test(t)) kinds.push('reports');
  if (/حيوان/.test(t)) kinds.push('animals');
  if (/نتائج/.test(t)) kinds.push('results');
  if (/عينات|عينه|عينة|\bsamples?\b/i.test(t)) kinds.push('samples');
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
  if (!/(جوال|هاتف|موبايل|mobile|phone)/i.test(western)) {
    const mobiles = western.match(/(?:\+?966|0)?5\d{8}\b/g) || [];
    const hit = mobiles.find((item) => !item.startsWith('26'));
    return hit ? hit.replace(/\D/g, '').slice(-9) : '';
  }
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
  const samplesService = require('../samples.service');
  const listed = await samplesService.list({
    customer_id: customerId,
    status: status || undefined,
    date_from: period?.from,
    date_to: period?.to,
    page: 1,
    limit: 8,
    withStatusCounts: !status,
  });
  const counts = listed.statusCounts || [];
  const shown = listed.pagination.total;
  const breakdown = counts.map((row) => `${ar ? (STATUS_AR[row.status] || row.status) : row.status} ${row.n}`).join(ar ? '، ' : ', ');
  const lines = listed.data.map((row) => {
    const label = ar ? (STATUS_AR[row.status] || row.status) : row.status;
    return `- ${row.sample_code} ${riyadhDay(row.created_at)} ${label}`;
  });
  const table = {
    columns: ar ? ['العينة', 'التاريخ', 'الحالة'] : ['Sample', 'Date', 'Status'],
    rows: listed.data.map((row) => [
      row.sample_code,
      riyadhDay(row.created_at),
      ar ? (STATUS_AR[row.status] || row.status) : row.status,
    ]),
  };
  return {
    count: shown,
    table,
    text: [
      `${ar ? 'إجمالي العينات' : 'Samples'}: ${shown} ${ar ? 'عينة' : 'samples'}`,
      breakdown ? `${ar ? 'حسب الحالة' : 'By status'}: ${breakdown}` : '',
      lines.length ? `${ar ? 'آخر العينات' : 'Latest samples'}:\n${lines.join('\n')}` : '',
    ].filter(Boolean).join('\n'),
    links: listed.data.map((row) => ({
      type: 'sample',
      label: row.sample_code,
      href: `/samples?id=${row.id}`,
    })),
  };
};

const reportSummary = async (customerId, { period, approval, ar }) => {
  const reportsService = require('../reports.service');
  const shared = {
    customer_id: customerId,
    date_from: period?.from,
    date_to: period?.to,
    activeSampleOnly: true,
    page: 1,
  };
  const [approvedList, openList, linesList] = await Promise.all([
    reportsService.list({ ...shared, approval: 'approved', limit: 1 }),
    reportsService.list({ ...shared, approval: 'open', limit: 1 }),
    reportsService.list({ ...shared, approval: approval || undefined, limit: 8 }),
  ]);
  const approvedCount = approvedList.pagination.total;
  const openCount = openList.pagination.total;
  const approved = (row) => !!(row.lab_specialist_approved_by || row.vet_approved_by || row.is_final);
  const lines = linesList.data.map((row) => {
    const mark = approved(row) ? (ar ? 'معتمد' : 'approved') : (ar ? 'غير معتمد' : 'not approved');
    return `- ${row.report_number || row.sample_code} ${riyadhDay(row.created_at)} ${mark}`;
  });
  return {
    text: [
      `${ar ? 'التقارير المعتمدة' : 'Approved reports'}: ${approvedCount}`,
      `${ar ? 'التقارير غير المعتمدة' : 'Reports not approved'}: ${openCount}`,
      lines.length ? lines.join('\n') : '',
    ].filter(Boolean).join('\n'),
    links: linesList.data.map((row) => ({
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

const moneySections = async (customer, kinds, { period, ar, text }) => {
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
  if (kinds.includes('balance') || kinds.includes('statement') || kinds.includes('invoices') || kinds.includes('payments') || kinds.includes('profile') || kinds.includes('credit')) {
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
  if (kinds.includes('credit')) {
    const limitLine = `${ar ? 'حد الائتمان' : 'Credit limit'}: ${sar(summary.credit_limit)}`;
    blocks[0] = blocks[0] ? `${limitLine}\n${blocks[0]}` : limitLine;
    const wanted = lookupCodeFromText(text);
    let noteRows = statement.credit_notes || [];
    if (wanted?.kind === 'credit_note') {
      const hit = noteRows.filter((note) => String(note.credit_note_number || '').toUpperCase() === wanted.value);
      noteRows = hit;
      if (!hit.length) {
        blocks.push(ar
          ? `الإشعار ${wanted.value} غير موجود في كشف هذا العميل.`
          : `Credit note ${wanted.value} is not on this customer's statement.`);
      }
    }
    const notes = noteRows.slice(0, 5).map((note) => (
      `- ${note.credit_note_number || note.invoice_number || '—'} ${sar(note.total)}`
    ));
    if (notes.length) {
      blocks.push(`${ar ? 'إشعارات دائنة' : 'Credit notes'}:\n${notes.join('\n')}`);
    }
  }
  return { statement, view, text: blocks.join('\n') };
};

const buildAnswer = async (customer, kinds, text, options = {}) => {
  const { language, userRole, userPermissions } = options;
  const ar = String(language).startsWith('ar');
  const period = Object.prototype.hasOwnProperty.call(options, 'period') ? options.period : parsePeriod(text);
  const asked = [...kinds];
  if (asked.includes('profile')) {
    for (const extra of ['samples', 'reports', 'animals', 'balance', 'credit']) {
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

  const moneyKinds = ['balance', 'invoices', 'statement', 'payments', 'profile', 'credit'];
  const wantsMoney = allowed.some((kind) => moneyKinds.includes(kind));
  if (wantsMoney && canKind('balance', userRole, userPermissions)) {
    const money = await moneySections(customer, allowed, { period, ar, text });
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
        ? `يوجد أكثر من عميل. اختر الرقم لعرض بيانات العميل الصحيح.`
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

const deniedAnswer = (language) => ({
  handled: true,
  via: 'db',
  content: msgFor('insufficient', language),
  sources: [],
  structured: { lookup: true },
});

const INVOICE_STATUS_AR = {
  draft: 'مسودة',
  issued: 'صادرة',
  partial: 'جزئية',
  paid: 'مسددة',
  partial_refunded: 'مستردة جزئياً',
  refunded: 'مستردة',
  cancelled: 'ملغاة',
};

const answerSampleByCode = async ({
  text,
  code = null,
  language = 'ar',
  userPermissions = [],
  userRole = null,
}) => {
  const ar = String(language).startsWith('ar');
  const sampleCode = code || (lookupCodeFromText(text)?.kind === 'sample' ? lookupCodeFromText(text).value : null);
  if (!canKind('samples', userRole, userPermissions)) return deniedAnswer(language);
  if (!sampleCode) {
    return {
      handled: true,
      via: 'db',
      content: ar
        ? 'اكتب رقم العينة أو الباركود. مثال: حالة العينة 26001234'
        : 'Include the sample number or barcode. Example: status of sample 26001234',
      sources: [],
      structured: { lookup: true },
    };
  }
  const samplesService = require('../samples.service');
  let row;
  try {
    row = await samplesService.getByBarcode(sampleCode);
  } catch (err) {
    if (err.statusCode === 404 || err.code === 'NOT_FOUND') {
      return {
        handled: true,
        via: 'db',
        content: ar
          ? `لا توجد عينة بالرقم ${sampleCode} في سجل المختبر.`
          : `No sample ${sampleCode} is in the lab records.`,
        sources: [{ type: 'lims_samples', title: 'samples.getByBarcode' }],
        structured: { lookup: true },
      };
    }
    throw err;
  }
  const status = ar ? (STATUS_AR[row.status] || row.status) : row.status;
  const lines = [
    `${ar ? 'العينة' : 'Sample'} ${row.sample_code}`,
    `${ar ? 'الحالة' : 'Status'}: ${status}`,
  ];
  if (row.customer_name) lines.push(`${ar ? 'العميل' : 'Customer'}: ${row.customer_name}`);
  const animal = [row.animal_code, row.animal_name].filter(Boolean).join(' ');
  if (animal) lines.push(`${ar ? 'الحيوان' : 'Animal'}: ${animal}`);
  lines.push(row.invoice_number
    ? `${ar ? 'الفاتورة' : 'Invoice'}: ${row.invoice_number}${row.invoice_status ? ` (${ar ? (INVOICE_STATUS_AR[row.invoice_status] || row.invoice_status) : row.invoice_status})` : ''}`
    : `${ar ? 'الفاتورة' : 'Invoice'}: ${ar ? 'لا توجد' : 'none'}`);
  const testCount = Array.isArray(row.tests) ? row.tests.length : row.test_count;
  if (testCount != null) lines.push(`${ar ? 'الفحوصات' : 'Tests'}: ${testCount}`);
  const links = [{ type: 'sample', label: row.sample_code, href: `/samples?id=${row.id}` }];
  if (can(userRole, userPermissions, 'customers.view') && row.customer_id) {
    links.push({ type: 'customer', label: ar ? 'حساب العميل' : 'Customer account', href: `/customers?id=${row.customer_id}` });
  }
  return {
    handled: true,
    via: 'db',
    content: lines.join('\n'),
    sources: [{ type: 'lims_samples', title: 'samples.getByBarcode' }],
    structured: { lookup: true, links },
    rememberCustomerId: row.customer_id || null,
  };
};

const answerInvoiceByCode = async ({ code, language, userRole, userPermissions }) => {
  const ar = String(language).startsWith('ar');
  if (!canKind('invoices', userRole, userPermissions)) return deniedAnswer(language);
  const billing = require('../billing.service');
  const listed = await billing.listInvoices({ search: code, page: 1, limit: 5 });
  const rows = listed.data.filter((row) => String(row.invoice_number || '').toUpperCase() === code).slice(0, 5);
  if (!rows.length) {
    return {
      handled: true,
      via: 'db',
      content: ar ? `لا توجد فاتورة بالرقم ${code}.` : `No invoice ${code} is on file.`,
      sources: [{ type: 'lims_invoices', title: 'billing.listInvoices' }],
      structured: { lookup: true },
    };
  }
  const lines = rows.map((row) => {
    const status = ar ? (INVOICE_STATUS_AR[row.status] || row.status) : row.status;
    const name = row.customer_name_ar || row.customer_name || '';
    return [
      `${row.invoice_number} — ${name}`,
      `${ar ? 'الحالة' : 'Status'}: ${status}`,
      `${ar ? 'الإجمالي' : 'Total'}: ${sar(row.total)}`,
      `${ar ? 'المتبقي' : 'Balance due'}: ${sar(row.balance_due)}`,
      `${ar ? 'إشعارات دائنة' : 'Credit notes'}: ${sar(row.credit_notes_total)}`,
    ].join('\n');
  });
  return {
    handled: true,
    via: 'db',
    content: lines.join('\n\n'),
    sources: [{ type: 'lims_invoices', title: 'billing.listInvoices' }],
    structured: {
      lookup: true,
      links: rows[0]?.customer_id && can(userRole, userPermissions, 'customers.view')
        ? [{ type: 'customer', label: ar ? 'حساب العميل' : 'Customer account', href: `/customers?id=${rows[0].customer_id}` }]
        : [],
    },
    rememberCustomerId: rows.length === 1 ? rows[0].customer_id : null,
  };
};

const answerReportByCode = async ({ code, language, userRole, userPermissions }) => {
  const ar = String(language).startsWith('ar');
  if (!canKind('reports', userRole, userPermissions)) return deniedAnswer(language);
  const reportsService = require('../reports.service');
  const listed = await reportsService.list({ search: code, page: 1, limit: 5, activeSampleOnly: true });
  const rows = listed.data.filter((row) => String(row.report_number || '').toUpperCase() === code).slice(0, 5);
  if (!rows.length) {
    return {
      handled: true,
      via: 'db',
      content: ar ? `لا يوجد تقرير بالرقم ${code}.` : `No report ${code} is on file.`,
      sources: [{ type: 'lims_reports', title: 'reports.list' }],
      structured: { lookup: true },
    };
  }
  const approved = (row) => !!(row.lab_specialist_approved_by || row.vet_approved_by || row.is_final);
  const lines = rows.map((row) => {
    const mark = approved(row) ? (ar ? 'معتمد' : 'approved') : (ar ? 'غير معتمد' : 'not approved');
    return `- ${row.report_number || '—'} ${row.sample_code || ''} ${row.customer_name || ''} ${riyadhDay(row.created_at)} ${mark}`.replace(/\s+/g, ' ').trim();
  });
  return {
    handled: true,
    via: 'db',
    content: `${ar ? 'تقارير من سجل المختبر' : 'Reports from the lab record'}:\n${lines.join('\n')}`,
    sources: [{ type: 'lims_reports', title: 'reports.list' }],
    structured: {
      lookup: true,
      links: rows.map((row) => ({
        type: 'report',
        label: row.report_number || row.sample_code,
        href: `/reports/${row.id}/view`,
      })),
    },
  };
};

const answerByDocumentCode = async ({ code, language, userRole, userPermissions }) => {
  if (!code) return null;
  if (code.kind === 'sample') {
    return answerSampleByCode({ code: code.value, language, userRole, userPermissions });
  }
  if (code.kind === 'invoice') {
    return answerInvoiceByCode({ code: code.value, language, userRole, userPermissions });
  }
  if (code.kind === 'report') {
    return answerReportByCode({ code: code.value, language, userRole, userPermissions });
  }
  return null;
};

const labWideKind = (text, kinds) => {
  const t = String(text || '');
  if (kinds.includes('invoices') && /غير\s*مدفوع|\bunpaid\b/i.test(t)) return 'unpaid';
  if (kinds.includes('invoices') && parsePeriod(t) && !/عميل|customer/i.test(t)) return 'invoices';
  if (kinds.includes('samples') && /المعلقة|معلقة|قيد\s*التشغيل|آخر\s*العينات|اخر\s*العينات|pending\s+samples|recent\s+samples/i.test(t)) return 'samples';
  if (kinds.includes('reports') && reportFilter(t) && !/عميل|customer/i.test(t)) return 'reports';
  if (kinds.includes('credit') && /إجمالي|كل\s+العملاء|all\s+customers/i.test(t)) return 'credit';
  return null;
};

const answerLabWide = async ({ text, kinds, language, userRole, userPermissions }) => {
  const mode = labWideKind(text, kinds);
  if (!mode) return null;
  const ar = String(language).startsWith('ar');
  if (mode === 'unpaid' || mode === 'invoices') {
    if (!canKind('invoices', userRole, userPermissions)) return deniedAnswer(language);
    if (mode === 'unpaid') {
      const rows = await getUnpaidInvoicesReport();
      const totalDue = rows.reduce((sum, row) => sum + Number(row.balance_due || 0), 0);
      const lines = rows.slice(0, 5).map((row) => (
        `- ${row.invoice_number} ${row.customer_name || ''} ${sar(row.balance_due)}`
      ));
      return {
        handled: true,
        via: 'db',
        content: [
          `${ar ? 'فواتير غير مدفوعة من النظام' : 'Unpaid invoices from the ledger'}: ${rows.length}`,
          `${ar ? 'إجمالي المتبقي' : 'Balance due'}: ${sar(totalDue)}`,
          lines.join('\n'),
        ].filter(Boolean).join('\n'),
        sources: [{ type: 'lims_invoices', title: 'accounting.getUnpaidInvoicesReport' }],
        structured: { lookup: true },
      };
    }
    const period = parsePeriod(text);
    const billing = require('../billing.service');
    const listed = await billing.listInvoices({
      date_from: period?.from,
      date_to: period?.to,
      page: 1,
      limit: 5,
    });
    const lines = listed.data.map((row) => (
      `- ${row.invoice_number} ${row.customer_name || ''} ${sar(row.total)} ${ar ? 'متبقي' : 'due'} ${sar(row.balance_due)}`
    ));
    return {
      handled: true,
      via: 'db',
      content: [
        `${ar ? 'فواتير من النظام' : 'Invoices from the ledger'}: ${listed.pagination.total}${period?.label ? ` (${period.label})` : ''}`,
        lines.join('\n'),
      ].filter(Boolean).join('\n'),
      sources: [{ type: 'lims_invoices', title: 'billing.listInvoices' }],
      structured: { lookup: true },
    };
  }
  if (mode === 'samples') {
    if (!canKind('samples', userRole, userPermissions)) return deniedAnswer(language);
    const status = /آخر\s*العينات|اخر\s*العينات|recent\s+samples/i.test(text) ? null : parseStatus(text);
    const samplesService = require('../samples.service');
    const listed = await samplesService.list({
      status: status || undefined,
      page: 1,
      limit: 8,
    });
    const lines = listed.data.map((row) => {
      const label = ar ? (STATUS_AR[row.status] || row.status) : row.status;
      return `- ${row.sample_code} ${row.customer_name || ''} ${riyadhDay(row.created_at)} ${label}`;
    });
    return {
      handled: true,
      via: 'db',
      content: [
        `${ar ? 'عينات من سجل المختبر' : 'Samples from the lab record'}: ${listed.pagination.total}`,
        lines.join('\n'),
      ].filter(Boolean).join('\n'),
      sources: [{ type: 'lims_samples', title: 'samples.list' }],
      structured: {
        lookup: true,
        links: listed.data.map((row) => ({
          type: 'sample',
          label: row.sample_code,
          href: `/samples?id=${row.id}`,
        })),
      },
    };
  }
  if (mode === 'reports') {
    if (!canKind('reports', userRole, userPermissions)) return deniedAnswer(language);
    const reportsService = require('../reports.service');
    const approval = reportFilter(text);
    const listed = await reportsService.list({
      approval: approval || undefined,
      activeSampleOnly: true,
      page: 1,
      limit: 8,
    });
    const lines = listed.data.map((row) => (
      `- ${row.report_number || row.sample_code} ${row.customer_name || ''} ${riyadhDay(row.created_at)}`
    ));
    return {
      handled: true,
      via: 'db',
      content: [
        `${ar ? 'تقارير من سجل المختبر' : 'Reports from the lab record'}: ${listed.pagination.total}`,
        lines.join('\n'),
      ].filter(Boolean).join('\n'),
      sources: [{ type: 'lims_reports', title: 'reports.list' }],
      structured: {
        lookup: true,
        links: listed.data.map((row) => ({
          type: 'report',
          label: row.report_number || row.sample_code,
          href: `/reports/${row.id}/view`,
        })),
      },
    };
  }
  if (!canKind('credit', userRole, userPermissions)) return deniedAnswer(language);
  const balances = await getCustomerBalances();
  const totals = balances.totals || {};
  const lines = (balances.customers || []).slice(0, 5).map((row) => (
    `- ${row.full_name_ar || row.full_name}: ${ar ? 'محفظة' : 'wallet'} ${sar(row.store_credit_balance)} / ${ar ? 'مستحق' : 'due'} ${sar(row.account_balance)}`
  ));
  return {
    handled: true,
    via: 'db',
    content: [
      `${ar ? 'عملاء عليهم رصيد أو لهم محفظة' : 'Customers with a balance or wallet'}: ${ar ? 'محفظة' : 'wallet'} ${totals.customers_with_credit || 0}، ${ar ? 'مستحق' : 'due'} ${totals.customers_with_ar || 0}`,
      `${ar ? 'إجمالي المحفظة' : 'Wallet total'}: ${sar(totals.store_credit_balance)}`,
      `${ar ? 'إجمالي المستحق' : 'Amount due'}: ${sar(totals.account_balance)}`,
      lines.join('\n'),
    ].filter(Boolean).join('\n'),
    sources: [{ type: 'lims_credit', title: 'accounting.getCustomerBalances' }],
    structured: { lookup: true },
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
  const code = intent === 'customer_samples' ? null : lookupCodeFromText(text);
  if (code && code.kind !== 'credit_note') {
    return answerByDocumentCode({ code, language, userRole, userPermissions });
  }
  if (code && code.kind === 'credit_note' && !name && !phone && !memory.customerId) {
    return {
      handled: true,
      via: 'db',
      content: ar
        ? `اكتب اسم العميل مع رقم الإشعار ${code.value}.`
        : `Include the customer name with credit note ${code.value}.`,
      sources: [{ type: 'lims_credit', title: 'accounting.getCustomerStatement' }],
      structured: { lookup: true },
    };
  }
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
    const broad = await answerLabWide({ text, kinds, language, userRole, userPermissions });
    if (broad) return broad;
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
  answerSampleByCode,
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
