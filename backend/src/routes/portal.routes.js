const express = require('express');
const rateLimit = require('express-rate-limit');
const portalService = require('../services/portal.service');
const { validate } = require('../middleware/validate');
const { portalOtpRequestSchema, portalOtpVerifySchema } = require('../validators/schemas');
const { authenticateCustomer } = require('../middleware/customerAuth');
const entitlements = require('../services/entitlements.service');
const breederRoutes = require('./portal-breeder.routes');
const portalAiRoutes = require('./portal-ai.routes');
const { AppError } = require('../middleware/errorHandler');

const router = express.Router();

const otpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { success: false, error: { message: 'Too many OTP requests', code: 'RATE_LIMIT' } },
});

router.post('/auth/request-otp', otpLimiter, validate(portalOtpRequestSchema), async (req, res, next) => {
  try {
    const data = await portalService.requestOtp(req.body.mobile);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/auth/verify-otp', otpLimiter, validate(portalOtpVerifySchema), async (req, res, next) => {
  try {
    const data = await portalService.verifyOtp(req.body.mobile, req.body.otp);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.use(authenticateCustomer);
router.use('/ai', portalAiRoutes);

router.get('/me', async (req, res, next) => {
  try {
    const features = await entitlements.getPortalFeatures(req.portalCustomerIds, { customerId: req.customer.id });
    res.json({ success: true, data: { ...req.customer, features } });
  } catch (err) { next(err); }
});

router.use('/breeder', breederRoutes);

router.get('/reports', async (req, res, next) => {
  try {
    const data = await portalService.listReports(req.portalCustomerIds, req.query);
    res.json({ success: true, ...data });
  } catch (err) { next(err); }
});

router.get('/dashboard', async (req, res, next) => {
  try {
    const data = await portalService.getDashboard(req.portalCustomerIds);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/search', async (req, res, next) => {
  try {
    const data = await portalService.searchPortal(req.portalCustomerIds, req.query.q);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/brucella-list/pdf', async (req, res, next) => {
  try {
    await portalService.serveBrucellaListPdf(req.portalCustomerIds, res, {
      panel: req.query.panel || null,
    });
  } catch (err) { next(err); }
});

router.get('/documents', async (req, res, next) => {
  try {
    const data = await portalService.listDocuments(req.portalCustomerIds, req.query);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/animals/:animalId/dashboard', async (req, res, next) => {
  try {
    const data = await portalService.getAnimalDashboard(req.portalCustomerIds, req.params.animalId);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/animals/:animalId/trends/:parameterCode', async (req, res, next) => {
  try {
    const data = await portalService.getTrends(
      req.portalCustomerIds,
      req.params.animalId,
      req.params.parameterCode,
      req.query.limit
    );
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/animals', async (req, res, next) => {
  try {
    const data = await portalService.listAnimals(req.portalCustomerIds);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/animals/:animalId/compare', async (req, res, next) => {
  try {
    const reportIds = (req.query.reportIds || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const data = await portalService.getComparison(
      req.portalCustomerIds,
      req.params.animalId,
      reportIds
    );
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/:id/html', async (req, res, next) => {
  try {
    const html = await portalService.getReportHtml(req.params.id, req.portalCustomerIds);
    res.type('text/html; charset=utf-8').send(html);
  } catch (err) { next(err); }
});

router.get('/reports/:id/preview', async (req, res, next) => {
  try {
    const data = await portalService.getReportPreview(req.params.id, req.portalCustomerIds);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/download/:filename', async (req, res, next) => {
  try {
    await portalService.serveReportPdf(req.params.filename, req.portalCustomerIds, res);
  } catch (err) { next(err); }
});

router.get('/invoices', async (req, res, next) => {
  try {
    const data = await portalService.listInvoices(req.portalCustomerIds, req.query);
    res.json({ success: true, ...data });
  } catch (err) { next(err); }
});

router.get('/invoices/:id/pdf', async (req, res, next) => {
  try {
    await portalService.serveInvoicePdf(req.params.id, req.portalCustomerIds, res);
  } catch (err) { next(err); }
});

router.get('/statement.pdf', async (req, res, next) => {
  try {
    const { loadStatementDocument, ownCustomerId } = require('../services/customer-statement-document.service');
    const customerId = ownCustomerId(req.portalCustomerIds, req.query.customerId);
    if (!customerId) {
      throw new AppError('Statement not found', 404, 'NOT_FOUND');
    }
    const { renderStatementPdf } = require('../utils/customer-statement-export');
    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : null;
    const view = await loadStatementDocument(customerId, from || to ? { from, to } : null);
    const buffer = await renderStatementPdf(view);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.inline === '1' ? 'inline' : 'attachment'}; filename="customer-statement.pdf"`);
    res.send(buffer);
  } catch (err) { next(err); }
});

module.exports = router;
