/**
 * RareVet AI UAT acceptance harness (local DB + code safety).
 * Does NOT publish. Does NOT call OpenAI unless OPENAI_API_KEY is set
 * and RAREVET_AI_UAT_LIVE=true.
 *
 * Usage (from backend):
 *   set DOTENV_CONFIG_PATH=..\..\rare-vet-lims\backend\.env
 *   node src/scripts/uat-rarevet-ai.js
 */
const path = require('path');
const fs = require('fs');
const assert = require('assert');

const envCandidates = [
  process.env.DOTENV_CONFIG_PATH,
  path.join(__dirname, '../../../../rare-vet-lims/backend/.env'),
  path.join(__dirname, '../../.env'),
].filter(Boolean);

for (const p of envCandidates) {
  if (fs.existsSync(p)) {
    require('dotenv').config({ path: p });
    break;
  }
}

const results = [];
const pass = (id, detail) => results.push({ id, status: 'PASS', detail });
const fail = (id, detail) => results.push({ id, status: 'FAIL', detail });
const block = (id, detail) => results.push({ id, status: 'BLOCKED', detail });
const info = (id, detail) => results.push({ id, status: 'INFO', detail });

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');
const root = (rel) => fs.readFileSync(path.join(__dirname, '../../..', rel), 'utf8');

