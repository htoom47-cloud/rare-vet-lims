/**
 * Acceptance check for the closing-report display only.
 * Fake rows on the local throwaway database. Does not reopen the day,
 * does not change closing, payment, or invoice dates, and refuses hosted databases.
 *
 * Usage:
 *   TEST_DATABASE_URL=postgresql://closing_test:closing_test@127.0.0.1:5432/rare_vet_closing_test \
 *   NODE_ENV=test node src/scripts/verify-closing-report-display.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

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
const { labDay, labDateSql } = require('../utils/accounting-time');

const resetRows = async () => {
  await pool.query('DELETE FROM journal_lines');
  await pool.query('DELETE FROM journal_entries');
  await pool.query('DELETE FROM payments');
  await pool.query('DELETE FROM invoice_items');
  await pool.query('DELETE FROM refunds');
  await pool.query('DELETE FROM invoices');
  await pool.query('DELETE FROM daily_closings');
  await pool.query('DELETE FROM audit_logs');
  await pool.query("DELETE FROM customers WHERE full_name LIKE 'CLOSING-DISPLAY%'");
  await pool.query("DELETE FROM users WHERE username = 'closing-display'");
};

const issue = (customerId, userId, description, unitPrice) => billing.createInvoice({
  customer_id: customerId,
  items: [{ description, quantity: 1, unit_price: unitPrice }],
}, userId);

const run = async () => {
  const { rows } = await pool.query('SELECT current_database() AS name');
  if (rows[0].name !== TEST_DB_NAME) throw new Error(`REFUSED: connected to ${rows[0].name}`);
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
  await resetRows();

  const role = await pool.query('SELECT id FROM roles ORDER BY id LIMIT 1');
  if (!role.rows[0]) throw new Error('test schema has no role');
  const user = await pool.query(
    `INSERT INTO users (username, email, password_hash, full_name, role_id)
     VALUES ('closing-display', 'closing-display@example.test', 'not-a-login', 'Closing display', $1)
     RETURNING id`,
    [role.rows[0].id]
  );
  const userId = user.rows[0].id;
  const customer = await pool.query(
    `INSERT INTO customers (full_name, mobile, created_by)
     VALUES ('CLOSING-DISPLAY customer', '0500000099', $1)
     RETURNING id`,
    [userId]
  );
  const customerId = customer.rows[0].id;
  const day = labDay();

  const first = await issue(customerId, userId, 'CLOSING-DISPLAY one hundred', 100);
  await dailyClosing.closeDay(day, userId, null);
  const second = await issue(customerId, userId, 'CLOSING-DISPLAY fifty', 50);
  const screen = await dailyClosing.getClosing(day);
  const { closingReportDisplay, closingHeadline } = await import(
    '../../../frontend/src/utils/closingReportView.js'
  );
  const view = closingReportDisplay(screen);
  const approved = closingHeadline(view.approved);
  const live = closingHeadline(view.live);
  const placed = await pool.query(
    `SELECT (${labDateSql('created_at')})::text AS lab_date FROM invoices WHERE id = $1`,
    [second.id]
  );
  const page = fs.readFileSync(
    path.join(__dirname, '../../../frontend/src/pages/AccountingReports.jsx'),
    'utf8'
  );

  const result = {
    day,
    first_total: Number(first.total),
    second_total: Number(second.total),
    second_lab_date: placed.rows[0].lab_date,
    approved,
    live,
    still_closed: screen.is_closed === true,
    labels_in_screen: page.includes("t('accounting.approvedClosing')")
      && page.includes("t('accounting.liveReport')")
      && page.includes('closingReportDisplay'),
  };
  console.log(JSON.stringify(result, null, 2));

  assert.strictEqual(result.first_total, 100);
  assert.strictEqual(result.second_total, 50);
  assert.strictEqual(result.second_lab_date, day);
  assert.deepStrictEqual(approved, { invoice_count: 1, invoiced_total: 100 });
  assert.deepStrictEqual(live, { invoice_count: 2, invoiced_total: 150 });
  assert.strictEqual(result.still_closed, true);
  assert.strictEqual(result.labels_in_screen, true);

  await resetRows();
  await pool.end();
};

run().catch(async (err) => {
  console.error(err);
  try { await pool.end(); } catch (_) { /* pool may already be closed */ }
  process.exit(1);
});
