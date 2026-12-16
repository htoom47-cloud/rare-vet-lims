/** Integer halalas. Same rounding as backend/src/utils/money.js. */
const toHalalas = (n) => {
  const x = Number(n);
  if (!Number.isFinite(x)) return 0;
  return Math.round((x + Number.EPSILON) * 100);
};

const fromHalalas = (halalas) => {
  const h = Number(halalas);
  if (!Number.isFinite(h)) return 0;
  return h / 100;
};

/**
 * Display figures for an invoice list row.
 * Same rules as backend/src/utils/invoice-list-amounts.js.
 * Net before tax is stored total minus stored tax. It does not recompute VAT.
 */
export const storedInvoiceAmounts = (invoice = {}) => {
  const beforeDiscountH = toHalalas(invoice.subtotal);
  const discountH = toHalalas(invoice.discount_amount)
    + toHalalas(invoice.package_discount_amount)
    + toHalalas(invoice.field_visit_discount_amount);
  const taxH = toHalalas(invoice.tax_amount);
  const totalH = toHalalas(invoice.total);
  return {
    beforeDiscount: fromHalalas(beforeDiscountH),
    discount: fromHalalas(discountH),
    netBeforeTax: fromHalalas(totalH - taxH),
    tax: fromHalalas(taxH),
    total: fromHalalas(totalH),
  };
};
