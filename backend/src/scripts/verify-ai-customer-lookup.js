/**
 * Staff customer-sample lookup stays on the database and never calls the model.
 * Reads the local database only. Refuses any other host.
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

const { classifyIntent, extractCustomerName, INSUFFICIENT_AR } = require('../services/ai/ai-domain');

const questions = [
  'عبدالعزيز ابراهيم كم عدد عينات اللي جاها',
  'اريد معرفة عينات عميل',
  'بيانات عميل باسم عبدالعزيز ابراهيم',
];

assert.deepStrictEqual(questions.map((q) => classifyIntent(q, { channel: 'pro' })), [
  'customer_samples',
  'customer_samples',
  'customer_samples',
]);
assert.strictEqual(classifyIntent('فسر نتائج العينة', { channel: 'pro' }), 'interpret');
assert.strictEqual(classifyIntent('كم سعر فحص CBC؟', { channel: 'pro' }), 'price');
assert.strictEqual(classifyIntent('بيانات عميل باسم عبدالعزيز', { channel: 'client' }), 'out_of_scope');
assert.strictEqual(extractCustomerName(questions[0]), 'عبدالعزيز ابراهيم');
assert.strictEqual(extractCustomerName(questions[1]), '');
assert.strictEqual(extractCustomerName(questions[2]), 'عبدالعزيز ابراهيم');
console.log('classify ok');

async function main() {
  const host = process.env.DB_HOST || '';
  if (host !== 'localhost' && host !== '127.0.0.1') {
    throw new Error(`refusing database host ${host || '(empty)'}`);
  }
  const { tryDirectAnswer } = require('../services/ai/ai-intent-router.service');
  const denied = await tryDirectAnswer({
    text: questions[2],
    channel: 'pro',
    language: 'ar',
    userPermissions: [],
    userRole: 'receptionist',
  });
  assert.strictEqual(denied.content, INSUFFICIENT_AR);
  assert.strictEqual(denied.via, 'db');

  const askName = await tryDirectAnswer({
    text: questions[1],
    channel: 'pro',
    language: 'ar',
    userPermissions: ['samples.view'],
    userRole: 'lab',
  });
  assert.ok(askName.content.includes('اكتب اسم العميل'));

  const found = await tryDirectAnswer({
    text: questions[0],
    channel: 'pro',
    language: 'ar',
    userPermissions: ['samples.view'],
    userRole: 'admin',
  });
  assert.strictEqual(found.intent, 'customer_samples');
  assert.strictEqual(found.via, 'db');
  assert.ok(!/05\d{8}|@/.test(found.content));
  assert.ok(found.content.includes('عينة') || found.content.includes('لا يوجد عميل'));
  console.log(JSON.stringify({
    lines: found.content.split('\n').length,
    notFound: found.content.includes('لا يوجد عميل'),
    hasCount: /عينة/.test(found.content),
  }));
  console.log('lookup ok');
  const { pool } = require('../config/database');
  await pool.end();
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
