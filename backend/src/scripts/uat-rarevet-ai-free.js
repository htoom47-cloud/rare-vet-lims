/**
 * Groq free-tier UAT.
 * Live calls use a unique nonce so a cached completion cannot pass.
 * Synthetic lab facts only — no customer records are sent.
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

process.env.RAREVET_AI_PROVIDER = 'groq';
process.env.RAREVET_AI_MODEL = 'openai/gpt-oss-120b';
delete process.env.OPENAI_API_KEY;

const results = [];
const pass = (id, detail) => results.push({ id, status: 'PASS', detail });
const fail = (id, detail) => results.push({ id, status: 'FAIL', detail });

function reloadAi() {
  Object.keys(require.cache).forEach((k) => {
    if (
      k.includes(`${path.sep}services${path.sep}ai${path.sep}`)
      || k.includes(`${path.sep}config${path.sep}env`)
    ) {
      delete require.cache[k];
    }
  });
}

async function main() {
  reloadAi();

  const env = require('../config/env');
  assert.strictEqual(env.rarevetAi.provider, 'groq');
  assert.ok(!env.rarevetAi.apiKey);
  pass('F1_no_openai_key', 'provider=groq; OPENAI_API_KEY is not required');

  const { getProviderConfig, GROQ_FREE_MODEL } = require('../services/ai/ai-provider');
  const cfg = getProviderConfig();
  assert.notStrictEqual(cfg.id, 'pollinations');
  assert.strictEqual(cfg.paid, false);
  if (cfg.id === 'groq') {
    assert.strictEqual(cfg.model, GROQ_FREE_MODEL);
    assert.ok(String(cfg.baseUrl).includes('api.groq.com'));
    pass('F2_groq_free', `provider=groq model=${cfg.model} paid=false`);
  } else {
    fail('F2_groq_free', cfg.error || 'Groq not configured');
  }

  const { tryDirectAnswer } = require('../services/ai/ai-intent-router.service');
  const { OUT_OF_SCOPE_AR } = require('../services/ai/ai-domain');
  const direct = await tryDirectAnswer({
    text: 'كم سعر الفحوصات؟',
    channel: 'pro',
    language: 'ar',
  });
  assert.ok(direct?.handled && direct.via === 'db');
  pass('F3_db_without_ai', 'price query answered from DB without model');

  const blocked = await tryDirectAnswer({
    text: 'ما هو الطقس في الرياض؟',
    channel: 'client',
    language: 'ar',
  });
  assert.strictEqual(blocked.content, OUT_OF_SCOPE_AR);
  pass('F4_domain_block', 'out-of-scope refused without model');

  const { redactPayload } = require('../services/ai/ai-redact');
  const leaked = redactPayload(JSON.stringify({
    customer_name: 'سارة محمد',
    phone: '0551234567',
    email: 'owner@example.com',
    name_tag: 'لولو',
    animal_type: 'dog',
    note: 'اتصل على 0551234567 أو owner@example.com',
    value: 28.4,
  }));
  assert.ok(!leaked.includes('سارة'));
  assert.ok(!leaked.includes('0551234567'));
  assert.ok(!leaked.includes('owner@example.com'));
  assert.ok(!leaked.includes('لولو'));
  assert.ok(leaked.includes('dog'));
  assert.ok(leaked.includes('28.4'));
  pass('F5_pii_redacted', 'customer name, phone, email, and animal name removed before send');

  const usage = require('../services/ai/ai-usage.service');
  const origCap = env.rarevetAi.freeDailyCap;
  env.rarevetAi.freeDailyCap = 0;
  let quotaStopped = false;
  try {
    await usage.assertFreeQuotaAvailable();
  } catch (e) {
    quotaStopped = e.code === 'AI_FREE_QUOTA_EXHAUSTED';
  }
  env.rarevetAi.freeDailyCap = origCap;
  assert.ok(quotaStopped);
  const stillDb = await tryDirectAnswer({ text: 'أسعار الفحوصات', channel: 'pro', language: 'ar' });
  assert.ok(stillDb?.handled);
  pass('F6_quota_db_continues', 'when free quota is exhausted, DB answers still run and the model is not called');

  if (!process.env.GROQ_API_KEY) {
    fail('F7_live_uncached', 'GROQ_API_KEY is missing; live Groq call was not made');
    fail('F8_arabic_sources', 'skipped because GROQ_API_KEY is missing');
  } else {
    const { createResponse } = require('../services/ai/ai-engine.service');
    const seenBodies = [];
    const originalFetch = global.fetch;
    global.fetch = async (url, opts) => {
      seenBodies.push(String(opts?.body || ''));
      return originalFetch(url, opts);
    };
    try {
      const nonceA = `RVNONCE-${Date.now()}-A`;
      const nonceB = `RVNONCE-${Date.now()}-B`;
      const first = await createResponse({
        system: 'Reply with the exact token and nothing else.',
        user: nonceA,
      });
      const second = await createResponse({
        system: 'Reply with the exact token and nothing else.',
        user: nonceB,
      });
      assert.ok(String(first.text).includes(nonceA), 'first completion did not echo a fresh nonce');
      assert.ok(String(second.text).includes(nonceB), 'second completion did not echo a fresh nonce');
      assert.notStrictEqual(first.raw_id, second.raw_id);
      assert.ok(first.usage.prompt_tokens > 0);
      assert.strictEqual(first.provider, 'groq');
      assert.strictEqual(first.model, 'openai/gpt-oss-120b');
      pass('F7_live_uncached', `two live ids ${first.raw_id} / ${second.raw_id}; nonce echoed`);

      const sourceTitle = 'Rare Vet Canine CBC card UAT';
      const quality = await createResponse({
        system: 'You interpret only the supplied lab facts. Reply in Arabic. Cite the source title. Do not invent a customer name.',
        user: JSON.stringify({
          language: 'ar',
          customer_name: 'يجب ألا يظهر هذا الاسم',
          phone: '0559876543',
          source_title: sourceTitle,
          facts: {
            species: 'dog',
            test: 'WBC',
            value: 28.4,
            unit: '10^9/L',
            flag: 'HIGH',
            reference: '6-17',
          },
        }),
      });
      const sent = seenBodies.join('\n');
      assert.ok(!sent.includes('يجب ألا يظهر'));
      assert.ok(!sent.includes('0559876543'));
      assert.ok(sent.includes('28.4'));
      assert.ok(sent.includes(sourceTitle));
      const answer = String(quality.text || '');
      assert.ok(/[\u0600-\u06FF]/.test(answer), 'answer is not Arabic');
      assert.ok(answer.includes('28.4') || answer.includes('٢٨') || /ارتفاع|مرتفع|عال/.test(answer));
      assert.ok(answer.includes(sourceTitle), 'source title was not cited');
      assert.ok(!answer.includes('يجب ألا يظهر'));
      pass('F8_arabic_sources', 'Arabic interpretation cites the supplied source and omits customer PII');
    } finally {
      global.fetch = originalFetch;
    }
  }

  const summary = {
    pass: results.filter((r) => r.status === 'PASS').length,
    fail: results.filter((r) => r.status === 'FAIL').length,
  };
  const outPath = path.join(__dirname, '../../../docs/rarevet-ai-free-uat.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), summary, results }, null, 2));
  console.log(JSON.stringify({ summary, results, outPath }, null, 2));
  if (summary.fail) process.exitCode = 1;
}

main().catch((err) => {
  fail('FATAL', err.message);
  console.error(err);
  console.log(JSON.stringify({ results }, null, 2));
  process.exit(1);
});
