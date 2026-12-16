/**
 * RareVet AI wiring + safety (no live OpenAI calls).
 * Usage: node src/scripts/verify-rarevet-ai.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');
const root = (rel) => fs.readFileSync(path.join(__dirname, '../../..', rel), 'utf8');

const envSrc = read('../config/env.js');
const staffSrc = read('../utils/staff-features.js');
const permSrc = read('../utils/permissions.js');
const migrateSrc = read('migrate.js');
const routesIdx = read('../routes/index.js');
const aiRoutes = read('../routes/ai.routes.js');
const portalRoutes = read('../routes/portal.routes.js');
const portalAi = read('../routes/portal-ai.routes.js');
const engine = read('../services/ai/ai-engine.service.js');
const pro = read('../services/ai/ai-pro.service.js');
const client = read('../services/ai/ai-client.service.js');
const toolsPro = read('../services/ai/ai-tools-pro.js');
const toolsClient = read('../services/ai/ai-tools-client.js');
const rag = read('../services/ai/ai-rag.service.js');
const microscopy = read('../services/ai/ai-microscopy.service.js');
const entitlements = read('../services/entitlements.service.js');

assert.ok(envSrc.includes("rarevetAiPro: process.env.RAREVET_AI_PRO_ENABLED === 'true'"));
assert.ok(envSrc.includes("rarevetAiClient: process.env.RAREVET_AI_CLIENT_ENABLED === 'true'"));
assert.ok(envSrc.includes("RAREVET_AI_PROVIDER || 'groq'"));
assert.ok(envSrc.includes('GROQ_API_KEY') || envSrc.includes('groqApiKey'));
assert.ok(!/rarevetAi:\s*\{[^}]*apiKey: String\(process\.env\.OPENAI_API_KEY/s.test(envSrc)
  || envSrc.includes("provider: String(process.env.RAREVET_AI_PROVIDER"));
assert.ok(staffSrc.includes('rarevetAiPro:'));
assert.ok(staffSrc.includes('rarevetAiClient:'));
assert.ok(permSrc.includes("AI_PRO_USE: 'ai.pro.use'"));
assert.ok(permSrc.includes("AI_PRO_MANAGE: 'ai.pro.manage'"));
assert.ok(migrateSrc.includes('CREATE TABLE IF NOT EXISTS ai_settings'));
assert.ok(migrateSrc.includes('CREATE TABLE IF NOT EXISTS ai_conversations'));
assert.ok(migrateSrc.includes('CREATE TABLE IF NOT EXISTS ai_messages'));
assert.ok(migrateSrc.includes('CREATE TABLE IF NOT EXISTS ai_analysis_reports'));
assert.ok(migrateSrc.includes('CREATE TABLE IF NOT EXISTS ai_knowledge_base'));
assert.ok(migrateSrc.includes('CREATE TABLE IF NOT EXISTS ai_usage_logs'));
assert.ok(migrateSrc.includes('CREATE TABLE IF NOT EXISTS ai_feedback'));
assert.ok(migrateSrc.includes('CREATE TABLE IF NOT EXISTS ai_audit_logs'));
assert.ok(migrateSrc.includes('pro_enabled BOOLEAN NOT NULL DEFAULT false'));
assert.ok(routesIdx.includes("router.use('/ai', aiRoutes)"));
assert.ok(portalRoutes.includes("router.use('/ai', portalAiRoutes)"));
assert.ok(aiRoutes.includes('AI_PRO_DISABLED') || aiRoutes.includes('rarevetAiPro'));
assert.ok(aiRoutes.includes('/pro/tools/qc'));
assert.ok(aiRoutes.includes('/pro/microscopy/assist'));
assert.ok(/router\.post\('\/provider\/probe', requireEnvPro/.test(aiRoutes));
assert.ok(portalAi.includes('AI_CLIENT_DISABLED'));
assert.ok(portalAi.includes('/reports/:reportId/explain'));
assert.ok(engine.includes('callGroq'));
assert.ok(engine.includes('redactPayload'));
assert.ok(!engine.includes('pollinations'));
assert.ok(!engine.includes('generativelanguage.googleapis.com'));
assert.ok(engine.includes('openai_required: false') || engine.includes('openai_used: false') || engine.includes('paid: false'));
assert.ok(!engine.includes('console.log(apiKey)'));
assert.ok(!engine.includes('api.openai.com'));
assert.ok(pro.includes('analyzeSample'));
assert.ok(pro.includes('suggested_report_comment') || migrateSrc.includes('suggested_report_comment'));
assert.ok(client.includes('s.customer_id = ANY'));
assert.ok(client.includes('No drug') || client.includes('drug'));
assert.ok(client.includes('channel = \'client\''));
assert.ok(pro.includes('channel = \'pro\''));
assert.ok(!/\b(enterResults|validateResults|recordPayment)\b/.test(pro));
assert.ok(!/\b(enterResults|validateResults|recordPayment)\b/.test(client));
assert.ok(toolsPro.includes('getRecentQcSummary'));
assert.ok(!/\b(INSERT INTO results|UPDATE result_values|recordPayment)\b/.test(toolsPro));
assert.ok(toolsClient.includes('customer_id = ANY'));
assert.ok(rag.includes('ai_knowledge_base'));
assert.ok(rag.includes('is_approved') && (rag.includes('channel_scope') || rag.includes('scopes')));
assert.ok(rag.includes('approveKnowledge'));
assert.ok(microscopy.includes('Advisory only') || microscopy.includes('advisory'));
assert.ok(!/\b(enterResults|validateResults)\b/.test(microscopy));
assert.ok(entitlements.includes('rarevetAiClient:'));

const feApi = root('frontend/src/services/api.js');
assert.ok(feApi.includes('rarevetAi') || feApi.includes('/ai/'), 'staff api should expose AI client');
assert.ok(feApi.includes('/ai/pro/samples/'), 'sample analyze endpoint wired');

const feApp = root('frontend/src/App.jsx');
assert.ok(feApp.includes('ai-pro'));
assert.ok(feApp.includes('ai-management'));

const feSidebar = root('frontend/src/components/layout/Sidebar.jsx');
assert.ok(feSidebar.includes('rarevetAiPro'));

const fePanel = root('frontend/src/components/ai/AiAnalysisPanel.jsx');
assert.ok(fePanel.includes('ai_interpretation'));
assert.ok(fePanel.includes('updateNotes'));

const portalApi = root('frontend-portal/src/services/portalApi.js');
assert.ok(portalApi.includes('portalAiAPI') || portalApi.includes('/ai/'));

const portalApp = root('frontend-portal/src/App.jsx');
assert.ok(portalApp.includes('PortalAiClient') || portalApp.includes('/ai'));

const portalReport = root('frontend-portal/src/pages/LaboratoryReport.jsx');
assert.ok(portalReport.includes('rarevetAiClient') || portalReport.includes('explainButton'));

const registry = read('../services/ai/ai-tool-registry.js');
const agentSvc = read('../services/ai/ai-agent.service.js');
const agentPlan = read('../services/ai/ai-agent-plan.js');
for (const name of [
  'searchCustomers', 'getCustomerSummary', 'getCustomerSamples', 'countCustomerSamples',
  'getCustomerAnimals', 'getCustomerBalance', 'getCustomerStatement', 'getCustomerInvoices',
  'getCustomerPayments', 'getSampleResults', 'compareAnimalResults', 'getDashboardStatistics',
  'getPendingReports', 'getTestPrice', 'getInventorySummary', 'getDeviceStatus',
  'getQualityControlStatus', 'getRevenueSummary',
]) {
  assert.ok(agentPlan.includes(`'${name}'`), name);
  assert.ok(registry.includes(`${name}:`) || registry.includes(`${name},`), name);
}
assert.ok(agentSvc.includes('redactQuestion'));
assert.ok(agentSvc.includes('createResponse'));
assert.ok(agentSvc.includes('getCustomerStatement') || registry.includes('getCustomerStatement'));
assert.ok(!/\b(INSERT|UPDATE|DELETE|DROP)\b/.test(registry));
assert.ok(!/\b(INSERT|UPDATE|DELETE|DROP)\b/.test(agentSvc));
assert.ok(pro.includes('extractCustomerName'));
const rich = root('frontend/src/components/ai/KahilanRichAnswer.jsx');
assert.ok(rich.includes('data?.cards'));
assert.ok(rich.includes('data?.chart'));

console.log('rarevet ai wiring ok (flags default off; read-only tools; ownership isolation checks)');
