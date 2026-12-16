/**
 * Strip customer personal data before any text leaves the lab for a model.
 * Lab facts (codes, results, species, age, sex, breed, ranges) are kept.
 */

const PII_KEYS = new Set([
  'customer_name',
  'owner_name',
  'client_name',
  'contact_name',
  'full_name',
  'name_tag',
  'phone',
  'mobile',
  'email',
  'national_id',
  'iqama',
  'address',
  'owner_phone',
  'customer_phone',
  'whatsapp',
]);

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_RE = /(?:\+966|00966|966)?[\s-]?(?:0)?5\d{8}\b/g;

const redactText = (value) => String(value || '')
  .replace(EMAIL_RE, '[redacted-email]')
  .replace(PHONE_RE, '[redacted-phone]');

const redactValue = (value) => {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (PII_KEYS.has(String(key).toLowerCase())) continue;
      out[key] = redactValue(child);
    }
    return out;
  }
  if (typeof value === 'string') return redactText(value);
  return value;
};

/** Redact a prompt string. JSON objects are parsed so PII keys are dropped. */
const redactPayload = (text) => {
  const raw = String(text || '');
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.stringify(redactValue(JSON.parse(trimmed)));
    } catch {
      return redactText(raw);
    }
  }
  return redactText(raw);
};

module.exports = {
  PII_KEYS,
  redactText,
  redactValue,
  redactPayload,
};
