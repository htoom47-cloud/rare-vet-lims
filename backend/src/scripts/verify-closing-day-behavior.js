/**
 * Proves the current daily-closing behavior on a local throwaway database.
 * Does not change closing rules, does not reopen the day, and refuses any host
 * that is not this test database on localhost.
 *
 * The review expected a new invoice, created after the close, to leave the
 * closed day's report unchanged and to appear on the next lab day. This script
 * records that expectation and asserts what the services actually do.
 *
 * Usage:
 *   TEST_DATABASE_URL=postgresql://closing_test:closing_test@127.0.0.1:5432/rare_vet_closing_test \
 *   NODE_ENV=test node src/scripts/verify-closing-day-behavior.js
 */
const assert = require('assert');

const TEST_DB_NAME = 'rare_vet_closing_test';
const localUrl = process.env.TEST_DATABASE_URL
  || 'postgresql://closing_test:closing_test@127.0.0.1:5432/rare_vet_closing_test';

if (/render\.com|amazonaws|railway\.app|neon\.tech|supabase|onrender\.com/i.test(localUrl)) {
  throw new Error('REFUSED: connection looks like a hosted database');
}
if (!/127\.0\.0\.1|localhost/i.test(localUrl) || !localUrl.includes(TEST_DB_NAME)) {
  throw new Error(`REFUSED: URL must be localhost and database ${TEST_DB_NAME}`);
}

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = localUrl;
process.env.STORAGE_PATH = process.env.STORAGE_PATH || '/tmp/rare-vet-closing-test-uploads';

const { pool } = require('../config/database');
const billing = require('../services/billing.service');
const dailyClosing = require('../services/daily-closing.service');
const { getDailyFullSummary } = require('../services/accounting.service');
const { labDay, labDateSql } = require('../utils/accounting-time');

const money = (value) => Number(value || 0).toFixed(2);

const figures = (summary) => ({
  invoice_count: Number(summary.invoice_count),
  invoiced_total: money(summary.invoiced_total),
  tax_total: money(summary.tax_total),
  discount_total: money(summary.discount_total),
  expected_cash: money(summary.expected_cash),
  unpaid_count: Number(summary.unpaid_count),
});

const nextDate = (day) => {
  const [year, month, date] = day.split('-').map((part) => Number(part));
  const next = new Date(Date.UTC(year, month - 1, date + 1));
  const pad = (n) => String(n).padStart(2, '0');
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
};

const assertTestDatabase = async () => {
  const { rows } = await pool.query('SELECT current_database() AS name');
  if (rows[0].name !== TEST_DB_NAME) {
    throw new Error(`REFUSED: connected to ${rows[0].name}`);
  }
};

