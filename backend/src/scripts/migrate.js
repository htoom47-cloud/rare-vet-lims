require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { pool } = require('../config/database');
const logger = require('../config/logger');
const { ensureAdmin } = require('./ensure-admin');
const { ensureParasitologyCatalog } = require('./ensure-parasitology');
const { ensureElisaCatalog } = require('./ensure-elisa-catalog');
const { ensureBruElisaCatalog } = require('./ensure-bru-elisa');
const { ensureUrineCatalog } = require('./ensure-urine');
const { ensureSemenCatalog } = require('./ensure-semen');
const { ensureDiarrheaCausesCatalog } = require('./ensure-diarrhea-causes');
const { syncPermissionsCatalog, syncRolePermissions } = require('../utils/sync-permissions');

async function syncLabContactInfo(client) {
  const NEW_PHONE = process.env.LAB_PHONE || '0115007257';
  const NEW_VAT = process.env.VAT_NUMBER || '311042487300003';
  const NEW_EMAIL = process.env.LAB_EMAIL || 'alnwader.10hz@gmail.com';

  const applyContact = (obj) => {
    if (!obj || typeof obj !== 'object') return false;
    let changed = false;
    if (obj.phone !== NEW_PHONE) { obj.phone = NEW_PHONE; changed = true; }
    if (obj.vat_number !== NEW_VAT) { obj.vat_number = NEW_VAT; changed = true; }
    if (obj.vat !== NEW_VAT) { obj.vat = NEW_VAT; changed = true; }
    if (obj.email !== NEW_EMAIL) { obj.email = NEW_EMAIL; changed = true; }
    return changed;
  };

  for (const key of ['invoice_template', 'lab_info']) {
    const row = await client.query('SELECT value FROM settings WHERE key = $1', [key]);
    if (!row.rows[0]?.value) continue;
    const value = row.rows[0].value;
    const parsed = typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : JSON.parse(value);
    let changed = false;
    if (key === 'invoice_template') {
      parsed.lab = { ...(parsed.lab || {}) };
      changed = applyContact(parsed.lab);
    } else {
      changed = applyContact(parsed);
    }
    if (changed) {
      await client.query(
        'UPDATE settings SET value = $1, updated_at = NOW() WHERE key = $2',
        [JSON.stringify(parsed), key]
      );
      logger.info(`Lab contact info updated in settings:${key}`);
    }
  }

  await client.query('UPDATE invoices SET pdf_url = NULL WHERE pdf_url IS NOT NULL');
  await client.query('UPDATE price_quotes SET pdf_url = NULL WHERE pdf_url IS NOT NULL');
  logger.info('Invoice and quote PDF cache cleared for lab contact refresh');
}

async function backfillUsernames(client) {
  const hasCol = await client.query(
    `SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'username'`
  );
  if (!hasCol.rows[0]) {
    await client.query('ALTER TABLE users ADD COLUMN username VARCHAR(50)');
  }

  const users = await client.query('SELECT id, email, username FROM users');
  for (const u of users.rows) {
    if (u.username) continue;
    let base = (u.email || 'user').split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '');
    if (base.length < 3) base = `user${base}`;
    let candidate = base;
    let n = 1;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const exists = await client.query(
        'SELECT id FROM users WHERE LOWER(username) = $1 AND id != $2',
        [candidate, u.id]
      );
      if (!exists.rows[0]) break;
      candidate = `${base}${n++}`;
    }
    await client.query('UPDATE users SET username = $1 WHERE id = $2', [candidate, u.id]);
  }

  await client.query(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower ON users (LOWER(username))'
  );
}

async function disableUpdatedAtTriggers(client) {
  const tables = ['users', 'customers', 'animals', 'samples', 'tests', 'invoices', 'inventory_items'];
  for (const table of tables) {
    try {
      await client.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    } catch (err) {
      logger.warn(`Could not disable triggers on ${table}`, { error: err.message });
    }
  }
}

async function ensureLabSpecialistRole(client) {
  await client.query(
    `INSERT INTO roles (name, name_ar, description)
     VALUES ('lab_specialist', 'أخصائي مختبر', 'Laboratory specialist')
     ON CONFLICT (name) DO UPDATE SET name_ar = EXCLUDED.name_ar, description = EXCLUDED.description`
  );
  await syncRolePermissions(client);
}

