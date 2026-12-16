/**
 * Reverse journals for cancelled invoices that were voided before
 * postInvoiceCancellation existed.
 *
 * Selects only rows that match the current cancel rule: status cancelled,
 * an original invoice journal, no invoice_cancellation journal, no payments,
 * and no issued credit note. Does not delete the original journal.
 *
 * This file is not referenced by migrate.js or cloud-start.js.
 * It does nothing unless someone runs it. The default is a dry run.
 * Writing requires --apply. A hosted database also requires --allow-hosted.
 *
 *   node src/scripts/backfill-invoice-cancellations.js
 *   node src/scripts/backfill-invoice-cancellations.js --apply --allow-hosted
 */
const { pool } = require('../config/database');
const ledger = require('../services/ledger.service');
const { syncCustomerArBalance } = require('../services/accounting.service');

const APPLY = process.argv.includes('--apply');
const ALLOW_HOSTED = process.argv.includes('--allow-hosted');

const hostedUrl = (value) => /render\.com|onrender\.com|amazonaws|neon\.tech|supabase|railway\.app/i.test(String(value || ''));

const refuseIfUnattended = () => {
  const configured = process.env.DATABASE_URL || process.env.PGHOST;
  if (!configured) {
    console.error('Database is not configured. Nothing was read or written.');
    process.exit(1);
  }
  if (hostedUrl(process.env.DATABASE_URL) && !ALLOW_HOSTED) {
    console.error('Hosted database refused. Nothing was read or written. Re-run only when Hatem asks, with --allow-hosted.');
    process.exit(2);
  }
};

const selectCandidates = async (client) => {
  const notes = await client.query(`SELECT to_regclass('public.credit_notes') AS reg`);
  const creditFilter = notes.rows[0]?.reg
    ? `AND NOT EXISTS (
         SELECT 1 FROM credit_notes cn
         WHERE cn.invoice_id = i.id AND cn.status = 'issued'
       )`
    : '';
  const result = await client.query(
    `SELECT i.id, i.invoice_number, i.total, i.tax_amount, i.customer_id
     FROM invoices i
     WHERE i.status = 'cancelled'
       AND i.deleted_at IS NULL
       AND EXISTS (
         SELECT 1 FROM journal_entries je
         WHERE je.source_type = 'invoice' AND je.source_id = i.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM journal_entries je
         WHERE je.source_type = 'invoice_cancellation' AND je.source_id = i.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM payments p WHERE p.invoice_id = i.id
       )
       ${creditFilter}
     ORDER BY i.created_at ASC`
  );
  return result.rows;
};

const run = async () => {
  refuseIfUnattended();
  const client = await pool.connect();
  try {
    const rows = await selectCandidates(client);
    const total = rows.reduce((sum, row) => sum + Number(row.total || 0), 0);
    console.log(`${APPLY ? 'APPLY' : 'DRY RUN'}: ${rows.length} cancelled invoices, total ${total.toFixed(2)}`);
    rows.forEach((row) => {
      console.log(`${row.invoice_number}  ${Number(row.total).toFixed(2)}  tax ${Number(row.tax_amount).toFixed(2)}`);
    });
    if (!APPLY) {
      console.log('No journals were written. Pass --apply to post invoice_cancellation entries.');
      return;
    }

    let posted = 0;
    for (const row of rows) {
      await client.query('BEGIN');
      try {
        await ledger.postInvoiceCancellation(row, null, client);
        await syncCustomerArBalance(row.customer_id, client);
        await client.query('COMMIT');
        posted += 1;
      } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* ignore */ }
        if (err.code === 'DUPLICATE_JOURNAL') {
          console.log(`skip ${row.invoice_number}: journal already posted`);
          continue;
        }
        throw err;
      }
    }
    console.log(`Posted ${posted} invoice_cancellation journals.`);
  } finally {
    client.release();
    await pool.end();
  }
};

run().catch((err) => {
  console.error(err.message || 'Backfill failed');
  process.exit(1);
});
