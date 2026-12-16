/**
 * Present the documents already returned by accounting.getCustomerStatement.
 * Official totals are copied from statement.summary. The running balance only
 * accumulates those same invoice, payment, and credit-note amounts.
 */

const RIYADH = 'Asia/Riyadh';

const cents = (value) => Math.round((Number(value) || 0) * 100);

const moneyNumber = (value) => cents(value) / 100;

const riyadhDay = (value) => {
  const date = value ? new Date(value) : new Date();
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-CA', { timeZone: RIYADH });
};

const METHOD_AR = {
  cash: 'نقدي',
  card: 'شبكة',
  network: 'شبكة',
  transfer: 'تحويل',
  bank_transfer: 'تحويل بنكي',
  credit: 'آجل',
  store_credit: 'رصيد العميل',
  tamara: 'تمارا',
  mada: 'مدى',
};

const methodLabel = (method, ar) => {
  const key = String(method || '').trim();
  if (!key) return ar ? 'دفعة' : 'Payment';
  if (!ar) return key;
  return METHOD_AR[key] || key;
};

const inPeriod = (value, period) => {
  if (!period?.from && !period?.to) return true;
  const day = riyadhDay(value);
  if (!day) return false;
  if (period.from && day < period.from) return false;
  if (period.to && day > period.to) return false;
  return true;
};

/**
 * @param {object} statement getCustomerStatement() result
 * @param {{from?: string, to?: string, label?: string}|null} period
 */
const buildStatementView = (statement, period = null) => {
  const summary = statement.summary || {};
  const documents = [];

  for (const invoice of statement.invoices || []) {
    documents.push({
      at: invoice.created_at,
      doc: invoice.invoice_number || '',
      description: 'فاتورة',
      description_en: 'Invoice',
      debit: moneyNumber(invoice.total),
      credit: 0,
      kind: 'invoice',
      status: invoice.status || '',
      balance_due: moneyNumber(invoice.balance_due),
    });
  }
  for (const payment of statement.payments || []) {
    documents.push({
      at: payment.created_at,
      doc: payment.reference_number || payment.invoice_number || '',
      description: `دفعة ${methodLabel(payment.method, true)}`,
      description_en: `Payment ${methodLabel(payment.method, false)}`,
      debit: 0,
      credit: moneyNumber(payment.amount),
      kind: 'payment',
      method: payment.method || '',
    });
  }
  for (const note of statement.credit_notes || []) {
    const reason = String(note.reason || '').trim().slice(0, 80);
    documents.push({
      at: note.created_at,
      doc: note.credit_note_number || note.invoice_number || '',
      description: reason ? `إشعار دائن ${reason}` : 'إشعار دائن',
      description_en: reason ? `Credit note ${reason}` : 'Credit note',
      debit: 0,
      credit: moneyNumber(note.total),
      kind: 'credit_note',
    });
  }

  documents.sort((a, b) => new Date(a.at || 0) - new Date(b.at || 0));

  let running = 0;
  const withBalance = documents.map((row) => {
    running += cents(row.debit) - cents(row.credit);
    return {
      ...row,
      date: riyadhDay(row.at),
      balance: running / 100,
    };
  });

  const openingCents = withBalance
    .filter((row) => !inPeriod(row.at, period))
    .reduce((sum, row) => sum + cents(row.debit) - cents(row.credit), 0);
  const visible = withBalance.filter((row) => inPeriod(row.at, period));
  const rows = [];
  if (period && (period.from || period.to) && openingCents !== 0) {
    rows.push({
      date: period.from || '',
      doc: '',
      description: 'رصيد ما قبل الفترة',
      description_en: 'Balance before the period',
      debit: 0,
      credit: 0,
      balance: openingCents / 100,
      kind: 'opening',
    });
  }
  rows.push(...visible.map((row) => ({
    date: row.date,
    doc: row.doc,
    description: row.description,
    description_en: row.description_en,
    debit: row.debit,
    credit: row.credit,
    balance: row.balance,
    kind: row.kind,
  })));

  const methods = new Map();
  for (const payment of statement.payments || []) {
    if (period && !inPeriod(payment.created_at, period)) continue;
    const key = payment.method || 'unknown';
    const prev = methods.get(key) || { method: key, count: 0, amountCents: 0 };
    prev.count += 1;
    prev.amountCents += cents(payment.amount);
    prev.amount = prev.amountCents / 100;
    methods.set(key, prev);
  }

  const invoices = statement.invoices || [];
  const settled = invoices.filter((row) => Number(row.balance_due || 0) <= 0.009).length;

  return {
    period: period || null,
    payments_capped: (statement.payments || []).length >= 50,
    summary: {
      total_invoiced: summary.total_invoiced,
      total_paid: summary.total_paid,
      total_credited: summary.total_credited,
      balance_due: summary.balance_due,
      credit_limit: summary.credit_limit,
      store_credit_balance: summary.store_credit_balance,
    },
    invoice_counts: {
      total: invoices.length,
      settled,
      open: invoices.length - settled,
    },
    credit_note_count: (statement.credit_notes || []).length,
    methods: [...methods.values()].map(({ method, count, amount }) => ({ method, count, amount })),
    rows,
  };
};

module.exports = {
  buildStatementView,
  methodLabel,
  riyadhDay,
};