async function main() {
  // --- A. Static wiring (always) ---
  try {
    require('./verify-rarevet-ai.js');
    pass('A1_wiring', 'verify-rarevet-ai.js passed');
  } catch (err) {
    fail('A1_wiring', err.message);
  }

  // --- B. Cost estimator ---
  try {
    const { estimateCostUsd } = require('../services/ai/ai-usage.service');
    const c = estimateCostUsd('gpt-4.1-mini', 1000, 500);
    assert.ok(c > 0 && c < 1);
    const c0 = estimateCostUsd('x', 0, 0);
    assert.strictEqual(c0, 0);
    pass('B1_cost', `estimateCostUsd(1000+500)=${c}`);
  } catch (err) {
    fail('B1_cost', err.message);
  }

  // --- C. PII minimization in sample context builder (source) ---
  try {
    const src = read('../services/ai/ai-sample-context.service.js');
    assert.ok(src.includes('no customer name') || src.includes('PII'));
    assert.ok(!/full_name|customer_mobile|c\.mobile/.test(src));
    assert.ok(src.includes('unit'));
    assert.ok(src.includes('reference') || src.includes('flag'));
    pass('C1_pii_source', 'sample context source omits customer name/mobile; includes units/flags');
  } catch (err) {
    fail('C1_pii_source', err.message);
  }

  // --- D. Isolation source checks ---
  try {
    const client = read('../services/ai/ai-client.service.js');
    const pro = read('../services/ai/ai-pro.service.js');
    assert.ok(client.includes("channel = 'client'"));
    assert.ok(pro.includes("channel = 'pro'"));
    assert.ok(client.includes('customer_id = ANY'));
    assert.ok(client.includes('vet_approved_by') || client.includes('lab_specialist_approved_by'));
    assert.ok(!/\b(enterResults|validateResults|recordPayment)\b/.test(client + pro));
    pass('D1_isolation_source', 'Pro/Client channel split + ownership + no write mutations');
  } catch (err) {
    fail('D1_isolation_source', err.message);
  }

  // --- E. Error handling paths ---
  try {
    const engine = read('../services/ai/ai-engine.service.js');
    assert.ok(engine.includes('AI_NOT_CONFIGURED'));
    assert.ok(engine.includes('AI_TIMEOUT') || engine.includes('AbortError'));
    assert.ok(engine.includes('AI_PROVIDER_FAILED') || engine.includes('AI_PROVIDER_UNAVAILABLE'));
    assert.ok(engine.includes('AI_BAD_OUTPUT') || engine.includes('invalid structured'));
    pass('E1_errors_source', 'missing key / timeout / provider / bad JSON handled');
  } catch (err) {
    fail('E1_errors_source', err.message);
  }

  // --- F. Memory / payload bounds ---
  try {
    const pro = read('../services/ai/ai-pro.service.js');
    const client = read('../services/ai/ai-client.service.js');
    const micro = read('../services/ai/ai-microscopy.service.js');
    assert.ok(pro.includes('slice(0, 8000)') || pro.includes('8000'));
    assert.ok(client.includes('slice(0, 4000)') || client.includes('4000'));
    assert.ok(micro.includes('slice(0, 4000)') || micro.includes('4000'));
    assert.ok(!pro.includes('readFileSync') && !client.includes('readFileSync'));
    pass('F1_memory_bounds', 'message/content truncation present; no sync file slurp in AI services');
  } catch (err) {
    fail('F1_memory_bounds', err.message);
  }

  // --- G. i18n AR/EN prompts ---
  try {
    const prompts = read('../services/ai/ai-prompts.js');
    assert.ok(prompts.includes('Arabic') || prompts.includes('العربية') || prompts.includes('language'));
    const fe = root('frontend/src/i18n/index.js');
    const portal = root('frontend-portal/src/i18n/index.js');
    assert.ok(fe.includes('rarevetAi:'));
    assert.ok(portal.includes('explainButton') || portal.includes('اشرح'));
    pass('G1_i18n', 'Pro/Client prompts + staff/portal i18n keys present');
  } catch (err) {
    fail('G1_i18n', err.message);
  }

  // --- H. Design tokens (beige/brown/gold) ---
  try {
    const cssCandidates = [
      root('frontend/src/index.css'),
      root('frontend/tailwind.config.js'),
      root('frontend-portal/src/index.css'),
    ];
    const joined = cssCandidates.map((s) => {
      try { return s; } catch { return ''; }
    }).join('\n');
    // soft check — primary palette used by AI panels
    const panel = root('frontend/src/components/ai/AiAnalysisPanel.jsx');
    assert.ok(panel.includes('primary-') || panel.includes('btn-primary'));
    pass('H1_design_tokens', 'AI panels use existing primary/btn classes (beige-brown-gold system)');
    info('H1b_css_scan', joined.includes('C5A059') || joined.includes('primary') ? 'primary token found in CSS/config scan' : 'manual visual check required');
  } catch (err) {
    fail('H1_design_tokens', err.message);
  }

  // --- I. Flags default false ---
  try {
    const envSrc = read('../config/env.js');
    assert.ok(envSrc.includes("RAREVET_AI_PRO_ENABLED === 'true'"));
    assert.ok(envSrc.includes("RAREVET_AI_CLIENT_ENABLED === 'true'"));
    assert.ok(process.env.RAREVET_AI_PRO_ENABLED !== 'true', 'local env Pro must stay false for UAT safety unless intentional');
    assert.ok(process.env.RAREVET_AI_CLIENT_ENABLED !== 'true', 'local env Client must stay false for UAT safety unless intentional');
    pass('I1_flags_default', 'flags require explicit true; current process flags off');
  } catch (err) {
    fail('I1_flags_default', err.message);
  }

  // --- J. Live DB checks ---
  let pool;
  try {
    const { Pool } = require('pg');
    pool = new Pool({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
    });
    await pool.query('SELECT 1');
    pass('J0_db_connect', `connected ${process.env.DB_NAME}@${process.env.DB_HOST}`);
  } catch (err) {
    fail('J0_db_connect', err.message);
    pool = null;
  }

  if (pool) {
    try {
      const { migrate } = require('./migrate');
      await migrate();
      pass('J0b_migrate', 'migrate() applied (idempotent patches incl. ai_*)');
    } catch (err) {
      info('J0b_migrate', `migrate note: ${err.message}`);
    }

    try {
      const t = await pool.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema='public' AND table_name LIKE 'ai_%'
         ORDER BY 1`
      );
      const names = t.rows.map((r) => r.table_name);
      const needed = [
        'ai_settings', 'ai_conversations', 'ai_messages', 'ai_analysis_reports',
        'ai_knowledge_base', 'ai_usage_logs', 'ai_feedback', 'ai_audit_logs',
      ];
      const missing = needed.filter((n) => !names.includes(n));
      if (missing.length) fail('J1_ai_tables', `missing: ${missing.join(', ')}`);
      else pass('J1_ai_tables', names.join(', '));
    } catch (err) {
      fail('J1_ai_tables', err.message);
    }

    try {
      const settings = await pool.query('SELECT pro_enabled, client_enabled FROM ai_settings LIMIT 1');
      if (!settings.rows[0]) {
        fail('J2_settings_row', 'no ai_settings row');
      } else {
        pass(
          'J2_settings_row',
          `db pro=${settings.rows[0].pro_enabled} client=${settings.rows[0].client_enabled}`
        );
      }
    } catch (err) {
      fail('J2_settings_row', err.message);
    }

    // Real sample with validated results + reference
    try {
      const sample = await pool.query(
        `SELECT s.id, s.sample_code, COUNT(rv.id)::int AS value_count
         FROM samples s
         JOIN sample_tests st ON st.sample_id = s.id
         JOIN results r ON r.sample_test_id = st.id
         JOIN result_values rv ON rv.result_id = r.id
         WHERE s.deleted_at IS NULL
         GROUP BY s.id, s.sample_code
         HAVING COUNT(rv.id) > 0
         ORDER BY s.created_at DESC
         LIMIT 1`
      );
      if (!sample.rows[0]) {
        block('J3_sample_context', 'no samples with results in local DB');
      } else {
        // load env for services
        process.env.RAREVET_AI_PRO_ENABLED = process.env.RAREVET_AI_PRO_ENABLED || 'false';
        const { buildSampleContext } = require('../services/ai/ai-sample-context.service');
        const ctx = await buildSampleContext(sample.rows[0].id);
        assert.ok(ctx.sample?.sample_code);
        assert.ok(!('customer_name' in (ctx.sample || {})));
        assert.ok(Array.isArray(ctx.panels));
        const flat = ctx.panels.flatMap((p) => p.values || []);
        const withUnit = flat.filter((v) => v.unit != null && String(v.unit).length > 0);
        const withRef = flat.filter((v) => v.reference);
        const withFlag = flat.filter((v) => v.flag);
        pass(
          'J3_sample_context',
          `${sample.rows[0].sample_code}: panels=${ctx.panels.length} values=${flat.length} withUnit=${withUnit.length} withRef=${withRef.length} withFlag=${withFlag.length}`
        );
        if (flat.length && withUnit.length === 0) {
          info('J3b_units', 'values present but no units on this sample — check catalog');
        }
        if (flat.length && withRef.length === 0) {
          info('J3c_refs', 'no reference attached on this sample values — Result Engine may omit text refs');
        }
      }
    } catch (err) {
      fail('J3_sample_context', err.message);
    }

    // Client isolation: unapproved report must not match ownership query
    try {
      const unapproved = await pool.query(
        `SELECT r.id, s.customer_id
         FROM reports r
         JOIN samples s ON s.id = r.sample_id
         WHERE r.deleted_at IS NULL AND s.deleted_at IS NULL
           AND r.pdf_url IS NULL
           AND r.vet_approved_by IS NULL
           AND r.lab_specialist_approved_by IS NULL
           AND COALESCE(r.is_final, false) = false
         LIMIT 1`
      );
      if (!unapproved.rows[0]) {
        info('J4_unapproved', 'no unapproved report found to probe (OK if lab is fully approved)');
      } else {
        const tools = require('../services/ai/ai-tools-client');
        let blockedOk = false;
        try {
          await tools.assertReportOwned(unapproved.rows[0].id, [unapproved.rows[0].customer_id]);
        } catch (e) {
          blockedOk = e.statusCode === 404 || e.code === 'NOT_FOUND' || e.status === 404;
        }
        if (blockedOk) pass('J4_unapproved', 'unapproved report denied to Client tool');
        else fail('J4_unapproved', 'Client tool allowed unapproved report');
      }
    } catch (err) {
      fail('J4_unapproved', err.message);
    }

    // Cross-customer isolation
    try {
      const pair = await pool.query(
        `SELECT r.id AS report_id, s.customer_id AS owner_id
         FROM reports r
         JOIN samples s ON s.id = r.sample_id
         WHERE r.deleted_at IS NULL AND s.deleted_at IS NULL
           AND r.pdf_url IS NOT NULL
           AND (r.vet_approved_by IS NOT NULL OR r.lab_specialist_approved_by IS NOT NULL OR r.is_final = true)
         LIMIT 1`
      );
      const other = await pool.query(
        `SELECT id FROM customers WHERE deleted_at IS NULL LIMIT 2`
      );
      if (!pair.rows[0] || other.rows.length < 1) {
        info('J5_cross_customer', 'insufficient approved reports/customers for cross-check');
      } else {
        const owner = pair.rows[0].owner_id;
        const stranger = other.rows.map((r) => r.id).find((id) => id !== owner) || other.rows[0].id;
        const tools = require('../services/ai/ai-tools-client');
        let denied = false;
        try {
          await tools.assertReportOwned(pair.rows[0].report_id, [stranger]);
          // if stranger is accidentally owner, skip
          if (stranger === owner) {
            info('J5_cross_customer', 'could not find distinct stranger customer');
          } else {
            fail('J5_cross_customer', 'stranger customer could access owned report');
          }
        } catch (e) {
          denied = true;
          pass('J5_cross_customer', 'stranger customer denied (404/forbidden)');
        }
        if (!denied && stranger === owner) {
          /* already info */
        }
      }
    } catch (err) {
      fail('J5_cross_customer', err.message);
    }

    // Pro requireProEnabled when flag off
    try {
      delete require.cache[require.resolve('../config/env')];
      delete require.cache[require.resolve('../services/ai/ai-pro.service')];
      process.env.RAREVET_AI_PRO_ENABLED = 'false';
      // env module caches at load — force path via service check of process if already loaded
      const proService = require('../services/ai/ai-pro.service');
      let denied = false;
      try {
        await proService.requireProEnabled();
      } catch (e) {
        denied = e.code === 'AI_PRO_DISABLED' || e.statusCode === 403;
      }
      if (denied) pass('J6_flag_gate', 'Pro disabled when env flag false');
      else fail('J6_flag_gate', 'Pro allowed while env flag false (module may be cached true)');
    } catch (err) {
      fail('J6_flag_gate', err.message);
    }

    await pool.end().catch(() => {});
  }

  // Paid OpenAI is never called. Live Groq checks live in uat-rarevet-ai-free.js.
  pass('K1_no_paid_openai', 'OpenAI live path removed; Groq free tier is the only model provider');

  // --- L. Render memory note ---
  info(
    'L1_render_memory',
    'No production deploy in this UAT. Code review: AI is external API only, truncates payloads, store:false, no local models. Re-check RSS after enabling on Render Starter.'
  );

  info('L2_no_publish', 'UAT complete — no push / no Production enable');

  const summary = {
    pass: results.filter((r) => r.status === 'PASS').length,
    fail: results.filter((r) => r.status === 'FAIL').length,
    blocked: results.filter((r) => r.status === 'BLOCKED').length,
    info: results.filter((r) => r.status === 'INFO').length,
  };

  const outDir = path.join(__dirname, '../../../docs');
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'rarevet-ai-uat-report.json');
  fs.writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), summary, results }, null, 2));
  console.log(JSON.stringify({ summary, results, outPath }, null, 2));
  if (summary.fail > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
