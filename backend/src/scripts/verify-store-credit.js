/**
 * Customer store credit — static safety checks (no DB).
 * Usage: node src/scripts/verify-store-credit.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { journalIsBalanced } = require('../utils/invoice-settlement');
const {
  buildStoreCreditDepositJournalLines,
  buildStoreCreditDepositReversalJournalLines,
  reversalExceedsWallet,
} = require('../utils/store-credit-journal');

const root = path.join(__dirname, '../..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const envSrc = read('src/config/env.js');
const featuresSrc = read('src/utils/staff-features.js');
const migrateSrc = read('src/scripts/migrate.js');
const ledgerSrc = read('src/services/ledger.service.js');
const serviceSrc = read('src/services/customer-store-credit.service.js');
const billingSrc = read('src/services/billing.service.js');
const accountingSrc = read('src/services/accounting.service.js');
const schemasSrc = read('src/validators/schemas.js');
const routesSrc = read('src/routes/customers.routes.js');
const customersUi = read('../frontend/src/pages/Customers.jsx');
const billingUi = read('../frontend/src/pages/Billing.jsx');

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

console.log('\n=== Store Credit Safety ===\n');

check('feature flag defaults false', () => {
  assert.ok(envSrc.includes("storeCredit: process.env.STORE_CREDIT_ENABLED === 'true'"));
  assert.ok(featuresSrc.includes('storeCredit:'));
});

check('migration adds balance column, entries table, enum, ledger 2200', () => {
  assert.ok(migrateSrc.includes('store_credit_balance'));
  assert.ok(migrateSrc.includes('customer_store_credit_entries'));
  assert.ok(migrateSrc.includes("ADD VALUE IF NOT EXISTS 'store_credit'"));
  assert.ok(migrateSrc.includes("'2200'"));
});

check('ledger has deposit (cash→2200) and apply (2200→AR) posts', () => {
  assert.ok(ledgerSrc.includes("code: '2200'"));
  assert.ok(ledgerSrc.includes('postStoreCreditDeposit'));
  assert.ok(ledgerSrc.includes('postStoreCreditApply'));
  assert.ok(ledgerSrc.includes("source_type', 'store_credit_deposit'") || ledgerSrc.includes("'store_credit_deposit'"));
});

check('deposit requires notes + cash method; apply refuses negative/overdraw', () => {
  assert.ok(serviceSrc.includes('NOTES_REQUIRED'));
  assert.ok(serviceSrc.includes('INSUFFICIENT_STORE_CREDIT'));
  assert.ok(serviceSrc.includes("entry_type`, `amount`, `method`") || serviceSrc.includes("'deposit'"));
  assert.ok(serviceSrc.includes('assertDayOpen'));
});

check('recordPayment wires store_credit without cash postPayment', () => {
  assert.ok(billingSrc.includes("data.method === 'store_credit'"));
  assert.ok(billingSrc.includes('postStoreCreditApply'));
  assert.ok(billingSrc.includes('applyOnPayment'));
  assert.ok(billingSrc.includes('CANNOT_REFUND_STORE_CREDIT'));
  assert.ok(billingSrc.includes('CREDIT_IS_NOT_A_RECEIPT'));
  assert.ok(/isStoreCredit[\s\S]*postStoreCreditApply[\s\S]*postPayment/.test(billingSrc));
});

check('collections exclude applied store credit, and include deposits', () => {
  assert.ok(accountingSrc.includes("method IS DISTINCT FROM 'store_credit'"));
  assert.ok(accountingSrc.includes('store_credit_applied_total'));
  assert.ok(accountingSrc.includes("entry_type = 'deposit'"));
  assert.ok(accountingSrc.includes('store_credit_deposited_total'));
  assert.ok(accountingSrc.includes('paymentCollectionsH + deposits.totalH'));
});

check('applied customer credit is shown apart from cash collection', () => {
  const acctUi = read('../frontend/src/pages/AccountingReports.jsx');
  const i18n = read('../frontend/src/i18n/index.js');
  const pdf = read('src/utils/closing-pdf.js');
  assert.ok(acctUi.includes('d.store_credit_applied_total'));
  assert.ok(acctUi.includes('summary.store_credit_applied_total'));
  assert.ok(acctUi.includes("t('accounting.storeCreditApplied')"));
  assert.ok(acctUi.includes('today_collections'));
  assert.ok(!acctUi.includes('today_collections +'));
  assert.ok(i18n.includes("storeCreditApplied: 'Customer credit applied'"));
  assert.ok(i18n.includes("storeCreditApplied: 'رصيد عميل مُستخدم'"));
  assert.ok(pdf.includes('store_credit_applied_total'));
  assert.ok(pdf.includes('رصيد عميل مُستخدم'));
});

check('payment schema allows store_credit; deposit schema separate', () => {
  assert.ok(schemasSrc.includes("'store_credit'"));
  assert.ok(schemasSrc.includes('storeCreditDepositSchema'));
});

check('customer routes for deposit behind billing.store_credit', () => {
  assert.ok(routesSrc.includes('/:id/store-credit'));
  assert.ok(routesSrc.includes('BILLING_STORE_CREDIT'));
  assert.ok(routesSrc.includes('storeCredit.deposit'));
});

check('UI gated by storeCredit feature flag', () => {
  assert.ok(customersUi.includes('storeCredit'));
  assert.ok(customersUi.includes('depositStoreCredit'));
  assert.ok(customersUi.includes('store_credit_balance'));
  assert.ok(billingUi.includes('canStoreCredit'));
  assert.ok(billingUi.includes('store_credit'));
});

check('accounting exposes customer balances report + dashboard totals', () => {
  assert.ok(accountingSrc.includes('getCustomerBalances'));
  assert.ok(accountingSrc.includes('store_credit_total'));
  assert.ok(accountingSrc.includes('account_balance_total'));
  const routes = read('src/routes/billing.routes.js');
  assert.ok(routes.includes('/reports/customer-balances'));
  const acctUi = read('../frontend/src/pages/AccountingReports.jsx');
  assert.ok(acctUi.includes('customerBalances'));
  assert.ok(acctUi.includes('storeCreditTotal'));
});

check('account_balance sync path unchanged (no store_credit in remainingSql)', () => {
  assert.ok(!/remainingSql[\s\S]*store_credit/.test(accountingSrc.slice(
    accountingSrc.indexOf('const remainingSql'),
    accountingSrc.indexOf('const remainingSql') + 400
  )));
  assert.ok(accountingSrc.includes('syncCustomerArBalance'));
});

check('OVERPAYMENT still enforced (evaluatePayment untouched for overpay)', () => {
  const settlement = read('src/utils/invoice-settlement.js');
  assert.ok(settlement.includes("code: 'OVERPAYMENT'"));
  assert.ok(settlement.includes('Payment exceeds balance due'));
});

check('reversal journal swaps the deposit cash debit and 2200 credit', () => {
  const depositLines = buildStoreCreditDepositJournalLines({
    amount: 75.5, cashId: '1010', liabilityId: '2200',
  });
  const reversalLines = buildStoreCreditDepositReversalJournalLines({
    amount: 75.5, cashId: '1010', liabilityId: '2200',
  });
  assert.deepStrictEqual(depositLines, [
    { accountId: '1010', debit: 75.5, credit: 0 },
    { accountId: '2200', debit: 0, credit: 75.5 },
  ]);
  assert.deepStrictEqual(reversalLines, [
    { accountId: '2200', debit: 75.5, credit: 0 },
    { accountId: '1010', debit: 0, credit: 75.5 },
  ]);
  assert.ok(journalIsBalanced(depositLines));
  assert.ok(journalIsBalanced(reversalLines));
  const bankReversal = buildStoreCreditDepositReversalJournalLines({
    amount: 40, cashId: '1020', liabilityId: '2200',
  });
  assert.strictEqual(bankReversal[0].accountId, '2200');
  assert.strictEqual(bankReversal[0].debit, 40);
  assert.strictEqual(bankReversal[1].accountId, '1020');
  assert.strictEqual(bankReversal[1].credit, 40);
  assert.deepStrictEqual(buildStoreCreditDepositReversalJournalLines({
    amount: 0, cashId: '1010', liabilityId: '2200',
  }), []);
});

check('reversal cannot exceed the remaining wallet', () => {
  assert.strictEqual(reversalExceedsWallet(100, 100), false);
  assert.strictEqual(reversalExceedsWallet(40, 100), false);
  assert.strictEqual(reversalExceedsWallet(100.01, 100), true);
  assert.strictEqual(reversalExceedsWallet(50, 49.99), true);
});

check('deposit reversal is admin-only, keeps history, and posts the reversing journal', () => {
  assert.ok(serviceSrc.includes("user.role_name !== 'admin'"));
  assert.ok(serviceSrc.includes('REVERSAL_EXCEEDS_BALANCE'));
  assert.ok(serviceSrc.includes('ALREADY_REVERSED'));
  assert.ok(serviceSrc.includes('postStoreCreditDepositReversal'));
  assert.ok(serviceSrc.includes("'reversal'"));
  assert.ok(serviceSrc.includes('reverses_entry_id'));
  assert.ok(!serviceSrc.includes('DELETE FROM customer_store_credit_entries'));
  assert.ok(!serviceSrc.includes('DELETE FROM journal_entries'));
  assert.ok(ledgerSrc.includes('postStoreCreditDepositReversal'));
  assert.ok(ledgerSrc.includes("'store_credit_deposit_reversal'"));
  assert.ok(/const postStoreCreditDepositReversal[\s\S]*cashAccountForMethod\(entry\.method\)[\s\S]*getAccountId\('2200'/.test(ledgerSrc));
  const reverseAt = routesSrc.indexOf('/:id/store-credit/:entryId/reverse');
  assert.ok(reverseAt > 0);
  const reverseEnd = routesSrc.indexOf('router.', reverseAt);
  const reverseBlock = routesSrc.slice(reverseAt, reverseEnd > reverseAt ? reverseEnd : reverseAt + 650);
  assert.ok(reverseBlock.includes('requireAdmin'));
  assert.ok(reverseBlock.includes('storeCredit.reverseDeposit'));
  assert.ok(!reverseBlock.includes('authorize('));
  assert.ok(!reverseBlock.includes('BILLING_STORE_CREDIT'));
});

check('migration keeps deposit and apply, and records one reversal per deposit', () => {
  assert.ok(migrateSrc.includes("'deposit', 'apply', 'reversal'"));
  assert.ok(migrateSrc.includes('reverses_entry_id'));
  assert.ok(migrateSrc.includes('uq_store_credit_entry_reversal'));
  assert.ok(schemasSrc.includes('storeCreditReversalSchema'));
});

check('collections net a reversal against the original cash or bank method', () => {
  assert.ok(accountingSrc.includes("WHEN entry_type = 'deposit' THEN amount"));
  assert.ok(accountingSrc.includes("WHEN entry_type = 'reversal' THEN -amount"));
  assert.ok(accountingSrc.includes('store_credit_deposit_reversal'));
});

check('only the system admin sees the reverse button', () => {
  const apiSrc = read('../frontend/src/services/api.js');
  const i18n = read('../frontend/src/i18n/index.js');
  assert.ok(customersUi.includes("user?.role === 'admin' || user?.role_name === 'admin'"));
  assert.ok(customersUi.includes('const canReverseStoreCredit = canStoreCredit && isSystemAdmin'));
  assert.ok(customersUi.includes("canReverseStoreCredit && e.entry_type === 'deposit' && !reversedDepositIds.has(e.id)"));
  assert.ok(customersUi.includes('{canReverseStoreCredit && ('));
  assert.ok(apiSrc.includes('/store-credit/${entryId}/reverse'));
  assert.ok(i18n.includes("storeCreditReverse: 'Reverse deposit'"));
  assert.ok(i18n.includes("storeCreditReverse: 'عكس الإيداع'"));
});

console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);
process.exit(failed ? 1 : 0);
