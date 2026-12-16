const Joi = require('joi');

const loginSchema = Joi.object({
  username: Joi.string().min(2).max(50).required(),
  password: Joi.string().min(6).required(),
});

const registerSchema = Joi.object({
  username: Joi.string().min(2).max(50).pattern(/^[a-zA-Z0-9._-]+$/).required(),
  email: Joi.string().email().allow('', null).empty(''),
  password: Joi.string().min(8).required(),
  full_name: Joi.string().min(2).required(),
  full_name_ar: Joi.string().allow('', null),
  phone: Joi.string().allow('', null),
  role_id: Joi.number().integer().required(),
});

const customerSchema = Joi.object({
  full_name: Joi.string().min(2).required(),
  full_name_ar: Joi.string().allow('', null),
  mobile: Joi.string().required(),
  city: Joi.string().allow('', null),
  farm_company: Joi.string().allow('', null),
  notes: Joi.string().allow('', null),
  credit_limit: Joi.number().min(0).default(0),
  /** Optional: omit on update to keep existing kind; create defaults to customer in service. */
  kind: Joi.string().valid('customer', 'veterinarian').allow(null, '').empty(''),
});

const { ANIMAL_TYPE_CODES } = require('../constants/animal-types');

const animalSchema = Joi.object({
  animal_type: Joi.string().max(50).required(),
  name_tag: Joi.string().allow('', null),
  age: Joi.string().allow('', null),
  gender: Joi.string().valid('male', 'female', 'unknown').default('unknown'),
  weight: Joi.number().allow(null),
  color: Joi.string().allow('', null),
  breed: Joi.string().allow('', null),
  rfid_chip: Joi.string().allow('', null),
  owner_id: Joi.string().uuid().required(),
  medical_history: Joi.string().allow('', null),
  birth_date: Joi.date().iso().allow(null, ''),
  registration_number: Joi.string().max(100).allow('', null),
  sire_id: Joi.string().uuid().allow(null, ''),
  dam_id: Joi.string().uuid().allow(null, ''),
  sire_name: Joi.string().max(200).allow('', null),
  dam_name: Joi.string().max(200).allow('', null),
});

const sampleSchema = Joi.object({
  customer_id: Joi.string().uuid().required(),
  animal_id: Joi.string().uuid().required(),
  test_ids: Joi.array().items(Joi.string().uuid()).default([]),
  package_ids: Joi.array().items(Joi.string().uuid()).default([]),
  invoice_id: Joi.string().uuid().allow(null),
  department: Joi.string().allow('', null),
  priority: Joi.string().valid('normal', 'urgent', 'stat').default('normal'),
  notes: Joi.string().allow('', null),
  supervising_veterinarian_id: Joi.string().uuid().allow(null, '').empty('').default(null),
}).custom((value, helpers) => {
  const hasTests = (value.test_ids || []).length > 0;
  const hasPackages = (value.package_ids || []).length > 0;
  if (!hasTests && !hasPackages) {
    return helpers.message('Select at least one test or package');
  }
  return value;
});

const sampleReassignAnimalSchema = Joi.object({
  animal_id: Joi.string().uuid().required(),
});

const sampleSupervisorSchema = Joi.object({
  supervising_veterinarian_id: Joi.string().uuid().allow(null, '').empty('').default(null),
});

const testSchema = Joi.object({
  code: Joi.string().required(),
  name: Joi.string().required(),
  name_ar: Joi.string().allow('', null),
  category_id: Joi.number().integer().required(),
  description: Joi.string().allow('', null),
  price: Joi.number().min(0).default(0),
  turnaround_hours: Joi.number().integer().min(1).default(24),
  unit: Joi.string().allow('', null),
  method: Joi.string().allow('', null),
  label_copies: Joi.number().integer().min(1).max(20).default(1),
});

const testCategorySchema = Joi.object({
  code: Joi.string().max(20).required(),
  name: Joi.string().required(),
  name_ar: Joi.string().allow('', null),
  department: Joi.string().allow('', null),
  sort_order: Joi.number().integer().default(0),
});

const packageSchema = Joi.object({
  name: Joi.string().required(),
  name_ar: Joi.string().allow('', null),
  description: Joi.string().allow('', null),
  price: Joi.number().min(0).required(),
  discount_percent: Joi.number().min(0).max(100).default(0),
  test_ids: Joi.array().items(Joi.string().uuid()).min(1).required(),
});