async function ensureUniqueLimsReferenceRanges(client) {
  await client.query(`
    WITH ranked AS (
      SELECT id,
        ROW_NUMBER() OVER (
          PARTITION BY parameter_id, animal_type
          ORDER BY
            CASE
              WHEN notes IS NOT NULL
                AND notes NOT LIKE 'Norma:%'
                AND notes NOT LIKE 'Synced from%' THEN 0
              WHEN notes IS NULL OR TRIM(notes) = '' THEN 1
              ELSE 2
            END,
            id DESC
        ) AS rn
      FROM test_reference_ranges
    )
    DELETE FROM test_reference_ranges tr
    USING ranked r
    WHERE tr.id = r.id AND r.rn > 1
  `);
  await client.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_test_reference_ranges_param_species
    ON test_reference_ranges (parameter_id, animal_type)
  `);
}

/**
 * P0 Hotfix: Remove duplicate sample_tests with the same (sample_id, test_id).
 * Keeps the one with validated results, or the one with result values, or the newest.
 * Removes duplicates only when safe (no validated results on the duplicate).
 */
async function fixDuplicateSampleTests(client) {
  const dupes = await client.query(`
    SELECT sample_id, test_id, COUNT(*) AS cnt
    FROM sample_tests
    GROUP BY sample_id, test_id
    HAVING COUNT(*) > 1
  `);

  if (!dupes.rows.length) return;
  logger.info(`Found ${dupes.rows.length} sample_test duplicate groups — fixing`);

  for (const { sample_id, test_id } of dupes.rows) {
    const entries = await client.query(
      `SELECT st.id,
              EXISTS (SELECT 1 FROM results r WHERE r.sample_test_id = st.id AND r.is_validated = true) AS has_validated,
              EXISTS (SELECT 1 FROM results r JOIN result_values rv ON rv.result_id = r.id WHERE r.sample_test_id = st.id) AS has_values,
              EXISTS (SELECT 1 FROM results r WHERE r.sample_test_id = st.id) AS has_results,
              st.created_at
       FROM sample_tests st
       WHERE st.sample_id = $1 AND st.test_id = $2
       ORDER BY
         (EXISTS (SELECT 1 FROM results r WHERE r.sample_test_id = st.id AND r.is_validated = true)) DESC,
         (EXISTS (SELECT 1 FROM results r JOIN result_values rv ON rv.result_id = r.id WHERE r.sample_test_id = st.id)) DESC,
         st.created_at DESC`,
      [sample_id, test_id]
    );

    const keep = entries.rows[0];
    const toRemove = entries.rows.slice(1);

    for (const dup of toRemove) {
      if (dup.has_validated) {
        logger.warn(`Skipping duplicate ${dup.id} — has validated results (sample=${sample_id}, test=${test_id})`);
        continue;
      }
      // Delete result_values → results → sample_test
      if (dup.has_results) {
        await client.query(
          `DELETE FROM result_values WHERE result_id IN (SELECT id FROM results WHERE sample_test_id = $1)`,
          [dup.id]
        );
        await client.query(`DELETE FROM results WHERE sample_test_id = $1`, [dup.id]);
      }
      await client.query(`DELETE FROM sample_tests WHERE id = $1`, [dup.id]);
      logger.info(`Removed duplicate sample_test ${dup.id} (kept ${keep.id}) for sample=${sample_id}`);
    }
  }

  // Reconcile sample statuses for affected samples
  await client.query(`
    UPDATE samples s SET
      status = 'completed',
      completed_date = COALESCE(s.completed_date, NOW()),
      updated_at = NOW()
    WHERE s.id IN (SELECT DISTINCT sample_id FROM sample_tests)
      AND s.status IN ('received', 'running')
      AND NOT EXISTS (
        SELECT 1 FROM sample_tests st
        WHERE st.sample_id = s.id
          AND NOT EXISTS (
            SELECT 1 FROM results r WHERE r.sample_test_id = st.id AND r.is_validated = true
          )
      )
  `);

  // Add unique constraint to prevent recurrence
  await client.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_sample_tests_sample_test
    ON sample_tests (sample_id, test_id)
  `);
  logger.info('Unique constraint on sample_tests(sample_id, test_id) ensured');
}

/**
 * Preserve all report history across migrate / cloud boot.
 *
 * Previously applyPatches deleted older reports for the same sample so a
 * UNIQUE(sample_id) index could be created. That ran on every schema-exists
 * boot and permanently destroyed prior report versions.
 *
 * *** HARD RULES — DO NOT REINTRODUCE ***
 * - Never delete or truncate report rows to enforce uniqueness.
 * - Never recreate UNIQUE(sample_id) or idx_reports_sample_id_unique.
 * - Multiple reports per sample are an intentional design (history / versions).
 * - Application code selects the latest report; DB must allow history rows.
 *
 * *** SAFE ROLLBACK (after this ships) ***
 * - Do NOT redeploy a prior build that still deletes older reports per sample.
 * - Do NOT "fix" a bad deploy by deleting reports or recreating UNIQUE(sample_id).
 * - Hotfix forward on the current release, or restore from a DB backup.
 * - git revert of the C1 commit is UNSAFE after deploy if it restores destructive migrate SQL.
 *
 * Safe / idempotent behavior:
 * - Drop standalone unique index idx_reports_sample_id_unique if present
 * - Refuse silently-unsafe DROP when uniqueness is a table CONSTRAINT (log + skip drop)
 * - Keep a non-unique sample_id lookup index
 */
async function ensureReportsHistoryPreserved(client) {
  const owned = await client.query(`
    SELECT con.conname
    FROM pg_class t
    JOIN pg_index ix ON ix.indrelid = t.oid
    JOIN pg_class i ON i.oid = ix.indexrelid
    JOIN pg_constraint con ON con.conindid = i.oid
    WHERE t.relname = 'reports'
      AND i.relname = 'idx_reports_sample_id_unique'
  `);
  if (owned.rows[0]) {
    logger.error(
      'idx_reports_sample_id_unique is owned by a table CONSTRAINT — DROP INDEX cannot remove it. '
      + 'Do NOT delete reports. Manual review required before ALTER TABLE ... DROP CONSTRAINT.',
      { constraint: owned.rows[0].conname }
    );
  } else {
    await client.query('DROP INDEX IF EXISTS idx_reports_sample_id_unique');
  }

  await client.query(`
    CREATE INDEX IF NOT EXISTS idx_reports_sample_id
    ON reports (sample_id)
    WHERE sample_id IS NOT NULL
  `);
  logger.info('Report history preserved — unique(sample_id) not enforced; lookup index ensured');
}

