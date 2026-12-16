const express = require('express');
const rateLimit = require('express-rate-limit');
const { authenticate, authorize } = require('../middleware/auth');
const { PERMISSIONS } = require('../utils/permissions');
const { AppError } = require('../middleware/errorHandler');
const env = require('../config/env');
const settingsService = require('../services/ai/ai-settings.service');
const usageService = require('../services/ai/ai-usage.service');
const proService = require('../services/ai/ai-pro.service');
const ragService = require('../services/ai/ai-rag.service');
const { probeProvider, getProviderStatus } = require('../services/ai/ai-engine.service');
const multer = require('multer');
const toolsPro = require('../services/ai/ai-tools-pro');
const microscopyService = require('../services/ai/ai-microscopy.service');
const { diskStorage, cleanupUploadFile } = require('../utils/upload-disk');
const { query } = require('../config/database');
const { getCustomerStatement } = require('../services/accounting.service');
const { buildStatementView } = require('../services/ai/ai-statement-view');
const { renderStatementPdf, renderStatementExcel } = require('../utils/customer-statement-export');

const CUSTOMER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const sendCustomerStatementFile = async (req, res, next, format) => {
  try {
    await proService.requireProEnabled();
    const role = req.user.role_name || req.user.role;
    const perms = req.user.permissions || [];
    if (role !== 'admin' && !perms.includes(PERMISSIONS.BILLING_VIEW)) {
      throw new AppError('ليست لديك صلاحية عرض الحساب', 403, 'FORBIDDEN');
    }
    if (!CUSTOMER_UUID_RE.test(req.params.customerId || '')) {
      throw new AppError('Customer not found', 404, 'NOT_FOUND');
    }
    const statement = await getCustomerStatement(req.params.customerId);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : null;
    const period = from || to ? { from, to, label: [from, to].filter(Boolean).join(' → ') } : null;
    const view = buildStatementView(statement, period);
    const customerName = statement.customer.full_name_ar || statement.customer.full_name || '';
    if (format === 'pdf') {
      const buffer = await renderStatementPdf(view, { customerName });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'attachment; filename="customer-statement.pdf"');
      return res.send(buffer);
    }
    const buffer = renderStatementExcel(view, { customerName });
    res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="customer-statement.xls"');
    return res.send(buffer);
  } catch (err) {
    return next(err);
  }
};

const kbUpload = multer({
  storage: diskStorage,
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /\.pdf$/i.test(file.originalname || '')
      || file.mimetype === 'application/pdf';
    cb(ok ? null : new Error('PDF only'), ok);
  },
});

const router = express.Router();

const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: { message: 'Too many AI requests', code: 'AI_RATE_LIMIT' } },
});

router.use(authenticate);
router.use(aiLimiter);

const requireEnvPro = (req, res, next) => {
  if (!env.features.rarevetAiPro) {
    return next(new AppError('RareVet AI Pro is disabled', 403, 'AI_PRO_DISABLED'));
  }
  next();
};

router.get('/status', authorize(PERMISSIONS.AI_PRO_USE, PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    const settings = await settingsService.getEffectiveSettings();
    const usage = await usageService.getUsageStats();
    res.json({
      success: true,
      data: {
        env_pro: !!env.features.rarevetAiPro,
        env_client: !!env.features.rarevetAiClient,
        pro_enabled: settings.pro_enabled,
        client_enabled: settings.client_enabled,
        db_pro_enabled: settings.db_pro_enabled,
        db_client_enabled: settings.db_client_enabled,
        model: settings.model,
        openai_required: false,
        openai_used: false,
        provider: getProviderStatus(),
        free_quota: usage.free_quota,
      },
    });
  } catch (err) { next(err); }
});

