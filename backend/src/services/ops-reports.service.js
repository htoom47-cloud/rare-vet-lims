const { query } = require('../config/database');
const { AppError } = require('../middleware/errorHandler');
const { notDeleted } = require('../utils/soft-delete-sql');
const { labDateSql } = require('../utils/accounting-time');
const { resolveOperationsRange } = require('../utils/ops-report-range');
const { groupServiceRows } = require('../utils/ops-service-group');
const { creditNotesTableExists, ISSUED_CREDITS_JOIN } = require('../utils/credit-notes-schema');
const accounting = require('./accounting.service');

const OPEN_STATUSES = `status NOT IN ('cancelled', 'refunded')`;

const remainingSql = (withCredits, paidAlias = 'p') => (
  withCredits
    ? `GREATEST(i.total - COALESCE(${paidAlias}.paid, 0) + COALESCE(rf.refunded, 0) - COALESCE(cn.credited, 0), 0)`
    : `GREATEST(i.total - COALESCE(${paidAlias}.paid, 0) + COALESCE(rf.refunded, 0), 0)`
);

const paymentsJoin = (alias = 'p') => `
  LEFT JOIN (
    SELECT invoice_id,
           COALESCE(SUM(amount) FILTER (WHERE method IS DISTINCT FROM 'credit'), 0) AS paid
    FROM payments
    GROUP BY invoice_id
  ) ${alias} ON ${alias}.invoice_id = i.id
  LEFT JOIN (
    SELECT invoice_id, COALESCE(SUM(amount), 0) AS refunded
    FROM refunds
    GROUP BY invoice_id
  ) rf ON rf.invoice_id = i.id
`;

