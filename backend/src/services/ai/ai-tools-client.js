/**
 * Ownership-scoped Client tools — approved reports / public prices only.
 */
const { query } = require('../../config/database');
const { AppError } = require('../../middleware/errorHandler');
const { notDeleted } = require('../../utils/soft-delete-sql');

const listPublicPrices = async () => {
  const result = await query(
    `SELECT t.code, t.name, t.name_ar, t.price, tc.name AS category, tc.name_ar AS category_ar
     FROM tests t
     LEFT JOIN test_categories tc ON tc.id = t.category_id
     WHERE t.is_active = true
     ORDER BY tc.sort_order NULLS LAST, t.name
     LIMIT 300`
  );
  return result.rows.map((r) => ({
    code: r.code,
    name: r.name,
    name_ar: r.name_ar,
    price: parseFloat(r.price || 0),
    category: r.category,
    category_ar: r.category_ar,
  }));
};

const assertReportOwned = async (reportId, customerIds) => {
  if (!customerIds?.length) throw new AppError('Forbidden', 403, 'FORBIDDEN');
  const owned = await query(
    `SELECT r.id, r.report_number, r.sample_id, s.sample_code
     FROM reports r
     JOIN samples s ON s.id = r.sample_id
     WHERE r.id = $1 AND ${notDeleted('r')} AND ${notDeleted('s')}
       AND s.customer_id = ANY($2::uuid[])
       AND r.pdf_url IS NOT NULL
       AND (
         r.vet_approved_by IS NOT NULL
         OR r.lab_specialist_approved_by IS NOT NULL
         OR r.is_final = true
       )`,
    [reportId, customerIds]
  );
  if (!owned.rows[0]) throw new AppError('Report not found', 404, 'NOT_FOUND');
  return owned.rows[0];
};

module.exports = {
  listPublicPrices,
  assertReportOwned,
};
