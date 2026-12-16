const express = require('express');
const service = require('../services/billing.service');
const invoiceSettingsService = require('../services/invoice-settings.service');
const accounting = require('../services/accounting.service');
const opsReports = require('../services/ops-reports.service');
const dailyClosing = require('../services/daily-closing.service');
const ledger = require('../services/ledger.service');
const quoteService = require('../services/quote.service');
const { authenticate, authorize } = require('../middleware/auth');
const { validate } = require('../middleware/validate');
const discountPresetService = require('../services/discount-presets.service');
const zatcaService = require('../services/zatca.service');
const tamaraService = require('../services/tamara.service');
const { invoiceSchema, quoteSchema, paymentSchema, creditNoteSchema, refundSchema, discountPresetSchema } = require('../validators/schemas');
const creditNoteService = require('../services/credit-note.service');
const { PERMISSIONS } = require('../utils/permissions');
const { listExtraBillingServices } = require('../constants/fieldVisit');

const router = express.Router();

/** Tamara server-to-server webhook — verified via notification JWT, not staff auth. */
router.post('/tamara/webhook', async (req, res, next) => {
  try {
    const data = await tamaraService.handleWebhook(req);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.use(authenticate);

const canOpenDiscount = (user) =>
  user?.role_name === 'admin' || (user?.permissions || []).includes(PERMISSIONS.BILLING_OPEN_DISCOUNT);

router.get('/dashboard-summary', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getDashboardSummary(req.query.date);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/daily-summary', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getDailyFullSummary(req.query.date);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/daily-closing', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await dailyClosing.getClosing(req.query.date);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/daily-closing/history', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await dailyClosing.listClosings(parseInt(req.query.limit, 10) || 30);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/daily-closing/close', authorize(PERMISSIONS.BILLING_DAY_CLOSE), async (req, res, next) => {
  try {
    const data = await dailyClosing.closeDay(req.body.date, req.user.id, req);
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/daily-closing/reopen', authorize(PERMISSIONS.BILLING_DAY_REOPEN), async (req, res, next) => {
  try {
    const data = await dailyClosing.reopenDay(req.body.date, req.user.id, req);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/daily-closing/:id/pdf', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    await dailyClosing.serveClosingPdf(req.params.id, res);
  } catch (err) { next(err); }
});

router.get('/invoices/export/csv', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const csv = await service.exportInvoicesCsv(req.query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="invoices.csv"');
    res.send(`\uFEFF${csv}`);
  } catch (err) { next(err); }
});

router.get('/reports/unpaid', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getUnpaidInvoicesReport();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/vat', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getVatReport(req.query.from, req.query.to);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/cancelled-refunded', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getCancelledRefundedReport(req.query.from, req.query.to);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/by-service', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getRevenueByService(req.query.from, req.query.to);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/by-customer', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getCustomerRevenueReport(req.query.from, req.query.to);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/operations', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await opsReports.getOperationsReport(req.query.from, req.query.to);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/customer-dossier', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await opsReports.getCustomerDossierReport(
      req.query.customer_id,
      req.query.from,
      req.query.to
    );
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/invoice-settings', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await invoiceSettingsService.getInvoiceSettings();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.put('/invoice-settings', authorize(PERMISSIONS.BILLING_CREATE), async (req, res, next) => {
  try {
    const data = await invoiceSettingsService.updateInvoiceSettings(req.body, req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/zatca', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await zatcaService.getStatus();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.put('/zatca', authorize(PERMISSIONS.BILLING_CREATE), async (req, res, next) => {
  try {
    const data = await zatcaService.saveConfig(req.body, req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/zatca/onboard', authorize(PERMISSIONS.BILLING_CREATE), async (req, res, next) => {
  try {
    const data = await zatcaService.onboardSandbox({ otp: req.body?.otp }, req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/zatca/compliance-tests', authorize(PERMISSIONS.BILLING_CREATE), async (req, res, next) => {
  try {
    const data = await zatcaService.runComplianceTests(req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/zatca/production-csid', authorize(PERMISSIONS.BILLING_CREATE), async (req, res, next) => {
  try {
    const data = await zatcaService.requestSandboxProductionCsid(req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/invoice-settings/preview', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    await invoiceSettingsService.previewInvoicePdf(res, req.body || null);
  } catch (err) { next(err); }
});

router.get(
  '/discount-presets',
  authorize(PERMISSIONS.BILLING_VIEW, PERMISSIONS.BILLING_CREATE, PERMISSIONS.PRICE_LIST_VIEW),
  async (req, res, next) => {
    try {
      const canManage = req.user.role_name === 'admin' || req.user.permissions.includes(PERMISSIONS.BILLING_CREATE);
      const includeInactive = req.query.all === '1' && canManage;
      const data = await discountPresetService.list({ includeInactive });
      res.json({ success: true, data });
    } catch (err) { next(err); }
  }
);

router.post('/discount-presets', authorize(PERMISSIONS.BILLING_CREATE), validate(discountPresetSchema), async (req, res, next) => {
  try {
    const data = await discountPresetService.create(req.body);
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.put('/discount-presets/:id', authorize(PERMISSIONS.BILLING_CREATE), validate(discountPresetSchema), async (req, res, next) => {
  try {
    const data = await discountPresetService.update(req.params.id, req.body);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.delete('/discount-presets/:id', authorize(PERMISSIONS.BILLING_CREATE), async (req, res, next) => {
  try {
    const data = await discountPresetService.deactivate(req.params.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/collections', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getDailyCollections(req.query.date);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/ar-aging', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getArAging();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/customer-balances', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getCustomerBalances();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/revenue', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getRevenueSummary(req.query.from, req.query.to);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/reports/journal', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await ledger.listJournalEntries(parseInt(req.query.limit, 10) || 50);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/customers/:customerId/statement', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await accounting.getCustomerStatement(req.params.customerId);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/customers/:customerId/statement.pdf', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const { loadStatementDocument } = require('../services/customer-statement-document.service');
    const { renderStatementPdf } = require('../utils/customer-statement-export');
    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : null;
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : null;
    const view = await loadStatementDocument(req.params.customerId, from || to ? { from, to } : null);
    const buffer = await renderStatementPdf(view);
    const inline = req.query.inline === '1';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="customer-statement.pdf"`);
    res.send(buffer);
  } catch (err) { next(err); }
});

router.get('/quotes', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await quoteService.listQuotes(req.query);
    res.json({ success: true, ...data });
  } catch (err) { next(err); }
});

router.post('/quotes', authorize(PERMISSIONS.BILLING_CREATE), validate(quoteSchema), async (req, res, next) => {
  try {
    const data = await quoteService.createQuote(req.body, req.user.id, {
      allowOpenDiscount: canOpenDiscount(req.user),
    });
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/quotes/:id', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await quoteService.getQuoteById(req.params.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/quotes/:id/pdf', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    await quoteService.serveQuotePdf(req.params.id, res, { regenerate: req.query.regenerate === '1' });
  } catch (err) { next(err); }
});

router.get('/invoices', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await service.listInvoices(req.query);
    res.json({ success: true, ...data });
  } catch (err) { next(err); }
});

router.post('/invoices/:id/cancel', authorize(PERMISSIONS.BILLING_CANCEL), async (req, res, next) => {
  try {
    const data = await service.cancelInvoice(req.params.id, req.body.reason, req.user.id, req);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/invoices/:id/pdf', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    await service.serveInvoicePdf(req.params.id, res, {
      regenerate: req.query.regenerate === '1',
      format: req.query.format,
    });
  } catch (err) { next(err); }
});

router.post('/invoices/zatca-submit-all', authorize(PERMISSIONS.BILLING_CREATE), async (req, res, next) => {
  try {
    const data = await zatcaService.submitEligibleInvoices(req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/invoices/:id', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await service.getInvoiceById(req.params.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/invoices/:id/zatca-submit', authorize(PERMISSIONS.BILLING_CREATE), async (req, res, next) => {
  try {
    const data = await zatcaService.submitInvoiceById(req.params.id, req.user.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/packages', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await service.listPackages();
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.get(
  '/extra-services',
  authorize(PERMISSIONS.BILLING_VIEW, PERMISSIONS.BILLING_CREATE, PERMISSIONS.PRICE_LIST_VIEW),
  async (req, res, next) => {
    try {
      res.json({ success: true, data: listExtraBillingServices() });
    } catch (err) { next(err); }
  }
);

router.post('/invoices', authorize(PERMISSIONS.BILLING_CREATE), validate(invoiceSchema), async (req, res, next) => {
  try {
    const data = await service.createInvoice(req.body, req.user.id, {
      allowOpenDiscount: canOpenDiscount(req.user),
    });
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/payments', authorize(PERMISSIONS.BILLING_PAYMENT), validate(paymentSchema), async (req, res, next) => {
  try {
    const data = await service.recordPayment(req.body, req.user.id, req);
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/invoices/:id/tamara/checkout', authorize(PERMISSIONS.BILLING_PAYMENT), async (req, res, next) => {
  try {
    const channel = req.body?.channel === 'sms' ? 'sms' : 'whatsapp';
    const data = await tamaraService.createCheckout(req.params.id, req.user.id, { channel });
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/invoices/:id/tamara/status', authorize(PERMISSIONS.BILLING_VIEW, PERMISSIONS.BILLING_PAYMENT), async (req, res, next) => {
  try {
    const data = await tamaraService.getCheckoutStatus(req.params.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/refunds', authorize(PERMISSIONS.BILLING_REFUND), validate(refundSchema), async (req, res, next) => {
  try {
    const data = await service.processRefund(req.body, req.user.id, req);
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.post('/credit-notes', authorize(PERMISSIONS.BILLING_REFUND), validate(creditNoteSchema), async (req, res, next) => {
  try {
    const data = await creditNoteService.createCreditNote(req.body, req.user.id, req);
    res.status(201).json({ success: true, data });
  } catch (err) { next(err); }
});

router.get('/invoices/:id/credit-notes', authorize(PERMISSIONS.BILLING_VIEW), async (req, res, next) => {
  try {
    const data = await creditNoteService.listCreditNotes(req.params.id);
    res.json({ success: true, data });
  } catch (err) { next(err); }
});

module.exports = router;