const getOperationsReport = async (from, to) => {
  const { fromDate, toDate } = resolveOperationsRange(from, to);
  const range = [fromDate, toDate];

  const [
    revenue,
    serviceLines,
    byCustomer,
    invoiceStats,
    testCount,
    topTests,
    billedTests,
    sampleCount,
    samplesByStatus,
    approvedReports,
  ] = await Promise.all([
    accounting.getRevenueSummary(fromDate, toDate),
    query(
      `SELECT ii.test_id, ii.package_id,
              COALESCE(ii.description, t.name_ar, t.name, p.name_ar, p.name, 'General') AS service_name,
              COALESCE(SUM(ii.total_price), 0) AS revenue,
              COALESCE(SUM(ii.quantity), 0) AS quantity,
              COUNT(*)::int AS line_count
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       LEFT JOIN tests t ON t.id = ii.test_id
       LEFT JOIN packages p ON p.id = ii.package_id
       WHERE ${labDateSql('i.created_at')} BETWEEN $1::date AND $2::date
         AND i.status NOT IN ('cancelled', 'refunded')
       GROUP BY ii.test_id, ii.package_id,
                COALESCE(ii.description, t.name_ar, t.name, p.name_ar, p.name, 'General')`,
      range
    ),
    accounting.getCustomerRevenueReport(fromDate, toDate),
    query(
      `SELECT
         COUNT(*) FILTER (WHERE ${OPEN_STATUSES})::int AS invoice_count,
         COUNT(*) FILTER (WHERE status = 'cancelled')::int AS cancelled_count,
         COALESCE(SUM(discount_amount) FILTER (WHERE ${OPEN_STATUSES}), 0) AS discount_total
       FROM invoices
       WHERE ${labDateSql('created_at')} BETWEEN $1::date AND $2::date`,
      range
    ),
    query(
      `SELECT COUNT(*)::int AS count
       FROM sample_tests st
       JOIN samples s ON s.id = st.sample_id
       WHERE ${notDeleted('s')}
         AND st.status IS DISTINCT FROM 'cancelled'
         AND ${labDateSql('s.created_at')} BETWEEN $1::date AND $2::date`,
      range
    ),
    query(
      `SELECT t.id, t.code, t.name, t.name_ar, COUNT(st.id)::int AS count
       FROM sample_tests st
       JOIN tests t ON t.id = st.test_id
       JOIN samples s ON s.id = st.sample_id
       WHERE ${notDeleted('s')}
         AND st.status IS DISTINCT FROM 'cancelled'
         AND ${labDateSql('s.created_at')} BETWEEN $1::date AND $2::date
       GROUP BY t.id
       ORDER BY count DESC
       LIMIT 25`,
      range
    ),
    query(
      `SELECT t.id, t.code, t.name, t.name_ar,
              COALESCE(SUM(ii.quantity), 0) AS quantity,
              COALESCE(SUM(ii.total_price), 0) AS revenue,
              COUNT(*)::int AS line_count
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       JOIN tests t ON t.id = ii.test_id
       WHERE ${labDateSql('i.created_at')} BETWEEN $1::date AND $2::date
         AND i.status NOT IN ('cancelled', 'refunded')
         AND ii.test_id IS NOT NULL
       GROUP BY t.id
       ORDER BY revenue DESC
       LIMIT 50`,
      range
    ),
    query(
      `SELECT COUNT(*)::int AS count
       FROM samples s
       WHERE ${notDeleted('s')}
         AND ${labDateSql('s.created_at')} BETWEEN $1::date AND $2::date`,
      range
    ),
    query(
      `SELECT s.status, COUNT(*)::int AS count
       FROM samples s
       WHERE ${notDeleted('s')}
         AND ${labDateSql('s.created_at')} BETWEEN $1::date AND $2::date
       GROUP BY s.status
       ORDER BY count DESC`,
      range
    ),
    query(
      `SELECT COUNT(*)::int AS count
       FROM reports r
       WHERE ${notDeleted('r')}
         AND (
           r.vet_approved_by IS NOT NULL
           OR r.lab_specialist_approved_by IS NOT NULL
           OR r.is_final = true
         )
         AND ${labDateSql('COALESCE(r.vet_approved_at, r.lab_specialist_approved_at, r.created_at)')}
             BETWEEN $1::date AND $2::date`,
      range
    ),
  ]);

  const stats = invoiceStats.rows[0] || {};
  return {
    from: fromDate,
    to: toDate,
    sales: {
      invoice_count: stats.invoice_count || 0,
      cancelled_count: stats.cancelled_count || 0,
      discount_total: parseFloat(stats.discount_total || 0),
      invoiced_invoices: revenue.invoiced_invoices,
      credit_notes_total: revenue.credit_notes_total,
      invoiced_total: revenue.invoiced_total,
      tax_total: revenue.tax_total,
      collections_total: revenue.collections_total,
      store_credit_applied_total: revenue.store_credit_applied_total || 0,
      by_method: revenue.by_method || [],
      by_service: groupServiceRows(serviceLines.rows),
      by_customer: byCustomer.customers || [],
    },
    tests: {
      test_count: testCount.rows[0]?.count || 0,
      top_tests: topTests.rows,
      billed_tests: billedTests.rows.map((row) => ({
        ...row,
        quantity: parseFloat(row.quantity || 0),
        revenue: parseFloat(row.revenue || 0),
      })),
    },
    samples: {
      sample_count: sampleCount.rows[0]?.count || 0,
      by_status: samplesByStatus.rows,
      approved_reports: approvedReports.rows[0]?.count || 0,
    },
  };
};

/**
 * Read-only per-customer dossier for sales/ops: invoices, payments, samples, tests.
 * Date range applies to activity in the period; account_balance is current stored AR.
 */
