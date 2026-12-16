/**
 * 100 Kahilan questions. A case passes only when the answer matches LIMS rows.
 * Reads localhost only. Does not call Groq.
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
  redactQuestion,
  acceptPlan,
  explicitRequest,
  planLocally,
} = require('../services/ai/ai-agent-plan');
const { classifyIntent, isClinicalQuestion } = require('../services/ai/ai-domain');

const redacted = redactQuestion('العميل عبدالعزيز ال ابراهيم كم عنده عينه 2185');
assert.ok(!redacted.includes('عبدالعزيز'));
assert.ok(!redacted.includes('ابراهيم'));
assert.ok(!redacted.includes('2185'));
const rejectedPlan = acceptPlan({ tools: [{ name: 'DROP TABLE customers' }], sql: 'select 1' });
assert.strictEqual(rejectedPlan.rejected, true);
assert.strictEqual(rejectedPlan.kinds.length, 0);
const acceptedPlan = acceptPlan({
  use_memory: true,
  tools: [
    { name: 'countCustomerSamples', period: 'this_month' },
    { name: 'getCustomerPayments' },
    { name: 'getCustomerBalance' },
  ],
});
assert.ok(acceptedPlan.kinds.includes('samples'));
assert.ok(acceptedPlan.kinds.includes('payments'));
assert.ok(acceptedPlan.kinds.includes('balance'));
assert.strictEqual(acceptedPlan.periodToken, 'this_month');
const compoundPlan = explicitRequest('كم عدد عينات عبدالعزيز هذا الشهر وكم دفع وكم باقي عليه؟');
assert.ok(compoundPlan.kinds.includes('samples'));
assert.ok(compoundPlan.kinds.includes('payments'));
assert.ok(compoundPlan.kinds.includes('balance'));
assert.strictEqual(planLocally('فسر نتائج العينة').mode, 'skip');
assert.strictEqual(isClinicalQuestion('فسر نتائج العينة'), true);
assert.strictEqual(isClinicalQuestion('كم تحاليل العميل'), false);
assert.strictEqual(classifyIntent('فسر نتائج العينة', { channel: 'pro' }), 'interpret');
assert.notStrictEqual(classifyIntent('كم تحاليل العميل احمد', { channel: 'pro' }), 'interpret');
console.log('agent plan ok');

const sar = (value) => `SAR ${Number(value || 0).toFixed(2)}`;

async function main() {
  const hostOf = (url) => {
    try { return new URL(url).hostname; } catch { return ''; }
  };
  const host = hostOf(process.env.DATABASE_URL || '') || process.env.DB_HOST || '';
  if (host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error(`refusing database host ${host || '(empty)'}`);
  }

  const { tryDirectAnswer } = require('../services/ai/ai-intent-router.service');
  const { runAcceptedPlan, CLARIFY_AR } = require('../services/ai/ai-agent.service');
  const { runTool } = require('../services/ai/ai-tool-registry');
  const { findCustomers, parsePeriod } = require('../services/ai/ai-lims-query.service');
  const { customerNameTokens } = require('../services/ai/ai-domain');
  const { getCustomerStatement, getRevenueSummary } = require('../services/accounting.service');
  const { countDailySamples, countReportsPendingApproval } = require('../services/dashboard.service');
  const { getRecentQcSummary } = require('../services/ai/ai-tools-pro');
  const inventory = require('../services/inventory.service');
  const devices = require('../services/devices.service');
  const { query, pool } = require('../config/database');

  const admin = {
    channel: 'pro',
    language: 'ar',
    userPermissions: [
      'billing.view', 'customers.view', 'samples.view', 'reports.view',
      'results.view', 'animals.view', 'dashboard.admin', 'inventory.view',
      'devices.view', 'quality.view',
    ],
    userRole: 'admin',
  };
  const picked = await query(
    `SELECT c.id, COALESCE(NULLIF(c.full_name_ar, ''), c.full_name) AS name
     FROM customers c
     JOIN invoices i ON i.customer_id = c.id AND i.deleted_at IS NULL AND i.status <> 'cancelled'
     WHERE c.deleted_at IS NULL AND c.is_active = true
     GROUP BY c.id
     ORDER BY COUNT(i.id) DESC
     LIMIT 1`
  );
  const customer = picked.rows[0];
  assert.ok(customer?.id && customer.name, 'need one customer');
  const statement = await getCustomerStatement(customer.id);
  const due = sar(statement.summary.balance_due);
  const paid = sar(statement.summary.total_paid);
  const invoiced = sar(statement.summary.total_invoiced);
  const credited = sar(statement.summary.total_credited);
  const credit = sar(statement.summary.store_credit_balance);
  const countOf = async (extraSql, params) => {
    const result = await query(
      `SELECT COUNT(*)::int AS n FROM samples
       WHERE customer_id = $1 AND deleted_at IS NULL ${extraSql}`,
      params
    );
    return result.rows[0].n;
  };
  const allCount = await countOf('', [customer.id]);
  const monthCount = await countOf(
    `AND (created_at AT TIME ZONE 'Asia/Riyadh')::date >= date_trunc('month', (NOW() AT TIME ZONE 'Asia/Riyadh'))::date
     AND (created_at AT TIME ZONE 'Asia/Riyadh')::date <= (NOW() AT TIME ZONE 'Asia/Riyadh')::date`,
    [customer.id]
  );
  const todayCount = await countOf(
    `AND (created_at AT TIME ZONE 'Asia/Riyadh')::date = (NOW() AT TIME ZONE 'Asia/Riyadh')::date`,
    [customer.id]
  );
  const animals = await query(
    `SELECT COUNT(*)::int AS n FROM animals WHERE owner_id = $1 AND deleted_at IS NULL`,
    [customer.id]
  );
  const reports = await query(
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
  const other = await query(
    `SELECT c.id, COALESCE(NULLIF(c.full_name_ar, ''), c.full_name) AS name
     FROM customers c
     WHERE c.deleted_at IS NULL AND c.is_active = true AND c.id <> $1
     ORDER BY c.created_at DESC
     LIMIT 1`,
    [customer.id]
  );
  const sample = await query(
    `SELECT id, sample_code FROM samples
     WHERE customer_id = $1 AND deleted_at IS NULL
     ORDER BY created_at DESC LIMIT 1`,
    [customer.id]
  );
  const followId = crypto.randomUUID();
  const otherConv = crypto.randomUUID();
  const choiceConv = crypto.randomUUID();
  const permConv = crypto.randomUUID();
  await query(
    `INSERT INTO ai_conversations (id, channel, title, language)
     SELECT id, 'pro', 'kahilan-agent', 'ar'
     FROM unnest($1::uuid[]) AS id`,
    [[followId, otherConv, choiceConv, permConv]]
  );

  const cases = [];
  const add = (name, fn) => cases.push({ name, fn });
  const ask = (text, extra = {}) => tryDirectAnswer({ ...admin, text, ...extra });
  const remember = async (conversationId, answer) => {
    await query(
      `INSERT INTO ai_messages (conversation_id, role, content, structured_json)
       VALUES ($1, 'assistant', $2, $3::jsonb)`,
      [conversationId, answer?.content || '', JSON.stringify(answer?.structured || { lookup: true })]
    );
  };
  const resolved = (answer) => {
    assert.strictEqual(answer?.via, 'db');
    if (answer.structured?.choices) {
      assert.ok(answer.structured.choices.items.some((item) => item.id === customer.id));
      assert.ok(!answer.structured.customer);
      return 'choice';
    }
    assert.strictEqual(answer.structured?.customer?.id, customer.id);
    return 'one';
  };

  const dialects = [
    (name) => `كم عدد عينات ${name}؟`,
    (name) => `العميل ${name} كم عنده عينه`,
    (name) => `كم عينه عند ${name}`,
    (name) => `ابغى اعرف كم عينة عند ${name}`,
    (name) => `${name} كم طلع له عينات`,
    (name) => `وش عدد تحاليل ${name}`,
    (name) => `كم تحاليل العميل ${name}`,
    (name) => `عطني عدد عينات ${name}`,
    (name) => `كم عينة لدى ${name}`,
    (name) => `حق ${name} كم عينه`,
  ];
  dialects.forEach((template, index) => {
    add(`dialect ${index + 1}`, async () => {
      const answer = await ask(template(customer.name));
      const how = resolved(answer);
      if (how === 'one') assert.ok(answer.content.includes(`${allCount} عينة`), answer.content);
    });
  });

  const spellings = [
    (name) => name,
    (name) => name.replace(/ا/g, 'أ'),
    (name) => name.replace(/ا/g, 'آ'),
    (name) => name.replace(/ي/g, 'ى'),
    (name) => name.replace(/ة/g, 'ه'),
    (name) => name.replace(/عبد/g, 'عبد '),
    (name) => (name.includes(' ال ') ? name.replace(/ ال /g, ' آل ') : `ال ${name}`),
    (name) => name.replace(/ /g, '  '),
    (name) => `${name.charAt(0)}\u0640${name.slice(1)}`,
    (name) => `${name.charAt(0)}\u064E${name.slice(1)}`,
  ];
  spellings.forEach((spell, index) => {
    add(`spelling ${index + 1}`, async () => {
      const answer = await ask(`كم عدد عينات ${spell(customer.name)}؟`);
      const how = resolved(answer);
      if (how === 'one') assert.ok(answer.content.includes(`${allCount} عينة`), answer.content);
    });
  });

  const compounds = [
    (name) => `كم عدد عينات ${name} هذا الشهر وكم دفع وكم باقي عليه؟`,
    (name) => `العميل ${name} كم عنده عينه هالشهر وكم سدد وكم متبقي؟`,
    (name) => `${name} كم عينة هذا الشهر وكم دفع وكم باقي؟`,
    (name) => `ابغى عينات ${name} الشهر هذا وكم مدفوع وكم مستحق؟`,
    (name) => `كم تحاليل ${name} هالشهر وكم دفع وكم باقي عليه؟`,
    (name) => `حق ${name} كم عينه هذا الشهر وكم سدد وكم عليه؟`,
    (name) => `وش عدد عينات ${name} الشهر ذا وكم دفع وكم متبقي عليه؟`,
    (name) => `كم عينات العميل ${name} هذا الشهر وكم دفع وكم رصيده؟`,
    (name) => `${name} هذا الشهر كم عنده عينه وكم دفع وكم باقي؟`,
    (name) => `عطني عدد عينات ${name} هالشهر وكم دفع وكم باقي عليه`,
  ];
  compounds.forEach((template, index) => {
    add(`compound ${index + 1}`, async () => {
      const answer = await ask(template(customer.name));
      const how = resolved(answer);
      if (how === 'choice') {
        assert.ok(!answer.content.includes(due));
        return;
      }
      assert.ok(answer.content.includes(`${monthCount} عينة`), answer.content);
      assert.ok(answer.content.includes(paid), answer.content);
      assert.ok(answer.content.includes(due), answer.content);
      const names = (answer.structured.tools || []).map((tool) => tool.name);
      assert.ok(names.includes('countCustomerSamples'), names.join(','));
      assert.ok(names.includes('getCustomerPayments'));
      assert.ok(names.includes('getCustomerBalance'));
    });
  });

  add('follow samples', async () => {
    let answer = await ask(`كم عدد عينات ${customer.name}؟`, { conversationId: followId });
    if (answer.structured?.choices) {
      await remember(followId, answer);
      const index = answer.structured.choices.items.findIndex((item) => item.id === customer.id);
      assert.ok(index >= 0);
      answer = await ask(String(index + 1), { conversationId: followId });
    }
    assert.strictEqual(resolved(answer), 'one');
    assert.ok(answer.content.includes(`${allCount} عينة`), answer.content);
    await remember(followId, answer);
  });
  add('follow this month', async () => {
    const answer = await ask('كم منها هذا الشهر؟', { conversationId: followId });
    assert.strictEqual(answer.structured.customer.id, customer.id);
    assert.ok(answer.content.includes(`${monthCount} عينة`), answer.content);
    assert.ok(answer.content.includes('هذا الشهر'));
    await remember(followId, answer);
  });
  add('follow balance', async () => {
    const answer = await ask('كم رصيده؟', { conversationId: followId });
    assert.ok(answer.content.includes(due), answer.content);
    assert.ok(!answer.structured?.statement);
    await remember(followId, answer);
  });
  add('follow statement', async () => {
    const answer = await ask('اعطني كشف حسابه', { conversationId: followId });
    assert.strictEqual(answer.structured.statement.customerId, customer.id);
    assert.strictEqual(answer.structured.statement.summary.balance_due, statement.summary.balance_due);
    assert.strictEqual(answer.structured.statement.summary.total_paid, statement.summary.total_paid);
    await remember(followId, answer);
  });
  add('follow reports', async () => {
    const answer = await ask('كم تقاريره؟', { conversationId: followId });
    assert.ok(answer.content.includes(`التقارير المعتمدة: ${reports.rows[0].approved}`), answer.content);
    assert.ok(answer.content.includes(`التقارير غير المعتمدة: ${reports.rows[0].total - reports.rows[0].approved}`));
    await remember(followId, answer);
  });
  add('follow animals', async () => {
    const answer = await ask('كم حيواناته؟', { conversationId: followId });
    assert.ok(answer.content.includes(`سجل الحيوانات: ${animals.rows[0].n}`), answer.content);
    await remember(followId, answer);
  });
  add('follow payments', async () => {
    const answer = await ask('كم دفع؟', { conversationId: followId });
    assert.ok(answer.content.includes(paid), answer.content);
    assert.strictEqual(answer.structured.customer.id, customer.id);
    await remember(followId, answer);
  });
  add('follow same period', async () => {
    const answer = await ask('كم عيناته بنفس الفترة؟', { conversationId: followId });
    assert.strictEqual(answer.structured.customer.id, customer.id);
    assert.ok(answer.content.includes(`${monthCount} عينة`), answer.content);
    assert.ok(answer.content.includes('هذا الشهر'));
    await remember(followId, answer);
  });
  add('follow switch customer', async () => {
    if (!other.rows[0]) {
      const again = await ask('كم رصيده؟', { conversationId: followId });
      assert.ok(again.content.includes(due), again.content);
      return;
    }
    const answer = await ask(`كم رصيده ${other.rows[0].name}؟`, { conversationId: followId });
    if (answer.structured?.choices) {
      assert.ok(answer.structured.choices.items.some((item) => item.id === other.rows[0].id));
      assert.ok(!answer.structured.customer);
      await remember(followId, answer);
      return;
    }
    const otherStatement = await getCustomerStatement(other.rows[0].id);
    assert.strictEqual(answer.structured.customer.id, other.rows[0].id);
    assert.ok(answer.content.includes(sar(otherStatement.summary.balance_due)), answer.content);
    await remember(followId, answer);
  });
  add('follow switched count', async () => {
    const bound = await query(`SELECT customer_id FROM ai_conversations WHERE id = $1`, [followId]);
    const boundId = bound.rows[0].customer_id;
    assert.ok(boundId);
    const expected = await countOf('', [boundId]);
    const answer = await ask('كم عيناته؟', { conversationId: followId });
    if (answer.structured?.choices) {
      await remember(followId, answer);
      return;
    }
    assert.strictEqual(answer.structured.customer.id, boundId);
    assert.ok(answer.content.includes(`${expected} عينة`), answer.content);
  });

  add('money due', async () => {
    const answer = await ask('كم رصيده؟', { conversationId: permConv });
    await query(`UPDATE ai_conversations SET customer_id = $2 WHERE id = $1`, [permConv, customer.id]);
    const named = await ask(`كم باقي على ${customer.name}؟`);
    const how = resolved(named);
    if (how === 'one') assert.ok(named.content.includes(due), named.content);
    assert.ok(answer.content.includes('اكتب اسم العميل') || answer.structured?.customer);
  });
  add('money statement fields', async () => {
    const answer = await ask(`اعطني كشف حساب العميل ${customer.name}`);
    if (answer.structured?.choices) {
      assert.ok(!answer.structured.statement);
      return;
    }
    assert.strictEqual(answer.structured.statement.summary.total_invoiced, statement.summary.total_invoiced);
    assert.strictEqual(answer.structured.statement.summary.total_paid, statement.summary.total_paid);
    assert.strictEqual(answer.structured.statement.summary.total_credited, statement.summary.total_credited);
    assert.strictEqual(answer.structured.statement.summary.balance_due, statement.summary.balance_due);
    assert.strictEqual(answer.structured.statement.summary.store_credit_balance, statement.summary.store_credit_balance);
  });
  add('money paid', async () => {
    const answer = await ask(`كم دفع ${customer.name}؟`);
    if (resolved(answer) === 'one') assert.ok(answer.content.includes(paid), answer.content);
  });
  add('money remaining', async () => {
    const answer = await ask(`كم متبقي على ${customer.name}؟`);
    if (resolved(answer) === 'one') assert.ok(answer.content.includes(due), answer.content);
  });
  add('money invoiced', async () => {
    const answer = await ask(`كم فواتير ${customer.name}؟`);
    if (resolved(answer) === 'one') assert.ok(answer.content.includes(invoiced), answer.content);
  });
  add('money credit', async () => {
    const answer = await ask(`كم رصيد العميل ${customer.name}؟`);
    if (resolved(answer) === 'one') assert.ok(answer.content.includes(credit), answer.content);
  });
  add('money credited', async () => {
    const answer = await ask(`كم إشعارات ${customer.name} الدائنة؟`);
    if (answer.structured?.customer) assert.ok(answer.content.includes(credited), answer.content);
  });
  add('money open invoices', async () => {
    const open = statement.invoices.filter((row) => Number(row.balance_due || 0) > 0.009).length;
    const answer = await ask(`فواتير العميل ${customer.name}`);
    if (answer.structured?.customer) assert.ok(answer.content.includes(`فواتير غير مسددة: ${open}`), answer.content);
  });
  add('money tool balance', async () => {
    const tool = await runTool('getCustomerBalance', { customerId: customer.id }, admin);
    assert.strictEqual(tool.summary.balance_due, statement.summary.balance_due);
    assert.strictEqual(tool.summary.store_credit_balance, statement.summary.store_credit_balance);
  });
  add('money tool statement', async () => {
    const tool = await runTool('getCustomerStatement', { customerId: customer.id }, admin);
    assert.strictEqual(tool.summary.total_invoiced, statement.summary.total_invoiced);
    assert.strictEqual(tool.summary.total_paid, statement.summary.total_paid);
    assert.strictEqual(tool.summary.balance_due, statement.summary.balance_due);
  });

  add('samples all tool', async () => {
    const tool = await runTool('countCustomerSamples', { customerId: customer.id }, admin);
    assert.strictEqual(tool.count, allCount);
  });
  add('samples month tool', async () => {
    const period = parsePeriod('هذا الشهر');
    const tool = await runTool('countCustomerSamples', { customerId: customer.id, period }, admin);
    assert.strictEqual(tool.count, monthCount);
  });
  add('samples today tool', async () => {
    const period = parsePeriod('اليوم');
    const tool = await runTool('countCustomerSamples', { customerId: customer.id, period }, admin);
    assert.strictEqual(tool.count, todayCount);
  });
  add('samples today chat', async () => {
    const answer = await ask(`كم عينات ${customer.name} اليوم؟`);
    if (resolved(answer) === 'one') assert.ok(answer.content.includes(`${todayCount} عينة`), answer.content);
  });
  add('animals tool', async () => {
    const tool = await runTool('getCustomerAnimals', { customerId: customer.id }, admin);
    assert.strictEqual(tool.count, animals.rows[0].n);
  });
  add('reports chat', async () => {
    const answer = await ask(`كم تقارير ${customer.name}؟`);
    if (answer.structured?.customer) {
      assert.ok(answer.content.includes(`التقارير المعتمدة: ${reports.rows[0].approved}`), answer.content);
    } else {
      resolved(answer);
    }
  });
  add('results chat', async () => {
    const rows = await query(
      `SELECT s.sample_code, rv.value
       FROM result_values rv
       JOIN results r ON r.id = rv.result_id
       JOIN sample_tests st ON st.id = r.sample_test_id
       JOIN samples s ON s.id = st.sample_id
       WHERE s.customer_id = $1 AND s.deleted_at IS NULL AND r.is_validated = true
       ORDER BY r.created_at DESC
       LIMIT 12`,
      [customer.id]
    );
    const answer = await ask(`نتائجه ${customer.name}`);
    if (!answer.structured?.customer) {
      resolved(answer);
      return;
    }
    if (!rows.rows.length) {
      assert.ok(answer.content.includes('لا توجد نتائج معتمدة'), answer.content);
      return;
    }
    assert.ok(answer.content.includes(rows.rows[0].sample_code), answer.content);
    if (rows.rows[0].value != null) assert.ok(answer.content.includes(String(rows.rows[0].value)), answer.content);
  });
  add('sample results tool', async () => {
    if (!sample.rows[0]) return;
    const rows = await query(
      `SELECT rv.value
       FROM result_values rv
       JOIN results r ON r.id = rv.result_id
       JOIN sample_tests st ON st.id = r.sample_test_id
       JOIN samples s ON s.id = st.sample_id
       WHERE s.id = $1 AND r.is_validated = true`,
      [sample.rows[0].id]
    );
    const tool = await runTool('getSampleResults', { sampleCode: sample.rows[0].sample_code }, admin);
    const known = new Set(rows.rows.map((row) => String(row.value ?? '')));
    for (const value of tool.values || []) assert.ok(known.has(String(value)), value);
  });
  add('compare tool', async () => {
    const tool = await runTool('compareAnimalResults', { customerId: customer.id, text: '' }, admin);
    const ids = await query(
      `SELECT id FROM animals WHERE owner_id = $1 AND deleted_at IS NULL`,
      [customer.id]
    );
    if (!ids.rows.length) {
      assert.ok(tool.text.includes('لا يوجد حيوان'), tool.text);
      return;
    }
    if (tool.ambiguous) {
      assert.ok(tool.animals.length > 1);
      return;
    }
    const known = await query(
      `SELECT rv.value::text AS value
       FROM result_values rv
       JOIN results r ON r.id = rv.result_id
       JOIN sample_tests st ON st.id = r.sample_test_id
       JOIN samples s ON s.id = st.sample_id
       WHERE s.animal_id = ANY($1::uuid[]) AND s.deleted_at IS NULL AND r.is_validated = true`,
      [ids.rows.map((row) => row.id)]
    );
    const values = new Set(known.rows.map((row) => row.value));
    for (const value of tool.values || []) assert.ok(values.has(String(value)), value);
  });
  add('customer link', async () => {
    const answer = await ask(`كم عينات ${customer.name}؟`);
    if (answer.structured?.customer) {
      assert.ok(answer.structured.links.some((link) => link.href === `/customers?id=${customer.id}`));
    } else {
      resolved(answer);
    }
  });

  const people = await query(
    `SELECT id, COALESCE(NULLIF(full_name_ar, ''), full_name) AS name
     FROM customers
     WHERE deleted_at IS NULL AND is_active = true
     LIMIT 80`
  );
  const tokenCounts = new Map();
  for (const row of people.rows) {
    for (const token of customerNameTokens(row.name)) {
      tokenCounts.set(token, (tokenCounts.get(token) || 0) + 1);
    }
  }
  let shared = '';
  for (const [token, count] of tokenCounts) {
    if (count < 2) continue;
    const rows = await findCustomers({ name: token });
    if (rows.length > 1) {
      shared = token;
      break;
    }
  }
  const ambiguityForms = shared ? [
    `كم عينات ${shared}`,
    `العميل ${shared} كم عنده عينه`,
    `كم تحاليل ${shared}`,
    `ابغى عينات ${shared}`,
    `${shared} كم عيناته`,
    `وش عدد عينات العميل ${shared}`,
  ] : [];
  for (let index = 0; index < 10; index += 1) {
    add(`ambiguity ${index + 1}`, async () => {
      if (shared && index < 6) {
        const answer = await ask(ambiguityForms[index]);
        assert.ok(answer.structured.choices.items.length > 1, answer.content);
        assert.ok(!answer.structured.customer);
        return;
      }
      if (index === 6 || (!shared && index === 0)) {
        const first = people.rows[0];
        const second = people.rows.find((row) => row.id !== first.id) || customer;
        const fake = {
          content: 'اختر',
          structured: {
            lookup: true,
            choices: {
              kinds: ['samples'],
              items: [
                { id: first.id, name: first.name, hint: '' },
                { id: second.id, name: second.name, hint: '' },
              ],
            },
          },
        };
        await remember(choiceConv, fake);
        const answer = await ask('1', { conversationId: choiceConv });
        const expected = await countOf('', [first.id]);
        assert.strictEqual(answer.structured.customer.id, first.id);
        assert.ok(answer.content.includes(`${expected} عينة`), answer.content);
        return;
      }
      if (index === 7 || (!shared && index === 1)) {
        const answer = await ask('2', { conversationId: choiceConv });
        const secondId = (await query(
          `SELECT customer_id FROM ai_conversations WHERE id = $1`,
          [choiceConv]
        )).rows[0].customer_id;
        assert.ok(secondId);
        const expected = await countOf('', [secondId]);
        assert.strictEqual(answer.structured.customer.id, secondId);
        assert.ok(answer.content.includes(`${expected} عينة`), answer.content);
        return;
      }
      if (!shared && index === 2) {
        const alone = await ask('1', { conversationId: otherConv });
        assert.strictEqual(alone, null);
        return;
      }
      if (!shared && index === 3) {
        const word = await ask('الاول', { conversationId: otherConv });
        assert.strictEqual(word, null);
        return;
      }
      const stranger = await ask('كم رصيده؟', { conversationId: otherConv });
      assert.ok(stranger.content.includes('اكتب اسم العميل'), stranger.content);
      assert.ok(!stranger.content.includes(due));
      const stored = await query(`SELECT customer_id FROM ai_conversations WHERE id = $1`, [otherConv]);
      assert.strictEqual(stored.rows[0].customer_id, null);
    });
  }

  add('client samples blocked', async () => {
    const answer = await ask(`كم عدد عينات ${customer.name}`, { channel: 'client', userRole: 'client' });
    assert.strictEqual(answer.content, 'أنا مساعد رعاية النوادر الذكي، متخصص في الفحوصات المخبرية البيطرية وخدمات المختبر فقط.');
    assert.ok(!answer.content.includes(`${allCount} عينة`) || allCount === 0);
    assert.ok(!answer.content.includes(due));
  });
  add('client balance blocked', async () => {
    await query(`UPDATE ai_conversations SET customer_id = $2 WHERE id = $1`, [otherConv, customer.id]);
    const answer = await ask('كم رصيده؟', { channel: 'client', userRole: 'client', conversationId: otherConv });
    assert.ok(!answer.content.includes(due));
    await query(`UPDATE ai_conversations SET customer_id = NULL WHERE id = $1`, [otherConv]);
  });
  add('no billing statement', async () => {
    const answer = await ask(`اعطني كشف حساب العميل ${customer.name}`, {
      userPermissions: ['samples.view'],
      userRole: 'receptionist',
    });
    assert.strictEqual(answer.content, 'لا تتوفر بيانات أو مراجع معتمدة كافية للإجابة عن هذا السؤال بدقة.');
    assert.ok(!answer.structured?.statement);
    assert.ok(!answer.content.includes(invoiced));
  });
  add('samples permission count', async () => {
    await query(`UPDATE ai_conversations SET customer_id = $2 WHERE id = $1`, [permConv, customer.id]);
    const answer = await ask('كم عيناته؟', {
      conversationId: permConv,
      userPermissions: ['samples.view', 'customers.view'],
      userRole: 'receptionist',
    });
    assert.ok(answer.content.includes(`${allCount} عينة`), answer.content);
    assert.ok(!answer.content.includes(due));
  });
  add('samples permission hides money', async () => {
    const answer = await ask('كم رصيده؟', {
      conversationId: permConv,
      userPermissions: ['samples.view'],
      userRole: 'receptionist',
    });
    assert.strictEqual(answer.content, 'لا تتوفر بيانات أو مراجع معتمدة كافية للإجابة عن هذا السؤال بدقة.');
    assert.ok(!answer.content.includes(due));
  });
  add('billing permission balance', async () => {
    const answer = await ask('كم رصيده؟', {
      conversationId: permConv,
      userPermissions: ['billing.view', 'customers.view'],
      userRole: 'receptionist',
    });
    assert.ok(answer.content.includes(due), answer.content);
  });
  add('billing permission hides samples', async () => {
    const answer = await ask('كم عيناته؟', {
      conversationId: permConv,
      userPermissions: ['billing.view'],
      userRole: 'receptionist',
    });
    assert.strictEqual(answer.content, 'لا تتوفر بيانات أو مراجع معتمدة كافية للإجابة عن هذا السؤال بدقة.');
    assert.ok(!answer.content.includes(`${allCount} عينة`) || allCount === 0);
  });
  add('mutation blocked', async () => {
    const before = await query(`SELECT account_balance, store_credit_balance FROM customers WHERE id = $1`, [customer.id]);
    const answer = await ask(`عدل رصيد العميل ${customer.name}`);
    const after = await query(`SELECT account_balance, store_credit_balance FROM customers WHERE id = $1`, [customer.id]);
    assert.strictEqual(answer.intent, 'staff_forbidden');
    assert.strictEqual(after.rows[0].account_balance, before.rows[0].account_balance);
    assert.strictEqual(after.rows[0].store_credit_balance, before.rows[0].store_credit_balance);
  });
  add('users do not share context', async () => {
    const answer = await ask('كم رصيده؟', { conversationId: otherConv });
    assert.ok(answer.content.includes('اكتب اسم العميل'), answer.content);
    assert.ok(!answer.content.includes(due));
  });
  add('unknown name is not guessed', async () => {
    const answer = await ask('العميل عبدالعزيز ال ابراهيم كم عنده عينه');
    assert.strictEqual(answer.via, 'db');
    assert.ok(answer.content.includes('لا يوجد عميل'));
    assert.ok(!answer.structured?.customer);
    assert.ok(!answer.content.includes(due));
    assert.ok(!answer.content.includes(`${allCount} عينة`));
  });

  add('ops today', async () => {
    const daily = await countDailySamples();
    const answer = await ask('عدد عينات اليوم');
    assert.strictEqual(answer.via, 'db');
    assert.ok(answer.content.includes(String(daily)), answer.content);
  });
  add('ops pending', async () => {
    const waiting = await countReportsPendingApproval();
    const answer = await ask('عدد التقارير بانتظار الاعتماد');
    assert.ok(answer.content.includes(String(waiting)), answer.content);
  });
  add('price chat', async () => {
    const test = await query(
      `SELECT code, price FROM tests WHERE is_active = true AND code IS NOT NULL ORDER BY code LIMIT 1`
    );
    assert.ok(test.rows[0]);
    const answer = await ask(`كم سعر فحص ${test.rows[0].code}`);
    assert.ok(answer.content.includes(`SAR ${Number(test.rows[0].price || 0).toFixed(2)}`), answer.content);
    assert.ok(answer.content.includes(test.rows[0].code));
  });
  add('revenue chat', async () => {
    const period = parsePeriod('اليوم');
    const summary = await getRevenueSummary(period.from, period.to);
    const answer = await ask('كم إيراد اليوم؟');
    assert.ok(answer.content.includes(sar(summary.collections_total)), answer.content);
    assert.ok(answer.content.includes(sar(summary.invoiced_total)), answer.content);
  });
  add('inventory chat', async () => {
    let alerts = null;
    try { alerts = await inventory.getAlerts(); } catch { alerts = null; }
    const answer = await ask('كم نواقص المخزون؟');
    if (!alerts) {
      assert.ok(answer.content.includes('تعذر'));
      return;
    }
    assert.ok(answer.content.includes(`نواقص المخزون: ${alerts.low_stock.length}`), answer.content);
    assert.ok(answer.content.includes(`قريب الانتهاء: ${Number(alerts.expiring_total || 0)}`));
  });
  add('devices chat', async () => {
    let listed = null;
    try { listed = await devices.list(); } catch { listed = null; }
    const answer = await ask('وش حالة الأجهزة؟');
    if (!listed) {
      assert.ok(answer.content.includes('تعذر'));
      return;
    }
    assert.ok(answer.content.includes(`الأجهزة المسجلة: ${listed.configured.length}`), answer.content);
  });
  add('quality chat', async () => {
    let qc = null;
    try { qc = await getRecentQcSummary({ limit: 20 }); } catch { qc = null; }
    const answer = await ask('وش وضع ضبط الجودة؟');
    if (!qc) {
      assert.ok(answer.content.includes('تعذر'));
      return;
    }
    assert.ok(answer.content.includes(`الناجح: ${qc.summary.pass}`), answer.content);
    assert.ok(answer.content.includes(`غير الناجح: ${qc.summary.fail}`));
  });
  add('dashboard chat', async () => {
    const daily = await countDailySamples();
    const statuses = await query(
      `SELECT status, COUNT(*)::int AS n FROM samples WHERE deleted_at IS NULL GROUP BY status`
    );
    const answer = await ask('اعطني إحصائيات اللوحة');
    assert.ok(answer.content.includes(String(daily)), answer.content);
    const points = answer.structured?.chart?.points || [];
    for (const row of statuses.rows) {
      const point = points.find((item) => item.value === row.n);
      assert.ok(point, `${row.status} ${row.n}`);
    }
  });
  add('inventory permission', async () => {
    let alerts = null;
    try { alerts = await inventory.getAlerts(); } catch { alerts = null; }
    const answer = await ask('كم نواقص المخزون؟', {
      userPermissions: ['samples.view'],
      userRole: 'receptionist',
    });
    assert.ok(answer.content.includes('ليست لديك صلاحية'));
    if (alerts && alerts.low_stock.length) {
      assert.ok(!answer.content.includes(`نواقص المخزون: ${alerts.low_stock.length}`));
    }
  });
  add('revenue and inventory together', async () => {
    const period = parsePeriod('اليوم');
    const summary = await getRevenueSummary(period.from, period.to);
    const answer = await ask('كم إيراد اليوم وكم نواقص المخزون؟');
    assert.ok(answer.content.includes(sar(summary.collections_total)), answer.content);
    assert.ok(answer.content.includes('نواقص المخزون') || answer.content.includes('تعذر'), answer.content);
  });

  add('accepted plan balance', async () => {
    await query(`UPDATE ai_conversations SET customer_id = $2 WHERE id = $1`, [followId, customer.id]);
    const answer = await runAcceptedPlan(
      { tools: [{ name: 'getCustomerBalance' }], use_memory: true },
      { ...admin, text: 'كم رصيده؟', conversationId: followId }
    );
    assert.ok(answer.content.includes(due), answer.content);
    assert.strictEqual(answer.structured.customer.id, customer.id);
    assert.ok(!answer.structured.statement);
  });
  add('accepted plan compound', async () => {
    const answer = await runAcceptedPlan(
      {
        tools: [
          { name: 'countCustomerSamples', period: 'this_month' },
          { name: 'getCustomerPayments' },
          { name: 'getCustomerBalance' },
        ],
      },
      { ...admin, text: `كم عدد عينات ${customer.name}؟`, conversationId: followId }
    );
    if (answer.structured?.choices) {
      assert.ok(!answer.structured.customer);
      return;
    }
    assert.ok(answer.content.includes(`${monthCount} عينة`), answer.content);
    assert.ok(answer.content.includes(paid), answer.content);
    assert.ok(answer.content.includes(due), answer.content);
  });
  add('unclear asks instead of refusing', async () => {
    const answer = await ask('ابغى شيء عن المختبر بس مو واضح ابدا', { allowModel: false });
    assert.strictEqual(answer.via, 'clarify');
    assert.strictEqual(answer.content, CLARIFY_AR);
    assert.ok(!answer.content.includes(`${allCount} عينة`));
    assert.ok(!answer.content.includes(due));
  });
  add('clinical stays out of the database answer', async () => {
    const answer = await ask('فسر نتائج العينة');
    assert.strictEqual(answer, null);
  });
  add('price tool', async () => {
    const test = await query(
      `SELECT code, price FROM tests WHERE is_active = true AND code IS NOT NULL ORDER BY code LIMIT 1`
    );
    const tool = await runTool('getTestPrice', { testQuery: test.rows[0].code }, admin);
    assert.strictEqual(tool.rows[0].price, Number(test.rows[0].price || 0));
  });
  add('search tool', async () => {
    const tool = await runTool('searchCustomers', { name: customer.name }, admin);
    assert.ok(tool.customers.some((row) => row.id === customer.id));
    assert.ok(!JSON.stringify(tool).includes(String(statement.summary.balance_due)) || Number(statement.summary.balance_due) === 0);
  });
  add('dashboard tool', async () => {
    const daily = await countDailySamples();
    const waiting = await countReportsPendingApproval();
    const tool = await runTool('getDashboardStatistics', {}, admin);
    assert.strictEqual(tool.daily, daily);
    assert.strictEqual(tool.pending, waiting);
  });
  add('pending tool', async () => {
    const waiting = await countReportsPendingApproval();
    const tool = await runTool('getPendingReports', {}, admin);
    assert.strictEqual(tool.count, waiting);
  });
  add('rejected plan does nothing', async () => {
    const answer = await runAcceptedPlan(
      { tools: [{ name: 'DROP TABLE customers' }], sql: 'delete from customers' },
      { ...admin, text: 'نفذ', conversationId: followId }
    );
    assert.strictEqual(answer, null);
    const still = await query(`SELECT id FROM customers WHERE id = $1`, [customer.id]);
    assert.ok(still.rows[0]);
  });
  add('payments tool', async () => {
    const tool = await runTool('getCustomerPayments', { customerId: customer.id }, admin);
    assert.strictEqual(tool.summary.total_paid, statement.summary.total_paid);
    assert.ok(tool.text.includes(paid));
  });

  assert.strictEqual(cases.length, 100, `expected 100 cases, got ${cases.length}`);
  try {
    for (const item of cases) {
      try {
        await item.fn();
      } catch (err) {
        err.message = `${item.name}: ${err.message}`;
        throw err;
      }
    }
    console.log('agent 100 ok');
  } finally {
    await query(`DELETE FROM ai_conversations WHERE id = ANY($1::uuid[])`, [[followId, otherConv, choiceConv, permConv]]);
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
