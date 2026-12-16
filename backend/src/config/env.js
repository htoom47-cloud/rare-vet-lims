require('dotenv').config();
const { LAB_NAME_EN, LAB_NAME_AR } = require('../constants/brand');

const parseOrigins = (raw) => (raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : []);

const staffAppUrl = process.env.STAFF_APP_URL || process.env.CORS_ORIGIN || 'http://localhost:5173';
const portalAppUrl = process.env.PORTAL_APP_URL
  || process.env.PORTAL_CORS_ORIGIN
  || (process.env.NODE_ENV === 'production' ? 'https://portal.rarevetcare.com' : 'http://localhost:5174');
const appUrl = process.env.APP_URL
  || process.env.RENDER_EXTERNAL_URL
  || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : null)
  || staffAppUrl;

const corsOrigins = [...new Set([
  ...parseOrigins(process.env.CORS_ORIGINS),
  staffAppUrl,
  portalAppUrl,
  appUrl,
].filter(Boolean))];

const smsEnabled = process.env.SMS_ENABLED === 'true';

/** Shared portal OTP until SMS is configured. Override with PORTAL_OTP_STATIC or disable with PORTAL_OTP_STATIC=off */
const resolvePortalStaticOtp = () => {
  const raw = process.env.PORTAL_OTP_STATIC;
  if (raw === 'off' || raw === 'false' || raw === '0') return null;
  if (raw?.trim() && process.env.NODE_ENV === 'production') return null;
  if (raw?.trim()) return raw.trim();
  if (smsEnabled) return null;
  if (process.env.NODE_ENV === 'production') return null;
  return '1234';
};

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT, 10) || 5000,
  appUrl,
  staffAppUrl,
  portalAppUrl,
  corsOrigin: staffAppUrl,
  corsOrigins,
  serveFrontend: process.env.SERVE_FRONTEND === 'true',
  portalHosts: [...new Set([
    ...parseOrigins(process.env.PORTAL_HOSTS),
    (() => {
      try { return new URL(portalAppUrl).hostname; } catch { return null; }
    })(),
    'portal.rarevetcare.com',
  ].filter(Boolean))],
  runSeed: process.env.RUN_SEED === 'true',
  databaseUrl: process.env.DATABASE_URL || null,
  db: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT, 10) || 5432,
    user: process.env.DB_USER || 'lims_user',
    password: process.env.DB_PASSWORD || 'lims_password',
    database: process.env.DB_NAME || 'rare_vet_lims',
  },
  jwt: {
    secret: process.env.JWT_SECRET || 'dev-secret-change-me',
    expiresIn: process.env.JWT_EXPIRES_IN || '24h',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
    portalExpiresIn: process.env.PORTAL_JWT_EXPIRES_IN || '7d',
  },
  storage: (() => {
    const s3Ready = !!(process.env.S3_BUCKET && process.env.S3_ACCESS_KEY && process.env.S3_SECRET_KEY);
    const type = process.env.STORAGE_TYPE === 's3' || s3Ready ? 's3' : (process.env.STORAGE_TYPE || 'local');
    return {
    type,
    path: process.env.STORAGE_PATH || './uploads',
    s3: {
      bucket: process.env.S3_BUCKET,
      region: process.env.S3_REGION,
      accessKey: process.env.S3_ACCESS_KEY,
      secretKey: process.env.S3_SECRET_KEY,
      endpoint: process.env.S3_ENDPOINT,
    },
  };
  })(),
  lab: {
    name: process.env.LAB_NAME || LAB_NAME_EN,
    nameAr: process.env.LAB_NAME_AR || LAB_NAME_AR,
    subtitle: process.env.LAB_SUBTITLE || 'Veterinary Medical & Research Laboratory',
    subtitleAr: process.env.LAB_SUBTITLE_AR || 'للتحاليل البيطرية والبحثية',
    address: process.env.LAB_ADDRESS || 'Kingdom of Saudi Arabia',
    phone: process.env.LAB_PHONE || '0115007257',
    email: process.env.LAB_EMAIL || 'alnwader.10hz@gmail.com',
    website: process.env.LAB_WEBSITE || 'https://lims.rarevetcare.com',
    licenseNumber: process.env.LAB_LICENSE_NUMBER || '',
    vatNumber: process.env.VAT_NUMBER || '311042487300003',
  },
  portal: {
    staticOtp: resolvePortalStaticOtp(),
    /** When true, preliminary validated reports (reviewed) appear in customer portal */
    showReviewed: process.env.PORTAL_SHOW_REVIEWED === 'true',
  },
  workflow: {
    enabled: process.env.WORKFLOW_ENGINE_ENABLED === 'true',
  },
  features: {
    reportDesign: parseInt(process.env.REPORT_DESIGN || '3', 10) || 3,
    smartReportLifecycle: process.env.SMART_REPORT_LIFECYCLE_ENABLED === 'true',
    reportMastering: process.env.REPORT_MASTERING_ENABLED === 'true',
    /** Block barcode print/register until invoice issued or credit allowed */
    requireInvoiceBeforeBarcode: process.env.REQUIRE_INVOICE_BEFORE_BARCODE === 'true',
    /** Samples appear in lab queue only after explicit handover */
    requireLabHandover: process.env.REQUIRE_LAB_HANDOVER === 'true',
    /** Lock results/tests/customer/animal edits after report approval */
    lockApprovedReports: process.env.LOCK_APPROVED_REPORTS === 'true',
    /**
     * When true: ignore critical_low/high (no CRIT flags, no critical alerts).
     * Min/Max → LOW/HIGH unchanged. Default false = current behaviour.
     */
    disableCriticalFlags: process.env.DISABLE_CRITICAL_FLAGS === 'true',
    /**
     * When true: ELISA-only entry/report layout (S/P% + Pos/Neg + text ref).
     * Default false — no change to existing lab behaviour.
     */
    elisaSpecialEntry: process.env.ELISA_SPECIAL_ENTRY === 'true',
    /**
     * When true: staff may skip/cancel pending report notifications from Customers.
     * Default false — no change to existing send behaviour.
     */
    skipReadyReports: process.env.SKIP_READY_REPORTS_ENABLED === 'true',
    /**
     * When true: staff may send WhatsApp via Hatif from Customers.
     * Default false — no change until explicitly enabled after credentials are set.
     */
    hatifWhatsapp: process.env.HATIF_WHATSAPP_ENABLED === 'true',
    /**
     * When true: staff may prepare a Hatif conversation / call from Customers.
     * Defaults on when WhatsApp flag is on (same credentials); set HATIF_CALL_ENABLED=false to disable only calls.
     */
    hatifCall: process.env.HATIF_CALL_ENABLED === 'true'
      || (process.env.HATIF_CALL_ENABLED !== 'false' && process.env.HATIF_WHATSAPP_ENABLED === 'true'),
    /**
     * When true: reception/manager may add tests to an existing sample (supplemental invoice).
     * Default false — no change until explicitly enabled.
     */
    addTestToSample: process.env.ADD_TEST_TO_SAMPLE === 'true',
    /**
     * When true: entitled portal customers may use the herd / breeder dashboard.
     * Default false — no portal change until explicitly enabled, then granted per customer.
     */
    breederDashboard: process.env.BREEDER_DASHBOARD_ENABLED === 'true',
    /**
     * When true: staff may generate a preliminary report from validated results
     * while other sample tests are still pending (culture / ELISA / smears).
     * Default false — completed-sample reports only until explicitly enabled.
     */
    preliminaryReports: process.env.PRELIMINARY_REPORTS_ENABLED === 'true',
    /**
     * When true: culture / smear entry uses growth + organism + AST columns,
     * and the report renders a Culture & Antibiotic Sensitivity box.
     * Default false — generic workbench/table until explicitly enabled.
     */
    cultureAstReport: process.env.CULTURE_AST_REPORT === 'true',
    /**
     * When true: samples may link a supervising veterinarian (payer + portal reports).
     * End client keeps sample ownership; invoices bill the vet. Default false.
     */
    vetSupervisedSamples: process.env.VET_SUPERVISED_SAMPLES === 'true',
    /**
     * When true: live invoice reporting/clearance to Fatoora is allowed.
     * Default false — sandbox device onboarding only until explicitly enabled.
     */
    zatcaEinvoice: process.env.ZATCA_EINVOICE_ENABLED === 'true',
    /**
     * When true: staff may start Tamara checkout from Billing.
     * Default false — no live Tamara calls until explicitly enabled.
     */
    tamaraPayments: process.env.TAMARA_ENABLED === 'true',
    /**
     * When true: staff may deposit/apply customer store credit (manual).
     * Default false — no wallet/credit balance until explicitly enabled.
     */
    storeCredit: process.env.STORE_CREDIT_ENABLED === 'true',
    /**
     * When true: Workflow may paste a herd list (shared type/gender + name_tag lines).
     * Default false — single-animal create until explicitly enabled.
     */
    herdBulkAnimals: process.env.HERD_BULK_ANIMALS_ENABLED === 'true',
    /**
     * When true: seed/show camel semen analysis catalog (SEMEN-CAMEL) with sectioned entry.
     * Default false — no catalog changes until explicitly enabled.
     */
    semenAnalysis: process.env.SEMEN_ANALYSIS_ENABLED === 'true',
    /**
     * When true: RareVet AI Pro UI/routes may be toggled on from AI Management.
     * Default false. Admin DB toggle still required (pro_enabled).
     */
    rarevetAiPro: process.env.RAREVET_AI_PRO_ENABLED === 'true',
    /**
     * When true: RareVet AI Client UI/routes may be toggled on from AI Management.
     * Default false. Admin DB toggle still required (client_enabled).
     */
    rarevetAiClient: process.env.RAREVET_AI_CLIENT_ENABLED === 'true',
  },
  rarevetAi: {
    /** Groq free tier only. Other provider names are rejected by ai-provider. */
    provider: String(process.env.RAREVET_AI_PROVIDER || 'groq').toLowerCase().trim(),
    groqApiKey: String(process.env.GROQ_API_KEY || '').trim(),
    geminiApiKey: String(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim(),
    model: process.env.RAREVET_AI_MODEL || '',
    timeoutMs: parseInt(process.env.RAREVET_AI_TIMEOUT_MS || '60000', 10),
    maxRetries: parseInt(process.env.RAREVET_AI_MAX_RETRIES || '1', 10),
    defaultDailyLimit: parseInt(process.env.RAREVET_AI_DAILY_LIMIT || '50', 10),
    /** Hard stop for free-tier model calls per lab day (Asia/Riyadh). */
    freeDailyCap: parseInt(process.env.RAREVET_AI_FREE_DAILY_CAP || '80', 10),
    defaultMonthlyBudgetUsd: 0,
  },
  tamara: {
    apiUrl: (process.env.TAMARA_API_URL || 'https://api-sandbox.tamara.co').replace(/\/$/, ''),
    // Strip whitespace / accidental "Bearer " paste from Render env values.
    apiToken: String(process.env.TAMARA_API_TOKEN || '').trim().replace(/^Bearer\s+/i, ''),
    notificationToken: String(process.env.TAMARA_NOTIFICATION_TOKEN || '').trim().replace(/^Bearer\s+/i, ''),
    publicKey: String(process.env.TAMARA_PUBLIC_KEY || '').trim(),
    /** Default instalment count for PAY_BY_INSTALMENTS */
    instalments: Math.max(2, parseInt(process.env.TAMARA_INSTALMENTS || '3', 10) || 3),
  },
  hatif: {
    apiBase: process.env.HATIF_API_BASE || 'https://api.voxa.sa',
    tokenUrl: process.env.HATIF_TOKEN_URL || 'https://api.voxa.sa/connect/token',
    clientId: process.env.HATIF_CLIENT_ID || '',
    clientSecret: process.env.HATIF_CLIENT_SECRET || '',
    channelId: process.env.HATIF_CHANNEL_ID || '',
    webhookSecret: process.env.HATIF_WEBHOOK_SECRET || '',
    /** Agent UI home (opened after preparing a call). Do not invent deep links. */
    appUrl: process.env.HATIF_APP_URL || 'https://app.hatif.io/ar',
    /**
     * Optional deep link, e.g. https://app.hatif.io/ar/some-path/{id}
     * Leave empty until the correct Hatif conversation URL is known.
     */
    conversationUrlTemplate: process.env.HATIF_CONVERSATION_URL_TEMPLATE || '',
    /** Public HTTPS webhook Hatif calls after outbound IVR ends */
    outboundWebhookUrl: process.env.HATIF_OUTBOUND_WEBHOOK_URL || '',
    /** TTS played when customer answers (Arabic default) */
    outboundTtsText: process.env.HATIF_OUTBOUND_TTS_TEXT
      || 'مرحباً بكم في مركز رعاية النوادر البيطري. هذه مكالمة آلية من المختبر. شكراً لاتصالكم، ويمكنكم إنهاء المكالمة الآن.',
    outboundTtsVoice: process.env.HATIF_OUTBOUND_TTS_VOICE === 'Male' ? 'Male' : 'Female',
  },
  softDelete: {
    enabled: process.env.SOFT_DELETE_ENABLED === 'true',
    retentionHours: parseInt(process.env.SOFT_DELETE_RETENTION_HOURS || '48', 10),
  },
  backup: {
    uploads: {
      enabled: process.env.UPLOAD_BACKUP_ENABLED === 'true',
      dir: process.env.UPLOAD_BACKUP_DIR || './backups/uploads',
      retentionDays: parseInt(process.env.UPLOAD_BACKUP_RETENTION_DAYS || '14', 10),
      s3Prefix: process.env.UPLOAD_BACKUP_S3_PREFIX || 'backups/uploads',
    },
  },
  database: {
    sslRejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false',
  },
  invoiceExtraction: {
    provider: process.env.INVOICE_EXTRACTION_PROVIDER || 'off',
    apiKey: process.env.INVOICE_EXTRACTION_OPENAI_API_KEY || '',
    baseUrl: process.env.INVOICE_EXTRACTION_OPENAI_BASE_URL || 'https://api.openai.com/v1',
    model: process.env.INVOICE_EXTRACTION_MODEL || 'gpt-5.6-terra',
    timeoutMs: parseInt(process.env.INVOICE_EXTRACTION_TIMEOUT_MS || '45000', 10),
    maxRetries: parseInt(process.env.INVOICE_EXTRACTION_MAX_RETRIES || '1', 10),
    maxPages: parseInt(process.env.INVOICE_EXTRACTION_MAX_PAGES || '8', 10),
    leaseMs: parseInt(process.env.INVOICE_EXTRACTION_LEASE_MS || '120000', 10),
    retentionDays: parseInt(process.env.INVOICE_EXTRACTION_RETENTION_DAYS || '30', 10),
    retryBaseMs: parseInt(process.env.INVOICE_EXTRACTION_RETRY_BASE_MS || '500', 10),
    retryCapMs: parseInt(process.env.INVOICE_EXTRACTION_RETRY_CAP_MS || '8000', 10),
  },
  notifications: {
    provider: process.env.NOTIFICATION_PROVIDER || 'msegat',
    defaultChannel: process.env.NOTIFICATION_DEFAULT_CHANNEL || 'sms',
    whatsapp: process.env.WHATSAPP_ENABLED === 'true',
    sms: process.env.SMS_ENABLED === 'true',
    email: process.env.EMAIL_ENABLED === 'true',
    sendReal: process.env.SEND_REAL_NOTIFICATIONS === 'true',
    msegat: {
      username: process.env.MSEGAT_USERNAME || '',
      apiKey: process.env.MSEGAT_API_KEY || '',
      sender: process.env.MSEGAT_SENDER || '',
      msgEncoding: process.env.MSEGAT_MSG_ENCODING || 'UTF8',
      apiUrl: process.env.MSEGAT_API_URL || 'https://www.msegat.com/gw/sendsms.php',
    },
    twilio: {
      accountSid: process.env.TWILIO_ACCOUNT_SID || '',
      authToken: process.env.TWILIO_AUTH_TOKEN || '',
      smsFrom: process.env.TWILIO_SMS_FROM || '',
      whatsappFrom: process.env.TWILIO_WHATSAPP_FROM || '',
    },
  },
};

module.exports = env;
