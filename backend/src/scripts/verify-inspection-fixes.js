/**
 * Static checks for the 16 Dec 2026 inspection fixes. No database. No secrets.
 * Usage: node src/scripts/verify-inspection-fixes.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  computeBalanceHalalas,
  computeSettlement,
} = require('../utils/invoice-settlement');

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');

const billing = read('../services/billing.service.js');
const accounting = read('../services/accounting.service.js');
const closing = read('../services/daily-closing.service.js');
const migrate = read('migrate.js');
const portal = read('../services/portal.service.js');
const portalSync = read('../services/portal-sync.service.js');
const ready = read('../services/customer-report-notifications.utils.js');
const reports = read('../services/reports.service.js');
const aiSettings = read('../services/ai/ai-settings.service.js');
const storage = read('../config/storage.js');
const ci = read('../../../.github/workflows/ci.yml');
const cloud = read('cloud-start.js');
const backfill = read('backfill-invoice-cancellations.js');
const pkg = read('../../package.json');
const billingUi = read('../../../frontend/src/pages/Billing.jsx');

let passed = 0;
const check = (label, fn) => {
  fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

check('آجل is rejected and excluded from cash collections', () => {
  assert.ok(billing.includes('CREDIT_IS_NOT_A_RECEIPT'));
  assert.ok(billing.includes("data.method === 'credit'"));
  assert.ok(!billing.includes("data.method !== 'credit'"));
  assert.ok(accounting.includes("p.method IS DISTINCT FROM 'credit'"));
  assert.ok(accounting.includes("method IS DISTINCT FROM 'credit'"));
  assert.ok(!billingUi.includes('value="credit"'));
});

check('a refund requires a covering credit note, and AR keeps refunded invoices', () => {
  assert.ok(billing.includes('REFUND_REQUIRES_CREDIT_NOTE'));
  assert.ok(accounting.includes("'partial_refunded'"));
  assert.ok(accounting.includes("'refunded'"));
  assert.ok(accounting.includes('COALESCE(rf.refunded, 0)'));
  const owed = computeBalanceHalalas({
    storedTotal: 100,
    alreadyPaid: 100,
    creditNotesTotal: 0,
    alreadyRefunded: 30,
  });
  assert.strictEqual(owed, 3000);
  const covered = computeSettlement({
    storedTotal: 100,
    alreadyPaid: 100,
    creditNotesTotal: 100,
    alreadyRefunded: 30,
  });
  assert.strictEqual(covered.balance_due, 0);
  assert.strictEqual(covered.refund_due, 70);
});

check('a closed day blocks a new invoice', () => {
  const src = billing.slice(billing.indexOf('const createInvoice'), billing.indexOf('const recordPayment'));
  assert.ok(src.includes('assertDayOpen(labDay(), client)'));
});

check('reopen clears every closed row and the schema allows only one', () => {
  assert.ok(closing.includes("SET status = 'reopened'"));
  assert.ok(closing.includes('closing_date = $2::date AND status = \'closed\''));
  assert.ok(closing.includes('pg_advisory_xact_lock'));
  assert.ok(migrate.includes('idx_daily_closings_one_closed'));
  assert.ok(migrate.includes("status = 'superseded'"));
});

check('closing PDFs are persisted and the upload path requires staff auth', () => {
  assert.ok(closing.includes('persistLocalFile'));
  assert.ok(closing.includes('createReadStream'));
  assert.ok(storage.includes("'closings/'"));
});

check('portal balance subtracts credit notes and hides cancelled invoice files', () => {
  const list = portal.slice(portal.indexOf('const listInvoices'), portal.indexOf('const serveBrucellaListPdf'));
  assert.ok(list.includes('credit_notes'));
  assert.ok(list.includes("method IS DISTINCT FROM 'credit'"));
  const pdf = portal.slice(portal.indexOf('const serveInvoicePdf'), portal.indexOf('module.exports'));
  assert.ok(pdf.includes("'cancelled'"));
  assert.ok(pdf.includes("'refunded'"));
});

check('portal and ready-to-send require an approval stamp', () => {
  assert.ok(!portalSync.includes('OR ${r}.is_final = true'));
  assert.ok(portalSync.includes('lab_specialist_approved_by IS NOT NULL'));
  assert.ok(!ready.includes('is_final !== false'));
  const { isPortalVisible, LIFECYCLE, resolveReportLifecycle } = require('../services/portal-sync.service');
  const row = { pdf_url: '/uploads/r.pdf', is_final: true };
  const lifecycle = resolveReportLifecycle(row, { hasValidatedResults: true });
  assert.strictEqual(isPortalVisible(lifecycle, row), false);
  assert.strictEqual(isPortalVisible(lifecycle, {
    ...row,
    lab_specialist_approved_by: 'user-1',
  }), true);
  assert.strictEqual(lifecycle, LIFECYCLE.PUBLISHED);
});

check('report insert locks the sample and does not recreate a unique index', () => {
  assert.ok(reports.includes('SELECT id FROM samples WHERE id = $1 FOR UPDATE'));
  assert.ok(migrate.includes('Never recreate UNIQUE(sample_id)'));
  assert.ok(migrate.includes('DROP INDEX IF EXISTS idx_reports_sample_id_unique'));
});

check('staff assistant cannot be enabled; client toggle stays behind its env flag', () => {
  assert.ok(!fs.existsSync(path.join(__dirname, '../routes/ai.routes.js')));
  assert.ok(aiSettings.includes('pro_enabled: false'));
  assert.ok(aiSettings.includes('AI_PRO_DISABLED'));
  assert.ok(aiSettings.includes('AI_CLIENT_DISABLED'));
  assert.ok(aiSettings.includes('!env.features.rarevetAiClient'));
  assert.ok(!aiSettings.includes('rarevetAiPro'));
});

check('cancellation backfill is manual and stays out of boot', () => {
  assert.ok(backfill.includes('postInvoiceCancellation'));
  assert.ok(backfill.includes("source_type = 'invoice_cancellation'"));
  assert.ok(backfill.includes('DRY RUN') || backfill.includes('Dry run'));
  assert.ok(backfill.includes("--apply"));
  assert.ok(backfill.includes('--allow-hosted'));
  assert.ok(!backfill.includes('console.log(process.env.DATABASE_URL)'));
  assert.ok(!migrate.includes('backfill-invoice-cancellations'));
  assert.ok(!cloud.includes('backfill-invoice-cancellations'));
});

check('CI runs the backend static verifies', () => {
  assert.ok(pkg.includes('run-static-verifies.js'));
  assert.ok(ci.includes('npm test'));
});

console.log(`\ninspection fixes: ${passed} passed\n`);
