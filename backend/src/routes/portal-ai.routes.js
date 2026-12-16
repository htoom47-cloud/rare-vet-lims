const express = require('express');
const rateLimit = require('express-rate-limit');
const env = require('../config/env');
const { AppError } = require('../middleware/errorHandler');
const clientService = require('../services/ai/ai-client.service');

const router = express.Router();

const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { message: 'Too many AI requests', code: 'AI_RATE_LIMIT' } },
});

router.use(aiLimiter);

const requireEnvClient = (req, res, next) => {
  if (!env.features.rarevetAiClient) {
    return next(new AppError('RareVet AI Client is disabled', 403, 'AI_CLIENT_DISABLED'));
  }
  next();
};

router.get('/status', requireEnvClient, async (req, res, next) => {
  try {
    await clientService.requireClientEnabled();
    res.json({
      success: true,
      data: { enabled: true, feature: 'rarevetAiClient' },
    });
  } catch (err) { next(err); }
});

router.post('/reports/:reportId/explain', requireEnvClient, async (req, res, next) => {
  try {
    const data = await clientService.explainReport(
      req.params.reportId,
      req.portalCustomerIds || [],
      { language: req.body?.language || 'ar' },
      req
    );
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/conversations', requireEnvClient, async (req, res, next) => {
  try {
    const data = await clientService.listConversations(req.portalCustomerIds || []);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/conversations', requireEnvClient, async (req, res, next) => {
  try {
    const data = await clientService.createConversation({
      customerId: req.portalCustomerIds?.[0] || req.customer.id,
      reportId: req.body?.report_id || null,
      language: req.body?.language || 'ar',
    });
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/conversations/:id', requireEnvClient, async (req, res, next) => {
  try {
    const data = await clientService.getMessages(req.params.id, req.portalCustomerIds || []);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/conversations/:id/messages', requireEnvClient, async (req, res, next) => {
  try {
    const data = await clientService.chat(
      req.params.id,
      req.portalCustomerIds || [],
      req.body?.message,
      { language: req.body?.language || 'ar' },
      req
    );
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/prices', requireEnvClient, async (req, res, next) => {
  try {
    await clientService.requireClientEnabled();
    const data = await clientService.listPublicPrices();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

module.exports = router;