const cultureEntrySchema = Joi.object({
  specimen: Joi.string().allow('', null),
  growth: Joi.string().allow('', null),
  organism: Joi.string().allow('', null),
  gram: Joi.string().allow('', null),
  antibiotics: Joi.array().items(Joi.string().allow('')).optional(),
  highly_sensitive: Joi.array().items(Joi.string().allow('')).default([]),
  weak_sensitive: Joi.array().items(Joi.string().allow('')).default([]),
  resistant: Joi.array().items(Joi.string().allow('')).default([]),
  notes: Joi.string().allow('', null),
});

const resultEntrySchema = Joi.object({
  sample_test_id: Joi.string().uuid().required(),
  values: Joi.array().items(Joi.object({
    parameter_id: Joi.string().uuid().required(),
    value: Joi.alternatives().try(Joi.string(), Joi.number()).required(),
    notes: Joi.string().allow('', null),
  })).default([]),
  culture: cultureEntrySchema.optional(),
  technician_notes: Joi.string().allow('', null),
}).custom((value, helpers) => {
  const hasValues = (value.values || []).some((v) => String(v?.value ?? '').trim() !== '');
  const culture = value.culture || {};
  const hasCulture = [
    culture.growth, culture.specimen, culture.organism, culture.gram, culture.notes,
  ].some((v) => String(v || '').trim() !== '')
    || Array.isArray(culture.antibiotics)
    || (culture.highly_sensitive || []).some((v) => String(v || '').trim() !== '')
    || (culture.weak_sensitive || []).some((v) => String(v || '').trim() !== '')
    || (culture.resistant || []).some((v) => String(v || '').trim() !== '');
  if (!hasValues && !hasCulture) {
    return helpers.error('any.custom', { message: 'Enter at least one result value' });
  }
  return value;
}, 'require values or culture payload');

const resultValidateSchema = Joi.object({
  doctor_notes: Joi.string().allow('', null),
  values: Joi.array().items(Joi.object({
    parameter_id: Joi.string().uuid().required(),
    value: Joi.alternatives().try(Joi.string(), Joi.number()).required(),
  })).min(1),
});

const resultApproveBatchSchema = Joi.object({
  items: Joi.array().items(Joi.object({
    sample_test_id: Joi.string().uuid().required(),
    values: Joi.array().items(Joi.object({
      parameter_id: Joi.string().uuid().required(),
      value: Joi.alternatives().try(Joi.string(), Joi.number()).required(),
    })).min(1).required(),
    doctor_notes: Joi.string().allow('', null),
    technician_notes: Joi.string().allow('', null),
  })).min(1).required(),
});

const invoiceSchema = Joi.object({
  customer_id: Joi.string().uuid().required(),
  sample_id: Joi.string().uuid().allow(null, '').empty('').default(null),
  /** When VET_SUPERVISED_SAMPLES: bill this veterinarian instead of customer_id when set. */
  supervising_veterinarian_id: Joi.string().uuid().allow(null, '').empty('').default(null),
  /** End-client id for invoice note when billing a supervising veterinarian. */
  sample_owner_customer_id: Joi.string().uuid().allow(null, '').empty('').default(null),
  items: Joi.array().items(Joi.object({
    test_id: Joi.string().uuid().allow(null),
    package_id: Joi.string().uuid().allow(null),
    animal_id: Joi.string().uuid().allow(null),
    service_code: Joi.string().allow(null, ''),
    description: Joi.string().required(),
    quantity: Joi.number().integer().min(1).default(1),
    unit_price: Joi.number().min(0).required(),
  })).min(1).required(),
  discount_amount: Joi.number().min(0).default(0),
  discount_percent: Joi.number().min(0).max(100).default(0),
  discount_preset_id: Joi.string().uuid().allow(null, '').empty('').default(null),
  package_discount_amount: Joi.number().min(0).default(0),
  package_discount_percent: Joi.number().min(0).max(100).default(0),
  package_discount_preset_id: Joi.string().uuid().allow(null, '').empty('').default(null),
  field_visit_discount_amount: Joi.number().min(0).default(0),
  field_visit_discount_percent: Joi.number().min(0).max(100).default(0),
  field_visit_discount_preset_id: Joi.string().uuid().allow(null, '').empty('').default(null),
  notes: Joi.string().allow('', null),
});