const ensurePurchaseInvoicesTable = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS purchase_invoices (
      id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
      total_halalas BIGINT NOT NULL DEFAULT 0,
      status VARCHAR(20) NOT NULL DEFAULT 'draft',
      payment_method VARCHAR(30),
      posting_date DATE,
      deleted_at TIMESTAMPTZ
    )
  `);
};

const resetRows = async () => {
  await pool.query('DELETE FROM journal_lines');
  await pool.query('DELETE FROM journal_entries');
  await pool.query('DELETE FROM payments');
  await pool.query('DELETE FROM invoice_items');
  await pool.query('DELETE FROM refunds');
  await pool.query('DELETE FROM invoices');
  await pool.query('DELETE FROM daily_closings');
  await pool.query('DELETE FROM audit_logs');
  await pool.query("DELETE FROM customers WHERE full_name LIKE 'CLOSING-ITEST%'");
  await pool.query("DELETE FROM users WHERE username = 'closing-itest'");
};

const issue = (customerId, userId, description, unitPrice) => billing.createInvoice({
  customer_id: customerId,
  items: [{ description, quantity: 1, unit_price: unitPrice }],
}, userId);

const run = async () => {
  await assertTestDatabase();
  await ensurePurchaseInvoicesTable();
  await resetRows();

  const role = await pool.query('SELECT id FROM roles ORDER BY id LIMIT 1');
  if (!role.rows[0]) throw new Error('test schema has no role');
  const user = await pool.query(
    `INSERT INTO users (username, email, password_hash, full_name, role_id)
     VALUES ('closing-itest', 'closing-itest@example.test', 'not-a-login', 'Closing test', $1)
     RETURNING id`,
    [role.rows[0].id]
  );
  const userId = user.rows[0].id;
  const customer = await pool.query(
    `INSERT INTO customers (full_name, mobile, created_by)
     VALUES ('CLOSING-ITEST customer', '0500000000', $1)
     RETURNING id`,
    [userId]
  );
  const customerId = customer.rows[0].id;

  const closedDay = labDay();
  const followingDay = nextDate(closedDay);
  const steps = [];

  const baseline = await issue(customerId, userId, 'CLOSING-ITEST baseline', 100);
  steps.push({
    step: 'baseline invoice before close',
    result: 'created',
    invoice: baseline.invoice_number,
    total: money(baseline.total),
  });

  const closed = await dailyClosing.closeDay(closedDay, userId, null);
  const recordedLive = figures(await getDailyFullSummary(closedDay));
  const recordedSnapshot = figures(closed.totals);
  steps.push({
    step: '1. close the day and record the report',
    result: 'closed',
    closing_number: closed.closing_number,
    live: recordedLive,
    snapshot: recordedSnapshot,
  });

  let createdAfter = null;
  let createError = null;
  try {
    createdAfter = await issue(customerId, userId, 'CLOSING-ITEST after close', 50);
  } catch (err) {
    createError = err;
  }
  steps.push({
    step: '1. create an invoice after the close',
    result: createdAfter ? 'succeeded' : 'failed',
    invoice: createdAfter?.invoice_number || null,
    total: createdAfter ? money(createdAfter.total) : null,
    error: createError ? `${createError.code || ''} ${createError.message}` : null,
  });

  let paymentError = null;
  if (createdAfter) {
    try {
      await billing.recordPayment({
        invoice_id: createdAfter.id,
        amount: createdAfter.total,
        method: 'cash',
      }, userId, null);
    } catch (err) {
      paymentError = err;
    }
  }
  const paymentCount = createdAfter
    ? Number((await pool.query('SELECT COUNT(*) AS n FROM payments WHERE invoice_id = $1', [createdAfter.id])).rows[0].n)
    : 0;
  steps.push({
    step: '2. pay the invoice while the day is closed',
    result: paymentError?.code === 'DAY_CLOSED' && paymentCount === 0 ? 'blocked' : 'not blocked',
    code: paymentError?.code || null,
    message: paymentError?.message || null,
    payments_saved: paymentCount,
  });

  const liveAfter = figures(await getDailyFullSummary(closedDay));
  const snapshotRow = await pool.query(
    'SELECT totals, status FROM daily_closings WHERE id = $1',
    [closed.id]
  );
  const snapshotAfter = figures(snapshotRow.rows[0].totals);
  const nextSummary = figures(await getDailyFullSummary(followingDay));
  const placed = await pool.query(
    `SELECT (${labDateSql('created_at')})::text AS lab_date
     FROM invoices WHERE id = $1`,
    [createdAfter.id]
  );
  const invoiceLabDate = placed.rows[0]?.lab_date || null;
  const stillClosed = snapshotRow.rows[0].status === 'closed';
  const snapshotUnchanged = JSON.stringify(snapshotAfter) === JSON.stringify(recordedSnapshot);
  const liveUnchanged = JSON.stringify(liveAfter) === JSON.stringify(recordedLive);
  const onNextDay = invoiceLabDate === followingDay && nextSummary.invoice_count === 1;
  const onClosedDay = invoiceLabDate === closedDay;

  steps.push({
    step: '3. before reopen, compare the closed day and the next day',
    day_status: snapshotRow.rows[0].status,
    reopened: false,
    snapshot_unchanged: snapshotUnchanged,
    live_report_unchanged: liveUnchanged,
    live_at_close: recordedLive,
    live_after_invoice: liveAfter,
    next_day: followingDay,
    next_day_report: nextSummary,
    new_invoice_lab_date: invoiceLabDate,
    expectation: 'closed report unchanged and the new invoice appears on the next day',
    expectation_met: stillClosed && snapshotUnchanged && liveUnchanged && onNextDay,
  });

  console.log(JSON.stringify({ closed_day: closedDay, following_day: followingDay, steps }, null, 2));

  assert.ok(createdAfter?.id, 'creating an invoice after close should succeed');
  assert.strictEqual(paymentError?.code, 'DAY_CLOSED');
  assert.strictEqual(paymentCount, 0);
  assert.strictEqual(stillClosed, true);
  assert.strictEqual(snapshotUnchanged, true, 'stored closing snapshot should stay as written at close');
  assert.strictEqual(onClosedDay, true, 'current behavior dates the new invoice on the closed lab day');
  assert.strictEqual(liveAfter.invoice_count, recordedLive.invoice_count + 1);
  assert.strictEqual(
    liveAfter.invoiced_total,
    money(Number(recordedLive.invoiced_total) + Number(createdAfter.total))
  );
  assert.strictEqual(nextSummary.invoice_count, 0);
  assert.strictEqual(onNextDay, false);
  assert.strictEqual(liveUnchanged, false);

  await resetRows();
  await pool.end();
};

run().catch(async (err) => {
  console.error(err);
  try { await pool.end(); } catch (_) { /* pool may not be open */ }
  process.exit(1);
});
