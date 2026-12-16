/**
 * Customer account statement arranged from official LIMS documents.
 * Invoice totals, credit notes, refunds, payments, and store-credit
 * deposits come from the accounting records. This file does not decide
 * what the customer owes; the closing net is the arranged documents,
 * and the official balance_due and store_credit_balance are copied through.
 *
 * A bank transfer recorded as a store-credit deposit is a receipt.
 * A later store_credit payment that settles an invoice is the same money
 * and is not listed again. An آجل marker is not cash.
 */
const { query } = require('../config/database');
const { notDeleted } = require('../utils/soft-delete-sql');
const { labDay } = require('../utils/accounting-time');
const { getCustomerStatement } = require('./accounting.service');

const SKIP_METHOD = new Set(['credit', 'store_credit']);
const TABLE_MISSING = '42P01';
const COLUMN_MISSING = '42703';

const cents = (value) => Math.round((Number(value) || 0) * 100);
const money = (halalas) => halalas / 100;

const pad = (value) => String(value).padStart(2, '0');

const dmy = (isoDay) => {
  if (!isoDay) return '';
  const [year, month, day] = String(isoDay).slice(0, 10).split('-');
  if (!year || !month || !day) return '';
  return `${day}/${month}/${year}`;
};

const riyadhClock = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Riyadh',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const pick = (type) => parts.find((part) => part.type === type)?.value || '00';
  return `${pick('hour')}:${pick('minute')}`;
};

const sideOf = (halalas) => {
  if (halalas > 0) return 'due';
  if (halalas < 0) return 'credit';
  return 'settled';
};

const METHOD_LABEL = {
  cash: ['سداد نقدي', 'Cash payment'],
  card: ['سداد بالشبكة', 'Card payment'],
  network: ['سداد بالشبكة', 'Card payment'],
  mada: ['سداد مدى', 'Mada payment'],
  transfer: ['حوالة بنكية', 'Bank transfer'],
  bank_transfer: ['حوالة بنكية', 'Bank transfer'],
  tamara: ['تمارا', 'Tamara'],
};

const methodText = (method) => METHOD_LABEL[String(method || '').trim()] || ['دفعة', 'Payment'];

const inPeriod = (isoDay, period) => {
  if (!period?.from && !period?.to) return true;
  if (!isoDay) return false;
  if (period.from && isoDay < period.from) return false;
  if (period.to && isoDay > period.to) return false;
  return true;
};

const loadDeposits = async (customerId) => {
  try {
    const result = await query(
      `SELECT entry_type, amount, method, created_at
       FROM customer_store_credit_entries
       WHERE customer_id = $1
         AND entry_type IN ('deposit', 'reversal')
       ORDER BY created_at`,
      [customerId]
    );
    return result.rows;
  } catch (err) {
    if (err.code === TABLE_MISSING || err.code === COLUMN_MISSING) return [];
    throw err;
  }
};

const loadRefunds = async (customerId) => {
  try {
    const result = await query(
      `SELECT r.amount, r.created_at, i.invoice_number
       FROM refunds r
       JOIN invoices i ON i.id = r.invoice_id
       WHERE i.customer_id = $1 AND ${notDeleted('i')}`,
      [customerId]
    );
    return result.rows;
  } catch (err) {
    if (err.code === TABLE_MISSING || err.code === COLUMN_MISSING) return [];
    throw err;
  }
};

const loadSamplesByDay = async (customerId) => {
  const result = await query(
    `SELECT (s.created_at AT TIME ZONE 'Asia/Riyadh')::date AS day, COUNT(*)::int AS n
     FROM samples s
     WHERE s.customer_id = $1 AND ${notDeleted('s')}
     GROUP BY 1`,
    [customerId]
  );
  const counts = {};
  for (const row of result.rows) {
    const day = labDay(row.day);
    counts[day] = (counts[day] || 0) + Number(row.n || 0);
  }
  return counts;
};