const quoteSchema = Joi.object({
  customer_id: Joi.string().uuid().allow(null),
  customer_name: Joi.string().min(2).required(),
  customer_name_ar: Joi.string().allow('', null),
  customer_mobile: Joi.string().allow('', null),
  items: Joi.array().items(Joi.object({
    test_id: Joi.string().uuid().allow(null),
    package_id: Joi.string().uuid().allow(null),
    animal_id: Joi.string().uuid().allow(null),
    service_code: Joi.string().allow(null, ''),
    description: Joi.string().required(),
    quantity: Joi.number().integer().min(1).default(1),
    unit_price: Joi.number().min(0).required(),
  })).min(1).required(),
  discount_amount: Joi.number().min(0).default(0),
  discount_percent: Joi.number().min(0).max(100).default(0),
  discount_preset_id: Joi.string().uuid().allow(null, '').empty('').default(null),
  package_discount_amount: Joi.number().min(0).default(0),
  package_discount_percent: Joi.number().min(0).max(100).default(0),
  package_discount_preset_id: Joi.string().uuid().allow(null, '').empty('').default(null),
  field_visit_discount_amount: Joi.number().min(0).default(0),
  field_visit_discount_percent: Joi.number().min(0).max(100).default(0),
  field_visit_discount_preset_id: Joi.string().uuid().allow(null, '').empty('').default(null),
  notes: Joi.string().allow('', null),
  valid_until: Joi.date().iso().allow(null),
});

const discountPresetSchema = Joi.object({
  code: Joi.string().max(50).allow('', null),
  name: Joi.string().max(120).allow('', null),
  name_ar: Joi.string().max(120).allow('', null),
  percent: Joi.number().min(0.01).max(100).required(),
  min_animal_count: Joi.number().integer().min(0).default(0),
  sort_order: Joi.number().integer().default(0),
  is_active: Joi.boolean(),
  audience: Joi.string().valid('customer', 'veterinarian', 'all').default('all'),
  scope: Joi.string().valid('tests', 'packages', 'services', 'field_visit').default('tests'),
}).or('name', 'name_ar');

const paymentSchema = Joi.object({
  invoice_id: Joi.string().uuid().required(),
  amount: Joi.number().positive().required(),
  method: Joi.string().valid('cash', 'card', 'bank_transfer', 'credit', 'tamara', 'store_credit').required(),
  reference_number: Joi.string().allow('', null),
  notes: Joi.string().allow('', null),
  discount_amount: Joi.forbidden(),
  discount_percent: Joi.forbidden(),
  package_discount_amount: Joi.forbidden(),
  package_discount_percent: Joi.forbidden(),
  field_visit_discount_amount: Joi.forbidden(),
  field_visit_discount_percent: Joi.forbidden(),
});

const storeCreditDepositSchema = Joi.object({
  amount: Joi.number().positive().required(),
  method: Joi.string().valid('cash', 'card', 'bank_transfer', 'tamara').required(),
  notes: Joi.string().trim().min(3).max(1000).required(),
});

const storeCreditReversalSchema = Joi.object({
  notes: Joi.string().trim().min(3).max(1000).required(),
});

const creditNoteSchema = Joi.object({
  invoice_id: Joi.string().uuid().required(),
  reason: Joi.string().trim().min(3).max(1000).required(),
  total: Joi.number().positive().optional(),
  notes: Joi.string().allow('', null),
});

const refundSchema = Joi.object({
  invoice_id: Joi.string().uuid().required(),
  payment_id: Joi.string().uuid().required(),
  amount: Joi.number().positive().required(),
  reason: Joi.string().allow('', null),
});

const supplierSchema = Joi.object({
  name: Joi.string().trim().min(2).max(255).required(),
  name_ar: Joi.string().trim().min(2).max(255).required(),
  tax_number: Joi.string().trim().max(30).allow('', null),
  phone: Joi.string().trim().max(30).allow('', null),
  email: Joi.string().trim().email().max(255).allow('', null),
  address: Joi.string().trim().max(1000).allow('', null),
  iban: Joi.forbidden(),
  notes: Joi.string().trim().max(2000).allow('', null),
  is_active: Joi.boolean().default(true),
  supplier_number: Joi.forbidden(),
  balance: Joi.forbidden(),
});

const supplierQuickSchema = Joi.object({
  name: Joi.string().trim().min(2).max(255).required(),
  name_ar: Joi.string().trim().min(2).max(255).allow('', null),
  tax_number: Joi.string().trim().max(30).allow('', null),
  phone: Joi.string().trim().max(30).allow('', null),
  confirm: Joi.boolean().valid(true).required(),
});

const purchaseItemSchema = Joi.object({
  description: Joi.string().trim().min(1).max(500).required(),
  quantity: Joi.number().positive().required(),
  unit_price_sar: Joi.number().min(0),
  unit_price_halalas: Joi.number().integer().min(0),
  discount_sar: Joi.number().min(0).allow(null),
  discount_halalas: Joi.number().integer().min(0).allow(null),
  tax_category: Joi.string().valid('standard', 'zero_rated', 'exempt', 'out_of_scope'),
  tax_rate: Joi.number().valid(0, 15),
  tax_rate_bps: Joi.number().integer().valid(0, 1500),
}).or('unit_price_sar', 'unit_price_halalas');

