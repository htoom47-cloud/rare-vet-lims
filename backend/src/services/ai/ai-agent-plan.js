/**
 * Turn a staff question into tool names. No database and no model call.
 */
const {
  extractCustomerName,
  normalizeArabic,
  sampleCodeFromText,
  isChoice,
  isClinicalQuestion,
} = require('./ai-domain');
const { redactText } = require('./ai-redact');

const TOOL_NAMES = [
  'searchCustomers',
  'getCustomerSummary',
  'getCustomerSamples',
  'countCustomerSamples',
  'getCustomerAnimals',
  'getCustomerBalance',
  'getCustomerStatement',
  'getCustomerInvoices',
  'getCustomerPayments',
  'getSampleResults',
  'compareAnimalResults',
  'getDashboardStatistics',
  'getPendingReports',
  'getTestPrice',
  'getInventorySummary',
  'getDeviceStatus',
  'getQualityControlStatus',
  'getRevenueSummary',
];

const ALLOWED = new Set(TOOL_NAMES);
const PERIODS = new Set(['today', 'this_month', 'last_7', 'last_30', 'all']);
const KIND_OF = {
  getCustomerSummary: 'profile',
  getCustomerSamples: 'samples',
  countCustomerSamples: 'samples',
  getCustomerAnimals: 'animals',
  getCustomerBalance: 'balance',
  getCustomerStatement: 'statement',
  getCustomerInvoices: 'invoices',
  getCustomerPayments: 'payments',
};
const TOOL_FOR = {
  profile: 'getCustomerSummary',
  samples: 'countCustomerSamples',
  animals: 'getCustomerAnimals',
  balance: 'getCustomerBalance',
  statement: 'getCustomerStatement',
  invoices: 'getCustomerInvoices',
  payments: 'getCustomerPayments',
  reports: 'getCustomerReports',
  results: 'getSampleResults',
};

const unique = (items) => [...new Set(items.filter(Boolean))];

const redactQuestion = (text) => {
  let out = String(text || '');
  const name = extractCustomerName(out);
  for (const part of name.split(' ').filter((piece) => piece.length >= 3)) {
    const escaped = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'g'), '[customer]');
  }
  return redactText(out).replace(/\d[\d.,]{2,}/g, '[number]');
};

const explicitRequest = (text) => {
  const n = normalizeArabic(text);
  const kinds = [];
  const tools = [];
  if (/كشف\s*حساب/.test(n)) kinds.push('statement');
  if (/رصيد|مستحق|باقي|متبقي|كم\s+عليه/.test(n) && !kinds.includes('statement')) kinds.push('balance');
  if (/فواتير|فاتوره|اشعار|اشعارات/.test(n)) kinds.push('invoices');
  if (/(?:دفع|سدد|تسديد|مدفوع)/.test(n) && !/ايراد|تحصيل/.test(n)) kinds.push('payments');
  if (/تقارير|تقرير/.test(n) && !/اعتماد/.test(n)) kinds.push('reports');
  if (/حيوان/.test(n)) kinds.push('animals');
  if (/(?:نتائج|نتيجه)/.test(n) && !isClinicalQuestion(text)) {
    if (sampleCodeFromText(text)) tools.push('getSampleResults');
    else kinds.push('results');
  }
  if (/عينات|عينه|تحاليل|تحليلات/.test(n)) kinds.push('samples');
  if (/قارن|مقارن/.test(n)) tools.push('compareAnimalResults');
  if (/مخزون|نواقص|ناقص/.test(n)) tools.push('getInventorySummary');
  if (/اجهزه|جهاز|نورما|مندري/.test(n)) tools.push('getDeviceStatus');
  if (/جوده|ضبط\s*الجوده|رقابه/.test(n)) tools.push('getQualityControlStatus');
  if (/ايراد|تحصيل/.test(n)) tools.push('getRevenueSummary');
  if (/لوحه|احصائ/.test(n)) tools.push('getDashboardStatistics');
  if (tools.includes('compareAnimalResults')) {
    const kept = kinds.filter((kind) => kind !== 'results');
    kinds.length = 0;
    kinds.push(...kept);
  }
  if (!kinds.length && /بيانات|ملخص|ابحث/.test(n) && /عميل/.test(n)) kinds.push('profile');
  return { kinds: unique(kinds), tools: unique(tools) };
};

const planLocally = (text) => {
  if (isChoice(text)) return { mode: 'lookup', kinds: null, tools: [] };
  if (isClinicalQuestion(text)) return { mode: 'skip' };
  const request = explicitRequest(text);
  const follow = /(?:منها|منهم|منهن|بنفس)/.test(normalizeArabic(text));
  if (!request.kinds.length && !request.tools.length && follow) {
    return { mode: 'lookup', kinds: null, tools: [] };
  }
  if (request.kinds.length || request.tools.length) {
    return { mode: 'run', ...request };
  }
  const n = normalizeArabic(text);
  if (/مختبر|فحص|عميل|عينه|حساب|رصيد|جهاز|مخزون/.test(n) && n.length > 12) {
    return { mode: 'model' };
  }
  return { mode: 'skip' };
};

/** Model output may only name an allowed tool. SQL-shaped payloads are rejected. */
const acceptPlan = (json) => {
  const empty = {
    tools: [], kinds: [], periodToken: null, useMemory: false, clarify: '', rejected: false,
  };
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { ...empty, rejected: true };
  if (/\b(select|insert|update|delete|drop|alter)\b/i.test(JSON.stringify(json))) {
    return { ...empty, rejected: true };
  }
  const kinds = [];
  const tools = [];
  let periodToken = null;
  for (const call of Array.isArray(json.tools) ? json.tools : []) {
    const name = String(call?.name || '');
    if (!ALLOWED.has(name)) continue;
    const token = String(call?.period || json.period || '');
    if (!periodToken && PERIODS.has(token) && token !== 'all') periodToken = token;
    if (KIND_OF[name]) kinds.push(KIND_OF[name]);
    else tools.push(name);
  }
  let clarify = typeof json.clarify === 'string'
    ? json.clarify.replace(/\d[\d.,]{2,}/g, '').slice(0, 240).trim()
    : '';
  if (/[{};]/.test(clarify)) clarify = '';
  return {
    tools: unique(tools),
    kinds: unique(kinds),
    periodToken,
    useMemory: !!json.use_memory,
    clarify,
    rejected: false,
  };
};

const toolsForKinds = (kinds, text) => (kinds || []).map((kind) => {
  if (kind === 'samples') {
    return /كم|عدد|عند|عينه|تحاليل/.test(normalizeArabic(text))
      ? 'countCustomerSamples'
      : 'getCustomerSamples';
  }
  return TOOL_FOR[kind];
}).filter((name) => name && name !== 'getSampleResults');

module.exports = {
  TOOL_NAMES,
  KIND_OF,
  redactQuestion,
  explicitRequest,
  planLocally,
  acceptPlan,
  toolsForKinds,
};
