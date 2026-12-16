/**
 * Display model for the daily closing screen.
 * The approved section is the snapshot stored at close.
 * The live section is the current recalculation. This does not move invoices or change closing rules.
 */
export function closingReportDisplay(data) {
  const live = data?.summary || null;
  const saved = data?.closing?.totals;
  const approved = data?.is_closed && saved && typeof saved === 'object' ? saved : null;
  return { approved, live };
}

export function closingHeadline(section) {
  if (!section) return null;
  return {
    invoice_count: Number(section.invoice_count),
    invoiced_total: Number(Number(section.invoiced_total).toFixed(2)),
  };
}