const getCustomerDossierReport = async (customerId, from, to) => {
  if (!customerId) throw new AppError('Customer is required', 400, 'VALIDATION_ERROR');
  const { fromDate, toDate } = resolveOperationsRange(from, to);
  const range = [fromDate, toDate];

  const customer = await query(
    `SELECT id, full_name, full_name_ar, mobile, farm_company, city,
            COALESCE(account_balance, 0) AS account_balance,
            COALESCE(store_credit_balance, 0) AS store_credit_balance,
            COALESCE(credit_limit, 0) AS credit_limit
     FROM customers
     WHERE id = $1 AND is_active = true AND ${notDeleted()}`,
    [customerId]
  );
  if (!customer.rows[0]) throw new AppError('Customer not found', 404, 'NOT_FOUND');

  const withCredits = await creditNotesTableExists();
  const due = remainingSql(withCredits);

  const [invoices, payments, sampleCount, testCount, testsBreakdown] = await Promise.all([
    query(
      `SELECT i.id, i.invoice_number, i.total, i.status, i.created_at,
              COALESCE(p.paid, 0) AS total_paid,
              ${withCredits ? 'COALESCE(cn.credited, 0)' : '0'} AS credit_notes_total,
              ${due} AS balance_due
       FROM invoices i
       ${paymentsJoin('p')}
       ${withCredits ? ISSUED_CREDITS_JOIN : ''}
       WHERE i.customer_id = $1
         AND ${notDeleted('i')}
         AND i.status <> 'cancelled'
         AND ${labDateSql('i.created_at')} BETWEEN $2::date AND $3::date
       ORDER BY i.created_at DESC`,
      [customerId, ...range]
    ),
    query(
      `SELECT p.id, p.amount, p.method, p.reference_number, p.created_at,
              i.invoice_number, u.full_name AS received_by_name
       FROM payments p
       LEFT JOIN invoices i ON p.invoice_id = i.id
       LEFT JOIN users u ON p.received_by = u.id
       WHERE p.customer_id = $1
         AND (p.invoice_id IS NULL OR ${notDeleted('i')})
         AND ${labDateSql('p.created_at')} BETWEEN $2::date AND $3::date
       ORDER BY p.created_at DESC`,
      [customerId, ...range]
    ),
    query(
      `SELECT COUNT(*)::int AS count
       FROM samples s
       WHERE s.customer_id = $1
         AND ${notDeleted('s')}
         AND ${labDateSql('s.created_at')} BETWEEN $2::date AND $3::date`,
      [customerId, ...range]
    ),
    query(
      `SELECT COUNT(*)::int AS count
       FROM sample_tests st
       JOIN samples s ON s.id = st.sample_id
       WHERE s.customer_id = $1
         AND ${notDeleted('s')}
         AND st.status IS DISTINCT FROM 'cancelled'
         AND ${labDateSql('s.created_at')} BETWEEN $2::date AND $3::date`,
      [customerId, ...range]
    ),
    query(
      `SELECT t.code, t.name, t.name_ar, COUNT(st.id)::int AS count
       FROM sample_tests st
       JOIN tests t ON t.id = st.test_id
       JOIN samples s ON s.id = st.sample_id
       WHERE s.customer_id = $1
         AND ${notDeleted('s')}
         AND st.status IS DISTINCT FROM 'cancelled'
         AND ${labDateSql('s.created_at')} BETWEEN $2::date AND $3::date
       GROUP BY t.id
       ORDER BY count DESC
       LIMIT 50`,
      [customerId, ...range]
    ),
  ]);

  const invoiceRows = invoices.rows.map((r) => ({
    ...r,
    total: parseFloat(r.total || 0),
    total_paid: parseFloat(r.total_paid || 0),
    credit_notes_total: parseFloat(r.credit_notes_total || 0),
    balance_due: parseFloat(r.balance_due || 0),
  }));
  const paymentRows = payments.rows.map((r) => ({
    ...r,
    amount: parseFloat(r.amount || 0),
  }));

  const totalInvoiced = invoiceRows.reduce((s, r) => s + r.total, 0);
  const totalPaidInPeriod = paymentRows.reduce((s, r) => s + r.amount, 0);
  const balanceDueInPeriod = invoiceRows.reduce((s, r) => s + r.balance_due, 0);

  return {
    from: fromDate,
    to: toDate,
    customer: {
      ...customer.rows[0],
      account_balance: parseFloat(customer.rows[0].account_balance || 0),
      store_credit_balance: parseFloat(customer.rows[0].store_credit_balance || 0),
      credit_limit: parseFloat(customer.rows[0].credit_limit || 0),
    },
    summary: {
      invoice_count: invoiceRows.length,
      total_invoiced: totalInvoiced,
      total_paid: totalPaidInPeriod,
      balance_due_in_period: balanceDueInPeriod,
      account_balance: parseFloat(customer.rows[0].account_balance || 0),
      store_credit_balance: parseFloat(customer.rows[0].store_credit_balance || 0),
      sample_count: sampleCount.rows[0]?.count || 0,
      test_count: testCount.rows[0]?.count || 0,
    },
    invoices: invoiceRows,
    payments: paymentRows,
    tests: testsBreakdown.rows,
  };
};

module.exports = { getOperationsReport, getCustomerDossierReport };
