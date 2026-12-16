const { query } = require('../../config/database');
const { AppError } = require('../../middleware/errorHandler');
const { notDeleted } = require('../../utils/soft-delete-sql');
const resultsService = require('../results.service');

/**
 * Build PII-minimized sample context for AI (no customer name/mobile).
 */
const buildSampleContext = async (sampleId) => {
  const sample = await query(
    `SELECT s.id, s.sample_code, s.barcode, s.status, s.created_at,
            s.collection_date, s.received_date,
            a.id AS animal_id, a.animal_code, a.animal_type, a.gender, a.age, a.breed
     FROM samples s
     JOIN animals a ON a.id = s.animal_id
     WHERE s.id = $1 AND ${notDeleted('s')}`,
    [sampleId]
  );
  if (!sample.rows[0]) throw new AppError('Sample not found', 404, 'NOT_FOUND');
  const s = sample.rows[0];

  const tests = await query(
    `SELECT st.id AS sample_test_id, st.status, t.code AS test_code, t.name, t.name_ar,
            tc.code AS category_code
     FROM sample_tests st
     JOIN tests t ON t.id = st.test_id
     LEFT JOIN test_categories tc ON tc.id = t.category_id
     WHERE st.sample_id = $1 AND st.status IS DISTINCT FROM 'cancelled'
     ORDER BY t.name`,
    [sampleId]
  );

  const panels = [];
  for (const st of tests.rows) {
    const result = await resultsService.getBySampleTest(st.sample_test_id);
    panels.push({
      test_code: st.test_code,
      test_name: st.name,
      test_name_ar: st.name_ar,
      category: st.category_code,
      status: st.status,
      is_validated: result?.is_validated || false,
      has_critical: result?.has_critical || false,
      values: (result?.values || []).map((v) => ({
        code: v.parameter_code,
        name: v.parameter_name,
        name_ar: v.parameter_name_ar,
        value: v.value,
        numeric_value: v.numeric_value,
        unit: v.unit,
        flag: v.flag,
        is_critical: !!v.is_critical,
        reference: v.reference
          ? {
            min: v.reference.min_value ?? v.reference.min ?? null,
            max: v.reference.max_value ?? v.reference.max ?? null,
            text: v.reference.text_reference || v.reference.text || null,
            unit: v.reference.unit || v.unit || null,
          }
          : null,
      })),
    });
  }

  let previous = [];
  if (s.animal_id) {
    const prior = await query(
      `SELECT s2.id, s2.sample_code, s2.created_at
       FROM samples s2
       WHERE s2.animal_id = $1 AND s2.id <> $2 AND ${notDeleted('s2')}
       ORDER BY s2.created_at DESC
       LIMIT 5`,
      [s.animal_id, sampleId]
    );
    for (const row of prior.rows) {
      const sts = await query(
        `SELECT st.id FROM sample_tests st
         WHERE st.sample_id = $1 AND st.status IS DISTINCT FROM 'cancelled'
         LIMIT 20`,
        [row.id]
      );
      const compact = [];
      for (const st of sts.rows) {
        const r = await resultsService.getBySampleTest(st.id);
        if (!r) continue;
        compact.push({
          values: (r.values || []).slice(0, 40).map((v) => ({
            code: v.parameter_code,
            value: v.value,
            flag: v.flag,
            unit: v.unit,
          })),
        });
      }
      previous.push({
        sample_code: row.sample_code,
        created_at: row.created_at,
        panels: compact,
      });
    }
  }

  return {
    sample: {
      sample_code: s.sample_code,
      barcode: s.barcode,
      status: s.status,
      created_at: s.created_at,
      collection_date: s.collection_date,
      received_date: s.received_date,
    },
    animal: {
      animal_code: s.animal_code,
      animal_type: s.animal_type,
      gender: s.gender,
      age: s.age,
      breed: s.breed,
    },
    panels,
    previous_samples: previous,
  };
};

module.exports = { buildSampleContext };
