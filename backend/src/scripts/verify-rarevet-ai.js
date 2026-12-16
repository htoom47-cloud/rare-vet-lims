/**
 * Portal client AI stays gated off. The staff assistant is gone.
 * The lab statement PDF generator stays on billing and the portal.
 * Usage: node src/scripts/verify-rarevet-ai.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), 'utf8');
const root = (rel) => fs.readFileSync(path.join(__dirname, '../../..', rel), 'utf8');
const rootExists = (rel) => fs.existsSync(path.join(__dirname, '../../..', rel));
const exists = (rel) => fs.existsSync(path.join(__dirname, rel));

const envSrc = read('../config/env.js');
const staffSrc = read('../utils/staff-features.js');
const permSrc = read('../utils/permissions.js');
const routesIdx = read('../routes/index.js');
const portalRoutes = read('../routes/portal.routes.js');
const portalAi = read('../routes/portal-ai.routes.js');
const billingRoutes = read('../routes/billing.routes.js');
const client = read('../services/ai/ai-client.service.js');
const settings = read('../services/ai/ai-settings.service.js');
const prompts = read('../services/ai/ai-prompts.js');
const router = read('../services/ai/ai-intent-router.service.js');
const statementPdf = read('../utils/customer-statement-export.js');
const statementDoc = read('../services/customer-statement-document.service.js');
const entitlements = read('../services/entitlements.service.js');
const renderYaml = root('render.yaml');

assert.ok(!envSrc.includes('rarevetAiPro'));
assert.ok(!envSrc.includes('RAREVET_AI_PRO_ENABLED'));
assert.ok(envSrc.includes("rarevetAiClient: process.env.RAREVET_AI_CLIENT_ENABLED === 'true'"));
assert.ok(!staffSrc.includes('rarevetAiPro'));
assert.ok(staffSrc.includes('rarevetAiClient:'));
assert.ok(!permSrc.includes('ai.pro.use'));
assert.ok(!permSrc.includes('ai.pro.manage'));
assert.ok(!permSrc.includes('AI_PRO_USE'));
assert.ok(!routesIdx.includes("router.use('/ai', aiRoutes)"));
assert.ok(!routesIdx.includes('./ai.routes'));
assert.ok(!exists('../routes/ai.routes.js'));
assert.ok(!exists('../services/ai/ai-pro.service.js'));
assert.ok(!exists('../services/ai/ai-agent.service.js'));
assert.ok(!exists('../services/ai/ai-tool-registry.js'));
assert.ok(!exists('../services/ai/ai-lims-query.service.js'));
assert.ok(portalRoutes.includes("router.use('/ai', portalAiRoutes)"));
assert.ok(portalAi.includes('AI_CLIENT_DISABLED'));
assert.ok(portalAi.includes('/reports/:reportId/explain'));
assert.ok(client.includes("channel = 'client'"));
assert.ok(!/\b(enterResults|validateResults|recordPayment)\b/.test(client));
assert.ok(settings.includes('pro_enabled: false'));
assert.ok(settings.includes('AI_PRO_DISABLED'));
assert.ok(settings.includes('!env.features.rarevetAiClient'));
assert.ok(!settings.includes('rarevetAiPro'));
assert.ok(!prompts.includes('RareVet AI Pro'));
assert.ok(prompts.includes('RareVet AI Client'));
assert.ok(!router.includes('ai-lims-query'));
assert.ok(!router.includes('ai-agent.service'));
assert.ok(!router.includes("channel = 'pro'"));
assert.ok(entitlements.includes('rarevetAiClient:'));
assert.ok(!renderYaml.includes('RAREVET_AI_PRO_ENABLED'));
assert.ok(renderYaml.includes('RAREVET_AI_CLIENT_ENABLED'));
assert.ok(/RAREVET_AI_CLIENT_ENABLED[\s\S]{0,80}value: "false"/.test(renderYaml));

assert.ok(billingRoutes.includes('statement.pdf'));
assert.ok(billingRoutes.includes('renderStatementPdf'));
assert.ok(portalRoutes.includes('statement.pdf'));
assert.ok(portalRoutes.includes('renderStatementPdf'));
assert.ok(statementPdf.includes('renderStatementPdf'));
assert.ok(statementPdf.includes("size: 'A4'"));
assert.ok(statementDoc.includes('loadStatementDocument'));
assert.ok(!/\b(INSERT|UPDATE|DELETE|DROP)\b/.test(statementDoc));

const feApp = root('frontend/src/App.jsx');
const feLayout = root('frontend/src/components/layout/Layout.jsx');
const feSidebar = root('frontend/src/components/layout/Sidebar.jsx');
const feApi = root('frontend/src/services/api.js');
const feSamples = root('frontend/src/pages/Samples.jsx');
assert.ok(!feApp.includes('ai-pro'));
assert.ok(!feApp.includes('AiPro'));
assert.ok(!feApp.includes('AiManagement'));
assert.ok(!feLayout.includes('Kahilan'));
assert.ok(!feSidebar.includes('rarevetAiPro'));
assert.ok(!feSidebar.includes('ai-pro'));
assert.ok(!feApi.includes('rarevetAiAPI'));
assert.ok(!feApi.includes('/ai/pro/'));
assert.ok(feApi.includes('/billing/customers/'));
assert.ok(feApi.includes('statement.pdf'));
assert.ok(!feSamples.includes('AiAnalysisPanel'));
assert.ok(!rootExists('frontend/src/components/ai/KahilanAssistant.jsx'));
assert.ok(!rootExists('frontend/src/pages/AiPro.jsx'));
assert.ok(!rootExists('frontend/public/kahilan-badge.png'));

const portalApi = root('frontend-portal/src/services/portalApi.js');
const portalApp = root('frontend-portal/src/App.jsx');
assert.ok(portalApi.includes('portalAiAPI') || portalApi.includes('/ai/'));
assert.ok(portalApp.includes('PortalAiClient'));

console.log('staff assistant removed; portal client stays off; statement PDF generator remains');