async function applyPatches() {
  const client = await pool.connect();
  try {
    await disableUpdatedAtTriggers(client);
    await client.query(
      'ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS animal_id UUID REFERENCES animals(id)'
    );
    await backfillUsernames(client);
    await client.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS ai_interpretation TEXT');
    await client.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS treatment_recommendations TEXT');
    await client.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS lab_specialist_approved_by UUID REFERENCES users(id)');
    await client.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS lab_specialist_approved_at TIMESTAMPTZ');
    await client.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS vet_approved_by UUID REFERENCES users(id)');
    await client.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS vet_approved_at TIMESTAMPTZ');
    await client.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS version INTEGER DEFAULT 1');
    await client.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS last_generated_at TIMESTAMPTZ');
    await client.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS last_source_updated_at TIMESTAMPTZ');
    await client.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS needs_update BOOLEAN DEFAULT false');
    await client.query('ALTER TABLE reports ADD COLUMN IF NOT EXISTS update_reason TEXT');
    await client.query(`
      UPDATE reports
      SET version = COALESCE(version, 1),
          last_generated_at = COALESCE(last_generated_at, created_at),
          needs_update = COALESCE(needs_update, false)
      WHERE last_generated_at IS NULL OR version IS NULL
    `);
    await ensureLabSpecialistRole(client);
    await client.query(
      'ALTER TABLE tests ADD COLUMN IF NOT EXISTS label_copies INTEGER NOT NULL DEFAULT 1'
    );
    await client.query(
      'ALTER TABLE tests ADD COLUMN IF NOT EXISTS sort_order INTEGER NOT NULL DEFAULT 0'
    );
    await client.query(`
      CREATE TABLE IF NOT EXISTS result_attachments (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        result_id UUID NOT NULL REFERENCES results(id) ON DELETE CASCADE,
        parameter_id UUID REFERENCES test_parameters(id) ON DELETE SET NULL,
        file_url TEXT NOT NULL,
        caption TEXT,
        sort_order INTEGER DEFAULT 0,
        uploaded_by UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(
      'CREATE INDEX IF NOT EXISTS idx_result_attachments_result ON result_attachments(result_id)'
    );
    await client.query(
      `UPDATE tests SET category_id = (SELECT id FROM test_categories WHERE code = 'MICRO')
       WHERE code IN ('PARAS-BLOOD', 'PARAS-STOOL', 'BRU-ROSE-BENGAL', 'BRUCELLA')
         AND EXISTS (SELECT 1 FROM test_categories WHERE code = 'MICRO')`
    );
    await client.query(`UPDATE test_categories SET is_active = false WHERE code = 'PARAS'`);
    try {
      await ensureParasitologyCatalog();
    } catch (parasErr) {
      logger.warn('Parasitology catalog ensure failed — continuing migrate', { error: parasErr.message });
    }
    try {
      // After parasitology consolidate — restore/ensure ELISA catalog (never leave ELISA under MICRO)
      await ensureElisaCatalog();
    } catch (elisaErr) {
      logger.warn('ELISA catalog ensure failed — continuing migrate', { error: elisaErr.message });
    }
    try {
      await ensureBruElisaCatalog();
    } catch (bruElisaErr) {
      logger.warn('BRU-ELISA catalog ensure failed — continuing migrate', { error: bruElisaErr.message });
    }
    // Urine catalog runs later — after test_parameters.entry_options exists.
    await syncPermissionsCatalog(client);
    await syncRolePermissions(client);
    await client.query(`
      CREATE TABLE IF NOT EXISTS customer_otp_codes (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        otp_hash VARCHAR(64) NOT NULL,
        attempts INTEGER DEFAULT 0,
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(
      'CREATE INDEX IF NOT EXISTS idx_customer_otp_customer ON customer_otp_codes(customer_id, created_at DESC)'
    );
    await client.query('ALTER TABLE invoices ADD COLUMN IF NOT EXISTS pdf_url TEXT');
    await client.query(`
      CREATE TABLE IF NOT EXISTS ledger_accounts (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        code VARCHAR(20) UNIQUE NOT NULL,
        name VARCHAR(100) NOT NULL,
        name_ar VARCHAR(100),
        type VARCHAR(20) NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS journal_entries (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        entry_date TIMESTAMPTZ DEFAULT NOW(),
        description VARCHAR(255),
        source_type VARCHAR(50),
        source_id UUID,
        created_by UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS journal_lines (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
        account_id UUID NOT NULL REFERENCES ledger_accounts(id),
        debit DECIMAL(12,2) DEFAULT 0,
        credit DECIMAL(12,2) DEFAULT 0
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_journal_entries_date ON journal_entries(entry_date DESC)');
    try {
      await client.query(`ALTER TYPE invoice_status ADD VALUE IF NOT EXISTS 'partial_refunded'`);
    } catch (_) {
      try { await client.query(`ALTER TYPE invoice_status ADD VALUE 'partial_refunded'`); } catch (e) { /* exists */ }
    }
    await client.query(`
      CREATE TABLE IF NOT EXISTS daily_closings (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        closing_number VARCHAR(50) UNIQUE NOT NULL,
        closing_date DATE NOT NULL,
        totals JSONB NOT NULL DEFAULT '{}',
        status VARCHAR(20) DEFAULT 'closed',
        closed_by UUID REFERENCES users(id),
        closed_at TIMESTAMPTZ,
        reopened_by UUID REFERENCES users(id),
        reopened_at TIMESTAMPTZ,
        pdf_url TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_daily_closings_date ON daily_closings(closing_date DESC)');
    // One closed row per lab day. Older duplicates stay as history and stop blocking reopen.
    await client.query(`
      UPDATE daily_closings older
      SET status = 'superseded'
      WHERE older.status = 'closed'
        AND older.id <> (
          SELECT newer.id FROM daily_closings newer
          WHERE newer.closing_date = older.closing_date AND newer.status = 'closed'
          ORDER BY newer.created_at DESC, newer.id DESC
          LIMIT 1
        )
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_daily_closings_one_closed
      ON daily_closings (closing_date)
      WHERE status = 'closed'
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS accounting_reports (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        report_type VARCHAR(50) NOT NULL,
        params JSONB DEFAULT '{}',
        generated_by UUID REFERENCES users(id),
        file_url TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS price_quotes (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        quote_number VARCHAR(50) UNIQUE NOT NULL,
        customer_id UUID REFERENCES customers(id),
        customer_name VARCHAR(255) NOT NULL,
        customer_name_ar VARCHAR(255),
        customer_mobile VARCHAR(50),
        subtotal DECIMAL(12,2) NOT NULL,
        discount_amount DECIMAL(12,2) DEFAULT 0,
        discount_percent DECIMAL(5,2) DEFAULT 0,
        tax_rate DECIMAL(5,2) DEFAULT 15,
        tax_amount DECIMAL(12,2) NOT NULL,
        total DECIMAL(12,2) NOT NULL,
        notes TEXT,
        valid_until DATE,
        status VARCHAR(20) DEFAULT 'sent',
        pdf_url TEXT,
        created_by UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS price_quote_items (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        quote_id UUID NOT NULL REFERENCES price_quotes(id) ON DELETE CASCADE,
        test_id UUID REFERENCES tests(id),
        package_id UUID REFERENCES packages(id),
        description VARCHAR(255) NOT NULL,
        quantity INT NOT NULL DEFAULT 1,
        unit_price DECIMAL(12,2) NOT NULL,
        total_price DECIMAL(12,2) NOT NULL
      )
    `);
    await client.query('CREATE INDEX IF NOT EXISTS idx_price_quotes_created ON price_quotes(created_at DESC)');
    await client.query('CREATE INDEX IF NOT EXISTS idx_price_quote_items_quote ON price_quote_items(quote_id)');
    await client.query(`
      ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_percent DECIMAL(5,2) DEFAULT 0
    `);
    await client.query(`
      ALTER TABLE price_quotes ADD COLUMN IF NOT EXISTS discount_percent DECIMAL(5,2) DEFAULT 0
    `);
    await client.query('ALTER TABLE animals ADD COLUMN IF NOT EXISTS breed VARCHAR(100)');
    try {
      await client.query(`ALTER TYPE animal_type ADD VALUE IF NOT EXISTS 'other'`);
    } catch (_) {
      try { await client.query(`ALTER TYPE animal_type ADD VALUE 'other'`); } catch (e) { /* exists */ }
    }
    await client.query(`
      UPDATE animals SET animal_type = 'other'
      WHERE animal_type::text IN ('bird', 'cat', 'dog')
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS device_reference_ranges (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        device_name VARCHAR(255) NOT NULL,
        device_id UUID REFERENCES device_integrations(id) ON DELETE SET NULL,
        parameter_code VARCHAR(50) NOT NULL,
        parameter_name VARCHAR(255),
        species VARCHAR(50) NOT NULL,
        unit VARCHAR(50),
        low_value DECIMAL(14,4) NOT NULL,
        high_value DECIMAL(14,4) NOT NULL,
        source VARCHAR(50) DEFAULT 'device',
        last_synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_device_ref_ranges_unique
      ON device_reference_ranges (device_name, parameter_code, species, COALESCE(unit, ''))
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_device_ref_ranges_species
      ON device_reference_ranges (species, parameter_code)
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS device_reference_range_logs (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        device_reference_range_id UUID REFERENCES device_reference_ranges(id) ON DELETE SET NULL,
        device_name VARCHAR(255) NOT NULL,
        parameter_code VARCHAR(50) NOT NULL,
        species VARCHAR(50) NOT NULL,
        unit VARCHAR(50),
        old_low_value DECIMAL(14,4),
        old_high_value DECIMAL(14,4),
        new_low_value DECIMAL(14,4) NOT NULL,
        new_high_value DECIMAL(14,4) NOT NULL,
        change_reason VARCHAR(50) DEFAULT 'device_sync',
        message_id UUID REFERENCES device_messages(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_device_ref_logs_created
      ON device_reference_range_logs (created_at DESC)
    `);
    await client.query(`
      ALTER TABLE device_reference_ranges
        ADD COLUMN IF NOT EXISTS reference_text TEXT
    `);
    await client.query(`
      ALTER TABLE device_reference_ranges
        ALTER COLUMN low_value DROP NOT NULL,
        ALTER COLUMN high_value DROP NOT NULL
    `);
    await client.query(`
      ALTER TABLE test_reference_ranges
        ADD COLUMN IF NOT EXISTS sex VARCHAR(20),
        ADD COLUMN IF NOT EXISTS age_min INTEGER,
        ADD COLUMN IF NOT EXISTS age_max INTEGER,
        ADD COLUMN IF NOT EXISTS age_unit VARCHAR(20),
        ADD COLUMN IF NOT EXISTS device_id UUID REFERENCES device_integrations(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS text_reference TEXT,
        ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true,
        ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES users(id),
        ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES users(id),
        ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW(),
        ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()
    `);
    await client.query(`
      ALTER TABLE result_attachments
        ADD COLUMN IF NOT EXISTS include_in_report BOOLEAN DEFAULT true
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS device_parameter_mappings (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        device_id UUID REFERENCES device_integrations(id) ON DELETE SET NULL,
        device_name VARCHAR(255) NOT NULL DEFAULT 'Norma CBC',
        device_parameter_code VARCHAR(80) NOT NULL,
        system_parameter_id UUID NOT NULL REFERENCES test_parameters(id) ON DELETE CASCADE,
        display_name_ar VARCHAR(255),
        display_name_en VARCHAR(255),
        unit VARCHAR(50),
        value_type VARCHAR(20) DEFAULT 'numeric',
        is_active BOOLEAN DEFAULT true,
        created_by UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_dpm_device_code
      ON device_parameter_mappings (device_name, UPPER(device_parameter_code))
      WHERE is_active = true
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS reference_range_audit_logs (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        reference_range_id UUID,
        user_id UUID REFERENCES users(id),
        action VARCHAR(50) NOT NULL,
        old_value JSONB,
        new_value JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ref_range_audit_created
      ON reference_range_audit_logs (created_at DESC)
    `);
    await client.query(`
      ALTER TABLE device_parameter_mappings
        ADD COLUMN IF NOT EXISTS sort_order INTEGER DEFAULT 0
    `);
    await client.query(`
      ALTER TABLE test_parameters
        ADD COLUMN IF NOT EXISTS device_code VARCHAR(80),
        ADD COLUMN IF NOT EXISTS short_code VARCHAR(50),
        ADD COLUMN IF NOT EXISTS show_in_report BOOLEAN DEFAULT true,
        ADD COLUMN IF NOT EXISTS value_type VARCHAR(20) DEFAULT 'numeric',
        ADD COLUMN IF NOT EXISTS category VARCHAR(50)
    `);
    await client.query(`
      ALTER TABLE test_parameters
        ADD COLUMN IF NOT EXISTS entry_options JSONB
    `);
    try {
      await ensureUrineCatalog();
    } catch (urineErr) {
      logger.warn('Urine catalog ensure failed — continuing migrate', { error: urineErr.message });
    }
    try {
      await ensureSemenCatalog();
    } catch (semenErr) {
      logger.warn('Semen catalog ensure failed — continuing migrate', { error: semenErr.message });
    }
    try {
      await ensureDiarrheaCausesCatalog();
    } catch (diarrErr) {
      logger.warn('Diarrhea causes catalog ensure failed — continuing migrate', { error: diarrErr.message });
    }
    await client.query(`
      UPDATE test_parameters tp
      SET device_code = dpm.device_parameter_code
      FROM device_parameter_mappings dpm
      WHERE dpm.system_parameter_id = tp.id
        AND dpm.is_active = true
        AND (tp.device_code IS NULL OR TRIM(tp.device_code) = '')
    `);
    const { seedNormaCbcMappings } = require('../services/device-parameter-mappings.service');
    await seedNormaCbcMappings(client);
    await syncLabContactInfo(client);
    await ensureUniqueLimsReferenceRanges(client);
    await client.query(`
      ALTER TABLE sample_tests
        ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW(),
        ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW()
    `);
    await client.query(`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_enum
          WHERE enumlabel = 'cancelled'
            AND enumtypid = 'sample_status'::regtype
        ) THEN
          ALTER TYPE sample_status ADD VALUE 'cancelled';
        END IF;
      END $$
    `);
    await fixDuplicateSampleTests(client);
    // C1: never delete report rows on migrate/boot. Historical versions must survive.
    await ensureReportsHistoryPreserved(client);
    await client.query(`
      ALTER TABLE samples
        ADD COLUMN IF NOT EXISTS lab_handover_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS lab_handover_by UUID REFERENCES users(id)
    `);
    await client.query(`
      ALTER TABLE price_quotes
        ADD COLUMN IF NOT EXISTS field_visit_discount_amount DECIMAL(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS field_visit_discount_percent DECIMAL(5,2) DEFAULT 0
    `);
    await client.query(`
      ALTER TABLE invoices
        ADD COLUMN IF NOT EXISTS field_visit_discount_amount DECIMAL(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS field_visit_discount_percent DECIMAL(5,2) DEFAULT 0
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS animal_species (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        code VARCHAR(50) UNIQUE NOT NULL,
        name_en VARCHAR(100) NOT NULL,
        name_ar VARCHAR(100),
        sort_order INTEGER DEFAULT 50,
        is_system BOOLEAN DEFAULT false,
        is_active BOOLEAN DEFAULT true,
        created_by UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      INSERT INTO animal_species (code, name_en, name_ar, sort_order, is_system) VALUES
        ('camel', 'Camel', 'إبل', 1, true),
        ('sheep', 'Sheep', 'غنم', 2, true),
        ('horse', 'Horse', 'خيل', 3, true),
        ('goat', 'Goat', 'ماعز', 4, true),
        ('other', 'Other', 'أخرى', 99, true)
      ON CONFLICT (code) DO NOTHING
    `);
    await client.query(`
      DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'animals'
            AND column_name = 'animal_type' AND udt_name = 'animal_type'
        ) THEN
          ALTER TABLE animals ALTER COLUMN animal_type TYPE VARCHAR(50) USING animal_type::text;
        END IF;
      END $$
    `);
    await client.query(`
      DO $$ BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'test_reference_ranges'
            AND column_name = 'animal_type' AND udt_name = 'animal_type'
        ) THEN
          ALTER TABLE test_reference_ranges ALTER COLUMN animal_type TYPE VARCHAR(50) USING animal_type::text;
        END IF;
      END $$
    `);
    try {
      const speciesService = require('../services/animal-species.service');
      await speciesService.refreshLabelCache();
    } catch (_) { /* optional on first boot */ }

    await client.query(`
      ALTER TABLE animals
        ADD COLUMN IF NOT EXISTS birth_date DATE,
        ADD COLUMN IF NOT EXISTS registration_number VARCHAR(100),
        ADD COLUMN IF NOT EXISTS sire_id UUID REFERENCES animals(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS dam_id UUID REFERENCES animals(id) ON DELETE SET NULL,
        ADD COLUMN IF NOT EXISTS sire_name VARCHAR(200),
        ADD COLUMN IF NOT EXISTS dam_name VARCHAR(200)
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS customer_entitlements (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        feature_code VARCHAR(50) NOT NULL,
        enabled BOOLEAN NOT NULL DEFAULT false,
        expires_at TIMESTAMPTZ,
        notes TEXT,
        granted_by UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (customer_id, feature_code)
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_customer_entitlements_feature
      ON customer_entitlements (feature_code, enabled)
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS animal_vaccinations (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        animal_id UUID NOT NULL REFERENCES animals(id) ON DELETE CASCADE,
        vaccine_name VARCHAR(200) NOT NULL,
        batch_number VARCHAR(100),
        administered_at DATE NOT NULL,
        next_due_at DATE,
        administered_by VARCHAR(200),
        notes TEXT,
        created_by_staff UUID REFERENCES users(id),
        created_by_customer UUID REFERENCES customers(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        deleted_at TIMESTAMPTZ
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_animal_vaccinations_animal
      ON animal_vaccinations (animal_id, next_due_at)
      WHERE deleted_at IS NULL
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS animal_breeding_events (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        animal_id UUID NOT NULL REFERENCES animals(id) ON DELETE CASCADE,
        event_type VARCHAR(30) NOT NULL DEFAULT 'natural',
        event_date DATE NOT NULL,
        sire_id UUID REFERENCES animals(id) ON DELETE SET NULL,
        sire_name VARCHAR(200),
        outcome VARCHAR(30) NOT NULL DEFAULT 'pending',
        expected_birth_date DATE,
        notes TEXT,
        created_by_staff UUID REFERENCES users(id),
        created_by_customer UUID REFERENCES customers(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        deleted_at TIMESTAMPTZ
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_animal_breeding_animal
      ON animal_breeding_events (animal_id, event_date)
      WHERE deleted_at IS NULL
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS animal_births (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        animal_id UUID REFERENCES animals(id) ON DELETE CASCADE,
        mother_id UUID NOT NULL REFERENCES animals(id) ON DELETE CASCADE,
        father_id UUID REFERENCES animals(id) ON DELETE SET NULL,
        father_name VARCHAR(200),
        offspring_id UUID REFERENCES animals(id) ON DELETE SET NULL,
        offspring_name VARCHAR(200),
        birth_date DATE NOT NULL,
        birth_weight DECIMAL(8,2),
        gender VARCHAR(20) DEFAULT 'unknown',
        complications TEXT,
        notes TEXT,
        breeding_event_id UUID REFERENCES animal_breeding_events(id) ON DELETE SET NULL,
        created_by_staff UUID REFERENCES users(id),
        created_by_customer UUID REFERENCES customers(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        deleted_at TIMESTAMPTZ
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_animal_births_mother
      ON animal_births (mother_id, birth_date)
      WHERE deleted_at IS NULL
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS animal_herd_notes (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        animal_id UUID NOT NULL REFERENCES animals(id) ON DELETE CASCADE,
        kind VARCHAR(20) NOT NULL,
        body TEXT NOT NULL,
        noted_at DATE NOT NULL DEFAULT CURRENT_DATE,
        created_by_customer UUID REFERENCES customers(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        deleted_at TIMESTAMPTZ,
        CONSTRAINT animal_herd_notes_kind_check CHECK (kind IN ('health', 'extra'))
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_animal_herd_notes_animal
      ON animal_herd_notes (animal_id, kind, noted_at DESC)
      WHERE deleted_at IS NULL
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS portal_herd_delegates (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        owner_customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        delegate_customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
        shared_mobile VARCHAR(30) NOT NULL,
        shared_mobile_norm VARCHAR(20) NOT NULL,
        role VARCHAR(20) NOT NULL DEFAULT 'worker',
        display_name VARCHAR(200),
        granted_by_customer_id UUID REFERENCES customers(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        revoked_at TIMESTAMPTZ,
        CONSTRAINT portal_herd_delegates_role_check CHECK (role IN ('agent', 'worker')),
        CONSTRAINT portal_herd_delegates_not_self CHECK (owner_customer_id <> delegate_customer_id)
      )
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_portal_herd_delegates_active
      ON portal_herd_delegates (owner_customer_id, shared_mobile_norm)
      WHERE revoked_at IS NULL
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_portal_herd_delegates_delegate
      ON portal_herd_delegates (delegate_customer_id)
      WHERE revoked_at IS NULL
    `);

    const softDeleteTables = ['customers', 'animals', 'samples', 'reports', 'invoices'];
    for (const table of softDeleteTables) {
      await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`);
      await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS deleted_by UUID REFERENCES users(id)`);
      await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ`);
      await client.query(
        `CREATE INDEX IF NOT EXISTS idx_${table}_trash ON ${table}(purge_after) WHERE deleted_at IS NOT NULL`
      );
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS discount_presets (
        id UUID PRIMARY KEY,
        code VARCHAR(50) UNIQUE NOT NULL,
        name VARCHAR(120) NOT NULL,
        name_ar VARCHAR(120) NOT NULL,
        percent DECIMAL(5,2) NOT NULL,
        min_animal_count INTEGER NOT NULL DEFAULT 0,
        is_active BOOLEAN NOT NULL DEFAULT true,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS customer_brucella_lists (
        id UUID PRIMARY KEY,
        customer_id UUID NOT NULL UNIQUE REFERENCES customers(id),
        pdf_url TEXT NOT NULL,
        row_count INTEGER NOT NULL DEFAULT 0,
        positive_count INTEGER NOT NULL DEFAULT 0,
        published_by UUID REFERENCES users(id),
        published_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    // Rose vs ELISA herd lists can coexist per customer.
    await client.query(`
      ALTER TABLE customer_brucella_lists
        ADD COLUMN IF NOT EXISTS panel TEXT NOT NULL DEFAULT 'rose'
    `);
    await client.query(`
      ALTER TABLE customer_brucella_lists
        DROP CONSTRAINT IF EXISTS customer_brucella_lists_customer_id_key
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_brucella_lists_customer_panel
        ON customer_brucella_lists (customer_id, panel)
    `);

    // Vet-supervised samples: end-client owns sample; veterinarian may pay and see portal reports.
    await client.query(`
      ALTER TABLE customers
        ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'customer'
    `);
    await client.query(`
      DO $$ BEGIN
        ALTER TABLE customers
          ADD CONSTRAINT customers_kind_check
          CHECK (kind IN ('customer', 'veterinarian'));
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$
    `);
    await client.query(`
      ALTER TABLE samples
        ADD COLUMN IF NOT EXISTS supervising_veterinarian_id UUID REFERENCES customers(id)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_samples_supervising_veterinarian
        ON samples(supervising_veterinarian_id)
        WHERE supervising_veterinarian_id IS NOT NULL
    `);

    // Discount presets audience: customer | veterinarian | all (legacy customer = everyone → all once).
    await client.query(`
      ALTER TABLE discount_presets
        ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'customer'
    `);
    await client.query(`
      DO $$
      DECLARE
        def text;
      BEGIN
        SELECT pg_get_constraintdef(c.oid) INTO def
        FROM pg_constraint c
        JOIN pg_class t ON c.conrelid = t.oid
        WHERE t.relname = 'discount_presets' AND c.conname = 'discount_presets_audience_check';

        IF def IS NULL OR position('''all''' in def) = 0 THEN
          ALTER TABLE discount_presets DROP CONSTRAINT IF EXISTS discount_presets_audience_check;
          UPDATE discount_presets
            SET audience = 'all', updated_at = NOW()
            WHERE audience = 'customer';
          ALTER TABLE discount_presets
            ADD CONSTRAINT discount_presets_audience_check
            CHECK (audience IN ('customer', 'veterinarian', 'all'));
        END IF;
      END $$
    `);
    await client.query(`
      ALTER TABLE discount_presets
        ALTER COLUMN audience SET DEFAULT 'all'
    `);

    // Package vs individual-test discounts (field visit remains separate).
    await client.query(`
      ALTER TABLE invoices
        ADD COLUMN IF NOT EXISTS package_discount_amount DECIMAL(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS package_discount_percent DECIMAL(5,2) DEFAULT 0
    `);
    await client.query(`
      ALTER TABLE price_quotes
        ADD COLUMN IF NOT EXISTS package_discount_amount DECIMAL(12,2) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS package_discount_percent DECIMAL(5,2) DEFAULT 0
    `);
    await client.query(`
      ALTER TABLE discount_presets
        ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'tests'
    `);
    await client.query(`
      ALTER TABLE discount_presets
        DROP CONSTRAINT IF EXISTS discount_presets_scope_check
    `);
    await client.query(`
      ALTER TABLE discount_presets
        ADD CONSTRAINT discount_presets_scope_check
        CHECK (scope IN ('tests', 'packages', 'services', 'field_visit'))
    `);
    // One-time: visit-named presets → field_visit; everything else stays tests (DEFAULT).
    await client.query(`
      UPDATE discount_presets
      SET scope = 'field_visit', updated_at = NOW()
      WHERE scope = 'tests'
        AND (
          code ~* '(visit|field.?visit|free.?visit)'
          OR name ~* '(visit|field.?visit|free.?visit|زيار)'
          OR name_ar ~* '(زيار|زيارة)'
        )
    `);

    await client.query(`
      INSERT INTO discount_presets (id, code, name, name_ar, percent, min_animal_count, is_active, sort_order)
      VALUES
        ('8f0c1b10-4c11-4a2e-9d01-d15c00000001', 'opening', 'Opening discount', 'خصم الافتتاح', 20, 0, true, 10),
        ('8f0c1b10-4c11-4a2e-9d01-d15c00000002', 'national_day', 'National Day discount', 'خصم اليوم الوطني', 30, 0, true, 20),
        ('8f0c1b10-4c11-4a2e-9d01-d15c00000003', 'bulk', 'Large volume discount', 'خصم الاعداد الكبيرة', 35, 10, true, 30)
      ON CONFLICT (code) DO NOTHING
    `);
    // Recompute stored AR after invoice trash/purge left stale account_balance rows.
    const { resyncAllCustomerArBalances } = require('../services/accounting.service');
    const arSync = await resyncAllCustomerArBalances(client);
    logger.info(`Customer account_balance resynced (${arSync.updated} rows)`);

    // Tamara BNPL payment method + checkout tracking
    // Same pattern as invoice_status / animal_type — avoid DO $$ (ADD VALUE can fail inside it).
    try {
      await client.query(`ALTER TYPE payment_method ADD VALUE IF NOT EXISTS 'tamara'`);
    } catch (_) {
      try {
        await client.query(`ALTER TYPE payment_method ADD VALUE 'tamara'`);
      } catch (e) { /* already exists */ }
    }
    await client.query(`
      CREATE TABLE IF NOT EXISTS tamara_checkouts (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        order_reference_id UUID NOT NULL,
        tamara_order_id TEXT,
        checkout_id TEXT,
        checkout_url TEXT,
        amount DECIMAL(12,2) NOT NULL,
        currency VARCHAR(3) NOT NULL DEFAULT 'SAR',
        status TEXT NOT NULL DEFAULT 'created',
        payment_id UUID REFERENCES payments(id) ON DELETE SET NULL,
        raw_last_event JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        CONSTRAINT tamara_checkouts_order_reference_id_key UNIQUE (order_reference_id)
      )
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_tamara_checkouts_tamara_order
        ON tamara_checkouts (tamara_order_id)
        WHERE tamara_order_id IS NOT NULL
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_tamara_checkouts_invoice
        ON tamara_checkouts (invoice_id, created_at DESC)
    `);

    // Customer store credit (prepaid liability) — separate from AR account_balance.
    await client.query(`
      ALTER TABLE customers
        ADD COLUMN IF NOT EXISTS store_credit_balance DECIMAL(12,2) NOT NULL DEFAULT 0
    `);
    try {
      await client.query(`ALTER TYPE payment_method ADD VALUE IF NOT EXISTS 'store_credit'`);
    } catch (_) {
      try {
        await client.query(`ALTER TYPE payment_method ADD VALUE 'store_credit'`);
      } catch (e) { /* already exists */ }
    }
    await client.query(`
      CREATE TABLE IF NOT EXISTS customer_store_credit_entries (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        customer_id UUID NOT NULL REFERENCES customers(id),
        entry_type TEXT NOT NULL CHECK (entry_type IN ('deposit', 'apply', 'reversal')),
        amount DECIMAL(12,2) NOT NULL CHECK (amount > 0),
        method TEXT,
        invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL,
        payment_id UUID REFERENCES payments(id) ON DELETE SET NULL,
        notes TEXT,
        created_by UUID REFERENCES users(id),
        reverses_entry_id UUID REFERENCES customer_store_credit_entries(id),
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_store_credit_entries_customer
        ON customer_store_credit_entries (customer_id, created_at DESC)
    `);
    await client.query(`
      ALTER TABLE customer_store_credit_entries
        ADD COLUMN IF NOT EXISTS reverses_entry_id UUID REFERENCES customer_store_credit_entries(id)
    `);
    await client.query(`
      DO $$
      DECLARE
        def text;
      BEGIN
        SELECT pg_get_constraintdef(oid) INTO def
        FROM pg_constraint
        WHERE conname = 'customer_store_credit_entries_entry_type_check';

        IF def IS NULL OR position('''reversal''' in def) = 0 THEN
          ALTER TABLE customer_store_credit_entries
            DROP CONSTRAINT IF EXISTS customer_store_credit_entries_entry_type_check;
          ALTER TABLE customer_store_credit_entries
            ADD CONSTRAINT customer_store_credit_entries_entry_type_check
            CHECK (entry_type IN ('deposit', 'apply', 'reversal'));
        END IF;
      END $$
    `);
    await client.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS uq_store_credit_entry_reversal
        ON customer_store_credit_entries (reverses_entry_id)
        WHERE reverses_entry_id IS NOT NULL
    `);
    await client.query(`
      INSERT INTO ledger_accounts (code, name, name_ar, type)
      VALUES ('2200', 'Customer Store Credit', 'رصيد دائن للعملاء', 'liability')
      ON CONFLICT (code) DO NOTHING
    `);

    // RareVet AI — additive tables only (flags default off in env)
    await client.query(`
      CREATE TABLE IF NOT EXISTS ai_settings (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        pro_enabled BOOLEAN NOT NULL DEFAULT false,
        client_enabled BOOLEAN NOT NULL DEFAULT false,
        model VARCHAR(120) NOT NULL DEFAULT 'openai/gpt-oss-120b',
        daily_limit_per_user INT NOT NULL DEFAULT 50,
        monthly_budget_usd DECIMAL(12,2) NOT NULL DEFAULT 100,
        pro_system_prompt TEXT,
        client_system_prompt TEXT,
        analysis_system_prompt TEXT,
        updated_by UUID REFERENCES users(id),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      INSERT INTO ai_settings (id)
      SELECT uuid_generate_v4()
      WHERE NOT EXISTS (SELECT 1 FROM ai_settings LIMIT 1)
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ai_conversations (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        channel TEXT NOT NULL CHECK (channel IN ('pro', 'client')),
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
        sample_id UUID REFERENCES samples(id) ON DELETE SET NULL,
        report_id UUID REFERENCES reports(id) ON DELETE SET NULL,
        title TEXT,
        language VARCHAR(10) DEFAULT 'ar',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_conversations_user
        ON ai_conversations (channel, user_id, updated_at DESC)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_conversations_customer
        ON ai_conversations (channel, customer_id, updated_at DESC)
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ai_messages (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        conversation_id UUID NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
        content TEXT NOT NULL DEFAULT '',
        structured_json JSONB,
        prompt_tokens INT DEFAULT 0,
        completion_tokens INT DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation
        ON ai_messages (conversation_id, created_at ASC)
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ai_analysis_reports (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        sample_id UUID NOT NULL REFERENCES samples(id) ON DELETE CASCADE,
        conversation_id UUID REFERENCES ai_conversations(id) ON DELETE SET NULL,
        created_by UUID REFERENCES users(id),
        language VARCHAR(10) DEFAULT 'ar',
        model VARCHAR(120),
        clinical_summary TEXT,
        abnormal_findings TEXT,
        laboratory_interpretation TEXT,
        differential_diagnosis TEXT,
        recommended_additional_tests TEXT,
        previous_results_comparison TEXT,
        limitations TEXT,
        scientific_references TEXT,
        suggested_report_comment TEXT,
        raw_json JSONB,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_analysis_sample
        ON ai_analysis_reports (sample_id, created_at DESC)
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ai_knowledge_base (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        title TEXT NOT NULL,
        title_ar TEXT,
        category TEXT DEFAULT 'general',
        content TEXT NOT NULL DEFAULT '',
        source_url TEXT,
        file_path TEXT,
        is_active BOOLEAN NOT NULL DEFAULT true,
        channel_scope TEXT NOT NULL DEFAULT 'pro' CHECK (channel_scope IN ('pro', 'both')),
        created_by UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ai_usage_logs (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        channel TEXT NOT NULL CHECK (channel IN ('pro', 'client')),
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
        conversation_id UUID REFERENCES ai_conversations(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        model VARCHAR(120),
        prompt_tokens INT DEFAULT 0,
        completion_tokens INT DEFAULT 0,
        estimated_cost_usd DECIMAL(12,6) DEFAULT 0,
        success BOOLEAN NOT NULL DEFAULT true,
        error_code TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_usage_created
        ON ai_usage_logs (created_at DESC)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_usage_user_day
        ON ai_usage_logs (user_id, created_at DESC)
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ai_feedback (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        message_id UUID REFERENCES ai_messages(id) ON DELETE CASCADE,
        analysis_id UUID REFERENCES ai_analysis_reports(id) ON DELETE CASCADE,
        user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
        rating INT CHECK (rating BETWEEN 1 AND 5),
        comment TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ai_audit_logs (
        id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
        channel TEXT NOT NULL,
        actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
        actor_customer_id UUID REFERENCES customers(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        entity_type TEXT,
        entity_id UUID,
        meta JSONB,
        ip_address TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // Domain-restricted KB + analysis cache (additive / idempotent)
    await client.query(`
      ALTER TABLE ai_knowledge_base
        ADD COLUMN IF NOT EXISTS knowledge_type TEXT NOT NULL DEFAULT 'general',
        ADD COLUMN IF NOT EXISTS animal_types TEXT[] DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS test_codes TEXT[] DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS is_approved BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES users(id),
        ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ
    `);
    await client.query(`
      ALTER TABLE ai_analysis_reports
        ADD COLUMN IF NOT EXISTS context_hash TEXT,
        ADD COLUMN IF NOT EXISTS sources_json JSONB
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_ai_analysis_sample_hash
        ON ai_analysis_reports (sample_id, context_hash, created_at DESC)
    `);
    await client.query(`
      UPDATE ai_settings
      SET model = 'openai/gpt-oss-120b',
          monthly_budget_usd = 0
      WHERE model IS NULL
         OR model = 'openai'
         OR model = 'openai-fast'
         OR model ILIKE 'gpt-4%'
         OR model ILIKE 'gpt-3%'
         OR model ILIKE 'o1%'
         OR model ILIKE 'llama%'
         OR model ILIKE '%pollination%'
    `);
  } finally {
    client.release();
  }
  await ensureAdmin();
}

async function migrate() {
  const check = await pool.query("SELECT to_regclass('public.roles') AS exists");
  if (!check.rows[0].exists) {
    const sqlPath = path.join(__dirname, '../../migrations/init.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    await pool.query(sql);
    logger.info('Database schema created successfully');
  } else {
    logger.info('Database schema exists — applying patches');
  }
  await applyPatches();
}

if (require.main === module) {
  migrate()
    .then(() => process.exit(0))
    .catch((err) => {
      logger.error('Migration failed', { error: err.message });
      process.exit(1);
    });
}

module.exports = {
  ensureReportsHistoryPreserved,
  migrate,
};