const purchaseInvoiceSchema = Joi.object({
  supplier_id: Joi.string().uuid().allow(null),
  uses_cash_unregistered: Joi.boolean().default(false),
  supplier_invoice_number: Joi.string().trim().min(1).max(80).required(),
  invoice_date: Joi.date().required(),
  payment_method: Joi.string().valid('cash', 'bank_transfer', 'credit', 'other').default('cash'),
  notes: Joi.string().trim().max(2000).allow('', null),
  vat_rate_bps: Joi.any().strip(),
  discount_sar: Joi.number().min(0).allow(null),
  discount_halalas: Joi.number().integer().min(0).allow(null),
  subtotal_halalas: Joi.number().integer().min(0).allow(null),
  vat_halalas: Joi.number().integer().min(0).allow(null),
  total_halalas: Joi.number().integer().min(0).allow(null),
  items: Joi.array().min(1).items(purchaseItemSchema).required(),
}).custom((value, helpers) => {
  if (!value.uses_cash_unregistered && !value.supplier_id) {
    return helpers.error('any.custom', { message: 'supplier_id is required unless using cash unregistered' });
  }
  return value;
});

const purchaseCancelSchema = Joi.object({
  reason: Joi.string().trim().min(3).max(500).allow('', null),
});

const purchaseLineLinkSchema = Joi.object({
  lines: Joi.array().min(1).items(Joi.object({
    id: Joi.string().uuid().required(),
    destination: Joi.string().valid('inventory', 'expense').allow(null),
    inventory_item_id: Joi.string().uuid().allow(null),
    expense_account_id: Joi.string().uuid().allow(null),
    lot_number: Joi.string().trim().max(100).allow('', null),
    expiry_date: Joi.date().allow(null, ''),
  })).required(),
});

const purchasePostSchema = Joi.object({
  posting_date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).allow('', null),
});

const purchaseExtractionCorrectSchema = Joi.object({
  payload: Joi.object().unknown(true).default({}),
  supplier_id: Joi.string().uuid().allow(null),
  uses_cash_unregistered: Joi.boolean(),
});

const purchaseExtractionConfirmSchema = Joi.object({
  payload: Joi.object().unknown(true).default({}),
  supplier_id: Joi.string().uuid().allow(null),
  uses_cash_unregistered: Joi.boolean().default(false),
  purchase_invoice_id: Joi.string().uuid().allow(null),
});

const inventorySchema = Joi.object({
  sku: Joi.string().required(),
  name: Joi.string().required(),
  name_ar: Joi.string().allow('', null),
  category: Joi.string().valid('reagent', 'tube', 'slide', 'consumable', 'chemical', 'other').required(),
  unit: Joi.string().default('unit'),
  quantity: Joi.number().min(0).default(0),
  min_quantity: Joi.number().min(0).default(0),
  lot_number: Joi.string().allow('', null),
  expiry_date: Joi.date().allow(null),
  location: Joi.string().allow('', null),
  supplier: Joi.string().allow('', null),
  cost_per_unit: Joi.number().min(0).allow(null),
});

const inventoryAdjustSchema = Joi.object({
  type: Joi.string().valid('in', 'out').required(),
  quantity: Joi.alternatives().try(Joi.number().positive(), Joi.string().pattern(/^\d+(\.\d{1,3})?$/)).required(),
  notes: Joi.string().allow('', null),
  source: Joi.string().valid('lot', 'legacy', 'fefo').allow(null),
  lot_id: Joi.string().uuid().allow(null),
  lot_number: Joi.string().allow('', null),
  expiry_date: Joi.date().allow(null, ''),
});

const portalOtpRequestSchema = Joi.object({
  mobile: Joi.string().min(9).max(20).required(),
});

const portalOtpVerifySchema = Joi.object({
  mobile: Joi.string().min(9).max(20).required(),
  otp: Joi.string().length(4).pattern(/^\d{4}$/).required(),
});

const entitlementSchema = Joi.object({
  feature_code: Joi.string().valid('breeder_dashboard').default('breeder_dashboard'),
  enabled: Joi.boolean().required(),
  expires_at: Joi.date().iso().allow(null, ''),
  notes: Joi.string().max(500).allow('', null),
});

