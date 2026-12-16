/**
 * The attached statement template, checked against official LIMS amounts.
 * Reads localhost only. Does not call Groq and does not write.
 */
const path = require('path');
const fs = require('fs');
const assert = require('assert');

const envCandidates = [
  process.env.DOTENV_CONFIG_PATH,
  path.join(__dirname, '../../../../rare-vet-lims/backend/.env'),
  path.join(__dirname, '../../.env'),
].filter(Boolean);
for (const file of envCandidates) {
  if (fs.existsSync(file)) {
    require('dotenv').config({ path: file });
    break;
  }
}

const source = fs.readFileSync(path.join(__dirname, '../services/customer-statement-document.service.js'), 'utf8');
const pdfSource = fs.readFileSync(path.join(__dirname, '../utils/customer-statement-export.js'), 'utf8');
assert.ok(!/\b(INSERT|UPDATE|DELETE|DROP)\b/.test(source));
assert.ok(!source.includes('groq') && !source.includes('createResponse'));
assert.ok(pdfSource.includes("size: 'A4'"));
assert.ok(!pdfSource.includes("layout: 'landscape'"));
assert.ok(pdfSource.includes('ACCOUNT STATEMENT'));
assert.ok(pdfSource.includes('#5B3A29'));
assert.ok(pdfSource.includes('#C9A86A'));

const { assembleStatementDocument, ownCustomerId } = require('../services/customer-statement-document.service');

const days = [
  ['2026-11-17', 22, 594],
  ['2026-11-28', 175, 4725],
  ['2026-11-29', 144, 3888],
  ['2026-11-30', 82, 2214],
  ['2026-12-01', 88, 2376],
  ['2026-12-02', 76, 2052],
  ['2026-12-05', 139, 3753],
  ['2026-12-06', 1, 27],
  ['2026-12-07', 123, 3321],
  ['2026-12-08', 166, 4482],
  ['2026-12-09', 100, 2700],
  ['2026-12-10', 1, 27],
  ['2026-12-12', 168, 4536],
  ['2026-12-13', 51, 1377],
  ['2026-12-14', 185, 4995],
  ['2026-12-15', 119, 3213],
];

const facts = {
  customer: { id: 'cust-1', full_name: 'Customer', full_name_ar: 'عميل الاختبار', mobile: '' },
  invoices: days.map(([day, , total], index) => ({
    created_at: `${day}T09:00:00+03:00`,
    total,
    invoice_number: `INV-${index}`,
  })),
  payments: [
    { created_at: '2026-11-17T17:28:00+03:00', amount: 2000, method: 'store_credit' },
    { created_at: '2026-11-18T10:00:00+03:00', amount: 100, method: 'credit' },
  ],
  deposits: [
    { entry_type: 'deposit', amount: 2000, method: 'bank_transfer', created_at: '2026-11-17T17:28:00+03:00' },
    { entry_type: 'deposit', amount: 20000, method: 'bank_transfer', created_at: '2026-11-20T18:30:00+03:00' },
    { entry_type: 'deposit', amount: 10000, method: 'bank_transfer', created_at: '2026-12-08T18:00:00+03:00' },
  ],
  creditNotes: [],
  refunds: [],
  samplesByDay: Object.fromEntries(days.map(([day, count]) => [day, count])),
  official: {
    total_invoiced: 44280,
    total_paid: 2100,
    total_credited: 0,
    balance_due: 12280,
    credit_limit: 0,
    store_credit_balance: 0,
  },
};

const period = { from: '2026-11-17', to: '2026-12-15' };
const view = assembleStatementDocument(facts, period, { issuedOn: '2026-12-16' });
assert.strictEqual(view.statement_no, 'KS-2026-1216');
assert.strictEqual(view.issued_on, '16/12/2026');
assert.strictEqual(view.period_label, '17/11/2026 - 15/12/2026');
assert.strictEqual(view.summary.samples, 1640);
assert.strictEqual(view.summary.rate, 27);
assert.strictEqual(view.summary.charges, 44280);
assert.strictEqual(view.summary.receipts, 32000);
assert.strictEqual(view.summary.closing, 12280);
assert.strictEqual(view.summary.side, 'due');
assert.strictEqual(view.summary.balance_due, 12280);
assert.ok(!view.rows.some((row) => row.kind === 'opening'));
assert.strictEqual(view.rows.filter((row) => row.kind === 'receipt').length, 3);
assert.ok(view.rows.every((row) => row.description !== 'رصيد العميل'));

const byCredit = (amount) => view.rows.find((row) => row.kind === 'receipt' && row.credit === amount);
assert.strictEqual(byCredit(2000).balance, -1406);
assert.strictEqual(byCredit(2000).side, 'credit');
assert.strictEqual(byCredit(2000).description, 'حوالة بنكية');
assert.strictEqual(byCredit(20000).balance, -21406);
assert.strictEqual(byCredit(20000).side, 'credit');
assert.strictEqual(byCredit(10000).balance, -4568);
assert.strictEqual(byCredit(10000).side, 'credit');
assert.strictEqual(view.rows[0].samples, 22);
assert.strictEqual(view.rows[0].debit, 594);
assert.strictEqual(view.rows[0].balance, 594);
assert.strictEqual(view.rows[0].side, 'due');
assert.strictEqual(view.rows[view.rows.length - 1].balance, 12280);
assert.strictEqual(view.rows[view.rows.length - 1].side, 'due');

