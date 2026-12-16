/**
 * Accounting display checks. Fake invoices and ZATCA status objects only.
 * No database, no Fatoora calls, no production settings.
 *
 * Usage: node src/scripts/verify-accounting-display.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { storedInvoiceAmounts } = require('../utils/invoice-list-amounts');
const { cashCountVariance, isBlankCount } = require('../utils/cash-count-variance');
const { describeZatcaLink } = require('../utils/zatca-status-view');

let passed = 0;
let failed = 0;

const check = (label, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${label}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${label}: ${err.message}`);
  }
};

console.log('\n=== Invoice list amounts from stored fields ===\n');

check('invoice without discount keeps subtotal, tax, and total', () => {
  const amounts = storedInvoiceAmounts({
    subtotal: 100,
    discount_amount: 0,
    package_discount_amount: 0,
    field_visit_discount_amount: 0,
    tax_amount: 15,
    total: 115,
  });
  assert.strictEqual(amounts.beforeDiscount, 100);
  assert.strictEqual(amounts.discount, 0);
  assert.strictEqual(amounts.netBeforeTax, 100);
  assert.strictEqual(amounts.tax, 15);
  assert.strictEqual(amounts.total, 115);
});

check('discounted invoice separates the amount before discount from the net', () => {
  const amounts = storedInvoiceAmounts({
    subtotal: 200,
    discount_amount: 20,
    package_discount_amount: 10,
    field_visit_discount_amount: 5,
    tax_amount: 24.75,
    total: 189.75,
  });
  assert.strictEqual(amounts.beforeDiscount, 200);
  assert.strictEqual(amounts.discount, 35);
  assert.strictEqual(amounts.netBeforeTax, 165);
  assert.strictEqual(amounts.tax, 24.75);
  assert.strictEqual(amounts.total, 189.75);
  assert.notStrictEqual(amounts.beforeDiscount, amounts.netBeforeTax);
});

check('rounding uses stored tax and total, not a fresh 15 percent', () => {
  const amounts = storedInvoiceAmounts({
    subtotal: 33.33,
    discount_amount: 0.01,
    tax_amount: 4.99,
    total: 38.3,
  });
  assert.strictEqual(amounts.beforeDiscount, 33.33);
  assert.strictEqual(amounts.discount, 0.01);
  assert.strictEqual(amounts.tax, 4.99);
  assert.strictEqual(amounts.total, 38.3);
  assert.strictEqual(amounts.netBeforeTax, 33.31);
  assert.notStrictEqual(amounts.netBeforeTax, 33.32);
});

console.log('\n=== Counted cash versus expected cash ===\n');

check('a matching count has a zero difference', () => {
  const row = cashCountVariance(150.5, '150.50');
  assert.strictEqual(row.difference, 0);
  assert.strictEqual(row.counted, 150.5);
});

check('counted below expected is a shortage', () => {
  const row = cashCountVariance(200, 180);
  assert.strictEqual(row.difference, -20);
});

check('counted above expected is a surplus', () => {
  const row = cashCountVariance(200, 210.25);
  assert.strictEqual(row.difference, 10.25);
});

check('a blank count is not treated as zero', () => {
  assert.strictEqual(isBlankCount(''), true);
  assert.strictEqual(isBlankCount('   '), true);
  assert.strictEqual(isBlankCount(null), true);
  assert.strictEqual(isBlankCount(undefined), true);
  for (const blank of ['', '   ', null, undefined]) {
    const row = cashCountVariance(80, blank);
    assert.strictEqual(row.counted, null);
    assert.strictEqual(row.difference, null);
    assert.strictEqual(row.expected, 80);
  }
  const zero = cashCountVariance(80, 0);
  assert.strictEqual(zero.counted, 0);
  assert.strictEqual(zero.difference, -80);
});

console.log('\n=== Fatoora status display ===\n');

check('simulation and stopped auto-send stay separate from the certificate', () => {
  const view = describeZatcaLink({
    environment: 'simulation',
    status: 'sandbox_linked',
    send_live_invoices: false,
    production_status: 'issued',
    last_live_submit: null,
  });
  assert.strictEqual(view.environment, 'simulation');
  assert.strictEqual(view.autoSend, 'off');
  assert.strictEqual(view.complianceCertificate, 'issued');
  assert.strictEqual(view.sendCertificate, 'issued');
  assert.strictEqual(view.lastSubmit.kind, 'none');
});

check('a failed or skipped submit is an attempt, not a successful send', () => {
  const skipped = describeZatcaLink({
    environment: 'simulation',
    send_live_invoices: false,
    last_live_submit: {
      invoice_number: 'INV-1',
      status: 'skipped',
      reason: 'sandbox_not_live',
      at: '2026-12-16T10:00:00.000Z',
    },
  });
  assert.strictEqual(skipped.lastSubmit.kind, 'attempt');
  assert.strictEqual(skipped.lastSubmit.status, 'skipped');
  const errored = describeZatcaLink({
    environment: 'core',
    last_live_submit: {
      invoice_number: 'INV-2',
      status: 'error',
      reason: 'report_failed',
      at: '2026-12-16T11:00:00.000Z',
    },
  });
  assert.strictEqual(errored.environment, 'core');
  assert.strictEqual(errored.lastSubmit.kind, 'attempt');
});

check('only status reported is a successful send', () => {
  const view = describeZatcaLink({
    environment: 'core',
    send_live_invoices: true,
    last_live_submit: {
      invoice_number: 'INV-9',
      status: 'reported',
      reason: 'REPORTED',
      at: '2026-12-16T12:00:00.000Z',
    },
  });
  assert.strictEqual(view.autoSend, 'on');
  assert.strictEqual(view.lastSubmit.kind, 'succeeded');
  assert.strictEqual(view.lastSubmit.invoiceNumber, 'INV-9');
  assert.strictEqual(view.lastSubmit.at, '2026-12-16T12:00:00.000Z');
});

check('screens read the display helpers and do not recalculate VAT', () => {
  const accounting = fs.readFileSync(path.join(__dirname, '../../../frontend/src/pages/AccountingReports.jsx'), 'utf8');
  const billing = fs.readFileSync(path.join(__dirname, '../../../frontend/src/pages/Billing.jsx'), 'utf8');
  const zatca = fs.readFileSync(path.join(__dirname, '../../../frontend/src/components/billing/ZatcaLinkAdmin.jsx'), 'utf8');
  const csv = fs.readFileSync(path.join(__dirname, '../services/billing.service.js'), 'utf8');
  assert.ok(accounting.includes('storedInvoiceAmounts'));
  assert.ok(billing.includes('storedInvoiceAmounts'));
  assert.ok(!/tax_rate\s*\*\s*0\.15|VAT_RATE/.test(
    accounting.slice(accounting.indexOf('storedInvoiceAmounts'), accounting.indexOf('storedInvoiceAmounts') + 400)
  ));
  assert.ok(csv.includes('storedInvoiceAmounts'));
  assert.ok(zatca.includes('describeZatcaLink'));
  assert.ok(zatca.includes("lastSubmit.kind === 'succeeded'"));
  assert.ok(zatca.includes("lastSubmit.kind === 'attempt'"));
  assert.ok(!/submitInvoiceZatca|submitAllInvoicesZatca/.test(zatca));
});

check('daily totals omit cancelled invoices and add every stored discount', () => {
  const accounting = fs.readFileSync(path.join(__dirname, '../services/accounting.service.js'), 'utf8');
  assert.ok(accounting.includes("SUM(i.total) FILTER (WHERE i.status <> 'cancelled')"));
  assert.ok(accounting.includes("SUM(i.tax_amount) FILTER (WHERE i.status <> 'cancelled')"));
  assert.ok(accounting.includes('package_discount_amount'));
  assert.ok(accounting.includes('field_visit_discount_amount'));
  assert.ok(accounting.includes("FILTER (WHERE i.status <> 'cancelled'), 0) AS discount_total"));
});

check('operations sales counts a same-period full refund once', () => {
  const accounting = fs.readFileSync(path.join(__dirname, '../services/accounting.service.js'), 'utf8');
  const revenue = accounting.slice(
    accounting.indexOf('const getRevenueSummary'),
    accounting.indexOf('const TABLE_MISSING'),
  );
  const closing = accounting.slice(
    accounting.indexOf('const getDailyFullSummary'),
    accounting.indexOf('const getDashboardSummary'),
  );
  assert.ok(revenue.includes("status <> 'cancelled'"));
  assert.ok(!revenue.includes("'refunded'"));
  assert.ok(revenue.includes('invoiced_total: invoicedTotal - creditTotal'));
  assert.ok(revenue.includes('tax_total: invoicedTax - creditTax'));
  assert.ok(closing.includes("SUM(i.total) FILTER (WHERE i.status <> 'cancelled')"));
  assert.ok(closing.includes('invoiced_total: parseFloat(inv.invoiced_total) - creditTotal'));
  assert.ok(closing.includes('tax_total: parseFloat(inv.tax_total) - creditTax'));
  const net = (gross, creditNotes) => gross - creditNotes;
  assert.strictEqual(net(100, 100), 0);
  assert.strictEqual(net(115, 15), 100);
});

const finish = () => {
  console.log(`\n=== Accounting display result: ${passed} passed, ${failed} failed ===\n`);
  process.exit(failed ? 1 : 0);
};

(async () => {
  const uiAmounts = await import('../../../frontend/src/utils/invoiceListAmounts.js');
  const uiZatca = await import('../../../frontend/src/utils/zatcaStatusView.js');
  const samples = [
    {
      subtotal: 100, discount_amount: 0, package_discount_amount: 0, field_visit_discount_amount: 0, tax_amount: 15, total: 115,
    },
    {
      subtotal: 200, discount_amount: 20, package_discount_amount: 10, field_visit_discount_amount: 5, tax_amount: 24.75, total: 189.75,
    },
    {
      subtotal: 33.33, discount_amount: 0.01, tax_amount: 4.99, total: 38.3,
    },
  ];
  const zatcaSamples = [
    { environment: 'simulation', status: 'sandbox_linked', send_live_invoices: false, production_status: 'issued' },
    {
      environment: 'core',
      last_live_submit: { invoice_number: 'INV-2', status: 'error', reason: 'report_failed', at: '2026-12-16T11:00:00.000Z' },
    },
    {
      environment: 'core',
      send_live_invoices: true,
      last_live_submit: { invoice_number: 'INV-9', status: 'reported', reason: 'REPORTED', at: '2026-12-16T12:00:00.000Z' },
    },
  ];
  check('frontend invoice figures match the backend helper', () => {
    for (const sample of samples) {
      assert.deepStrictEqual(uiAmounts.storedInvoiceAmounts(sample), storedInvoiceAmounts(sample));
    }
  });
  check('frontend Fatoora view matches the backend helper', () => {
    for (const sample of zatcaSamples) {
      assert.deepStrictEqual(uiZatca.describeZatcaLink(sample), describeZatcaLink(sample));
    }
  });
  finish();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