const portalAnimalSchema = Joi.object({
  animal_type: Joi.string().max(50).required(),
  name_tag: Joi.string().allow('', null),
  age: Joi.string().allow('', null),
  gender: Joi.string().valid('male', 'female', 'unknown').default('unknown'),
  weight: Joi.number().allow(null, ''),
  color: Joi.string().allow('', null),
  breed: Joi.string().allow('', null),
  rfid_chip: Joi.string().allow('', null),
  birth_date: Joi.date().iso().allow(null, ''),
  registration_number: Joi.string().max(100).allow('', null),
  sire_id: Joi.string().uuid().allow(null, ''),
  dam_id: Joi.string().uuid().allow(null, ''),
  sire_name: Joi.string().max(200).allow('', null),
  dam_name: Joi.string().max(200).allow('', null),
});

const portalAnimalUpdateSchema = portalAnimalSchema.fork('animal_type', (s) => s.optional());

const portalVaccinationSchema = Joi.object({
  vaccine_name: Joi.string().max(200).required(),
  batch_number: Joi.string().max(100).allow('', null),
  administered_at: Joi.date().iso().required(),
  next_due_at: Joi.date().iso().allow(null, ''),
  administered_by: Joi.string().max(200).allow('', null),
  notes: Joi.string().allow('', null),
});

const portalVaccinationUpdateSchema = portalVaccinationSchema.fork('vaccine_name', (s) => s.optional())
  .fork('administered_at', (s) => s.optional());

const portalBreedingSchema = Joi.object({
  event_type: Joi.string().valid('natural', 'ai', 'embryo').default('natural'),
  event_date: Joi.date().iso().required(),
  sire_id: Joi.string().uuid().allow(null, ''),
  sire_name: Joi.string().max(200).allow('', null),
  outcome: Joi.string().valid('pending', 'pregnant', 'not_pregnant', 'aborted', 'born').default('pending'),
  expected_birth_date: Joi.date().iso().allow(null, ''),
  notes: Joi.string().allow('', null),
});

const portalBreedingUpdateSchema = portalBreedingSchema.fork('event_date', (s) => s.optional());

const portalBirthSchema = Joi.object({
  birth_date: Joi.date().iso().required(),
  father_id: Joi.string().uuid().allow(null, ''),
  father_name: Joi.string().max(200).allow('', null),
  offspring_id: Joi.string().uuid().allow(null, ''),
  offspring_name: Joi.string().max(200).allow('', null),
  birth_weight: Joi.number().allow(null, ''),
  gender: Joi.string().valid('male', 'female', 'unknown').default('unknown'),
  color: Joi.string().allow('', null),
  complications: Joi.string().allow('', null),
  notes: Joi.string().allow('', null),
  breeding_event_id: Joi.string().uuid().allow(null, ''),
  register_offspring: Joi.boolean().default(false),
});

const portalBirthUpdateSchema = portalBirthSchema.fork('birth_date', (s) => s.optional());

const portalHerdNoteSchema = Joi.object({
  kind: Joi.string().valid('health', 'extra').required(),
  body: Joi.string().trim().min(1).max(4000).required(),
  noted_at: Joi.date().iso().allow(null, ''),
});

const portalHerdShareSchema = Joi.object({
  mobile: Joi.string().required(),
  name: Joi.string().max(200).allow('', null),
  role: Joi.string().valid('agent', 'worker').default('worker'),
});

module.exports = {
  loginSchema,
  registerSchema,
  portalOtpRequestSchema,
  portalOtpVerifySchema,
  entitlementSchema,
  portalAnimalSchema,
  portalAnimalUpdateSchema,
  portalVaccinationSchema,
  portalVaccinationUpdateSchema,
  portalBreedingSchema,
  portalBreedingUpdateSchema,
  portalBirthSchema,
  portalBirthUpdateSchema,
  portalHerdNoteSchema,
  portalHerdShareSchema,
  customerSchema,
  animalSchema,
  sampleSchema,
  sampleReassignAnimalSchema,
  sampleSupervisorSchema,
  testSchema,
  testCategorySchema,
  packageSchema,
  resultEntrySchema,
  resultApproveBatchSchema,
  resultValidateSchema,
  invoiceSchema,
  quoteSchema,
  discountPresetSchema,
  paymentSchema,
  storeCreditDepositSchema,
  storeCreditReversalSchema,
  creditNoteSchema,
  refundSchema,
  inventorySchema,
  inventoryAdjustSchema,
  supplierSchema,
  supplierQuickSchema,
  purchaseInvoiceSchema,
  purchaseCancelSchema,
  purchaseLineLinkSchema,
  purchasePostSchema,
  purchaseExtractionCorrectSchema,
  purchaseExtractionConfirmSchema,
};