router.post('/provider/probe', requireEnvPro, authorize(PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    const data = await probeProvider();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/settings', authorize(PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    const data = await settingsService.getEffectiveSettings();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.put('/settings', authorize(PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    const data = await settingsService.updateSettings(req.body || {}, req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/usage', authorize(PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    const data = await usageService.getUsageStats();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/knowledge', authorize(PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    const data = await ragService.listKnowledge();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/knowledge', authorize(PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    const data = await ragService.upsertKnowledge(req.body || {}, req.user.id);
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.put('/knowledge/:id', authorize(PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    const data = await ragService.upsertKnowledge({ ...req.body, id: req.params.id }, req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.delete('/knowledge/:id', authorize(PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    await ragService.deleteKnowledge(req.params.id);
    res.json({ success: true });
  } catch (err) { next(err); }
});

router.post('/knowledge/:id/approve', authorize(PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    const data = await ragService.approveKnowledge(req.params.id, req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/knowledge/:id/active', authorize(PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    await ragService.setKnowledgeActive(req.params.id, req.body?.is_active !== false);
    res.json({ success: true });
  } catch (err) { next(err); }
});

router.post(
  '/knowledge/upload',
  authorize(PERMISSIONS.AI_PRO_MANAGE),
  (req, res, next) => {
    kbUpload.single('file')(req, res, (err) => {
      if (err) return next(new AppError(err.message || 'Upload failed', 400, 'VALIDATION_ERROR'));
      next();
    });
  },
  async (req, res, next) => {
    try {
      if (!req.file) throw new AppError('PDF file required', 400, 'VALIDATION_ERROR');
      const stored = await ragService.persistKnowledgeFile(req.file);
      const content = String(req.body?.content || '').trim()
        || `PDF reference: ${req.body?.title || req.file.originalname}. Add an excerpt for search indexing.`;
      const data = await ragService.upsertKnowledge({
        title: req.body?.title || req.file.originalname,
        title_ar: req.body?.title_ar || null,
        content,
        knowledge_type: req.body?.knowledge_type || 'reference',
        category: req.body?.category || 'reference',
        animal_types: req.body?.animal_types,
        test_codes: req.body?.test_codes,
        source_url: req.body?.source_url || stored.public_url,
        file_path: stored.file_path,
        channel_scope: req.body?.channel_scope || 'pro',
      }, req.user.id);
      res.status(201).json({ success: true, data: { ...data, ...stored } });
    } catch (err) {
      await cleanupUploadFile(req.file);
      next(err);
    }
  }
);

router.post(
  '/pro/samples/:sampleId/analyze',
  requireEnvPro,
  authorize(PERMISSIONS.AI_PRO_USE),
  async (req, res, next) => {
    try {
      const data = await proService.analyzeSample(
        req.params.sampleId,
        req.user.id,
        {
          language: req.body?.language || req.user.language || 'ar',
          force: !!req.body?.force,
        },
        req
      );
      res.status(201).json({ success: true, data });
    } catch (err) { next(err); }
  }
);

router.get(
  '/pro/samples/:sampleId/context',
  requireEnvPro,
  authorize(PERMISSIONS.AI_PRO_USE),
  async (req, res, next) => {
    try {
      const data = await proService.getSampleContext(req.params.sampleId);
      res.json({ success: true, data });
    } catch (err) { next(err); }
  }
);

router.get(
  '/pro/samples/:sampleId/analyses',
  requireEnvPro,
  authorize(PERMISSIONS.AI_PRO_USE),
  async (req, res, next) => {
    try {
      const data = await proService.listAnalysesForSample(req.params.sampleId);
      res.json({ success: true, data });
    } catch (err) { next(err); }
  }
);

router.get('/pro/conversations', requireEnvPro, authorize(PERMISSIONS.AI_PRO_USE), async (req, res, next) => {
  try {
    const data = await proService.listConversations(req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/pro/conversations', requireEnvPro, authorize(PERMISSIONS.AI_PRO_USE), async (req, res, next) => {
  try {
    const data = await proService.createConversation({
      userId: req.user.id,
      sampleId: req.body?.sample_id || null,
      title: req.body?.title || null,
      language: req.body?.language || req.user.language || 'ar',
    });
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.patch('/pro/conversations/:id', requireEnvPro, authorize(PERMISSIONS.AI_PRO_USE), async (req, res, next) => {
  try {
    const patch = {};
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'title')) patch.title = req.body.title;
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'sample_id')) patch.sampleId = req.body.sample_id;
    const data = await proService.updateConversation(req.params.id, req.user.id, patch);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.delete('/pro/conversations/:id', requireEnvPro, authorize(PERMISSIONS.AI_PRO_USE), async (req, res, next) => {
  try {
    const data = await proService.deleteConversation(req.params.id, req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/pro/conversations/:id', requireEnvPro, authorize(PERMISSIONS.AI_PRO_USE), async (req, res, next) => {
  try {
    const data = await proService.getMessages(req.params.id, req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/pro/conversations/:id/messages', requireEnvPro, authorize(PERMISSIONS.AI_PRO_USE), async (req, res, next) => {
  try {
    const data = await proService.chat(
      req.params.id,
      req.user.id,
      req.body?.message,
      {
        language: req.body?.language || req.user.language || 'ar',
        userPermissions: req.user.permissions || [],
        userRole: req.user.role_name || req.user.role || null,
      },
      req
    );
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/pro/conversations/:id/messages/stream', requireEnvPro, authorize(PERMISSIONS.AI_PRO_USE), async (req, res, next) => {
  try {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    for await (const chunk of proService.chatStream(
      req.params.id,
      req.user.id,
      req.body?.message,
      {
        language: req.body?.language || 'ar',
        userPermissions: req.user.permissions || [],
        userRole: req.user.role_name || req.user.role || null,
      },
      req
    )) {
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    }
    res.end();
  } catch (err) { next(err); }
});

router.get('/pro/customers/:customerId/statement.pdf', requireEnvPro, authorize(PERMISSIONS.AI_PRO_USE), (req, res, next) => {
  sendCustomerStatementFile(req, res, next, 'pdf');
});

router.get('/pro/customers/:customerId/statement.xls', requireEnvPro, authorize(PERMISSIONS.AI_PRO_USE), (req, res, next) => {
  sendCustomerStatementFile(req, res, next, 'xls');
});

router.get(
  '/pro/tools/qc',
  requireEnvPro,
  authorize(PERMISSIONS.AI_PRO_USE),
  authorize(PERMISSIONS.QUALITY_VIEW),
  async (req, res, next) => {
  try {
    await proService.requireProEnabled();
    const data = await toolsPro.getRecentQcSummary({ limit: req.query?.limit });
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/pro/tools/prices', requireEnvPro, authorize(PERMISSIONS.AI_PRO_USE), async (req, res, next) => {
  try {
    await proService.requireProEnabled();
    const data = await toolsPro.getCatalogPrices({ limit: req.query?.limit });
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/pro/microscopy/assist', requireEnvPro, authorize(PERMISSIONS.AI_PRO_USE), async (req, res, next) => {
  try {
    const data = await microscopyService.assistMicroscopy(req.user.id, req.body || {}, req);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/feedback', authorize(PERMISSIONS.AI_PRO_USE, PERMISSIONS.AI_PRO_MANAGE), async (req, res, next) => {
  try {
    const rating = parseInt(req.body?.rating, 10);
    if (!rating || rating < 1 || rating > 5) {
      throw new AppError('rating 1-5 required', 400, 'VALIDATION_ERROR');
    }
    await query(
      `INSERT INTO ai_feedback (message_id, analysis_id, user_id, rating, comment)
       VALUES ($1,$2,$3,$4,$5)`,
      [
        req.body?.message_id || null,
        req.body?.analysis_id || null,
        req.user.id,
        rating,
        req.body?.comment || null,
      ]
    );
    res.status(201).json({ success: true });
  } catch (err) { next(err); }
});

module.exports = router;
