/**
 * Proves the current daily-closing behavior on a local throwaway database.
 * Does not change closing rules, does not reopen the day, and refuses any host
 * that is not this test database on localhost.
 *
 * A closed lab day rejects a new invoice. The stored snapshot and the live
 * report for that day stay as they were at close.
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
  const extraInvoices = Number((await pool.query(
    'SELECT COUNT(*) AS n FROM invoices WHERE customer_id = $1',
    [customerId]
  )).rows[0].n) - 1;
  steps.push({
    step: '1. create an invoice after the close',
    result: createError?.code === 'DAY_CLOSED' && !createdAfter ? 'blocked' : 'not blocked',
    code: createError?.code || null,
    extra_invoices: extraInvoices,
  });

  const liveAfter = figures(await getDailyFullSummary(closedDay));
  const snapshotRow = await pool.query(
    'SELECT totals, status FROM daily_closings WHERE id = $1',
    [closed.id]
  );
  const snapshotAfter = figures(snapshotRow.rows[0].totals);
  const nextSummary = figures(await getDailyFullSummary(followingDay));
  const stillClosed = snapshotRow.rows[0].status === 'closed';
  const snapshotUnchanged = JSON.stringify(snapshotAfter) === JSON.stringify(recordedSnapshot);
  const liveUnchanged = JSON.stringify(liveAfter) === JSON.stringify(recordedLive);

  steps.push({
    step: '2. closed day report stays on the snapshot',
    day_status: snapshotRow.rows[0].status,
    snapshot_unchanged: snapshotUnchanged,
    live_report_unchanged: liveUnchanged,
    next_day: followingDay,
    next_day_invoice_count: nextSummary.invoice_count,
  });

  console.log(JSON.stringify({ closed_day: closedDay, following_day: followingDay, steps }, null, 2));

  assert.strictEqual(createError?.code, 'DAY_CLOSED');
  assert.strictEqual(createdAfter, null);
  assert.strictEqual(extraInvoices, 0);
  assert.strictEqual(stillClosed, true);
  assert.strictEqual(snapshotUnchanged, true, 'stored closing snapshot should stay as written at close');
  assert.strictEqual(liveUnchanged, true, 'live report should stay equal to the snapshot');
  assert.strictEqual(nextSummary.invoice_count, 0);

  await resetRows();
  await pool.end();
};

run().catch(async (err) => {
  console.error(err);
  try { await pool.end(); } catch (_) { /* pool may not be open */ }
  process.exit(1);
});