const later = assembleStatementDocument(facts, { from: '2026-11-28', to: '2026-12-15' }, { issuedOn: '2026-12-16' });
assert.strictEqual(later.rows[0].kind, 'opening');
assert.strictEqual(later.rows[0].balance, -21406);
assert.strictEqual(later.rows[0].side, 'credit');
assert.strictEqual(later.summary.closing, 12280);

const cash = assembleStatementDocument({
  ...facts,
  payments: [{ created_at: '2026-11-18T11:00:00+03:00', amount: 50, method: 'cash' }],
  deposits: [],
  invoices: [{ created_at: '2026-11-18T09:00:00+03:00', total: 80, invoice_number: 'INV' }],
  samplesByDay: { '2026-11-18': 1 },
  official: facts.official,
}, null, { issuedOn: '2026-12-16' });
assert.strictEqual(cash.summary.receipts, 50);
assert.strictEqual(cash.rows.find((row) => row.kind === 'receipt').description, 'سداد نقدي');

const orphanSamples = assembleStatementDocument({
  customer: facts.customer,
  invoices: [{ created_at: '2026-10-03T09:00:00+03:00', total: 100.06, invoice_number: 'INV-1' }],
  payments: [{ created_at: '2026-08-04T06:13:00Z', amount: 0.01, method: 'cash' }],
  deposits: [],
  creditNotes: [],
  refunds: [],
  samplesByDay: { '2026-07-11': 2, '2026-10-03': 0 },
  official: facts.official,
}, null, { issuedOn: '2026-12-16' });
assert.ok(!orphanSamples.rows.some((row) => row.kind === 'charge' && !row.debit));
assert.ok(!orphanSamples.rows.some((row) => row.date === '11/07/2026'));
assert.strictEqual(orphanSamples.rows.filter((row) => row.kind === 'charge').length, 1);
assert.strictEqual(orphanSamples.rows.find((row) => row.kind === 'charge').debit, 100.06);
assert.strictEqual(orphanSamples.summary.samples, 2);
assert.strictEqual(orphanSamples.summary.charges, 100.06);

assert.strictEqual(ownCustomerId(['a'], ''), 'a');
assert.strictEqual(ownCustomerId(['a', 'b'], ''), null);
assert.strictEqual(ownCustomerId(['a', 'b'], 'b'), 'b');
assert.strictEqual(ownCustomerId(['a'], 'b'), null);

console.log('statement template ok');

async function main() {
  const hostOf = (url) => {
    try { return new URL(url).hostname; } catch { return ''; }
  };
  const host = hostOf(process.env.DATABASE_URL || '') || process.env.DB_HOST || '';
  if (host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error(`refusing database host ${host || '(empty)'}`);
  }
  const { getCustomerStatement } = require('../services/accounting.service');
  const { loadStatementDocument } = require('../services/customer-statement-document.service');
  const { renderStatementPdf } = require('../utils/customer-statement-export');
  const { query, pool } = require('../config/database');
  const picked = await query(
    `SELECT c.id
     FROM customers c
     JOIN invoices i ON i.customer_id = c.id AND i.deleted_at IS NULL AND i.status <> 'cancelled'
     WHERE c.deleted_at IS NULL AND c.is_active = true
     GROUP BY c.id
     ORDER BY COUNT(i.id) DESC
     LIMIT 1`
  );
  const id = picked.rows[0]?.id;
  assert.ok(id, 'need one local customer');
  const official = await getCustomerStatement(id, { allPayments: true });
  const document = await loadStatementDocument(id, null, { issuedOn: '2026-12-16' });
  const closing = Math.round(Number(document.summary.closing) * 100);
  const expected = Math.round(Number(official.summary.balance_due) * 100)
    - Math.round(Number(official.summary.store_credit_balance) * 100);
  if (closing !== expected) {
    const kinds = {};
    for (const row of document.rows) {
      kinds[row.kind] = (kinds[row.kind] || 0) + Math.round(Number(row.debit || 0) * 100) - Math.round(Number(row.credit || 0) * 100);
    }
    throw new Error(`closing ${closing} official net ${expected} parts ${JSON.stringify(kinds)}`);
  }
  assert.strictEqual(Math.round(Number(document.summary.charges) * 100), Math.round(Number(official.summary.total_invoiced) * 100));
  const pdf = await renderStatementPdf(view);
  assert.strictEqual(pdf.slice(0, 5).toString(), '%PDF-');
  assert.ok(pdf.length > 2000);
  const templatePdf = await renderStatementPdf(document);
  assert.strictEqual(templatePdf.slice(0, 5).toString(), '%PDF-');
  console.log(JSON.stringify({
    closing,
    due: Number(official.summary.balance_due),
    credit: Number(official.summary.store_credit_balance),
    charges: document.summary.charges,
    receipts: document.summary.receipts,
    samples: document.summary.samples,
    pdf: pdf.length,
  }));
  console.log('statement ledger ok');
  await pool.end();
}

main().catch(async (err) => {
  console.error(err);
  try {
    const { pool } = require('../config/database');
    await pool.end();
  } catch { /* not opened */ }
  process.exit(1);
});
