const { toHalalas, fromHalalas } = require('./money');

const halalasOf = (value) => toHalalas(value);

/**
 * Display figures for an invoice list row.
 * Uses stored subtotal, discount parts, tax, and total.
 * Net before tax is stored total minus stored tax. It does not recompute VAT.
 */
const storedInvoiceAmounts = (invoice = {}) => {
  const beforeDiscountH = halalasOf(invoice.subtotal);
  const discountH = halalasOf(invoice.discount_amount)
    + halalasOf(invoice.package_discount_amount)
    + halalasOf(invoice.field_visit_discount_amount);
  const taxH = halalasOf(invoice.tax_amount);
  const totalH = halalasOf(invoice.total);
  return {
    beforeDiscount: fromHalalas(beforeDiscountH),
    discount: fromHalalas(discountH),
    netBeforeTax: fromHalalas(totalH - taxH),
    tax: fromHalalas(taxH),
    total: fromHalalas(totalH),
  };
};

module.exports = { storedInvoiceAmounts };
