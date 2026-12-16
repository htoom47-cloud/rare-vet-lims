/**
 * Dashboard facts and a single catalog price stay on the database.
 * Reads localhost only.
 */
const path = require('path');
const fs = require('fs');
const assert = require('assert');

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

const { classifyIntent, extractTestQuery } = require('../services/ai/ai-domain');

assert.strictEqual(classifyIntent('عدد عينات اليوم', { channel: 'pro' }), 'ops_today_samples');
assert.strictEqual(classifyIntent('كم عدد عينات اليوم', { channel: 'pro' }), 'ops_today_samples');
assert.strictEqual(classifyIntent('عدد التقارير بانتظار الاعتماد', { channel: 'pro' }), 'ops_pending_reports');
assert.strictEqual(classifyIntent('كم سعر فحص CBC؟', { channel: 'pro' }), 'price');
assert.strictEqual(classifyIntent('تحديد سعر فحص واحد', { channel: 'pro' }), 'price');
assert.strictEqual(extractTestQuery('تحديد سعر فحص واحد'), '');
assert.strictEqual(extractTestQuery('كم سعر فحص CBC؟'), 'CBC');
assert.strictEqual(classifyIntent('كم عدد عينات عبدالعزيز ابراهيم', { channel: 'pro' }), 'customer_samples');
assert.strictEqual(classifyIntent('عدد عينات اليوم', { channel: 'client' }), 'out_of_scope');
assert.strictEqual(classifyIntent('فسر نتائج العينة', { channel: 'pro' }), 'interpret');
console.log('classify ok');

async function main() {
  const hostOf = (url) => {
    try { return new URL(url).hostname; } catch { return ''; }
  };
  const host = hostOf(process.env.DATABASE_URL || '') || process.env.DB_HOST || '';
  if (host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error(`refusing database host ${host || '(empty)'}`);
  }

  const { tryDirectAnswer } = require('../services/ai/ai-intent-router.service');
  const { countDailySamples, countReportsPendingApproval } = require('../services/dashboard.service');
  const { query, pool } = require('../config/database');

  const admin = { channel: 'pro', language: 'ar', userPermissions: ['dashboard.admin'], userRole: 'admin' };
  const today = await tryDirectAnswer({ ...admin, text: 'عدد عينات اليوم' });
  const pending = await tryDirectAnswer({ ...admin, text: 'عدد التقارير بانتظار الاعتماد' });
  const daily = await countDailySamples();
  const waiting = await countReportsPendingApproval();
  assert.strictEqual(today.via, 'db');
  assert.strictEqual(pending.via, 'db');
  assert.ok(today.content.includes(String(daily)), today.content);
  assert.ok(pending.content.includes(String(waiting)), pending.content);

  const denied = await tryDirectAnswer({
    text: 'عدد عينات اليوم',
    channel: 'pro',
    language: 'ar',
    userPermissions: [],
    userRole: 'receptionist',
  });
  assert.ok(!denied.content.includes(String(daily)) || daily === 0);
  assert.ok(!/\d{5,}/.test(denied.content));

  const named = await query(
    `SELECT code, price FROM tests WHERE is_active = true AND code IS NOT NULL ORDER BY code LIMIT 1`
  );
  const test = named.rows[0];
  assert.ok(test, 'need one active test');
  const priceAnswer = await tryDirectAnswer({
    ...admin,
    text: `كم سعر فحص ${test.code}`,
  });
  const expected = `SAR ${Number(test.price || 0).toFixed(2)}`;
  assert.strictEqual(priceAnswer.via, 'db');
  assert.ok(priceAnswer.content.includes(expected), priceAnswer.content);
  assert.ok(priceAnswer.content.includes(test.code));
  assert.strictEqual(priceAnswer.content.split('\n').length, 2);

  const unnamed = await tryDirectAnswer({ ...admin, text: 'تحديد سعر فحص واحد' });
  assert.ok(unnamed.content.includes('اكتب اسم الفحص'));

  console.log(JSON.stringify({
    daily,
    waiting,
    test: test.code,
    price: expected,
  }));
  await pool.end();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