/**
 * @param {object} facts official rows already loaded from LIMS
 * @param {{from?: string, to?: string}|null} period
 * @param {{issuedOn?: string}} [options]
 */
const assembleStatementDocument = (facts, period = null, options = {}) => {
  const official = facts.official || {};
  const samplesByDay = facts.samplesByDay || {};
  const charges = new Map();

  for (const invoice of facts.invoices || []) {
    const day = labDay(invoice.created_at);
    const current = charges.get(day) || { debit: 0, samples: Number(samplesByDay[day] || 0) };
    current.debit += cents(invoice.total);
    charges.set(day, current);
  }
  for (const [day, count] of Object.entries(samplesByDay)) {
    if (!charges.has(day) && count > 0) charges.set(day, { debit: 0, samples: count });
  }

  const movements = [];
  for (const [day, row] of charges) {
    if (!row.debit && !row.samples) continue;
    movements.push({
      at: `${day}T00:00:00+03:00`,
      sort: 0,
      day,
      date: dmy(day),
      description: 'فحوصات مختبرية',
      description_en: 'Laboratory tests',
      samples: row.samples || '',
      debit: money(row.debit),
      credit: 0,
      kind: 'charge',
    });
  }

  for (const payment of facts.payments || []) {
    const method = String(payment.method || '').trim();
    if (SKIP_METHOD.has(method)) continue;
    const day = labDay(payment.created_at);
    const [ar, en] = methodText(method);
    movements.push({
      at: payment.created_at,
      sort: 1,
      day,
      date: `${dmy(day)} ${riyadhClock(payment.created_at)}`.trim(),
      description: ar,
      description_en: en,
      samples: '',
      debit: 0,
      credit: money(cents(payment.amount)),
      kind: 'receipt',
      method,
    });
  }

  for (const entry of facts.deposits || []) {
    const day = labDay(entry.created_at);
    const type = String(entry.entry_type || '');
    if (type === 'deposit') {
      const [ar, en] = methodText(entry.method);
      movements.push({
        at: entry.created_at,
        sort: 1,
        day,
        date: `${dmy(day)} ${riyadhClock(entry.created_at)}`.trim(),
        description: ar,
        description_en: en,
        samples: '',
        debit: 0,
        credit: money(cents(entry.amount)),
        kind: 'receipt',
        method: entry.method || '',
      });
    } else if (type === 'reversal') {
      movements.push({
        at: entry.created_at,
        sort: 2,
        day,
        date: `${dmy(day)} ${riyadhClock(entry.created_at)}`.trim(),
        description: 'عكس حوالة',
        description_en: 'Transfer reversal',
        samples: '',
        debit: money(cents(entry.amount)),
        credit: 0,
        kind: 'reversal',
      });
    }
  }

  for (const note of facts.creditNotes || facts.credit_notes || []) {
    const day = labDay(note.created_at);
    const reason = String(note.reason || '').trim().slice(0, 60);
    movements.push({
      at: note.created_at,
      sort: 1,
      day,
      date: dmy(day),
      description: reason ? `إشعار دائن ${reason}` : 'إشعار دائن',
      description_en: reason ? `Credit note ${reason}` : 'Credit note',
      samples: '',
      debit: 0,
      credit: money(cents(note.total)),
      kind: 'credit_note',
    });
  }

  for (const refund of facts.refunds || []) {
    const day = labDay(refund.created_at);
    movements.push({
      at: refund.created_at,
      sort: 2,
      day,
      date: `${dmy(day)} ${riyadhClock(refund.created_at)}`.trim(),
      description: 'مرتجع',
      description_en: 'Refund',
      samples: '',
      debit: money(cents(refund.amount)),
      credit: 0,
      kind: 'refund',
    });
  }

  movements.sort((a, b) => {
    const delta = new Date(a.at).getTime() - new Date(b.at).getTime();
    if (delta) return delta;
    return a.sort - b.sort;
  });

  let running = 0;
  const withBalance = movements.map((row) => {
    running += cents(row.debit) - cents(row.credit);
    return {
      ...row,
      balance: money(running),
      side: sideOf(running),
    };
  });

  const opening = withBalance
    .filter((row) => !inPeriod(row.day, period))
    .reduce((sum, row) => sum + cents(row.debit) - cents(row.credit), 0);
  const visible = withBalance.filter((row) => inPeriod(row.day, period));
  const rows = [];
  if ((period?.from || period?.to) && opening !== 0) {
    rows.push({
      date: dmy(period.from || visible[0]?.day || ''),
      description: 'رصيد افتتاحي',
      description_en: 'Opening balance',
      samples: '',
      debit: 0,
      credit: 0,
      balance: money(opening),
      side: sideOf(opening),
      kind: 'opening',
    });
  }
  rows.push(...visible.map(({ at, sort, day, ...row }) => row));

  const periodSamples = Object.entries(samplesByDay)
    .filter(([day]) => inPeriod(day, period))
    .reduce((sum, [, count]) => sum + count, 0);
  const chargeCents = visible
    .filter((row) => row.kind === 'charge')
    .reduce((sum, row) => sum + cents(row.debit), 0);
  const receiptCents = visible
    .filter((row) => row.kind === 'receipt')
    .reduce((sum, row) => sum + cents(row.credit), 0);
  const closing = opening + visible.reduce((sum, row) => sum + cents(row.debit) - cents(row.credit), 0);
  const rate = periodSamples > 0 && chargeCents % periodSamples === 0
    ? money(chargeCents / periodSamples)
    : null;

  const issued = options.issuedOn || labDay(new Date());
  const [year, month, day] = issued.split('-');
  const periodFrom = period?.from || withBalance[0]?.day || issued;
  const periodTo = period?.to || withBalance[withBalance.length - 1]?.day || issued;

  return {
    period: period || null,
    payments_capped: false,
    statement_no: `KS-${year}-${month}${day}`,
    issued_on: dmy(issued),
    period_label: `${dmy(periodFrom)} - ${dmy(periodTo)}`,
    customer: {
      id: facts.customer?.id || null,
      name: facts.customer?.full_name || '',
      name_ar: facts.customer?.full_name_ar || '',
      mobile: facts.customer?.mobile || '',
    },
    summary: {
      total_invoiced: official.total_invoiced,
      total_paid: official.total_paid,
      total_credited: official.total_credited,
      balance_due: official.balance_due,
      credit_limit: official.credit_limit,
      store_credit_balance: official.store_credit_balance,
      samples: periodSamples,
      rate,
      charges: money(chargeCents),
      receipts: money(receiptCents),
      closing: money(closing),
      side: sideOf(closing),
    },
    rows,
  };
};

const ownCustomerId = (ids, requested) => {
  const list = Array.isArray(ids) ? ids : [];
  const wanted = String(requested || '').trim().toLowerCase();
  if (wanted) return list.find((id) => String(id).toLowerCase() === wanted) || null;
  return list.length === 1 ? list[0] : null;
};

const loadStatementDocument = async (customerId, period = null, options = {}) => {
  const statement = await getCustomerStatement(customerId, { allPayments: true });
  const [deposits, refunds, samplesByDay] = await Promise.all([
    loadDeposits(customerId),
    loadRefunds(customerId),
    loadSamplesByDay(customerId),
  ]);
  return assembleStatementDocument({
    customer: statement.customer,
    invoices: statement.invoices,
    payments: statement.payments,
    creditNotes: statement.credit_notes,
    deposits,
    refunds,
    samplesByDay,
    official: statement.summary,
  }, period, options);
};

module.exports = {
  assembleStatementDocument,
  loadStatementDocument,
  ownCustomerId,
  sideOf,
};
