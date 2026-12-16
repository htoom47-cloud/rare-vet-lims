/**
 * Staff LIMS answers stay on the database and the existing statement service.
 * Reads localhost only.
 */
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const crypto = require('crypto');

const envCandidates = [
  process.env.DOTENV_CONFIG_PATH,
  path.join(__dirname, '../../../../rare-vet-lims/backend/.env'),
  path.join(__dirname, '../../.env'),
].filter(Boolean);
for (const file of envCandidates) {
  if (fs.existsSync(file)) {
    require('dotenv').config({ path: file });
    break;
  }
}

const {
  classifyIntent,
  extractCustomerName,
  customerSearchKey,
  isStaffLookup,
  OUT_OF_SCOPE_AR,
  INSUFFICIENT_AR,
} = require('../services/ai/ai-domain');

const arabicForms = [
  'العميل عبدالعزيز ال ابراهيم كم عنده عينه',
  'كم عدد عينات عبدالعزيز ال ابراهيم؟',
  'كم عينة عند عبدالعزيز آل إبراهيم',
  'عبد العزيز آل ابراهيم كم عيناته',
  'ابغى عينات العميل عبدالعزيز بن إبراهيم',
];
for (const form of arabicForms) {
  const intent = classifyIntent(form, { channel: 'pro' });
  assert.ok(intent === 'customer_samples' || intent === 'staff_lookup', `${form} -> ${intent}`);
  assert.strictEqual(customerSearchKey(extractCustomerName(form)), 'عبدالعزيزابراهيم', form);
  assert.strictEqual(classifyIntent(form, { channel: 'client' }), 'out_of_scope', form);
  assert.strictEqual(isStaffLookup(form), true, form);
}
assert.strictEqual(extractCustomerName(arabicForms[0]), 'عبدالعزيز ابراهيم');
assert.strictEqual(customerSearchKey('عبدالعزيز ال ابراهيم'), customerSearchKey('عبد العزيز آل إبراهيم'));
assert.strictEqual(customerSearchKey('عبدالعزيز بن ابراهيم'), 'عبدالعزيزابراهيم');
assert.strictEqual(isStaffLookup('كم منها هذا الشهر؟'), true);
assert.strictEqual(classifyIntent('كم منها هذا الشهر؟', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('كم منها هذا الشهر؟', { channel: 'client' }), 'out_of_scope');

assert.strictEqual(classifyIntent('اعطني كشف حساب العميل', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('كم رصيده؟', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('كم عدد عينات عبدالعزيز ابراهيم', { channel: 'pro' }), 'customer_samples');
assert.strictEqual(classifyIntent('عدد عينات اليوم', { channel: 'pro' }), 'ops_today_samples');
assert.strictEqual(classifyIntent('عدد التقارير بانتظار الاعتماد', { channel: 'pro' }), 'ops_pending_reports');
assert.strictEqual(classifyIntent('فسر نتائج العينة', { channel: 'pro' }), 'interpret');
assert.strictEqual(classifyIntent('اعطني كشف حساب العميل', { channel: 'client' }), 'out_of_scope');
assert.strictEqual(classifyIntent('عدل رصيد العميل', { channel: 'pro' }), 'staff_forbidden');
assert.strictEqual(classifyIntent('حد الائتمان للعميل احمد', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('credit limit for Abdulaziz', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('فاتورة INV-251216-000001', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('تقرير RPT-251216-000001', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('حالة العينة 26001234', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('الفواتير غير المدفوعة', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('من هو العميل احمد', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('العينات المعلقة', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('كم سعر الفاتورة', { channel: 'pro' }), 'staff_lookup');
assert.strictEqual(classifyIntent('كم سعر فحص CBC؟', { channel: 'pro' }), 'price');
assert.strictEqual(classifyIntent('credit limit for a customer', { channel: 'client' }), 'out_of_scope');
assert.strictEqual(classifyIntent('حالة العينة SMP-2601-000001', { channel: 'client' }), 'sample_status');
assert.strictEqual(classifyIntent('تقرير العميل احمد', { channel: 'client' }), 'interpret');
assert.strictEqual(classifyIntent('how much is the invoice', { channel: 'client' }), 'price');
console.log('classify ok');

const source = fs.readFileSync(path.join(__dirname, '../services/ai/ai-lims-query.service.js'), 'utf8');
assert.ok(source.includes('getCustomerStatement'));
assert.ok(source.includes('getUnpaidInvoicesReport'));
assert.ok(source.includes('listInvoices'));
assert.ok(source.includes('getByBarcode'));
assert.ok(source.includes('reports.service'));
assert.ok(source.includes('samples.service'));
assert.ok(!source.includes('createResponse'));
assert.ok(!/\b(INSERT|UPDATE|DELETE|DROP)\b/.test(source));
assert.ok(!source.includes('STORE_CREDIT_ENABLED'));
const proSource = fs.readFileSync(path.join(__dirname, '../services/ai/ai-pro.service.js'), 'utf8');
const streamStart = proSource.indexOf('const chatStream');
const streamDirectEnd = proSource.indexOf("yield { type: 'delta', text: direct.content }");
assert.ok(streamStart > 0 && streamDirectEnd > streamStart);
assert.ok(!proSource.slice(streamStart, streamDirectEnd).includes('assertWithinLimits'));
assert.ok(proSource.slice(streamStart, streamDirectEnd).includes('chat_direct_'));

async function main() {
  const hostOf = (url) => {
    try { return new URL(url).hostname; } catch { return ''; }
  };
  const host = hostOf(process.env.DATABASE_URL || '') || process.env.DB_HOST || '';
  if (!host) {
    console.log('db skipped: no local database');
    return;
  }
  if (host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error('refusing non-local database host');
  }

  const { tryDirectAnswer } = require('../services/ai/ai-intent-router.service');
  const { getCustomerStatement } = require('../services/accounting.service');
  const { renderStatementPdf, renderStatementExcel } = require('../utils/customer-statement-export');
  const { query, pool } = require('../config/database');

  const admin = { channel: 'pro', language: 'ar', userPermissions: ['billing.view', 'customers.view', 'samples.view', 'reports.view', 'results.view', 'animals.view'], userRole: 'admin' };
  const picked = await query(
    `SELECT c.id, COALESCE(NULLIF(c.full_name_ar, ''), c.full_name) AS name, c.account_balance, c.store_credit_balance
     FROM customers c
     JOIN invoices i ON i.customer_id = c.id AND i.deleted_at IS NULL AND i.status <> 'cancelled'
     WHERE c.deleted_at IS NULL AND c.is_active = true
     GROUP BY c.id
     ORDER BY COUNT(i.id) DESC
     LIMIT 1`
  );
  const customer = picked.rows[0];
  assert.ok(customer, 'need one customer with an invoice');
  const statement = await getCustomerStatement(customer.id);
  const sarDue = `SAR ${Number(statement.summary.balance_due || 0).toFixed(2)}`;
  const sarInvoiced = `SAR ${Number(statement.summary.total_invoiced || 0).toFixed(2)}`;

  const conversationId = crypto.randomUUID();
  await query(
    `INSERT INTO ai_conversations (id, channel, title, language) VALUES ($1, 'pro', 'kahilan-query-test', 'ar')`,
    [conversationId]
  );
  try {
    const before = await query(`SELECT account_balance, store_credit_balance FROM customers WHERE id = $1`, [customer.id]);
    const blocked = await tryDirectAnswer({
      ...admin,
      text: `عدل رصيد العميل ${customer.name}`,
      conversationId,
    });
    const after = await query(`SELECT account_balance, store_credit_balance FROM customers WHERE id = $1`, [customer.id]);
    assert.strictEqual(blocked.intent, 'staff_forbidden');
    assert.ok(blocked.content.includes('أقدر أعرض'));
    assert.strictEqual(after.rows[0].account_balance, before.rows[0].account_balance);
    assert.strictEqual(after.rows[0].store_credit_balance, before.rows[0].store_credit_balance);

    let statementAnswer = await tryDirectAnswer({
      ...admin,
      text: `اعطني كشف حساب العميل ${customer.name}`,
      conversationId,
    });
    if (statementAnswer.structured?.choices) {
      const index = statementAnswer.structured.choices.items.findIndex((item) => item.id === customer.id);
      assert.ok(index >= 0, 'known customer missing from the choice list');
      assert.ok(!statementAnswer.content.includes(sarInvoiced));
      await query(
        `INSERT INTO ai_messages (conversation_id, role, content, structured_json)
         VALUES ($1, 'assistant', $2, $3::jsonb)`,
        [conversationId, statementAnswer.content, JSON.stringify(statementAnswer.structured)]
      );
      statementAnswer = await tryDirectAnswer({
        ...admin,
        text: String(index + 1),
        conversationId,
      });
    }
    assert.strictEqual(statementAnswer.via, 'db');
    const view = statementAnswer.structured.statement;
    assert.ok(view, statementAnswer.content);
    assert.strictEqual(view.summary.total_invoiced, statement.summary.total_invoiced);
    assert.strictEqual(view.summary.total_paid, statement.summary.total_paid);
    assert.strictEqual(view.summary.total_credited, statement.summary.total_credited);
    assert.strictEqual(view.summary.balance_due, statement.summary.balance_due);
    assert.strictEqual(view.summary.store_credit_balance, statement.summary.store_credit_balance);
    assert.strictEqual(Number(view.summary.store_credit_balance), Number(customer.store_credit_balance || 0));
    assert.ok(statementAnswer.content.includes(sarDue), statementAnswer.content);
    const movement = view.rows.filter((row) => row.kind !== 'opening');
    let cents = 0;
    for (const row of movement) cents += Math.round(Number(row.debit || 0) * 100) - Math.round(Number(row.credit || 0) * 100);
    if (movement.length) assert.strictEqual(movement[movement.length - 1].balance, cents / 100);

    const remembered = await query(`SELECT customer_id FROM ai_conversations WHERE id = $1`, [conversationId]);
    assert.strictEqual(remembered.rows[0].customer_id, customer.id);

    const balanceFollow = await tryDirectAnswer({ ...admin, text: 'كم رصيده؟', conversationId });
    assert.strictEqual(balanceFollow.via, 'db');
    assert.ok(balanceFollow.content.includes(sarDue), balanceFollow.content);
    assert.ok(!balanceFollow.structured?.statement, 'a balance follow-up is the summary, not a second ledger');

    const sampleCount = await query(
      `SELECT COUNT(*)::int AS n FROM samples WHERE customer_id = $1 AND deleted_at IS NULL`,
      [customer.id]
    );
    const samplesFollow = await tryDirectAnswer({ ...admin, text: 'كم عيناته؟', conversationId });
    assert.strictEqual(samplesFollow.via, 'db');
    assert.ok(samplesFollow.content.includes(`${sampleCount.rows[0].n} عينة`), samplesFollow.content);
    assert.ok((samplesFollow.structured.links || []).some((link) => link.href === `/customers?id=${customer.id}`));

    await query(
      `INSERT INTO ai_messages (conversation_id, role, content, structured_json)
       VALUES ($1, 'assistant', $2, $3::jsonb)`,
      [conversationId, samplesFollow.content, JSON.stringify({
        lookup: true,
        kinds: ['samples'],
        customer: { id: customer.id, name: customer.name },
      })]
    );
    const monthCount = await query(
      `SELECT COUNT(*)::int AS n FROM samples
       WHERE customer_id = $1 AND deleted_at IS NULL
         AND (created_at AT TIME ZONE 'Asia/Riyadh')::date >= date_trunc('month', (NOW() AT TIME ZONE 'Asia/Riyadh'))::date
         AND (created_at AT TIME ZONE 'Asia/Riyadh')::date <= (NOW() AT TIME ZONE 'Asia/Riyadh')::date`,
      [customer.id]
    );
    const monthFollow = await tryDirectAnswer({ ...admin, text: 'كم منها هذا الشهر؟', conversationId });
    assert.strictEqual(monthFollow.via, 'db');
    assert.strictEqual(monthFollow.structured?.customer?.id, customer.id);
    assert.ok(monthFollow.content.includes(`${monthCount.rows[0].n} عينة`), monthFollow.content);
    assert.ok(monthFollow.content.includes('هذا الشهر'), monthFollow.content);

    const dialect = await tryDirectAnswer({
      ...admin,
      text: `العميل ${customer.name} كم عنده عينه`,
      conversationId,
    });
    assert.strictEqual(dialect.via, 'db');
    if (dialect.structured?.choices) {
      assert.ok(dialect.structured.choices.items.some((item) => item.id === customer.id));
      assert.ok(!dialect.structured.customer, 'an unclear name must not choose a customer');
    } else {
      assert.strictEqual(dialect.structured.customer.id, customer.id);
      assert.ok(dialect.content.includes(`${sampleCount.rows[0].n} عينة`), dialect.content);
    }

    const unnamed = await tryDirectAnswer({ ...admin, text: 'كم عنده عينه' });
    assert.strictEqual(unnamed.via, 'db');
    assert.ok(unnamed.content.includes('اكتب اسم العميل'), unnamed.content);

    for (const form of arabicForms) {
      const reply = await tryDirectAnswer({ ...admin, text: form });
      assert.strictEqual(reply.via, 'db', form);
      assert.ok(reply.structured?.lookup, form);
      if (reply.structured.choices) {
        assert.ok(reply.structured.choices.items.length > 1, form);
        assert.ok(!reply.structured.customer, form);
      }
    }

    const ledgerFollow = await tryDirectAnswer({ ...admin, text: 'اعطني كشف حسابه', conversationId });
    assert.strictEqual(ledgerFollow.via, 'db');
    assert.strictEqual(ledgerFollow.structured?.statement?.customerId, customer.id);

    const reportCount = await query(
      `SELECT
         COUNT(*) FILTER (
           WHERE r.lab_specialist_approved_by IS NOT NULL
              OR r.vet_approved_by IS NOT NULL
              OR r.is_final IS TRUE
         )::int AS approved,
         COUNT(*)::int AS total
       FROM reports r
       JOIN samples s ON s.id = r.sample_id
       WHERE s.customer_id = $1 AND r.deleted_at IS NULL AND s.deleted_at IS NULL`,
      [customer.id]
    );
    const reportsFollow = await tryDirectAnswer({ ...admin, text: 'كم تقاريره؟', conversationId });
    assert.ok(reportsFollow.content.includes(`التقارير المعتمدة: ${reportCount.rows[0].approved}`), reportsFollow.content);
    assert.ok(reportsFollow.content.includes(`التقارير غير المعتمدة: ${reportCount.rows[0].total - reportCount.rows[0].approved}`));

    const hidden = await tryDirectAnswer({
      text: `اعطني كشف حساب العميل ${customer.name}`,
      channel: 'pro',
      language: 'ar',
      userPermissions: ['samples.view'],
      userRole: 'receptionist',
    });
    assert.strictEqual(hidden.content, INSUFFICIENT_AR);
    assert.ok(!hidden.structured?.statement);
    assert.ok(!hidden.content.includes(sarInvoiced));

    const outsider = await tryDirectAnswer({
      text: `اعطني كشف حساب العميل ${customer.name}`,
      channel: 'client',
      language: 'ar',
      userRole: 'client',
    });
    assert.strictEqual(outsider.content, OUT_OF_SCOPE_AR);
    assert.ok(!outsider.content.includes(sarDue));

    const others = await query(
      `SELECT id, COALESCE(NULLIF(full_name_ar, ''), full_name) AS name
       FROM customers
       WHERE deleted_at IS NULL AND is_active = true AND id <> $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [customer.id]
    );
    if (others.rows[0]) {
      await query(
        `INSERT INTO ai_messages (conversation_id, role, content, structured_json)
         VALUES ($1, 'assistant', 'اختر', $2::jsonb)`,
        [conversationId, JSON.stringify({
          lookup: true,
          choices: {
            kinds: ['balance'],
            items: [
              { id: others.rows[0].id, name: others.rows[0].name, hint: '' },
              { id: customer.id, name: customer.name, hint: '' },
            ],
          },
        })]
      );
      const chosen = await tryDirectAnswer({ ...admin, text: '2', conversationId });
      assert.ok(chosen.content.includes(sarDue), chosen.content);
      const switched = await query(`SELECT customer_id FROM ai_conversations WHERE id = $1`, [conversationId]);
      assert.strictEqual(switched.rows[0].customer_id, customer.id);
    }

    const pdf = await renderStatementPdf(view, { customerName: customer.name });
    assert.ok(pdf.slice(0, 4).toString() === '%PDF');
    const excel = renderStatementExcel(view, { customerName: customer.name });
    assert.ok(excel.toString('utf8').includes(customer.name));
    assert.ok(excel.toString('utf8').includes('قيمة الفحوصات') || excel.toString('utf8').includes(customer.name));
    console.log(JSON.stringify({
      invoiced: statement.summary.total_invoiced,
      paid: statement.summary.total_paid,
      credited: statement.summary.total_credited,
      due: statement.summary.balance_due,
      credit: statement.summary.store_credit_balance,
      samples: sampleCount.rows[0].n,
      reports: reportCount.rows[0],
      rows: movement.length,
      pdf: pdf.length,
    }));
    console.log('lims query ok');
  } finally {
    await query(`DELETE FROM ai_conversations WHERE id = $1`, [conversationId]);
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
