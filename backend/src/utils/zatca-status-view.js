const ENVIRONMENTS = ['sandbox', 'simulation', 'core'];

/**
 * Display model for the Fatoora link screen.
 * Does not call ZATCA and does not change stored settings.
 * A submit counts as successful only when status is exactly "reported".
 */
const describeZatcaLink = (view = {}) => {
  const environment = ENVIRONMENTS.includes(view.environment) ? view.environment : 'sandbox';
  const complianceCertificate = view.status === 'sandbox_linked'
    ? 'issued'
    : (view.status === 'error' ? 'error' : 'missing');
  const sendCertificate = view.production_status === 'issued'
    ? 'issued'
    : (view.production_status === 'error' ? 'error' : 'missing');

  const last = view.last_live_submit && typeof view.last_live_submit === 'object'
    ? view.last_live_submit
    : null;
  let lastSubmit = { kind: 'none' };
  if (last && last.at) {
    const base = {
      invoiceNumber: String(last.invoice_number || ''),
      at: last.at,
      status: String(last.status || ''),
      reason: String(last.reason || ''),
    };
    lastSubmit = base.status === 'reported'
      ? { kind: 'succeeded', ...base }
      : { kind: 'attempt', ...base };
  }

  return {
    environment,
    autoSend: view.send_live_invoices === true ? 'on' : 'off',
    complianceCertificate,
    sendCertificate,
    lastSubmit,
  };
};

module.exports = { describeZatcaLink };
