const env = require('../config/env');
const { isCriticalFlagsDisabled } = require('./critical-flags');

/** Operational feature flags exposed to staff UI (all default off in production). */
const getStaffFeatures = () => ({
  requireInvoiceBeforeBarcode: !!env.features?.requireInvoiceBeforeBarcode,
  requireLabHandover: !!env.features?.requireLabHandover,
  lockApprovedReports: !!env.features?.lockApprovedReports,
  softDeleteEnabled: !!env.softDelete?.enabled,
  softDeleteRetentionHours: env.softDelete?.retentionHours ?? 48,
  /** When true: critical rates/alerts suppressed; HIGH/LOW from Min/Max remain */
  disableCriticalFlags: isCriticalFlagsDisabled(),
  /** When true: ELISA entry/report uses S/P% + Pos/Neg + text reference layout */
  elisaSpecialEntry: !!env.features?.elisaSpecialEntry,
  /** When true: Customers profile may skip/cancel pending report notifications */
  skipReadyReports: !!env.features?.skipReadyReports,
  /** When true: Customers may send WhatsApp via Hatif (requires Hatif credentials) */
  hatifWhatsapp: !!env.features?.hatifWhatsapp,
  /** When true: Customers may open/prepare a Hatif call conversation */
  hatifCall: !!env.features?.hatifCall,
  /** When true: Samples detail may add tests to an existing sample */
  addTestToSample: !!env.features?.addTestToSample,
  /** When true: Customers profile may grant herd dashboard access in the client portal */
  breederDashboard: !!env.features?.breederDashboard,
  /** When true: staff may extract a preliminary report before remaining tests finish */
  preliminaryReports: !!env.features?.preliminaryReports,
  /** When true: culture/smear workbench + AST report layout */
  cultureAstReport: !!env.features?.cultureAstReport,
  /** When true: supervising veterinarian on samples; invoice bills vet; both see portal reports */
  vetSupervisedSamples: !!env.features?.vetSupervisedSamples,
  /** When true: Billing may start Tamara checkout for unpaid invoices */
  tamaraPayments: !!env.features?.tamaraPayments,
  /** When true: Customers may hold/deposit store credit; Billing may apply it manually */
  storeCredit: !!env.features?.storeCredit,
  /** When true: Workflow may paste a herd list with shared type/gender */
  herdBulkAnimals: !!env.features?.herdBulkAnimals,
  /** When true: camel semen analysis catalog + sectioned workbench entry */
  semenAnalysis: !!env.features?.semenAnalysis,
  /** When true: RareVet AI Pro staff assistant */
  rarevetAiPro: !!env.features?.rarevetAiPro,
  /** When true: RareVet AI Client portal assistant */
  rarevetAiClient: !!env.features?.rarevetAiClient,
});

module.exports = { getStaffFeatures };
