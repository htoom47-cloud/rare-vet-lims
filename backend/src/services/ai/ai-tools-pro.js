/**
 * Read-only Pro tools for RareVet AI (no result/payment mutations).
 */
const { query } = require('../../config/database');
const { AppError } = require('../../middleware/errorHandler');
const { buildSampleContext } = require('./ai-sample-context.service');

const getSampleFacts = async (sampleId) => buildSampleContext(sampleId);

const getCatalogPrices = async ({ limit = 100 } = {}) => {
  const result = await query(
    `SELECT t.code, t.name, t.name_ar, t.price, tc.name AS category
     FROM tests t
     LEFT JOIN test_categories tc ON tc.id = t.category_id
     WHERE t.is_active = true
     ORDER BY t.name
     LIMIT $1`,
    [Math.min(Number(limit) || 100, 300)]
  );
  return result.rows.map((r) => ({
    code: r.code,
    name: r.name,
    name_ar: r.name_ar,
    price: parseFloat(r.price || 0),
    category: r.category,
  }));
};

/** Recent QC records summary — read only. */
const getRecentQcSummary = async ({ limit = 20 } = {}) => {
  const result = await query(
    `SELECT qc.id, qc.status, qc.expected_value, qc.actual_value, qc.lot_number,
            qc.device_name, qc.performed_at, qc.notes, t.code AS test_code, t.name AS test_name
     FROM qc_records qc
     LEFT JOIN tests t ON t.id = qc.test_id
     ORDER BY qc.performed_at DESC NULLS LAST
     LIMIT $1`,
    [Math.min(Number(limit) || 20, 50)]
  );
  const rows = result.rows;
  const pass = rows.filter((r) => String(r.status || '').toLowerCase() === 'pass').length;
  const fail = rows.filter((r) => String(r.status || '').toLowerCase() === 'fail').length;
  return {
    summary: {
      total: rows.length,
      pass,
      fail,
      other: rows.length - pass - fail,
    },
    records: rows.map((r) => ({
      test_code: r.test_code,
      test_name: r.test_name,
      status: r.status,
      expected_value: r.expected_value,
      actual_value: r.actual_value,
      lot_number: r.lot_number,
      device_name: r.device_name,
      performed_at: r.performed_at,
      notes: r.notes ? String(r.notes).slice(0, 200) : null,
    })),
  };
};

const getSampleStatus = async (sampleId) => {
  const result = await query(
    `SELECT id, sample_code, status, barcode, created_at, collection_date, received_date
     FROM samples WHERE id = $1`,
    [sampleId]
  );
  if (!result.rows[0]) throw new AppError('Sample not found', 404, 'NOT_FOUND');
  return result.rows[0];
};

module.exports = {
  getSampleFacts,
  getCatalogPrices,
  getRecentQcSummary,
  getSampleStatus,
};
